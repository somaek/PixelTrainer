/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  StageRaceSaveData,
  StageRaceSaveSlots,
  StageRaceSlotIndex,
} from '../game/types.ts';
import { formatTourTime, inferTourDivision } from '../game/stageRace.ts';
import { getTourBadgeEmoji } from '../game/tourBadges.ts';
import { soundManager } from '../game/audio.ts';
import { getUciCategoryMeta, resolveUciRaceCategory } from '../game/uciCategories.ts';

interface StageRaceSlotPickerModalProps {
  isOpen: boolean;
  mode: 'new-tour' | 'save-exit';
  incomingSave: StageRaceSaveData | null;
  slots: StageRaceSaveSlots;
  onConfirmReplace: (slotIndex: StageRaceSlotIndex) => void;
  onCancel: () => void;
}

function formatSavedDate(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return 'Saved recently';
  try {
    return new Date(timestamp).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return 'Saved recently';
  }
}

export const StageRaceSlotPickerModal: React.FC<StageRaceSlotPickerModalProps> = ({
  isOpen,
  mode,
  incomingSave,
  slots,
  onConfirmReplace,
  onCancel,
}) => {
  const [selectedSlot, setSelectedSlot] = React.useState<StageRaceSlotIndex>(0);

  React.useEffect(() => {
    if (!isOpen) return;
    // Default selection to the oldest saved slot so the user's most recent campaign is safer by default
    let oldestIdx: StageRaceSlotIndex = 0;
    let oldestTs = Infinity;
    for (let i = 0; i < 3; i++) {
      const entry = slots[i];
      if (!entry) {
        oldestIdx = i as StageRaceSlotIndex;
        break;
      }
      const ts = entry.updatedAt || 0;
      if (ts < oldestTs) {
        oldestTs = ts;
        oldestIdx = i as StageRaceSlotIndex;
      }
    }
    setSelectedSlot(oldestIdx);
  }, [isOpen, slots]);

  if (!isOpen || !incomingSave) return null;

  const incomingDivision = inferTourDivision(incomingSave);
  const incomingLabel =
    incomingDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour";

  return (
    <div
      data-testid="stage-race-slot-picker-modal"
      className="fixed inset-0 z-[60] bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="max-w-2xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[90vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-5 sm:p-6 flex flex-col flex-1 min-h-0">
          {/* Header */}
          <div className="pb-3 border-b-2 border-[#2C3B59] mb-4 flex-shrink-0">
            <div className="font-pixel text-xs text-[#FB7185] uppercase tracking-widest">
              ★ ALL 3 STAGE RACE SLOTS FULL ★
            </div>
            <h2 className="font-pixel text-[18px] sm:text-[21px] text-[#FFD700] mt-0.5">
              SELECT A SLOT TO REPLACE
            </h2>
            <p className="font-mono text-xs sm:text-[13px] text-slate-300 mt-1.5 leading-relaxed">
              {mode === 'save-exit' ? (
                <>
                  Choose which saved stage race slot to overwrite with{' '}
                  <span className="text-white font-bold">
                    {getTourBadgeEmoji(incomingSave.tour)} {incomingSave.tour.name}
                  </span>{' '}
                  ({incomingLabel}).
                </>
              ) : (
                <>
                  All 3 stage race slots currently hold active tours. Choose which slot{' '}
                  <span className="text-white font-bold">
                    {getTourBadgeEmoji(incomingSave.tour)} {incomingSave.tour.name}
                  </span>{' '}
                  ({incomingLabel}) should replace when Stage 1 begins.
                </>
              )}
            </p>
          </div>

          {/* 3 Slot Selection List */}
          <div
            role="radiogroup"
            aria-label="Stage race save slots"
            className="flex-1 overflow-y-auto space-y-2.5 pr-1 mb-5"
          >
            {([0, 1, 2] as StageRaceSlotIndex[]).map((slotIdx) => {
              const save = slots[slotIdx];
              const isSelected = selectedSlot === slotIdx;

              if (!save) {
                return (
                  <button
                    key={slotIdx}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    data-testid={`replace-slot-option-${slotIdx}`}
                    onClick={() => {
                      soundManager.playClick();
                      setSelectedSlot(slotIdx);
                    }}
                    className={`w-full text-left p-3.5 border-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#1D2840] border-[#FFD700] shadow-[0_0_0_1px_#FFD700]'
                        : 'bg-[#121824] border-[#2C3B59] hover:border-[#49618C]'
                    }`}
                  >
                    <div className="font-pixel text-xs text-[#FFD700]">
                      SLOT {slotIdx + 1} · EMPTY
                    </div>
                    <div className="font-mono text-xs text-slate-400 mt-0.5">
                      No saved stage race in this slot.
                    </div>
                  </button>
                );
              }

              const division = inferTourDivision(save);
              const stageIdx = Math.min(
                Math.max(0, save.currentStageIndex),
                Math.max(0, save.tour.stages.length - 1)
              );
              const stage = save.tour.stages[stageIdx];
              const isMidStage =
                save.phase === 'mid-stage' && Boolean(save.midStageSnapshot);
              const isCompleted = save.phase === 'completed';
              const playerSnap =
                save.midStageSnapshot?.riders.find(
                  (r) => r.id === (save.focusedRiderId || save.playerRiderId)
                ) || save.midStageSnapshot?.riders[0];
              const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
              const stageTotalKm = stage?.route?.totalDistanceKm ?? 0;
              const elapsed = save.midStageSnapshot?.elapsedSeconds ?? 0;

              return (
                <button
                  key={slotIdx}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  data-testid={`replace-slot-option-${slotIdx}`}
                  onClick={() => {
                    soundManager.playClick();
                    setSelectedSlot(slotIdx);
                  }}
                  className={`w-full text-left p-3.5 border-2 transition-colors cursor-pointer shadow-[2px_2px_0px_#070B14] ${
                    isSelected
                      ? 'bg-[#252A3F] border-[#FFD700] shadow-[0_0_0_1px_#FFD700]'
                      : 'bg-[#141B2B] border-[#2C3B59] hover:border-[#49618C]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-pixel text-[11px] flex items-center gap-1.5 flex-wrap">
                        <span className={isSelected ? 'text-[#FFD700]' : 'text-slate-200'}>
                          {isSelected ? '▶ ' : ''}SLOT {slotIdx + 1}
                        </span>
                        <span className="text-slate-500">·</span>
                        <span
                          className={
                            division === 'womens' ? 'text-[#00E5FF]' : 'text-[#FFD700]'
                          }
                        >
                          {division === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"}
                        </span>
                        <span className="text-slate-500">·</span>
                        <span
                          className={
                            isCompleted
                              ? 'text-emerald-300'
                              : isMidStage
                              ? 'text-[#FB7185]'
                              : 'text-slate-300'
                          }
                        >
                          {isCompleted
                            ? 'COMPLETED'
                            : isMidStage
                            ? 'MID-STAGE'
                            : 'BETWEEN STAGES'}
                        </span>
                      </div>

                      <div className="font-pixel text-sm text-white truncate pt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span className="truncate">{getTourBadgeEmoji(save.tour)} {save.tour.name}</span>
                        {(() => {
                          const uciMeta = getUciCategoryMeta(
                            resolveUciRaceCategory({
                              uciCategory: save.tour.uciCategory,
                              id: save.tour.id,
                              name: save.tour.name,
                              stageCount: save.tour.stages.length,
                            }),
                            { isStageRace: true, division }
                          );
                          return (
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 border shrink-0 whitespace-nowrap ${uciMeta.badgeClass}`}
                            >
                              {uciMeta.uciCode}
                            </span>
                          );
                        })()}
                      </div>

                      {!isCompleted && stage ? (
                        <div className="font-mono text-[13px] font-bold text-[#00E5FF] tabular-nums">
                          Stage {stage.stageNumber}/{save.tour.stages.length}: {stage.name}
                        </div>
                      ) : (
                        <div className="font-mono text-[13px] font-bold text-emerald-300 tabular-nums">
                          Finished all {save.tour.stages.length} stages
                        </div>
                      )}

                      <div className="font-mono text-xs text-slate-300 tabular-nums">
                        {isCompleted
                          ? `Completed campaign`
                          : isMidStage
                          ? `${kmDone} / ${stageTotalKm} km (${formatTourTime(elapsed)} elapsed)`
                          : `Ready at Stage ${stage?.stageNumber ?? 1} start line`}
                        {save.teamSelection?.teamName
                          ? ` · ${save.teamSelection.teamName}`
                          : ''}
                        {` · ${formatSavedDate(save.updatedAt)}`}
                      </div>
                    </div>

                    <div
                      className={`shrink-0 font-pixel text-[10px] uppercase tracking-wider pt-0.5 whitespace-nowrap ${
                        isSelected ? 'text-[#FFD700]' : 'text-slate-400'
                      }`}
                    >
                      {isSelected ? 'WILL REPLACE' : 'SELECT'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t-2 border-[#2C3B59] flex-shrink-0">
            <button
              type="button"
              data-testid="cancel-replace-slot-btn"
              onClick={() => {
                soundManager.playClick();
                onCancel();
              }}
              className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
            >
              CANCEL
            </button>
            <button
              type="button"
              data-testid="confirm-replace-slot-btn"
              onClick={() => {
                soundManager.playClick();
                onConfirmReplace(selectedSlot);
              }}
              className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-sm whitespace-nowrap"
            >
              {mode === 'save-exit'
                ? `REPLACE SLOT ${selectedSlot + 1} & SAVE`
                : `REPLACE SLOT ${selectedSlot + 1} & CONTINUE`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
