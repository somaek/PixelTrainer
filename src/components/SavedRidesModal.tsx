/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Check, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import {
  SeasonSaveSlots,
  SeasonSlotIndex,
  StageRaceSaveSlots,
  StageRaceSlotIndex,
} from '../game/types.ts';
import { getTourBadgeEmoji } from '../game/tourBadges.ts';
import { SavedSingleRideData } from '../game/savedEvents.ts';
import {
  countOccupiedStageRaceSlots,
  formatTourTime,
  inferTourDivision,
  STAGE_RACE_SLOT_COUNT,
} from '../game/stageRace.ts';
import {
  countOccupiedSeasonSlots,
  getSortedSeasonTeamStandings,
  resolveSeasonMidRaceResume,
  SEASON_SLOT_COUNT,
} from '../game/season.ts';
import { soundManager } from '../game/audio.ts';
import {
  CloudSyncStatusState,
  GoogleAccountProfile,
  GoogleSignInButton,
} from './CloudSyncModal.tsx';
import { formatCloudStatusBadgeDisplay } from '../game/cloudAutoBackup.ts';
import { RecentFitBackupsList } from './RecentFitBackupsList.tsx';
import type { FitBackupSummaryRecord } from '../game/fitBackupVault.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { StravaStatus, StravaUploadStage } from '../game/stravaService.ts';

interface SavedRidesModalProps {
  isOpen: boolean;
  savedTourSlots: StageRaceSaveSlots;
  savedSingleRides: SavedSingleRideData[];
  onResumeStageRace: (slotIndex: StageRaceSlotIndex) => void;
  onDiscardStageRace: (slotIndex: StageRaceSlotIndex) => void;
  onResumeSingleRide: (ride: SavedSingleRideData) => void;
  onDeleteSingleRide: (rideId: string) => void;
  savedSeasonSlots?: SeasonSaveSlots;
  onResumeSeasonSlot?: (slotIndex: SeasonSlotIndex) => void;
  onDiscardSeasonSlot?: (slotIndex: SeasonSlotIndex) => void;
  recoverableFitRide?: {
    routeName: string;
    durationSeconds: number;
    distanceMeters: number;
    sampleCount: number;
  } | null;
  onDownloadRecoverableFit?: () => string | null;
  onDismissRecoverableFit?: () => void;
  onStartNewRide?: () => void;
  onClose: () => void;
  cloudUser?: GoogleAccountProfile | null;
  cloudSyncStatus?: CloudSyncStatusState;
  autoBackupEnabled?: boolean;
  lastCloudSyncedAt?: number | null;
  onGoogleSignIn?: () => void;
  onOpenCloudSync?: () => void;
  fitBackups?: FitBackupSummaryRecord[];
  intervalsStatus?: IntervalsStatus;
  uploadingBackupId?: string | null;
  onDownloadFitBackup?: (backupId: string) => void;
  onUploadFitBackup?: (backupId: string) => void;
  onConnectIntervals?: () => void;
  onDeleteFitBackup?: (backupId: string) => void;
  stravaStatus?: StravaStatus;
  stravaError?: string | null;
  uploadingStravaBackupId?: string | null;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadFitBackupToStrava?: (backupId: string) => void;
  onConnectStrava?: () => void;
}

