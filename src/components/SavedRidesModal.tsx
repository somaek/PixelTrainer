/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { StageRaceSaveData, TourDivision } from '../game/types.ts';
import { SavedSingleRideData } from '../game/savedEvents.ts';
import { formatTourTime } from '../game/stageRace.ts';
import { soundManager } from '../game/audio.ts';

interface SavedRidesModalProps {
  isOpen: boolean;
  savedTours: Record<TourDivision, StageRaceSaveData | null>;
  savedSingleRides: SavedSingleRideData[];
  onResumeStageRace: (division: TourDivision) => void;
  onDiscardStageRace: (division: TourDivision) => void;
  onResumeSingleRide: (ride: SavedSingleRideData) => void;
  onDeleteSingleRide: (rideId: string) => void;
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
}

export const SavedRidesModal: React.FC<SavedRidesModalProps> = ({
  isOpen,
  savedTours,
  savedSingleRides,
  onResumeStageRace,
  onDiscardStageRace,
  onResumeSingleRide,
  onDeleteSingleRide,
  recoverableFitRide,
  onDownloadRecoverableFit,
  onDismissRecoverableFit,
  onStartNewRide,
  onClose,
}) => {
  const [recoveredFilename, setRecoveredFilename] = React.useState<string | null>(null);

  if (!isOpen) return null;

  const activeTours: Array<{ division: TourDivision; save: StageRaceSaveData }> = [];
  (['mens', 'womens'] as TourDivision[]).forEach((div) => {
    const t = savedTours[div];
    if (t && t.phase !== 'completed') {
      activeTours.push({ division: div, save: t });
    }
  });

  const hasFitBackup = Boolean(
    recoverableFitRide && recoverableFitRide.sampleCount >= 2 && onDownloadRecoverableFit
  );
  const hasAnySavedEvents =
    activeTours.length > 0 || savedSingleRides.length > 0 || hasFitBackup;

  return (
    <div
      data-testid="saved-rides-modal"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="max-w-4xl w-full pixel-box p-5 sm:p-6 bg-[#fff8e7] relative z-10 shadow-2xl my-auto max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-amber-950/30 mb-4 flex-shrink-0">
          <div>
            <div className="font-pixel text-xs text-amber-800 uppercase tracking-widest">
              ★ CONTINUE SAVED RIDE ★
            </div>
            <h2 className="font-pixel text-[20px] sm:text-[22px] text-amber-950">
              SAVED EVENTS &amp; STAGE RACES
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="pixel-btn text-xs py-1.5 px-3 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold cursor-pointer whitespace-nowrap"
          >
            ← TITLE MENU
          </button>
        </div>

        {/* Scrollable Saved Events List */}
        <div className="flex-1 overflow-y-auto space-y-4 pr-1 mb-4">
          {!hasAnySavedEvents ? (
            <div className="pixel-box-sm p-8 bg-white border-2 border-amber-900/30 text-center space-y-3 font-mono">
              <div className="text-3xl">🚴</div>
              <div className="font-pixel text-sm text-amber-950">
                NO SAVED RIDES OR STAGE RACES YET
              </div>
              <p className="text-sm text-stone-600 max-w-md mx-auto">
                Start a Stage Race, Single Race, or Training Ride and use Pause → Save &amp; Exit to resume right from where you left off.
              </p>
              {onStartNewRide && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onStartNewRide();
                  }}
                  className="pixel-btn text-sm py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                >
                  🚩 START A NEW RIDE →
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Saved Stage Races */}
              {activeTours.length > 0 && (
                <div className="space-y-2">
                  <div className="font-pixel text-xs text-amber-900 uppercase tracking-wider border-b border-amber-900/20 pb-1">
                    🏆 SAVED STAGE RACES ({activeTours.length})
                  </div>

                  {activeTours.map(({ division, save }) => {
                    const stageIdx = Math.min(
                      Math.max(0, save.currentStageIndex),
                      Math.max(0, save.tour.stages.length - 1)
                    );
                    const stage = save.tour.stages[stageIdx];
                    const isMidStage =
                      save.phase === 'mid-stage' && Boolean(save.midStageSnapshot);
                    const playerSnap = save.midStageSnapshot?.riders.find(
                      (r) => r.id === (save.focusedRiderId || save.playerRiderId)
                    ) || save.midStageSnapshot?.riders[0];
                    const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
                    const stageTotalKm = stage?.route?.totalDistanceKm ?? 0;
                    const elapsed = save.midStageSnapshot?.elapsedSeconds ?? 0;

                    return (
                      <div
                        key={`tour-${division}`}
                        data-testid={`saved-tour-card-${division}`}
                        className={`pixel-box-sm p-3.5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          division === 'womens'
                            ? 'bg-gradient-to-r from-rose-100 via-amber-50 to-white border-rose-950'
                            : 'bg-gradient-to-r from-yellow-100 via-amber-50 to-white border-amber-950'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-pixel text-[11px] text-amber-900 flex items-center gap-1.5 flex-wrap">
                            <span>{division === 'womens' ? '🟣' : '🟡'}</span>
                            <span>
                              {division === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"} STAGE RACE
                            </span>
                          </div>
                          <div className="font-pixel text-sm text-stone-950 truncate">
                            {save.tour.name}
                          </div>
                          {stage && (
                            <div className="font-mono text-[13px] font-bold text-stone-800">
                              Stage {stage.stageNumber}/{save.tour.stages.length}: {stage.name}
                            </div>
                          )}
                          <div className="font-mono text-xs text-stone-600 tabular-nums">
                            {isMidStage
                              ? `Saved mid-stage at ${kmDone} / ${stageTotalKm} km (${formatTourTime(elapsed)} elapsed)`
                              : `Ready at Stage ${stage?.stageNumber ?? 1} start line · Overnight recovery applied`}
                            {save.teamSelection?.teamName
                              ? ` · Team: ${save.teamSelection.teamName}`
                              : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              onDiscardStageRace(division);
                            }}
                            className="pixel-btn text-xs py-1.5 px-2.5 bg-white hover:bg-red-100 text-red-800 border border-red-400 font-bold cursor-pointer whitespace-nowrap"
                          >
                            Discard
                          </button>
                          <button
                            type="button"
                            data-testid={`resume-tour-btn-${division}`}
                            onClick={() => {
                              soundManager.playClick();
                              onResumeStageRace(division);
                            }}
                            className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow-sm whitespace-nowrap"
                          >
                            ▶ RESUME TOUR
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Saved Single Races & Training Rides */}
              {savedSingleRides.length > 0 && (
                <div className="space-y-2">
                  <div className="font-pixel text-xs text-amber-900 uppercase tracking-wider border-b border-amber-900/20 pb-1">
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
                        className={`pixel-box-sm p-3.5 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isTraining
                            ? 'bg-gradient-to-r from-sky-100 via-emerald-50 to-white border-sky-950'
                            : 'bg-white border-amber-900'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-pixel text-[11px] text-amber-900 flex items-center gap-1.5 flex-wrap">
                            <span>{isTraining ? '🤝 TRAINING RIDE' : '🚩 SINGLE RACE'}</span>
                            <span>·</span>
                            <span>
                              {ride.division === 'womens' ? "WOMEN'S" : "MEN'S"} WORLDTOUR
                            </span>
                            {!isTraining && (
                              <>
                                <span>·</span>
                                <span className="uppercase">{ride.makeup}</span>
                              </>
                            )}
                          </div>
                          <div className="font-pixel text-sm text-stone-950 truncate">
                            {ride.route.name}
                          </div>
                          <div className="font-mono text-[13px] font-bold text-stone-800">
                            {ride.playerName}
                            {ride.teamName ? ` (${ride.teamName})` : ''} · {ride.lockedRoster.length}{' '}
                            {ride.lockedRoster.length === 1 ? 'rider' : 'riders'}
                          </div>
                          <div className="font-mono text-xs text-stone-600 tabular-nums">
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
                            className="pixel-btn text-xs py-1.5 px-2.5 bg-white hover:bg-red-100 text-red-800 border border-red-400 font-bold cursor-pointer whitespace-nowrap"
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
                            className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow-sm whitespace-nowrap"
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
                  className="pixel-box-sm p-3 border-2 border-sky-900 bg-sky-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 font-mono text-sm"
                >
                  <div className="min-w-0">
                    <span className="font-pixel text-[11px] text-sky-950 mr-2">
                      💾 UNSAVED .FIT RIDE BACKUP
                    </span>
                    <span className="text-stone-800 text-[13px]">
                      <b>{recoverableFitRide.routeName}</b> ·{' '}
                      {(recoverableFitRide.distanceMeters / 1000).toFixed(2)} km ·{' '}
                      {formatTourTime(recoverableFitRide.durationSeconds)} ({recoverableFitRide.sampleCount}s @ 1Hz)
                    </span>
                    {recoveredFilename && (
                      <div
                        data-testid="recovery-fit-confirmation"
                        className="text-emerald-800 font-bold text-xs truncate mt-0.5"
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
                      className="pixel-btn text-xs py-1 px-2.5 bg-sky-700 hover:bg-sky-600 text-white font-bold cursor-pointer whitespace-nowrap"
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
                        className="pixel-btn text-xs py-1 px-2 bg-white hover:bg-stone-200 text-stone-700 border border-stone-400 cursor-pointer whitespace-nowrap"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between pt-3 border-t-2 border-amber-950/30 flex-shrink-0">
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="pixel-btn text-sm py-2 px-4 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold cursor-pointer whitespace-nowrap"
          >
            ← BACK TO TITLE
          </button>
        </div>
      </div>
    </div>
  );
};
