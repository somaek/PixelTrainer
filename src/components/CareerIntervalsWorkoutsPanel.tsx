/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  FolderOpen,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import type { TrainingSessionType } from '../career/careerProgression.ts';
import {
  parseIntervalsWorkoutDoc,
  parseLocalWorkoutFile,
  type ParsedStructuredWorkout,
  type ParsedWorkoutStep,
} from '../career/intervalsWorkoutParser.ts';
import {
  fetchIntervalsCalendarWorkouts,
  fetchIntervalsLibraryWorkoutById,
  fetchIntervalsLibraryWorkouts,
  type IntervalsCalendarWorkoutEvent,
  type IntervalsLibraryFolder,
  type IntervalsLibraryWorkoutItem,
  type IntervalsStatus,
} from '../game/intervalsClient.ts';
import type { CourseRoute } from '../game/types.ts';
import { soundManager } from '../game/audio.ts';

interface CareerIntervalsWorkoutsPanelProps {
  intervalsStatus?: IntervalsStatus;
  onConnectIntervals?: () => Promise<boolean>;
  referenceCpWatts: number;
  nextEventName: string;
  nextEventReconRoute?: CourseRoute;
  squadLeaderName: string;
  disabled: boolean;
  standalone?: boolean;
  onLaunchStructuredWorkout: (params: {
    workout: ParsedStructuredWorkout;
    rideAsRecon: boolean;
    rodeWithTeamLeader: boolean;
  }) => void;
}

type SyncSubTab = 'calendar' | 'library';

const CAREER_TAG_META: Record<
  TrainingSessionType,
  { label: string; badgeCls: string; fatigueLabel: string; fatigueCls: string }
> = {
  z2_group: {
    label: 'Z2 Recovery',
    badgeCls: 'bg-emerald-500/20 border-emerald-400/70 text-emerald-200',
    fatigueLabel: 'Recovery',
    fatigueCls: 'text-emerald-300',
  },
  recon: {
    label: 'Recon',
    badgeCls: 'bg-[#FFD700]/20 border-[#FFD700] text-[#FFD700]',
    fatigueLabel: 'Light',
    fatigueCls: 'text-emerald-300',
  },
  chaingang: {
    label: 'Chaingang',
    badgeCls: 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF]',
    fatigueLabel: 'Load',
    fatigueCls: 'text-amber-300',
  },
  intervals_threshold: {
    label: 'Threshold',
    badgeCls: 'bg-amber-500/20 border-amber-400/70 text-amber-200',
    fatigueLabel: 'Load',
    fatigueCls: 'text-amber-300',
  },
  intervals_vo2: {
    label: 'VO2',
    badgeCls: 'bg-orange-500/20 border-orange-400/70 text-orange-200',
    fatigueLabel: 'Heavy Load',
    fatigueCls: 'text-orange-300',
  },
  intervals_sprint: {
    label: 'Sprint',
    badgeCls: 'bg-rose-500/20 border-rose-400/70 text-rose-200',
    fatigueLabel: 'Neuromuscular Load',
    fatigueCls: 'text-rose-300',
  },
  team_shootout: {
    label: 'Shootout',
    badgeCls: 'bg-rose-500/20 border-rose-400/70 text-rose-200',
    fatigueLabel: 'Zero Fatigue',
    fatigueCls: 'text-emerald-300',
  },
};

function getZoneColor(pctCp: number): string {
  if (pctCp <= 0.56) return '#64748b'; // Z1
  if (pctCp <= 0.76) return '#34d399'; // Z2
  if (pctCp <= 0.90) return '#38bdf8'; // Z3
  if (pctCp <= 1.05) return '#facc15'; // Z4
  if (pctCp <= 1.20) return '#fb923c'; // Z5
  return '#fb7185'; // Z6/Z7
}

