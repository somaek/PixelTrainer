/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef } from 'react';
import { Binoculars, Check, X } from 'lucide-react';
import type {
  DivisionTeamDirectoryEntry,
  TeamRosterRow,
} from '../career/careerTeamAnalytics.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { SeasonRiderStanding, TourDivision } from '../game/types.ts';
import { soundManager } from '../game/audio.ts';
import { CareerTeamBreakdown } from './CareerTeamBreakdown.tsx';

export interface CareerTeamScoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  teamName: string;
  onSelectTeam: (teamName: string) => void;
  directory: ReadonlyArray<DivisionTeamDirectoryEntry>;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  tourDiv: TourDivision;
  seasonYear: number;
  playerRiderId?: string;
  playerComparisonRow?: TeamRosterRow | null;
  comparisonSubjectLabel?: string;
  regenIds?: ReadonlySet<string>;
  riderStandings?: ReadonlyArray<SeasonRiderStanding>;
  scoutingTagLabel?: string;
  scoutingContextLine?: string;
  switcherOptionLabel?: (entry: DivisionTeamDirectoryEntry) => string;
  primaryActionLabel?: string;
  primaryActionDisabled?: boolean;
  onPrimaryAction?: () => void;
}

export const CareerTeamScoutModal: React.FC<CareerTeamScoutModalProps> = ({
  isOpen,
  onClose,
  title = 'TEAM SCOUTING',
  subtitle,
  teamName,
  onSelectTeam,
  directory,
  liveRoster,
  tourDiv,
  seasonYear,
  playerRiderId = '',
  playerComparisonRow,
  comparisonSubjectLabel = 'You',
  regenIds,
  riderStandings = [],
  scoutingTagLabel = 'Scouting Squad',
  scoutingContextLine,
  switcherOptionLabel,
  primaryActionLabel,
  primaryActionDisabled = false,
  onPrimaryAction,
}) => {
  const isInspectorOpenRef = useRef(false);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (scrollPaneRef.current) {
      scrollPaneRef.current.scrollTop = 0;
    }
  }, [isOpen, teamName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isInspectorOpenRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        soundManager.playClick();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const headerActionNode =
    primaryActionLabel && onPrimaryAction ? (
      <button
        type="button"
        data-testid="team-scout-primary-action-btn"
        disabled={primaryActionDisabled}
        onClick={() => {
          soundManager.playClick();
          onPrimaryAction();
        }}
        className={`px-3 py-1.5 border-2 font-outfit text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
          primaryActionDisabled
            ? 'bg-[#1A2234] border-[#2C3B59] text-slate-500 cursor-not-allowed'
            : 'bg-[#FFD700] hover:bg-[#ffe13d] border-[#FFF3A0] text-[#121824] cursor-pointer'
        }`}
      >
        <Check className="w-3.5 h-3.5 shrink-0" />
        <span>{primaryActionLabel}</span>
      </button>
    ) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="career-team-scout-modal-title"
      data-testid="career-team-scout-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          soundManager.playClick();
          onClose();
        }
      }}
      className="fixed inset-0 z-[70] bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-5"
    >
      <div
        className="w-full max-w-5xl h-[90vh] max-h-[860px] bg-[#121824] border-3 border-[#00E5FF]/85 shadow-[6px_6px_0px_#070B14] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="racing-stripe-bar shrink-0" />

        {/* Header */}
        <div className="px-4 sm:px-5 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Binoculars className="w-4 h-4 text-[#00E5FF] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2
                id="career-team-scout-modal-title"
                className="font-pixel text-xs sm:text-sm text-[#FFD700] truncate"
              >
                {title}
              </h2>
              {subtitle && (
                <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
                  {subtitle}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            data-testid="career-team-scout-close-btn"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FFD700] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>

        {/* Scrollable Breakdown Body */}
        <div
          ref={scrollPaneRef}
          className="flex-1 min-h-0 overflow-y-auto cp-scrollbar p-4 sm:p-5"
        >
          <CareerTeamBreakdown
            teamName={teamName}
            onSelectTeam={onSelectTeam}
            directory={directory}
            liveRoster={liveRoster}
            tourDiv={tourDiv}
            seasonYear={seasonYear}
            playerRiderId={playerRiderId}
            playerComparisonRow={playerComparisonRow}
            comparisonSubjectLabel={comparisonSubjectLabel}
            regenIds={regenIds}
            riderStandings={riderStandings}
            isOwnTeam={false}
            scoutingTagLabel={scoutingTagLabel}
            scoutingContextLine={scoutingContextLine}
            switcherOptionLabel={switcherOptionLabel}
            headerAction={headerActionNode}
            onInspectorOpenChange={(open) => {
              isInspectorOpenRef.current = open;
            }}
          />
        </div>

        <div className="racing-stripe-bar shrink-0" />
      </div>
    </div>
  );
};
