/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Award, CheckCircle2, Shield, Sparkles, Trophy } from 'lucide-react';
import type { DsGrade, StatKey } from '../career/careerProgression.ts';
import type { PacelineGoalId } from '../career/trainingDisciplineTracker.ts';

export interface CareerTrainingDebriefData {
  sessionLabel: string;
  inZoneRatio: number;
  activeMinutes: number;
  completedGoals: PacelineGoalId[];
  targetStat: StatKey;
  specificXp: number;
  specificXpBreakdown?: Partial<Record<StatKey, number>>;
  flexXp: number;
  totalXp: number;
  completionBonusXp?: number;
  completedPrescribedWorkout?: boolean;
  focusBonusXp?: number;
  focusStat?: StatKey | null;
  focusSpilledToFlex?: boolean;
  fatigueDelta: number;
  dsTrustDelta: number;
  reconBuffEarned: boolean;
}

export interface CareerRaceDebriefData {
  eventName: string;
  dsGrade: DsGrade;
  compliancePct: number;
  dsTrustDelta: number;
  reputationDelta: number;
  targetStat: StatKey;
  specificXp: number;
  flexXp: number;
  totalXp: number;
  focusBonusXp?: number;
  focusStat?: StatKey | null;
  focusSpilledToFlex?: boolean;
  debriefNotes: string[];
  newJerseyEarned?: 'national' | 'world' | null;
  offSeasonReady?: boolean;
  isStageRace?: boolean;
  stageNumber?: number;
  totalStages?: number;
  overnightFatigueRecovery?: number;
  isRestDay?: boolean;
  overnightGlycogenPct?: number;
  finalGcRank?: number;
  finalClassificationSummary?: string;
}

interface CareerDebriefCardProps {
  training?: CareerTrainingDebriefData | null;
  race?: CareerRaceDebriefData | null;
  onReturnToCareerHub?: () => void;
}

const STAT_LABELS: Record<StatKey, string> = {
  criticalPower: 'CP',
  wPrimeJoules: "W'",
  maxSprintPower: 'Sprint',
  personalCda: 'CdA',
  weightKg: 'Weight',
};

const GRADE_STYLES: Record<DsGrade, string> = {
  S: 'bg-[#FFD700] text-[#121824] border-[#FFF3A0]',
  A: 'bg-emerald-400 text-[#121824] border-emerald-200',
  B: 'bg-[#00E5FF] text-[#121824] border-cyan-200',
  C: 'bg-amber-400 text-[#121824] border-amber-200',
  D: 'bg-red-500 text-white border-red-300',
};