function formatDurationMinutes(sec: number): string {
  const mins = Math.max(1, Math.round(sec / 60));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatScheduledDate(raw?: string): string {
  if (!raw) return '';
  return raw.slice(0, 10);
}

const MiniWorkoutProfile: React.FC<{ steps: ParsedWorkoutStep[]; totalDurationSec: number }> = ({
  steps,
  totalDurationSec,
}) => {
  if (steps.length === 0 || totalDurationSec <= 0) {
    return (
      <div className="h-9 bg-[#0F1521] border border-[#2C3B59] flex items-center justify-center text-[9px] text-slate-500">
        No power steps preview
      </div>
    );
  }
  const maxPct = Math.max(1.15, ...steps.map((s) => Math.max(s.startPctCp, s.endPctCp)));
  const viewW = 200;
  const viewH = 36;

  return (
    <svg
      viewBox={`0 0 ${viewW} ${viewH}`}
      className="w-full h-9 bg-[#0F1521] border border-[#2C3B59] block"
      preserveAspectRatio="none"
    >
      {steps.map((step) => {
        const x1 = (step.startSec / totalDurationSec) * viewW;
        const x2 = Math.max(x1 + 0.8, (step.endSec / totalDurationSec) * viewW);
        const h1 = Math.max(2, (step.startPctCp / maxPct) * (viewH - 3));
        const h2 = Math.max(2, (step.endPctCp / maxPct) * (viewH - 3));
        const y1 = viewH - h1;
        const y2 = viewH - h2;
        const avgPct = (step.startPctCp + step.endPctCp) / 2;
        const color = getZoneColor(avgPct);
        const points = `${x1},${viewH} ${x1},${y1} ${x2},${y2} ${x2},${viewH}`;
        return <polygon key={step.id} points={points} fill={color} fillOpacity={0.9} />;
      })}
    </svg>
  );
};

export const CareerIntervalsWorkoutsPanel: React.FC<CareerIntervalsWorkoutsPanelProps> = ({
  intervalsStatus,
  onConnectIntervals,
  referenceCpWatts,
  nextEventName,
  nextEventReconRoute,
  squadLeaderName,
  disabled,
  standalone = false,
  onLaunchStructuredWorkout,
}) => {
  const [subTab, setSubTab] = useState<SyncSubTab>('calendar');
  const [loading, setLoading] = useState(false);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<IntervalsCalendarWorkoutEvent[]>([]);
  const [libraryFolders, setLibraryFolders] = useState<IntervalsLibraryFolder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [importedWorkout, setImportedWorkout] = useState<ParsedStructuredWorkout | null>(null);
  const [rideAsRecon, setRideAsRecon] = useState<boolean>(Boolean(nextEventReconRoute));
  const [rideWithLeader, setRideWithLeader] = useState<boolean>(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevReconRouteIdRef = useRef<string | undefined>(nextEventReconRoute?.id);

  useEffect(() => {
    const nextId = nextEventReconRoute?.id;
    if (nextId !== prevReconRouteIdRef.current) {
      prevReconRouteIdRef.current = nextId;
      setRideAsRecon(Boolean(nextId));
    }
  }, [nextEventReconRoute?.id]);

  const isConnected = Boolean(intervalsStatus?.connected);
  const isAvailable = Boolean(intervalsStatus?.available);

  const loadWorkouts = useCallback(async () => {
    if (!isConnected) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [calRes, libRes] = await Promise.all([
        fetchIntervalsCalendarWorkouts(),
        fetchIntervalsLibraryWorkouts(),
      ]);

      if ((!calRes.ok && calRes.needsReauth) || (!libRes.ok && libRes.needsReauth)) {
        setNeedsReauth(true);
        setCalendarEvents([]);
        setLibraryFolders([]);
        return;
      }

      setNeedsReauth(false);
      if (calRes.ok) {
        setCalendarEvents(calRes.data);
      } else {
        setErrorMsg(calRes.error);
      }
      if (libRes.ok) {
        setLibraryFolders(libRes.data);
      } else if (!errorMsg) {
        setErrorMsg(libRes.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Intervals.icu workouts.');
    } finally {
      setLoading(false);
    }
  }, [isConnected, errorMsg]);

  useEffect(() => {
    if (isConnected) {
      void loadWorkouts();
    } else {
      setCalendarEvents([]);
      setLibraryFolders([]);
      setNeedsReauth(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected]);

  const handleConnectClick = async () => {
    if (!onConnectIntervals) return;
    soundManager.playClick();
    setErrorMsg(null);
    const ok = await onConnectIntervals();
    if (ok) {
      setNeedsReauth(false);
      await loadWorkouts();
    }
  };

  const handleFileChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed = parseLocalWorkoutFile(file.name, rawText, { referenceCpWatts });
      if (parsed.steps.length === 0) {
        setErrorMsg(`No workout steps found in "${file.name}".`);
        return;
      }
      setErrorMsg(null);
      setImportedWorkout(parsed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not parse workout file.');
    }
  };

  const parsedCalendarCards = useMemo(() => {
    return calendarEvents.map((ev) => ({
      event: ev,
      parsed: parseIntervalsWorkoutDoc({
        source: 'intervals_calendar',
        externalId: ev.id,
        name: ev.name,
        description: ev.description,
        scheduledDate: formatScheduledDate(ev.start_date_local),
        workoutDoc: ev.workout_doc,
        referenceCpWatts,
      }),
    }));
  }, [calendarEvents, referenceCpWatts]);

  const filteredLibraryItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list: Array<{ item: IntervalsLibraryWorkoutItem; parsed: ParsedStructuredWorkout }> = [];
    for (const folder of libraryFolders) {
      if (selectedFolderId !== 'all' && folder.id !== selectedFolderId) continue;
      for (const w of folder.workouts) {
        if (q) {
          const hay = `${w.name} ${folder.name} ${w.description || ''}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({
          item: w,
          parsed: parseIntervalsWorkoutDoc({
            source: 'intervals_library',
            externalId: w.id,
            name: w.name,
            description: w.description,
            folderName: folder.name,
            workoutDoc: w.workout_doc,
            referenceCpWatts,
          }),
        });
      }
    }
    return list;
  }, [libraryFolders, selectedFolderId, searchQuery, referenceCpWatts]);

  const handleStartLibraryWorkout = async (
    item: IntervalsLibraryWorkoutItem,
    fallbackParsed: ParsedStructuredWorkout
  ) => {
    soundManager.playClick();
    let workoutToRun = fallbackParsed;
    if (!item.workout_doc && item.id) {
      setLaunchingId(item.id);
      try {
        const detail = await fetchIntervalsLibraryWorkoutById(item.id);
        if (!detail.ok && detail.needsReauth) {
          setNeedsReauth(true);
          return;
        }
        if (detail.ok) {
          workoutToRun = parseIntervalsWorkoutDoc({
            source: 'intervals_library',
            externalId: detail.data.id,
            name: detail.data.name,
            description: detail.data.description,
            folderName: fallbackParsed.folderName,
            workoutDoc: detail.data.workout_doc,
            referenceCpWatts,
          });
        }
      } finally {
        setLaunchingId(null);
      }
    }

    if (workoutToRun.steps.length === 0) {
      setErrorMsg(`"${workoutToRun.name}" does not contain playable interval steps.`);
      return;
    }

    onLaunchStructuredWorkout({
      workout: workoutToRun,
      rideAsRecon: !standalone && rideAsRecon && Boolean(nextEventReconRoute),
      rodeWithTeamLeader: !standalone && rideWithLeader,
    });
  };

  const renderWorkoutCard = (params: {
    keyId: string;
    parsed: ParsedStructuredWorkout;
    subtitle: string;
    onStart: () => void;
    busy?: boolean;
  }) => {
    const tag = CAREER_TAG_META[params.parsed.classifiedType];
    const hasSteps = params.parsed.steps.length > 0;
    return (
      <div
        key={params.keyId}
        className="p-3 bg-[#121824] border border-[#2C3B59] hover:border-[#00E5FF]/80 flex flex-col justify-between gap-2"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-bold">
            <span className={`px-1.5 py-0.5 border ${tag.badgeCls}`}>{tag.label}</span>
            <span className="text-slate-400 tabular-nums">
              {hasSteps ? formatDurationMinutes(params.parsed.totalDurationSec) : 'No steps'} · IF{' '}
              {params.parsed.estimatedIf.toFixed(2)}
            </span>
          </div>
          <div className="text-xs font-bold text-white truncate" title={params.parsed.name}>
            {params.parsed.name}
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="text-slate-400 truncate">{params.subtitle}</span>
            <span className={`font-bold shrink-0 ${tag.fatigueCls}`}>{tag.fatigueLabel}</span>
          </div>
          <MiniWorkoutProfile
            steps={params.parsed.steps}
            totalDurationSec={params.parsed.totalDurationSec}
          />
        </div>
        <button
          type="button"
          disabled={disabled || params.busy || (!hasSteps && params.parsed.source !== 'intervals_library')}
          onClick={params.onStart}
          className="w-full py-1.5 bg-[#00E5FF] hover:bg-[#33ecff] text-[#121824] font-pixel text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          {params.busy ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" /> LOADING...
            </>
          ) : (
            <>
              <Play className="w-3 h-3" /> START WORKOUT →
            </>
          )}
        </button>
      </div>
    );
  };

  return (
    <div
      data-testid="career-intervals-workouts-panel"
      className="p-3.5 bg-[#1A2234] border-2 border-[#00E5FF]/60 space-y-3"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5" />
            INTERVALS.ICU WORKOUTS &amp; ERG SYNC
          </div>
          <div className="text-[11px] text-slate-300 mt-0.5">
            Pull planned workouts, shared library folders, or drop a local{' '}
            <b className="text-white">.zwo / .mrc / .erg</b> file.{' '}
            <span className="text-[#00E5FF]">Team Companion Escort</span> matches your pace without forcing paceline pulls.
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zwo,.mrc,.erg,.txt"
            onChange={(e) => {
              void handleFileChange(e);
            }}
            className="hidden"
          />
          <button
            type="button"
            data-testid="career-workout-file-import-btn"
            onClick={() => {
              soundManager.playClick();
              fileInputRef.current?.click();
            }}
            className="px-2.5 py-1.5 bg-[#121824] hover:bg-[#222D44] border border-[#FFD700]/70 text-[#FFD700] text-[10px] font-bold flex items-center gap-1 cursor-pointer"
          >
            <Upload className="w-3 h-3" /> LOAD .ZWO / .MRC / .ERG
          </button>

          {isConnected && (
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                void loadWorkouts();
              }}
              disabled={loading}
              className="px-2 py-1.5 bg-[#121824] hover:bg-[#222D44] border border-[#2C3B59] text-slate-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              SYNC
            </button>
          )}
        </div>
      </div>

      {/* Launch toggles (Career Mode only) */}
      {!standalone && (
        <div className="flex flex-wrap items-center gap-4 px-2.5 py-2 bg-[#121824] border border-[#2C3B59] text-[11px]">
          <label className="flex items-center gap-1.5 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={rideAsRecon && Boolean(nextEventReconRoute)}
              disabled={!nextEventReconRoute}
              onChange={(e) => setRideAsRecon(e.target.checked)}
            />
            <span>
              {nextEventReconRoute ? (
                <>
                  Ride on <b>{nextEventReconRoute.name}</b> ({nextEventName} preview ·{' '}
                  <b className="text-[#FFD700]">-0.002 m² CdA</b> if ≥15m &amp; ≥75% in-zone)
                </>
              ) : (
                <span className="text-slate-400">
                  Course preview unavailable for <b>{nextEventName}</b> (no route assigned)
                </span>
              )}
            </span>
          </label>
          <label className="flex items-center gap-1.5 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={rideWithLeader}
              onChange={(e) => setRideWithLeader(e.target.checked)}
            />
            <span>Ride w/ {squadLeaderName} (+Trust)</span>
          </label>
        </div>
      )}

      {/* Imported local file preview */}
      {importedWorkout && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-bold text-[#FFD700]">
            <span>IMPORTED LOCAL WORKOUT FILE</span>
            <button
              type="button"
              onClick={() => setImportedWorkout(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="max-w-sm">
            {renderWorkoutCard({
              keyId: `import-${importedWorkout.name}`,
              parsed: importedWorkout,
              subtitle: `Local import · ${importedWorkout.steps.length} steps`,
              onStart: () => {
                soundManager.playClick();
                onLaunchStructuredWorkout({
                  workout: importedWorkout,
                  rideAsRecon: !standalone && rideAsRecon && Boolean(nextEventReconRoute),
                  rodeWithTeamLeader: !standalone && rideWithLeader,
                });
              },
            })}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="px-2.5 py-1.5 bg-red-500/15 border border-red-400/70 text-red-200 text-[11px]">
          {errorMsg}
        </div>
      )}

      {/* Connection States */}
      {!isConnected ? (
        <div className="p-3 bg-[#121824] border border-dashed border-[#3A4D73] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-300">
            {isAvailable
              ? standalone
                ? 'Connect Intervals.icu to sync your planned 7-day calendar and shared workout folders into Training Rides with live FTMS ERG control.'
                : 'Connect Intervals.icu to sync your planned 7-day calendar and shared workout folders into Career Mode with live FTMS ERG control.'
              : 'Intervals.icu server sync is offline right now — use Load .ZWO / .MRC / .ERG above to run local workouts.'}
          </div>
          {isAvailable && onConnectIntervals && (
            <button
              type="button"
              data-testid="career-intervals-connect-btn"
              onClick={() => {
                void handleConnectClick();
              }}
              className="px-3.5 py-2 bg-[#00E5FF] hover:bg-[#33ecff] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer shrink-0"
            >
              CONNECT INTERVALS.ICU
            </button>
          )}
        </div>
      ) : needsReauth ? (
        <div
          data-testid="career-intervals-reauth-banner"
          className="p-3 bg-amber-500/15 border-2 border-amber-400 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="text-xs text-amber-100 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <span>
              Your existing Intervals.icu session does not yet include{' '}
              <b>CALENDAR:READ</b> &amp; <b>LIBRARY:READ</b> permissions. Existing .FIT uploads
              still work — reconnect once to enable workout sync.
            </span>
          </div>
          {onConnectIntervals && (
            <button
              type="button"
              data-testid="career-intervals-reconnect-btn"
              onClick={() => {
                void handleConnectClick();
              }}
              className="px-3.5 py-2 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer shrink-0"
            >
              RECONNECT TO ENABLE WORKOUT SYNC
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* Sub-tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-pixel text-[9px]">
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setSubTab('calendar');
                }}
                className={`px-2.5 py-1.5 border flex items-center gap-1 cursor-pointer ${
                  subTab === 'calendar'
                    ? 'bg-[#00E5FF] text-[#121824] border-[#7DF9FF]'
                    : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                }`}
              >
                <Calendar className="w-3 h-3" /> PLANNED (NEXT 7 DAYS) · {calendarEvents.length}
              </button>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setSubTab('library');
                }}
                className={`px-2.5 py-1.5 border flex items-center gap-1 cursor-pointer ${
                  subTab === 'library'
                    ? 'bg-[#00E5FF] text-[#121824] border-[#7DF9FF]'
                    : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                }`}
              >
                <FolderOpen className="w-3 h-3" /> LIBRARY &amp; SHARED FOLDERS
              </button>
            </div>

            {subTab === 'library' && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <select
                  value={selectedFolderId}
                  onChange={(e) => setSelectedFolderId(e.target.value)}
                  className="px-2 py-1 bg-[#121824] border border-[#2C3B59] text-white outline-none"
                >
                  <option value="all">All Folders</option>
                  {libraryFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.shared ? '👥 ' : ''}
                      {f.name} ({f.workouts.length})
                    </option>
                  ))}
                </select>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search workouts..."
                    className="pl-7 pr-2 py-1 bg-[#121824] border border-[#2C3B59] text-white outline-none w-44"
                  />
                </div>
              </div>
            )}
          </div>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#00E5FF]" /> Syncing workouts from Intervals.icu...
            </div>
          ) : subTab === 'calendar' ? (
            parsedCalendarCards.length === 0 ? (
              <div className="p-4 bg-[#121824] border border-[#2C3B59] text-xs text-slate-400 text-center">
                No cycling workouts scheduled on your Intervals.icu calendar for the next 7 days. Try the Library tab or load a local workout file.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[280px] overflow-y-auto cp-scrollbar">
                {parsedCalendarCards.map(({ event, parsed }) =>
                  renderWorkoutCard({
                    keyId: `cal-${event.id}`,
                    parsed,
                    subtitle: `${formatScheduledDate(event.start_date_local) || 'Scheduled'} · ${parsed.steps.length} steps`,
                    onStart: () => {
                      soundManager.playClick();
                      onLaunchStructuredWorkout({
                        workout: parsed,
                        rideAsRecon: !standalone && rideAsRecon && Boolean(nextEventReconRoute),
                        rodeWithTeamLeader: !standalone && rideWithLeader,
                      });
                    },
                  })
                )}
              </div>
            )
          ) : filteredLibraryItems.length === 0 ? (
            <div className="p-4 bg-[#121824] border border-[#2C3B59] text-xs text-slate-400 text-center">
              No matching workouts found in your Intervals.icu library folders.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[280px] overflow-y-auto cp-scrollbar">
              {filteredLibraryItems.map(({ item, parsed }) =>
                renderWorkoutCard({
                  keyId: `lib-${item.id}`,
                  parsed,
                  subtitle: `${parsed.folderName || 'Library'} · ${parsed.steps.length} steps`,
                  busy: launchingId === item.id,
                  onStart: () => {
                    void handleStartLibraryWorkout(item, parsed);
                  },
                })
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