export const SavedRidesModal: React.FC<SavedRidesModalProps> = ({
  isOpen,
  savedTourSlots,
  savedSingleRides,
  onResumeStageRace,
  onDiscardStageRace,
  onResumeSingleRide,
  onDeleteSingleRide,
  savedSeasonSlots = [null, null, null],
  onResumeSeasonSlot,
  onDiscardSeasonSlot,
  recoverableFitRide,
  onDownloadRecoverableFit,
  onDismissRecoverableFit,
  onStartNewRide,
  onClose,
  cloudUser = null,
  cloudSyncStatus = 'signed-out',
  autoBackupEnabled = true,
  lastCloudSyncedAt = null,
  onGoogleSignIn,
  onOpenCloudSync,
  fitBackups = [],
  intervalsStatus,
  uploadingBackupId = null,
  onDownloadFitBackup,
  onUploadFitBackup,
  onConnectIntervals,
  onDeleteFitBackup,
  stravaStatus,
  stravaError = null,
  uploadingStravaBackupId = null,
  stravaUploadPhase = null,
  onUploadFitBackupToStrava,
  onConnectStrava,
}) => {
  const [recoveredFilename, setRecoveredFilename] = React.useState<string | null>(null);

  if (!isOpen) return null;

  const occupiedSlotsCount = countOccupiedStageRaceSlots(savedTourSlots);
  const occupiedSeasonCount = countOccupiedSeasonSlots(savedSeasonSlots);

  const hasFitBackup = Boolean(
    recoverableFitRide && recoverableFitRide.sampleCount >= 2 && onDownloadRecoverableFit
  );
  const hasAnySavedEvents =
    occupiedSlotsCount > 0 || occupiedSeasonCount > 0 || savedSingleRides.length > 0 || hasFitBackup;

  return (
    <div
      data-testid="saved-rides-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="max-w-4xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[90vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-5 sm:p-6 flex flex-col flex-1 min-h-0">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-[#2C3B59] mb-4 flex-shrink-0">
            <div>
              <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-widest">
                ★ CONTINUE SAVED RIDE ★
              </div>
              <h2 className="font-pixel text-[20px] sm:text-[22px] text-[#FFD700]">
                SAVED EVENTS &amp; STAGE RACES
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {cloudSyncStatus !== 'offline-file' && (
                <>
                  {!cloudUser && onGoogleSignIn ? (
                    <GoogleSignInButton
                      onClick={onGoogleSignIn}
                      compact
                      testId="saved-rides-google-sign-in-btn"
                    />
                  ) : cloudUser && (onOpenCloudSync || onGoogleSignIn) ? (() => {
                    const badge = formatCloudStatusBadgeDisplay({
                      syncStatus: cloudSyncStatus,
                      autoBackupEnabled,
                      lastSyncedAt: lastCloudSyncedAt,
                      userDisplayName: cloudUser.displayName,
                    });
                    return (
                      <button
                        type="button"
                        data-testid="saved-rides-cloud-sync-btn"
                        title={badge.title}
                        onClick={() => {
                          soundManager.playClick();
                          if (cloudSyncStatus === 'needs-token' && onGoogleSignIn) {
                            onGoogleSignIn();
                          } else {
                            onOpenCloudSync?.();
                          }
                        }}
                        className={`pixel-btn text-xs py-1.5 px-3 bg-[#1A2234] hover:bg-[#222D44] font-bold cursor-pointer flex items-center gap-1.5 whitespace-nowrap tabular-nums ${
                          badge.tone === 'needs-token' || badge.tone === 'conflict'
                            ? 'text-[#FFD700] border-[#FFD700]'
                            : badge.tone === 'error'
                            ? 'text-rose-200 border-rose-400/80'
                            : badge.tone === 'paused'
                            ? 'text-slate-400 border-[#2C3B59]'
                            : badge.tone === 'syncing'
                            ? 'text-[#00E5FF] border-[#00E5FF]/80'
                            : 'text-emerald-200 border-emerald-400/75'
                        }`}
                      >
                        {badge.tone === 'syncing' ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : badge.tone === 'paused' ? (
                          <CloudOff className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : badge.tone === 'synced' ? (
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>{badge.label}</span>
                      </button>
                    );
                  })() : null}
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onClose();
                }}
                className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
              >
                ← TITLE MENU
              </button>
            </div>
          </div>

          {/* Scrollable Saved Events List */}
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 mb-4">
            {!hasAnySavedEvents ? (
              <div className="p-8 bg-[#121824] border-2 border-[#2C3B59] text-center space-y-3 font-mono">
                <div className="text-3xl">🚴</div>
                <div className="font-pixel text-sm text-[#FFD700]">
                  NO SAVED RIDES OR STAGE RACES YET
                </div>
                <p className="text-sm text-slate-300 max-w-md mx-auto">
                  Start a Stage Race, Single Race, or Training Ride and use Pause → Save &amp; Exit to resume right from where you left off.
                </p>
                {onStartNewRide && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onStartNewRide();
                    }}
                    className="pixel-btn text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer"
                  >
                    🚩 START A NEW RIDE →
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Season Save Slots (3 Slots) */}
                {onResumeSeasonSlot && (
                  <div className="space-y-2">
                    <div className="font-pixel text-xs text-amber-300 uppercase tracking-wider border-b border-[#2C3B59] pb-1 flex items-center justify-between gap-2">
                      <span>
                        🗓️ SEASON CAMPAIGN SAVE SLOTS ({occupiedSeasonCount} / {SEASON_SLOT_COUNT} USED)
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 normal-case tracking-normal">
                        9-Event WorldTour Calendar · 18 Teams
                      </span>
                    </div>

                    {([0, 1, 2] as SeasonSlotIndex[]).map((slotIdx) => {
                      const season = savedSeasonSlots[slotIdx];
                      if (!season) {
                        return (
                          <div
                            key={`season-slot-${slotIdx}`}
                            data-testid={`saved-season-slot-${slotIdx}`}
                            className="px-3.5 py-2 border border-dashed border-[#2C3B59] bg-[#0F1523] flex items-center justify-between gap-3"
                          >
                            <div className="font-mono text-xs text-slate-400 flex items-center gap-2 flex-wrap">
                              <span className="font-pixel text-[11px] text-slate-300">
                                SEASON SLOT {slotIdx + 1}
                              </span>
                              <span>·</span>
                              <span>Empty — start a Season campaign from the main menu</span>
                            </div>
                          </div>
                        );
                      }

                      const currentEv =
                        season.calendar[
                          Math.min(season.currentEventIndex, season.calendar.length - 1)
                        ];
                      const teamStandings = getSortedSeasonTeamStandings(season);
                      const userRank =
                        teamStandings.findIndex((t) => t.teamName === season.userTeamName) + 1;
                      const userStanding = season.teamStandings[season.userTeamName];
                      const isSeasonDone = season.status === 'completed';
                      const midResume = resolveSeasonMidRaceResume(season, savedSingleRides);

                      return (
                        <div
                          key={`season-slot-${slotIdx}`}
                          data-testid={`saved-season-slot-${slotIdx}`}
                          className={`p-3.5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[2px_2px_0px_#070B14] ${
                            isSeasonDone
                              ? 'bg-[#141C2B] border-emerald-500/70'
                              : 'bg-[#1C1A32] border-amber-400/80'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-pixel text-[11px] flex items-center gap-1.5 flex-wrap">
                              <span className="text-white">SEASON SLOT {slotIdx + 1}</span>
                              <span className="text-slate-500">·</span>
                              <span
                                className={
                                  season.division === 'womens' ? 'text-[#00E5FF]' : 'text-[#FFD700]'
                                }
                              >
                                {season.division === 'womens'
                                  ? "WOMEN'S WORLDTOUR"
                                  : "MEN'S WORLDTOUR"}
                              </span>
                              {isSeasonDone && (
                                <>
                                  <span className="text-slate-500">·</span>
                                  <span className="text-emerald-300">COMPLETED</span>
                                </>
                              )}
                            </div>

                            <div className="font-pixel text-sm text-white truncate flex items-center gap-2">
                              <span
                                className="inline-block w-3 h-3 border border-white/40 shrink-0"
                                style={{
                                  backgroundColor:
                                    userStanding?.jerseyColor || '#FFD700',
                                }}
                              />
                              <span>{season.userTeamName}</span>
                            </div>

                            <div className="font-mono text-xs text-slate-300 tabular-nums">
                              {isSeasonDone
                                ? `All 9 Events Completed · Final Team Rank: #${userRank || '—'} (${userStanding?.points ?? 0} pts)`
                                : `${currentEv?.slotLabel} — ${
                                    currentEv?.title ||
                                    currentEv?.tour?.name ||
                                    currentEv?.route?.name
                                  } · Team Rank: #${userRank || '—'} (${userStanding?.points ?? 0} pts)`}
                            </div>
                            {midResume && (
                              <div className="font-mono text-xs text-amber-300 font-bold tabular-nums">
                                {midResume.kind === 'stage-race-mid'
                                  ? `⏱️ Saved mid-stage: Stage ${midResume.stageNumber}/${midResume.totalStages} at ${midResume.distanceKm.toFixed(1)} / ${midResume.totalDistanceKm} km (${formatTourTime(midResume.elapsedSeconds)} elapsed)`
                                  : `⏱️ Saved mid-race at ${midResume.distanceKm.toFixed(1)} / ${midResume.totalDistanceKm} km (${formatTourTime(midResume.elapsedSeconds)} elapsed)`}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {onDiscardSeasonSlot && (
                              <button
                                type="button"
                                data-testid={`discard-season-slot-btn-${slotIdx}`}
                                onClick={() => {
                                  soundManager.playClick();
                                  onDiscardSeasonSlot(slotIdx);
                                }}
                                className="pixel-btn text-xs py-1.5 px-2.5 bg-[#E52521]/20 hover:bg-[#E52521]/40 text-red-300 border-[#E52521]/70 font-bold cursor-pointer whitespace-nowrap"
                              >
                                Delete
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`resume-season-slot-btn-${slotIdx}`}
                              onClick={() => {
                                soundManager.playClick();
                                onResumeSeasonSlot(slotIdx);
                              }}
                              className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-sm whitespace-nowrap"
                            >
                              {isSeasonDone ? '🏆 VIEW STANDINGS' : '▶ OPEN SEASON HUB'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Stage Race Save Slots (3 Shared Slots across Men's & Women's Tours) */}
                <div className="space-y-2">
                  <div className="font-pixel text-xs text-[#FFD700] uppercase tracking-wider border-b border-[#2C3B59] pb-1 flex items-center justify-between gap-2">
                    <span>
                      🏆 STAGE RACE SAVE SLOTS ({occupiedSlotsCount} / {STAGE_RACE_SLOT_COUNT} USED)
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 normal-case tracking-normal">
                      Shared across Men&apos;s &amp; Women&apos;s WorldTour
                    </span>
                  </div>

                  {([0, 1, 2] as StageRaceSlotIndex[]).map((slotIdx) => {
                    const save = savedTourSlots[slotIdx];

                    if (!save) {
                      return (
                        <div
                          key={`tour-slot-${slotIdx}`}
                          data-testid={`saved-tour-slot-${slotIdx}`}
                          className="px-3.5 py-2.5 border border-dashed border-[#2C3B59] bg-[#0F1523] flex items-center justify-between gap-3"
                        >
                          <div className="font-mono text-xs text-slate-400 flex items-center gap-2 flex-wrap">
                            <span className="font-pixel text-[11px] text-slate-300">
                              SLOT {slotIdx + 1}
                            </span>
                            <span>·</span>
                            <span>Empty — automatically used when starting a new stage race</span>
                          </div>
                        </div>
                      );
                    }

                    const division = inferTourDivision(save);
                    const stageIdx = Math.min(
                      Math.max(0, save.currentStageIndex),
                      Math.max(0, save.tour.stages.length - 1)
                    );
                    const stage = save.tour.stages[stageIdx];
                    const isCompleted = save.phase === 'completed';
                    const isMidStage =
                      save.phase === 'mid-stage' && Boolean(save.midStageSnapshot);
                    const playerSnap =
                      save.midStageSnapshot?.riders.find(
                        (r) => r.id === (save.focusedRiderId || save.playerRiderId)
                      ) || save.midStageSnapshot?.riders[0];
                    const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
                    const stageTotalKm = stage?.route?.totalDistanceKm ?? 0;
                    const elapsed = save.midStageSnapshot?.elapsedSeconds ?? 0;

                    return (
                      <div
                        key={`tour-slot-${slotIdx}`}
                        data-testid={`saved-tour-slot-${slotIdx}`}
                        className={`p-3.5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[2px_2px_0px_#070B14] ${
                          isCompleted
                            ? 'bg-[#141C2B] border-[#384B6E]'
                            : division === 'womens'
                            ? 'bg-[#1A2036] border-[#00E5FF]/70'
                            : 'bg-[#1E2538] border-[#FFD700]/70'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-pixel text-[11px] flex items-center gap-1.5 flex-wrap">
                            <span className="text-white">SLOT {slotIdx + 1}</span>
                            <span className="text-slate-500">·</span>
                            <span
                              className={
                                division === 'womens' ? 'text-[#00E5FF]' : 'text-[#FFD700]'
                              }
                            >
                              {division === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"}
                            </span>
                            {isCompleted && (
                              <>
                                <span className="text-slate-500">·</span>
                                <span className="text-emerald-300">COMPLETED</span>
                              </>
                            )}
                          </div>

                          <div className="font-pixel text-sm text-white truncate">
                            {getTourBadgeEmoji(save.tour)} {save.tour.name}
                          </div>

                          {isCompleted ? (
                            <>
                              <div className="font-mono text-[13px] font-bold text-emerald-300 tabular-nums">
                                Finished all {save.tour.stages.length} stages
                                {save.teamSelection?.teamName
                                  ? ` · Team: ${save.teamSelection.teamName}`
                                  : ''}
                              </div>
                              <div className="font-mono text-xs text-slate-400">
                                Auto-reused first if all 3 save slots fill up
                              </div>
                            </>
                          ) : (
                            <>
                              {stage && (
                                <div className="font-mono text-[13px] font-bold text-[#00E5FF] tabular-nums">
                                  Stage {stage.stageNumber}/{save.tour.stages.length}: {stage.name}
                                </div>
                              )}
                              <div className="font-mono text-xs text-slate-300 tabular-nums">
                                {isMidStage
                                  ? `Saved mid-stage at ${kmDone} / ${stageTotalKm} km (${formatTourTime(elapsed)} elapsed)`
                                  : `Ready at Stage ${stage?.stageNumber ?? 1} start line · Overnight recovery applied`}
                                {save.teamSelection?.teamName
                                  ? ` · Team: ${save.teamSelection.teamName}`
                                  : ''}
                              </div>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid={`discard-tour-slot-btn-${slotIdx}`}
                            onClick={() => {
                              soundManager.playClick();
                              onDiscardStageRace(slotIdx);
                            }}
                            className="pixel-btn text-xs py-1.5 px-2.5 bg-[#E52521]/20 hover:bg-[#E52521]/40 text-red-300 border-[#E52521]/70 font-bold cursor-pointer whitespace-nowrap"
                          >
                            {isCompleted ? 'Clear Slot' : 'Discard'}
                          </button>
                          {!isCompleted && (
                            <button
                              type="button"
                              data-testid={`resume-tour-slot-btn-${slotIdx}`}
                              onClick={() => {
                                soundManager.playClick();
                                onResumeStageRace(slotIdx);
                              }}
                              className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-sm whitespace-nowrap"
                            >
                              ▶ RESUME TOUR
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Saved Single Races & Training Rides */}
                {savedSingleRides.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-wider border-b border-[#2C3B59] pb-1">
                      🚴 SAVED SINGLE RACES &amp; TRAINING RIDES ({savedSingleRides.length})
                    </div>

                    {savedSingleRides.map((ride) => {
                      const playerDef =
                        ride.lockedRoster.find((r) => r.isPlayer) || ride.lockedRoster[0];
                      const playerSnap =
                        ride.snapshot.riders.find((r) => r.id === playerDef?.id) ||
                        ride.snapshot.riders[0];
                      const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
                      const totalKm = ride.route.totalDistanceKm;
                      const isTraining = ride.kind === 'training-ride';

                      return (
                        <div
                          key={ride.id}
                          data-testid={`saved-single-ride-card-${ride.id}`}
                          className={`p-3.5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[2px_2px_0px_#070B14] ${
                            isTraining
                              ? 'bg-[#122233] border-[#00E5FF]/60'
                              : 'bg-[#121824] border-[#2C3B59]'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5 flex-wrap">
                              <span>
                                {ride.seasonSlotIndex !== undefined
                                  ? `🗓️ SEASON SLOT ${ride.seasonSlotIndex + 1} RACE`
                                  : isTraining
                                  ? '🤝 TRAINING RIDE'
                                  : '🚩 SINGLE RACE'}
                              </span>
                              <span>·</span>
                              <span>
                                {ride.division === 'womens' ? "WOMEN'S" : "MEN'S"} WORLDTOUR
                              </span>
                              {!isTraining && (
                                <>
                                  <span>·</span>
                                  <span className="uppercase text-[#FFD700]">
                                    {ride.makeup === 'world-championships'
                                      ? '🌈 WORLD CHAMPIONSHIPS'
                                      : ride.makeup === 'national-championships'
                                      ? '🥇 NATIONAL CHAMPIONSHIPS'
                                      : ride.makeup}
                                  </span>
                                </>
                              )}
                            </div>
                            <div className="font-pixel text-sm text-white truncate">
                              {ride.route.name}
                            </div>
                            <div className="font-mono text-[13px] font-bold text-slate-200">
                              {ride.playerName}
                              {ride.teamName ? ` (${ride.teamName})` : ''} · {ride.lockedRoster.length}{' '}
                              {ride.lockedRoster.length === 1 ? 'rider' : 'riders'}
                            </div>
                            <div className="font-mono text-xs text-slate-400 tabular-nums">
                              {kmDone} / {totalKm} km · {formatTourTime(ride.snapshot.elapsedSeconds)} elapsed
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                soundManager.playClick();
                                onDeleteSingleRide(ride.id);
                              }}
                              className="pixel-btn text-xs py-1.5 px-2.5 bg-[#E52521]/20 hover:bg-[#E52521]/40 text-red-300 border-[#E52521]/70 font-bold cursor-pointer whitespace-nowrap"
                            >
                              Discard
                            </button>
                            <button
                              type="button"
                              data-testid={`resume-single-ride-btn-${ride.id}`}
                              onClick={() => {
                                soundManager.playClick();
                                onResumeSingleRide(ride);
                              }}
                              className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-sm whitespace-nowrap"
                            >
                              ▶ RESUME RIDE
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Recoverable Unsaved FIT Activity Backup */}
                {hasFitBackup && recoverableFitRide && onDownloadRecoverableFit && (
                  <div
                    data-testid="fit-recovery-banner"
                    className="p-3 border-2 border-[#00E5FF]/70 bg-[#122233] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 font-mono text-sm"
                  >
                    <div className="min-w-0">
                      <span className="font-pixel text-[11px] text-[#00E5FF] mr-2">
                        💾 UNSAVED .FIT RIDE BACKUP
                      </span>
                      <span className="text-slate-200 text-[13px]">
                        <b className="text-white">{recoverableFitRide.routeName}</b> ·{' '}
                        {(recoverableFitRide.distanceMeters / 1000).toFixed(2)} km ·{' '}
                        {formatTourTime(recoverableFitRide.durationSeconds)} ({recoverableFitRide.sampleCount}s @ 1Hz)
                      </span>
                      {recoveredFilename && (
                        <div
                          data-testid="recovery-fit-confirmation"
                          className="text-emerald-300 font-bold text-xs truncate mt-0.5"
                        >
                          ✓ Saved {recoveredFilename}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid="recovery-download-fit-btn"
                        onClick={() => {
                          soundManager.playClick();
                          const name = onDownloadRecoverableFit();
                          if (name) setRecoveredFilename(name);
                        }}
                        className="pixel-btn text-xs py-1 px-2.5 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                      >
                        ⬇ DOWNLOAD .FIT
                      </button>
                      {onDismissRecoverableFit && (
                        <button
                          type="button"
                          data-testid="recovery-dismiss-fit-btn"
                          onClick={() => {
                            soundManager.playClick();
                            onDismissRecoverableFit();
                          }}
                          className="pixel-btn text-xs py-1 px-2 bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border-[#3A4D73] cursor-pointer whitespace-nowrap"
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Rolling 5 Most Recent FIT Backups Vault */}
            {intervalsStatus && onDownloadFitBackup && onUploadFitBackup && onConnectIntervals && onDeleteFitBackup && (
              <div data-testid="saved-rides-fit-backups" className="pt-2">
                <RecentFitBackupsList
                  backups={fitBackups}
                  intervalsStatus={intervalsStatus}
                  uploadingBackupId={uploadingBackupId}
                  onDownloadBackup={onDownloadFitBackup}
                  onUploadBackup={onUploadFitBackup}
                  onConnectIntervals={onConnectIntervals}
                  onDeleteBackup={onDeleteFitBackup}
                  stravaStatus={stravaStatus}
                  stravaError={stravaError}
                  uploadingStravaBackupId={uploadingStravaBackupId}
                  stravaUploadPhase={stravaUploadPhase}
                  onUploadBackupToStrava={onUploadFitBackupToStrava}
                  onConnectStrava={onConnectStrava}
                  compact
                />
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between pt-3 border-t-2 border-[#2C3B59] flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
            >
              ← BACK TO TITLE
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