export const CareerDebriefCard: React.FC<CareerDebriefCardProps> = ({
  training,
  race,
  onReturnToCareerHub,
}) => {
  if (!training && !race) return null;

  return (
    <div
      data-testid="career-debrief-card"
      className="bg-[#1A2234] border-2 border-[#FFD700] p-3 mb-3 font-mono text-left shadow-[3px_3px_0px_#070B14]"
    >
      {training && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="font-pixel text-[10px] text-[#00E5FF] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              CAREER TRAINING DEBRIEF · {training.sessionLabel}
            </div>
            <span className="text-xs font-bold text-[#FFD700] tabular-nums">
              +{training.totalXp} XP
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="bg-[#121824] border border-[#2C3B59] p-1.5">
              <div className="text-[10px] text-slate-400">IN-ZONE</div>
              <div className="font-bold text-white tabular-nums">
                {Math.round(training.inZoneRatio * 100)}%
              </div>
            </div>
            <div className="bg-[#121824] border border-[#2C3B59] p-1.5">
              {training.specificXpBreakdown && Object.keys(training.specificXpBreakdown).length > 1 ? (
                <>
                  <div className="text-[10px] text-slate-400">SPLIT / +{training.flexXp} FLEX</div>
                  <div className="font-bold text-[#00E5FF] text-[10px] leading-tight tabular-nums">
                    {(Object.entries(training.specificXpBreakdown) as Array<[StatKey, number]>)
                      .filter(([, xp]) => xp > 0)
                      .map(([stat, xp]) => `+${xp} ${STAT_LABELS[stat]}`)
                      .join(' · ')}
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[10px] text-slate-400">{STAT_LABELS[training.targetStat]} / FLEX</div>
                  <div className="font-bold text-[#00E5FF] tabular-nums">
                    +{training.specificXp} / +{training.flexXp}
                  </div>
                </>
              )}
            </div>
            <div className="bg-[#121824] border border-[#2C3B59] p-1.5">
              <div className="text-[10px] text-slate-400">FATIGUE</div>
              <div
                className={`font-bold tabular-nums ${
                  training.fatigueDelta < 0 ? 'text-emerald-300' : training.fatigueDelta > 0 ? 'text-amber-300' : 'text-slate-200'
                }`}
              >
                {training.fatigueDelta > 0 ? `+${training.fatigueDelta}` : training.fatigueDelta}
              </div>
            </div>
            <div className="bg-[#121824] border border-[#2C3B59] p-1.5">
              <div className="text-[10px] text-slate-400">DS TRUST</div>
              <div className="font-bold text-[#FFD700] tabular-nums">
                {training.dsTrustDelta >= 0 ? `+${training.dsTrustDelta}` : training.dsTrustDelta}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {training.completedPrescribedWorkout && (
              <span
                data-testid="career-debrief-completed-badge"
                className="px-2 py-0.5 bg-emerald-500/20 border border-emerald-400 text-emerald-200 font-bold flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" /> Workout Completed (+12% XP)
              </span>
            )}
            {(training.focusBonusXp ?? 0) > 0 && training.focusStat && (
              <span
                data-testid="career-debrief-focus-badge"
                className={`px-2 py-0.5 border font-bold flex items-center gap-1 ${
                  training.focusSpilledToFlex
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-[#FFD700]/20 border-[#FFD700] text-[#FFD700]'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                Focus Synergy: +{training.focusBonusXp} XP →{' '}
                {training.focusSpilledToFlex
                  ? 'Flex XP (Focus Maxed)'
                  : STAT_LABELS[training.focusStat]}
                {!training.focusSpilledToFlex &&
                  training.focusStat === training.targetStat &&
                  ' · Synergy Match!'}
              </span>
            )}
            {training.specificXpBreakdown &&
              Object.values(training.specificXpBreakdown).filter((v) => (v ?? 0) > 0).length > 1 && (
                <span className="px-2 py-0.5 bg-[#00E5FF]/15 border border-[#00E5FF]/60 text-[#00E5FF] font-bold">
                  Specific XP:{' '}
                  {(Object.entries(training.specificXpBreakdown) as Array<[StatKey, number]>)
                    .filter(([, xp]) => xp > 0)
                    .map(([stat, xp]) => `+${xp} ${STAT_LABELS[stat]}`)
                    .join(' · ')}
                </span>
              )}
            {training.completedGoals.map((g) => (
              <span
                key={g}
                className="px-1.5 py-0.5 bg-emerald-500/20 border border-emerald-400/70 text-emerald-200 flex items-center gap-1 font-bold"
              >
                <CheckCircle2 className="w-3 h-3" /> {g.replace(/_/g, ' ')}
              </span>
            ))}
            {training.reconBuffEarned && (
              <span className="px-2 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700] font-bold flex items-center gap-1">
                <Award className="w-3 h-3" /> RECON BUFF EARNED (-0.002 m² CdA next race)
              </span>
            )}
          </div>
        </div>
      )}

      {race && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-9 h-9 border-2 flex items-center justify-center font-pixel text-base font-bold shrink-0 ${GRADE_STYLES[race.dsGrade]}`}
              >
                {race.dsGrade}
              </span>
              <div className="min-w-0">
                <div className="font-pixel text-[10px] text-[#FFD700] flex items-center gap-1 truncate">
                  <Shield className="w-3.5 h-3.5 shrink-0" />
                  DS EXECUTION DEBRIEF
                </div>
                <div className="text-xs text-slate-300 truncate">{race.eventName}</div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-sm font-bold text-[#FFD700] tabular-nums">
                +{race.totalXp} XP
              </div>
              <div className="text-[10px] text-[#00E5FF] tabular-nums">
                +{race.specificXp} {STAT_LABELS[race.targetStat]} · +{race.flexXp} Flex
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            <span className="px-2 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-200 tabular-nums">
              Compliance: <b>{race.compliancePct}%</b>
            </span>
            <span
              className={`px-2 py-0.5 bg-[#121824] border border-[#2C3B59] font-bold tabular-nums ${
                race.dsTrustDelta >= 0 ? 'text-emerald-300' : 'text-red-300'
              }`}
            >
              DS Trust: {race.dsTrustDelta >= 0 ? `+${race.dsTrustDelta}` : race.dsTrustDelta}
            </span>
            <span className="px-2 py-0.5 bg-[#121824] border border-[#2C3B59] text-[#00E5FF] font-bold tabular-nums">
              Reputation: {race.reputationDelta >= 0 ? `+${race.reputationDelta}` : race.reputationDelta}
            </span>
            {(race.focusBonusXp ?? 0) > 0 && race.focusStat && (
              <span
                data-testid="career-race-debrief-focus-badge"
                className={`px-2 py-0.5 border font-bold text-[11px] flex items-center gap-1 ${
                  race.focusSpilledToFlex
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-[#FFD700]/20 border-[#FFD700] text-[#FFD700]'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                Focus Synergy: +{race.focusBonusXp} XP →{' '}
                {race.focusSpilledToFlex
                  ? 'Flex XP (Focus Maxed)'
                  : STAT_LABELS[race.focusStat]}
                {!race.focusSpilledToFlex &&
                  race.focusStat === race.targetStat &&
                  ' · Synergy Match!'}
              </span>
            )}
          </div>

          {race.isStageRace && !race.finalClassificationSummary && race.overnightGlycogenPct !== undefined && (
            race.isRestDay ? (
              <div
                data-testid="career-debrief-rest-day"
                className="px-2.5 py-1.5 bg-emerald-500/20 border-2 border-emerald-400 text-emerald-200 text-xs font-bold flex items-center gap-1.5"
              >
                <Award className="w-4 h-4 shrink-0 text-[#FFD700]" />
                REST DAY AFTER STAGE {race.stageNumber ?? 5}: {race.overnightFatigueRecovery ?? -15} FATIGUE · 100% GLYCOGEN RESET
              </div>
            ) : (
              <div
                data-testid="career-debrief-overnight"
                className="px-2.5 py-1 bg-[#121824] border border-[#00E5FF]/50 text-[#00E5FF] text-[11px] font-bold flex flex-wrap items-center justify-between gap-2 tabular-nums"
              >
                <span>OVERNIGHT RECOVERY: {race.overnightFatigueRecovery ?? -5} FATIGUE</span>
                <span className={race.overnightGlycogenPct < 100 ? 'text-amber-300' : 'text-emerald-300'}>
                  NEXT STAGE GLYCOGEN: {Math.round(race.overnightGlycogenPct)}%
                </span>
              </div>
            )
          )}

          {race.finalClassificationSummary && (
            <div
              data-testid="career-debrief-tour-finale"
              className="px-2.5 py-1.5 bg-[#FFD700]/20 border-2 border-[#FFD700] text-[#FFD700] text-xs font-bold flex items-center gap-1.5"
            >
              <Trophy className="w-4 h-4 shrink-0" />
              <span>TOUR FINALE: {race.finalClassificationSummary}</span>
            </div>
          )}

          {race.newJerseyEarned && (
            <div className="px-2.5 py-1.5 bg-[#FFD700]/20 border-2 border-[#FFD700] text-[#FFD700] text-xs font-bold flex items-center gap-1.5">
              <Trophy className="w-4 h-4 shrink-0" />
              {race.newJerseyEarned === 'world'
                ? 'RAINBOW JERSEY EARNED! You are World Champion!'
                : 'NATIONAL CHAMPION JERSEY EARNED!'}
            </div>
          )}

          {race.debriefNotes.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-slate-200 list-disc list-inside">
              {race.debriefNotes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          )}

          {race.offSeasonReady && (
            <div className="px-2.5 py-1 bg-[#00E5FF]/15 border border-[#00E5FF] text-[#00E5FF] text-[11px] font-bold">
              Season complete! Return to Career Hub to review your Off-Season Contract Offers.
            </div>
          )}
        </div>
      )}

      {onReturnToCareerHub && (
        <button
          type="button"
          data-testid="career-debrief-return-hub-btn"
          onClick={onReturnToCareerHub}
          className="mt-2.5 w-full py-2 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-pixel text-[11px] font-bold border-2 border-[#FFF3A0] cursor-pointer"
        >
          RETURN TO CAREER HUB →
        </button>
      )}
    </div>
  );
};
