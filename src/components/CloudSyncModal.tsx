/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Cloud,
  Download,
  GitMerge,
  HardDrive,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CloudSaveBundle,
  summarizeCloudSaveBundle,
  triggerCloudSaveJsonDownload,
} from '../game/cloudSync.ts';
import {
  clearRebuildableAppCaches,
  formatStorageBytes,
  inspectLocalStorageUsage,
  type LocalStorageUsageReport,
} from '../game/appStorage.ts';
import { soundManager } from '../game/audio.ts';

export interface GoogleAccountProfile {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}

export type CloudSyncStatusState =
  | 'signed-out'
  | 'needs-token'
  | 'checking'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error'
  | 'offline-file';

interface GoogleSignInButtonProps {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
  compact?: boolean;
  testId?: string;
}

export const GoogleSignInButton: React.FC<GoogleSignInButtonProps> = ({
  onClick,
  disabled = false,
  label = 'Sign in with Google',
  compact = false,
  testId = 'google-sign-in-btn',
}) => {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={() => {
        soundManager.playClick();
        onClick();
      }}
      className={`gsi-material-button inline-flex items-center justify-center bg-white hover:bg-slate-100 active:bg-slate-200 text-[#1f1f1f] border-2 border-[#747775] shadow-[2px_2px_0px_#070B14] font-sans font-medium transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
        compact ? 'px-2.5 py-1.5 text-xs gap-2' : 'px-3.5 py-2 text-xs sm:text-sm gap-2.5'
      }`}
    >
      <div className="gsi-material-button-state" />
      <div className="gsi-material-button-content-wrapper flex items-center gap-2">
        <div className="gsi-material-button-icon w-4 h-4 shrink-0">
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            style={{ display: 'block', width: '100%', height: '100%' }}
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
            <path fill="none" d="M0 0h48v48H0z" />
          </svg>
        </div>
        <span className="gsi-material-button-contents font-semibold">
          {label}
        </span>
      </div>
    </button>
  );
};

export interface CloudSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: GoogleAccountProfile | null;
  syncStatus: CloudSyncStatusState;
  statusMessage?: string | null;
  localBundle: CloudSaveBundle;
  remoteBundle: CloudSaveBundle | null;
  remoteFileId: string | null;
  lastSyncedAt: number | null;
  autoBackupEnabled?: boolean;
  onToggleAutoBackup?: (enabled: boolean) => void;
  isBusy: boolean;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onRefreshFromDrive: () => Promise<void>;
  onUploadLocalToDrive: () => Promise<void>;
  onRestoreFromDrive: () => Promise<void>;
  onMergeLocalAndDrive: () => Promise<void>;
  onDeleteDriveSave: () => Promise<void>;
}

type PendingConfirmationAction =
  | 'upload-local'
  | 'restore-drive'
  | 'merge-both'
  | 'delete-drive'
  | null;

function formatTimestamp(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 'Never';
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Recently';
  }
}

export const CloudSyncModal: React.FC<CloudSyncModalProps> = ({
  isOpen,
  onClose,
  user,
  syncStatus,
  statusMessage,
  localBundle,
  remoteBundle,
  remoteFileId,
  lastSyncedAt,
  autoBackupEnabled = true,
  onToggleAutoBackup,
  isBusy,
  onSignIn,
  onSignOut,
  onRefreshFromDrive,
  onUploadLocalToDrive,
  onRestoreFromDrive,
  onMergeLocalAndDrive,
  onDeleteDriveSave,
}) => {
  const [confirmAction, setConfirmAction] =
    useState<PendingConfirmationAction>(null);
  const [downloadedFilename, setDownloadedFilename] = useState<string | null>(
    null
  );
  const [storageReport, setStorageReport] =
    useState<LocalStorageUsageReport | null>(null);
  const [isClearingCaches, setIsClearingCaches] = useState(false);
  const [cacheClearedMessage, setCacheClearedMessage] = useState<string | null>(
    null
  );

  const refreshStorageReport = useCallback(async () => {
    try {
      const report = await inspectLocalStorageUsage();
      setStorageReport(report);
    } catch {
      // Ignore diagnostics inspection failure
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setConfirmAction(null);
      setDownloadedFilename(null);
      setCacheClearedMessage(null);
      return;
    }
    void refreshStorageReport();
  }, [isOpen, localBundle.revisionHash, refreshStorageReport]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && !isBusy) {
        e.preventDefault();
        soundManager.playClick();
        if (confirmAction) {
          setConfirmAction(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isBusy, confirmAction, onClose]);

  if (!isOpen) return null;

  const localSummary = summarizeCloudSaveBundle(localBundle);
  const remoteSummary = summarizeCloudSaveBundle(remoteBundle);
  const hashesMatch =
    Boolean(remoteBundle) &&
    localSummary.revisionHash === remoteSummary.revisionHash;
  const hasConflict =
    Boolean(remoteBundle) &&
    !hashesMatch &&
    !localSummary.isEmpty &&
    !remoteSummary.isEmpty;

  const handleConfirmProceed = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (action === 'upload-local') {
      await onUploadLocalToDrive();
    } else if (action === 'restore-drive') {
      await onRestoreFromDrive();
    } else if (action === 'merge-both') {
      await onMergeLocalAndDrive();
    } else if (action === 'delete-drive') {
      await onDeleteDriveSave();
    }
    await refreshStorageReport();
  };

  const handleClearCaches = async () => {
    if (isClearingCaches || isBusy) return;
    setIsClearingCaches(true);
    setCacheClearedMessage(null);
    try {
      const { freedBytes } = await clearRebuildableAppCaches();
      await refreshStorageReport();
      setCacheClearedMessage(
        freedBytes > 0
          ? `Cleared ${formatStorageBytes(freedBytes)} of rebuildable route & map caches.`
          : 'Rebuildable caches are already empty.'
      );
    } finally {
      setIsClearingCaches(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-sync-modal-title"
      data-testid="cloud-sync-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          soundManager.playClick();
          onClose();
        }
      }}
      className="fixed inset-0 z-[65] bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
    >
      <div className="w-full max-w-4xl bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] flex flex-col overflow-hidden my-auto max-h-[90vh]">
        <div className="racing-stripe-bar shrink-0" />

        {/* Header */}
        <div className="px-4 sm:px-5 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Cloud className="w-4 h-4 text-[#00E5FF] shrink-0" aria-hidden="true" />
            <h2
              id="cloud-sync-modal-title"
              className="font-pixel text-sm sm:text-base text-[#FFD700] truncate"
            >
              GOOGLE DRIVE CLOUD SAVE
            </h2>
          </div>

          <button
            type="button"
            disabled={isBusy}
            data-testid="cloud-sync-close-btn"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FFD700] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 font-mono text-slate-200">
          {/* Privacy & Storage Ownership Banner */}
          <div className="bg-[#1A2234] border border-[#2C3B59] p-3.5 text-xs sm:text-[13px] text-slate-300 leading-relaxed">
            <span className="text-white font-semibold">
              Your Data Lives in Your Own Google Drive:
            </span>{' '}
            Cloud saves are stored inside your private Google Drive{' '}
            <code className="text-[#00E5FF] bg-[#0B101A] px-1 py-0.5 border border-[#2C3B59]">
              appDataFolder
            </code>
            . Zero player data is hosted on any external server, and this app
            cannot view any personal files in your Drive.
          </div>

          {/* Account Bar */}
          <div className="bg-[#161E2E] border-2 border-[#2C3B59] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {!user ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between w-full gap-3">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      Not Signed In
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {syncStatus === 'offline-file'
                        ? 'Offline desktop build uses local storage. Open the web version to sync with Google Drive, or use JSON export backups.'
                        : 'Sign in with your Google account to back up and resume saves across devices automatically.'}
                    </div>
                  </div>
                  {syncStatus !== 'offline-file' && (
                    <GoogleSignInButton
                      onClick={onSignIn}
                      disabled={isBusy}
                      testId="modal-google-sign-in-btn"
                    />
                  )}
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-3 min-w-0">
                    {user.photoURL ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName || 'Google User'}
                        referrerPolicy="no-referrer"
                        className="w-9 h-9 border border-[#2C3B59] object-cover shrink-0 bg-[#1A2234]"
                      />
                    ) : (
                      <div className="w-9 h-9 bg-[#1F2B42] border border-[#00E5FF] text-[#00E5FF] font-semibold flex items-center justify-center shrink-0">
                        {(user.displayName || user.email || 'G')[0].toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white truncate">
                        {user.displayName || user.email || 'Google Account'}
                      </div>
                      <div className="text-xs text-slate-400 truncate tabular-nums">
                        {user.email}
                        {lastSyncedAt
                          ? ` · Last backed up ${formatTimestamp(lastSyncedAt)}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {syncStatus === 'needs-token' ? (
                      <GoogleSignInButton
                        onClick={onSignIn}
                        disabled={isBusy}
                        compact
                        label="Reconnect Google Drive"
                        testId="modal-reconnect-drive-btn"
                      />
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          soundManager.playClick();
                          onRefreshFromDrive();
                        }}
                        className="px-3 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] hover:border-[#00E5FF] text-xs text-slate-200 hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 text-[#00E5FF] ${
                            isBusy ? 'animate-spin' : ''
                          }`}
                        />
                        <span>Check Drive</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        soundManager.playClick();
                        onSignOut();
                      }}
                      className="px-3 py-1.5 bg-[#1A2234] hover:bg-[#2B1D28] border border-[#2C3B59] hover:border-rose-400 text-xs text-slate-300 hover:text-rose-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            {user && onToggleAutoBackup && (
              <div className="pt-3 border-t border-[#2C3B59]/70 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    Automatic Drive Backups
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {autoBackupEnabled
                      ? 'Automatically backs up saves after changes and merges updates across devices.'
                      : 'Paused on this browser. Manual Upload, Load, and Merge actions remain active.'}
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={autoBackupEnabled}
                  data-testid="cloud-auto-backup-toggle"
                  onClick={() => {
                    soundManager.playClick();
                    onToggleAutoBackup(!autoBackupEnabled);
                  }}
                  className={`px-3 py-1.5 border-2 font-mono text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                    autoBackupEnabled
                      ? 'bg-emerald-950/50 border-emerald-400/80 text-emerald-200 hover:bg-emerald-950/70'
                      : 'bg-[#121824] border-[#2C3B59] text-slate-400 hover:border-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-7 h-4 border p-0.5 flex items-center transition-colors ${
                      autoBackupEnabled
                        ? 'bg-emerald-500/30 border-emerald-400 justify-end'
                        : 'bg-[#0B101A] border-slate-500 justify-start'
                    }`}
                  >
                    <span
                      className={`w-2.5 h-2.5 block ${
                        autoBackupEnabled ? 'bg-emerald-300' : 'bg-slate-400'
                      }`}
                    />
                  </span>
                  <span>{autoBackupEnabled ? 'ON' : 'PAUSED'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Status or Conflict Alert */}
          {statusMessage && (
            <div
              className={`px-3.5 py-2.5 border text-xs ${
                syncStatus === 'error'
                  ? 'bg-rose-950/50 border-rose-500/70 text-rose-200'
                  : syncStatus === 'conflict'
                  ? 'bg-amber-950/50 border-[#FFD700]/75 text-amber-200'
                  : 'bg-[#1A2234] border-[#00E5FF]/60 text-cyan-200'
              }`}
            >
              {statusMessage}
            </div>
          )}

          {hasConflict && (
            <div className="bg-amber-950/40 border-2 border-[#FFD700] p-3.5 text-xs sm:text-[13px] text-amber-100 space-y-1">
              <div className="font-pixel text-xs text-[#FFD700]">
                SAVE DIFFERENCE DETECTED BETWEEN THIS DEVICE &amp; GOOGLE DRIVE
              </div>
              <p className="text-slate-200">
                Both this browser and your Google Drive have different save
                snapshots. Compare them below and choose whether to{' '}
                <strong className="text-white">Merge Both</strong> (recommended),{' '}
                <strong className="text-white">Load from Drive</strong>, or{' '}
                <strong className="text-white">Upload This Device</strong>.
              </p>
            </div>
          )}

          {/* Side-by-Side Comparison: This Device vs Google Drive */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
            {/* Local Snapshot Card */}
            <div className="bg-[#161E2E] border-2 border-[#2C3B59] p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 pb-2 mb-3 border-b border-[#2C3B59]">
                  <span className="font-pixel text-xs text-[#00E5FF]">
                    THIS DEVICE (LOCAL)
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {formatTimestamp(localSummary.updatedAt)}
                  </span>
                </div>

                <dl className="space-y-2 text-xs tabular-nums">
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Active Stage Races</dt>
                    <dd className="text-white font-semibold">
                      {localSummary.activeStageRacesCount}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Saved Single / Training Rides</dt>
                    <dd className="text-white font-semibold">
                      {localSummary.savedSingleRidesCount}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Trainer Race History</dt>
                    <dd className="text-white font-semibold">
                      {localSummary.raceHistoryCount} races
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Custom GPX Routes &amp; Tours</dt>
                    <dd className="text-white font-semibold">
                      {localSummary.customRoutesCount} routes ·{' '}
                      {localSummary.customStageRacesCount} tours
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">CP Curve Profile</dt>
                    <dd className="text-white font-semibold">
                      {localSummary.cpWatts}W CP · {localSummary.maxSprintWatts}W Max
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="mt-4 pt-3 border-t border-[#2C3B59]/70 flex items-center justify-between text-[11px] text-slate-400">
                <span>Revision: {localSummary.revisionHash}</span>
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    const fn = triggerCloudSaveJsonDownload(localBundle);
                    if (fn) setDownloadedFilename(fn);
                  }}
                  className="text-[#00E5FF] hover:text-[#FFD700] flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Export JSON</span>
                </button>
              </div>
            </div>

            {/* Google Drive Snapshot Card */}
            <div className="bg-[#161E2E] border-2 border-[#2C3B59] p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 pb-2 mb-3 border-b border-[#2C3B59]">
                  <span className="font-pixel text-xs text-[#FFD700]">
                    GOOGLE DRIVE CLOUD
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {remoteBundle
                      ? `${remoteSummary.deviceLabel} · ${formatTimestamp(
                          remoteSummary.updatedAt
                        )}`
                      : 'No cloud save yet'}
                  </span>
                </div>

                {!remoteBundle ? (
                  <div className="py-6 text-center text-xs text-slate-400 space-y-1">
                    <div>
                      {user
                        ? syncStatus === 'needs-token'
                          ? 'Reconnect Google Drive above to view your cloud save.'
                          : 'No save file found in your Google Drive appDataFolder yet.'
                        : 'Sign in with Google to inspect your cloud save.'}
                    </div>
                  </div>
                ) : (
                  <dl className="space-y-2 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <dt className="text-slate-400">Active Stage Races</dt>
                      <dd className="text-white font-semibold">
                        {remoteSummary.activeStageRacesCount}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-400">
                        Saved Single / Training Rides
                      </dt>
                      <dd className="text-white font-semibold">
                        {remoteSummary.savedSingleRidesCount}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-400">Trainer Race History</dt>
                      <dd className="text-white font-semibold">
                        {remoteSummary.raceHistoryCount} races
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-400">Custom GPX Routes &amp; Tours</dt>
                      <dd className="text-white font-semibold">
                        {remoteSummary.customRoutesCount} routes ·{' '}
                        {remoteSummary.customStageRacesCount} tours
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-400">CP Curve Profile</dt>
                      <dd className="text-white font-semibold">
                        {remoteSummary.cpWatts}W CP ·{' '}
                        {remoteSummary.maxSprintWatts}W Max
                      </dd>
                    </div>
                  </dl>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-[#2C3B59]/70 flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {remoteBundle
                    ? hashesMatch
                      ? 'In Sync with This Device'
                      : `Revision: ${remoteSummary.revisionHash}`
                    : 'Not uploaded'}
                </span>
                {remoteBundle && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      const fn = triggerCloudSaveJsonDownload(remoteBundle);
                      if (fn) setDownloadedFilename(fn);
                    }}
                    className="text-[#FFD700] hover:text-white flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Download Cloud JSON</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Local Browser Storage Diagnostics & Cache Controls */}
          {storageReport && (() => {
            const hasQuota =
              typeof storageReport.browserQuotaBytes === 'number' &&
              storageReport.browserQuotaBytes > 0;
            const effectiveUsage = hasQuota
              ? Math.max(
                  storageReport.browserUsageBytes ?? 0,
                  storageReport.totalAppBytes
                )
              : storageReport.totalAppBytes;
            const denom = hasQuota
              ? storageReport.browserQuotaBytes!
              : 5 * 1024 * 1024;
            const fillPct = Math.min(
              100,
              Math.max(
                storageReport.totalAppBytes > 0 ? 2 : 0,
                (effectiveUsage / Math.max(1, denom)) * 100
              )
            );
            const isWarnLevel =
              storageReport.engine === 'fallback' || (hasQuota && fillPct >= 80);

            return (
              <div
                data-testid="local-storage-usage-card"
                className="bg-[#161E2E] border-2 border-[#2C3B59] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#2C3B59]">
                  <div className="flex items-center gap-2">
                    <HardDrive
                      className="w-3.5 h-3.5 text-[#00E5FF] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-pixel text-xs text-[#00E5FF]">
                      LOCAL BROWSER STORAGE
                    </span>
                  </div>

                  <span
                    data-testid="local-storage-engine-badge"
                    className={`px-2 py-0.5 border text-[10px] font-semibold tracking-wider ${
                      storageReport.engine === 'indexeddb'
                        ? 'border-[#00E5FF]/70 bg-[#0B101A] text-[#00E5FF]'
                        : 'border-[#FFD700]/75 bg-amber-950/40 text-[#FFD700]'
                    }`}
                  >
                    {storageReport.engine === 'indexeddb'
                      ? 'INDEXEDDB ACTIVE'
                      : 'LOCALSTORAGE FALLBACK'}
                  </span>
                </div>

                {/* Headline Usage & Capacity Bar */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                    <span className="text-slate-200">
                      App Data:{' '}
                      <strong className="text-white">
                        {formatStorageBytes(storageReport.totalAppBytes)}
                      </strong>
                      {storageReport.migratedLegacyCount > 0 && (
                        <span className="text-emerald-300 ml-2">
                          · Migrated {storageReport.migratedLegacyCount} legacy{' '}
                          {storageReport.migratedLegacyCount === 1 ? 'store' : 'stores'}
                        </span>
                      )}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {hasQuota
                        ? `Origin Quota: ${formatStorageBytes(
                            effectiveUsage
                          )} / ${formatStorageBytes(
                            storageReport.browserQuotaBytes!
                          )}`
                        : `IndexedDB: ${formatStorageBytes(
                            storageReport.indexedDbAppBytes
                          )} · Settings: ${formatStorageBytes(
                            storageReport.localStorageBytes
                          )}`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[#0B101A] border border-[#2C3B59] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        isWarnLevel ? 'bg-[#FFD700]' : 'bg-[#00E5FF]'
                      }`}
                      style={{ width: `${fillPct}%` }}
                    />
                  </div>
                </div>

                {/* Category Breakdown Grid */}
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs tabular-nums pt-0.5">
                  {storageReport.categories.map((cat) => (
                    <div
                      key={cat.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <dt className="text-slate-400 truncate">{cat.label}</dt>
                      <dd
                        className={
                          cat.bytes > 0
                            ? 'text-white font-semibold shrink-0'
                            : 'text-slate-500 shrink-0'
                        }
                      >
                        {formatStorageBytes(cat.bytes)}
                      </dd>
                    </div>
                  ))}
                </dl>

                {/* Cache Controls & Write Diagnostics Footer */}
                <div className="pt-2.5 border-t border-[#2C3B59]/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="min-w-0">
                    {storageReport.lastWriteError ? (
                      <span className="text-rose-300">
                        Storage warning: {storageReport.lastWriteError}
                      </span>
                    ) : cacheClearedMessage ? (
                      <span
                        data-testid="local-storage-cache-feedback"
                        className="text-emerald-300"
                      >
                        {cacheClearedMessage}
                      </span>
                    ) : (
                      <span className="text-slate-400 tabular-nums">
                        Rebuildable route &amp; map caches:{' '}
                        <span className="text-slate-200">
                          {formatStorageBytes(storageReport.clearableCacheBytes)}
                        </span>
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    data-testid="cloud-sync-clear-caches-btn"
                    disabled={
                      isBusy ||
                      isClearingCaches ||
                      storageReport.clearableCacheBytes === 0
                    }
                    onClick={() => {
                      soundManager.playClick();
                      void handleClearCaches();
                    }}
                    className="px-2.5 py-1 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] hover:border-[#00E5FF] text-slate-200 hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3 h-3 text-[#00E5FF]" aria-hidden="true" />
                    <span>
                      {isClearingCaches ? 'Clearing…' : 'Clear Caches'}
                    </span>
                  </button>
                </div>
              </div>
            );
          })()}

          {downloadedFilename && (
            <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-500/60 px-3 py-2">
              Downloaded backup copy: <b>{downloadedFilename}</b>
            </div>
          )}

          {/* Explicit Confirmation Step for Mutating Operations */}
          {confirmAction && (
            <div
              data-testid="cloud-sync-confirm-box"
              className="bg-[#1A2234] border-2 border-[#FFD700] p-4 space-y-3"
            >
              <div className="font-pixel text-xs text-[#FFD700]">
                {confirmAction === 'upload-local' &&
                  'CONFIRM GOOGLE DRIVE SAVE UPDATE'}
                {confirmAction === 'restore-drive' &&
                  'CONFIRM RESTORING SAVE FROM GOOGLE DRIVE'}
                {confirmAction === 'merge-both' &&
                  'CONFIRM MERGING LOCAL & GOOGLE DRIVE SAVES'}
                {confirmAction === 'delete-drive' &&
                  'CONFIRM DELETING CLOUD SAVE FROM GOOGLE DRIVE'}
              </div>

              <p className="text-xs sm:text-[13px] text-slate-200 leading-relaxed">
                {confirmAction === 'upload-local' &&
                  `This will ${
                    remoteFileId ? 'overwrite your existing' : 'create a new'
                  } cloud save in your Google Drive appDataFolder with this device's data (${
                    localSummary.activeStageRacesCount
                  } stage races, ${
                    localSummary.savedSingleRidesCount
                  } saved rides, ${
                    localSummary.raceHistoryCount
                  } history records, ${
                    localSummary.customRoutesCount
                  } custom routes).`}
                {confirmAction === 'restore-drive' &&
                  `This will replace this browser's local saves with your Google Drive snapshot (${remoteSummary.activeStageRacesCount} stage races, ${remoteSummary.savedSingleRidesCount} saved rides, ${remoteSummary.raceHistoryCount} history records, ${remoteSummary.customRoutesCount} custom routes).`}
                {confirmAction === 'merge-both' &&
                  'This will combine your Race History, custom GPX routes, custom tours, and saved rides from both This Device and Google Drive, keep the newest active Stage Race per division, and update both local storage and your Google Drive cloud save.'}
                {confirmAction === 'delete-drive' &&
                  'This will permanently delete chasse-patate-cloud-save.json from your Google Drive appDataFolder. Your local browser saves on this device will not be removed.'}
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="cloud-sync-confirm-proceed-btn"
                  onClick={() => {
                    soundManager.playClick();
                    handleConfirmProceed();
                  }}
                  className={`px-3.5 py-2 font-pixel text-xs cursor-pointer border-2 whitespace-nowrap ${
                    confirmAction === 'delete-drive'
                      ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-300'
                      : 'bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] border-[#FFE97F] font-bold'
                  }`}
                >
                  {confirmAction === 'upload-local' && 'Confirm Upload to Drive'}
                  {confirmAction === 'restore-drive' &&
                    'Confirm Restore from Drive'}
                  {confirmAction === 'merge-both' &&
                    'Confirm Merge & Update Drive'}
                  {confirmAction === 'delete-drive' &&
                    'Confirm Delete from Drive'}
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    soundManager.playClick();
                    setConfirmAction(null);
                  }}
                  className="px-3.5 py-2 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] text-xs text-slate-300 hover:text-white cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Sync Actions Footer */}
          {user && syncStatus !== 'needs-token' && !confirmAction && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#2C3B59]">
              <div className="flex flex-wrap items-center gap-2.5">
                {remoteBundle && (
                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid="cloud-sync-merge-btn"
                    onClick={() => {
                      soundManager.playClick();
                      setConfirmAction('merge-both');
                    }}
                    className="px-3.5 py-2 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] border-2 border-[#FFE97F] font-pixel text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    <span>Merge Both</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="cloud-sync-upload-btn"
                  onClick={() => {
                    soundManager.playClick();
                    setConfirmAction('upload-local');
                  }}
                  className="px-3.5 py-2 bg-[#1A2234] hover:bg-[#222D44] text-[#00E5FF] border-2 border-[#00E5FF]/75 hover:border-[#00E5FF] font-pixel text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload This Device to Drive</span>
                </button>

                {remoteBundle && (
                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid="cloud-sync-restore-btn"
                    onClick={() => {
                      soundManager.playClick();
                      setConfirmAction('restore-drive');
                    }}
                    className="px-3.5 py-2 bg-[#1A2234] hover:bg-[#222D44] text-emerald-300 border-2 border-emerald-400/70 hover:border-emerald-400 font-pixel text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Load from Drive</span>
                  </button>
                )}
              </div>

              {remoteFileId && (
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="cloud-sync-delete-btn"
                  onClick={() => {
                    soundManager.playClick();
                    setConfirmAction('delete-drive');
                  }}
                  className="px-3 py-2 bg-[#1A2234] hover:bg-rose-950/60 text-slate-400 hover:text-rose-300 border border-[#2C3B59] hover:border-rose-500 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Cloud Save</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="racing-stripe-bar shrink-0" />
      </div>
    </div>
  );
};
