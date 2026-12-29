/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Move,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SlidersHorizontal,
  StepForward,
  Undo2,
} from 'lucide-react';
import {
  DEFAULT_PACK_TUNING,
  applyPackTuningOverrides,
  getModifiedPackTuning,
  getPackTuningSnapshot,
  resetPackTuning,
  type PackTuningConfig,
} from '../game/packTuningConfig.ts';
import {
  DEFAULT_PACK_LAB_ROAD_CONFIG,
  PACK_LAB_SITUATIONS,
  getSituationMeta,
  type PackLabRoadConfig,
  type PackLabSituationId,
  type PackLabSurfaceOverride,
  type PlacedRiderOverride,
} from './scenarios.ts';
import {
  PACK_LAB_FIXED_DT,
  PackLabSimulation,
  type PackLabGhostMode,
} from './simulationEngine.ts';
import {
  PackLabScene,
  RIDING_MODE_COLORS,
  type DebugOverlayFlags,
  type PackLabCameraMode,
  type PackLabHudSnapshot,
  type ProjectedRiderLabel,
  type ResolvedRidingMode,
} from './PackLabScene.ts';
import { PACK_TUNING_GROUPS } from './tuningMetadata.ts';

const SPEED_OPTIONS = [0.25, 0.5, 1, 2, 4] as const;
const MAX_DOM_LABELS = 80;

const MODE_LEGEND: ReadonlyArray<{ mode: ResolvedRidingMode; label: string }> = [
  { mode: 'pull', label: 'Pull' },
  { mode: 'draft', label: 'Draft' },
  { mode: 'pass', label: 'Pass' },
  { mode: 'attack', label: 'Attack' },
  { mode: 'recover', label: 'Recover' },
];

function formatElapsedTime(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

function parseInitialUrlState(): {
  situation: PackLabSituationId;
  seed: number;
  riderCount: number;
  placed: PlacedRiderOverride[];
} {
  const defaults = {
    situation: 'descent-hairpin' as PackLabSituationId,
    seed: 42,
    riderCount: 16,
    placed: [] as PlacedRiderOverride[],
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const params = new URLSearchParams(window.location.search);
    const rawSit = params.get('situation');
    const validSit = PACK_LAB_SITUATIONS.find((s) => s.id === rawSit)?.id;
    const rawSeed = parseInt(params.get('seed') ?? '', 10);
    const rawRiders = parseInt(params.get('riders') ?? '', 10);
    const rawPlaced = params.get('placed');

    const placed: PlacedRiderOverride[] = [];
    if (rawPlaced) {
      for (const token of rawPlaced.split('_')) {
        const parts = token.split('~');
        if (parts.length !== 3) continue;
        const index = parseInt(parts[0], 10);
        const distOffsetM = parseFloat(parts[1]);
        const laneM = parseFloat(parts[2]);
        if (
          Number.isFinite(index) &&
          index >= 0 &&
          Number.isFinite(distOffsetM) &&
          Number.isFinite(laneM)
        ) {
          placed.push({ index, distOffsetM, laneM });
        }
      }
    }

    return {
      situation: validSit ?? defaults.situation,
      seed: Number.isFinite(rawSeed) && rawSeed >= 1 ? rawSeed : defaults.seed,
      riderCount:
        Number.isFinite(rawRiders) && rawRiders >= 4 && rawRiders <= 80
          ? rawRiders
          : defaults.riderCount,
      placed,
    };
  } catch {
    return defaults;
  }
}

function serializePlacedOverrides(placed: readonly PlacedRiderOverride[]): string {
  return placed
    .map((p) => `${p.index}~${p.distOffsetM.toFixed(2)}~${p.laneM.toFixed(2)}`)
    .join('_');
}

export function PackLabApp(): React.JSX.Element {
  const initialUrl = useMemo(() => parseInitialUrlState(), []);

  // Scenario controls
  const [situation, setSituation] = useState<PackLabSituationId>(initialUrl.situation);
  const [seed, setSeed] = useState<number>(initialUrl.seed);
  const [riderCount, setRiderCount] = useState<number>(initialUrl.riderCount);
  const [ghostMode, setGhostMode] = useState<PackLabGhostMode>('none');

  // Road controls
  const [roadOpen, setRoadOpen] = useState<boolean>(false);
  const [roadConfig, setRoadConfig] = useState<PackLabRoadConfig>({
    ...DEFAULT_PACK_LAB_ROAD_CONFIG,
  });

  // Place riders tool & undo stack
  const [placeMode, setPlaceMode] = useState<boolean>(false);
  const [placedOverrides, setPlacedOverrides] = useState<PlacedRiderOverride[]>(initialUrl.placed);
  const [placedHistory, setPlacedHistory] = useState<PlacedRiderOverride[][]>([]);

  // Debug overlay toggles
  const [debugFlags, setDebugFlags] = useState<DebugOverlayFlags>({
    ridingMode: true,
    racingLine: true,
    wheelFollowed: true,
    placeAimedFor: false,
    braking: true,
    draft: true,
    whatHappened: true,
    names: false,
  });

  // Camera & playback controls
  const [cameraMode, setCameraMode] = useState<PackLabCameraMode>('overhead');
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [speedMult, setSpeedMult] = useState<number>(1);

  // Panel collapse state
  const [leftOpen, setLeftOpen] = useState<boolean>(true);
  const [rightOpen, setRightOpen] = useState<boolean>(true);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    cornering: true,
    spacing: true,
    drafting: true,
  });

  // Tuning config state
  const [tuning, setTuning] = useState<PackTuningConfig>(() => getPackTuningSnapshot());
  const [copiedState, setCopiedState] = useState<'idle' | 'copied'>('idle');

  // Throttled HUD metrics
  const [hud, setHud] = useState<PackLabHudSnapshot>({
    elapsedSec: 0,
    avgSpeedKmh: 0,
    brakingCount: 0,
    boxedCount: 0,
    avgDraftPct: 0,
    roadWidthM: 7.5,
    curveRadiusM: null,
    touchingFrames: 0,
    ridersAbreast: 0,
    packLengthM: 0,
    packWidthM: 0,
    swervesPerRiderMin: 0,
  });

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const labelLayerRef = useRef<HTMLDivElement | null>(null);
  const labelNodesRef = useRef<HTMLDivElement[]>([]);
  const simRef = useRef<PackLabSimulation | null>(null);
  const sceneRef = useRef<PackLabScene | null>(null);

  const isPausedRef = useRef<boolean>(isPaused);
  const speedMultRef = useRef<number>(speedMult);
  const debugFlagsRef = useRef<DebugOverlayFlags>(debugFlags);
  const placedOverridesRef = useRef<PlacedRiderOverride[]>(placedOverrides);
  const situationRef = useRef<PackLabSituationId>(situation);
  const pendingStepTicksRef = useRef<number>(0);

  isPausedRef.current = isPaused;
  speedMultRef.current = speedMult;
  debugFlagsRef.current = debugFlags;
  placedOverridesRef.current = placedOverrides;
  situationRef.current = situation;

  const modifiedEntries = useMemo(() => {
    const diff = getModifiedPackTuning(tuning);
    delete diff.roadWidthScale;
    return diff;
  }, [tuning]);
  const modifiedCount = Object.keys(modifiedEntries).length;
  const situationMeta = useMemo(() => getSituationMeta(situation), [situation]);

  // Sync URL query params for shareable reproductions
  useEffect(() => {
    try {
      const params = new URLSearchParams();
      params.set('situation', situation);
      params.set('seed', String(seed));
      params.set('riders', String(riderCount));
      if (placedOverrides.length > 0) {
        params.set('placed', serializePlacedOverrides(placedOverrides));
      }
      const nextUrl = `${window.location.pathname}?${params.toString()}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // Ignore history restrictions inside sandboxed frames
    }
  }, [situation, seed, riderCount, placedOverrides]);

  const syncDomLabels = useCallback(
    (labels: readonly ProjectedRiderLabel[], count: number, flags: DebugOverlayFlags) => {
      const nodes = labelNodesRef.current;
      const showAny = flags.draft || flags.names || flags.whatHappened;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node) continue;
        if (!showAny || i >= count || !labels[i].visible) {
          if (node.style.display !== 'none') {
            node.style.display = 'none';
          }
          continue;
        }
        const item = labels[i];
        const parts: string[] = [];
        if (flags.names) parts.push(item.shortLabel);
        if (flags.draft) parts.push(`${item.draftPct}%`);
        if (flags.whatHappened && item.eventText) parts.push(item.eventText);
        if (parts.length === 0) {
          if (node.style.display !== 'none') {
            node.style.display = 'none';
          }
          continue;
        }

        node.style.display = 'flex';
        node.style.transform = `translate3d(${item.screenX.toFixed(1)}px, ${item.screenY.toFixed(1)}px, 0) translate(-50%, -100%)`;

        const nextText = parts.join(' · ');
        if (node.textContent !== nextText) {
          node.textContent = nextText;
        }

        const borderColor =
          flags.whatHappened && item.eventText
            ? item.eventColor
            : item.isFeatured
            ? '#facc15'
            : item.isBraking
            ? '#ef4444'
            : RIDING_MODE_COLORS[item.mode];
        if (node.style.borderColor !== borderColor) {
          node.style.borderColor = borderColor;
        }
      }
    },
    []
  );

  // Mount Three.js scene + simulation + RAF/afterDraw loop
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const sim = new PackLabSimulation(situation, riderCount, seed, roadConfig, placedOverrides);
    const labScene = new PackLabScene(host);
    labScene.buildCourseGeometry(sim.spline, sim.course, roadConfig.isWet);
    labScene.setDebugFlags(debugFlagsRef.current);
    labScene.setCameraMode(cameraMode);

    labScene.setDragCallbacks({
      onDragStart: () => {
        setIsPaused(true);
      },
      onDragMove: (riderId, _riderIndex, distM, laneM) => {
        sim.moveRiderTo(riderId, distM, laneM);
      },
      onDragEnd: (riderId, riderIndex, distM, laneM) => {
        sim.moveRiderTo(riderId, distM, laneM);
        const startDist = getSituationMeta(situationRef.current).startDistanceM;
        const nextOverride: PlacedRiderOverride = {
          index: riderIndex,
          distOffsetM: distM - startDist,
          laneM,
        };
        const prevList = placedOverridesRef.current;
        setPlacedHistory((h) => [...h.slice(-24), prevList]);
        const filtered = prevList.filter((p) => p.index !== riderIndex);
        const updated = [...filtered, nextOverride].sort((a, b) => a.index - b.index);
        setPlacedOverrides(updated);
        sim.placedOverrides = updated.map((p) => ({ ...p }));
      },
    });

    simRef.current = sim;
    sceneRef.current = labScene;

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;
    let lastTimeMs = performance.now();
    let accumulatorSec = 0;
    let lastHudCommitMs = 0;
    const isSoftwareGl = labScene.getSoftwareGlMode();

    const frame = (nowMs: number) => {
      if (cancelled) return;
      const realDt = Math.min(0.1, Math.max(0.001, (nowMs - lastTimeMs) / 1000));
      lastTimeMs = nowMs;

      let steppedSimDt = 0;
      if (pendingStepTicksRef.current > 0) {
        const ticks = Math.min(4, pendingStepTicksRef.current);
        pendingStepTicksRef.current -= ticks;
        for (let t = 0; t < ticks; t++) {
          sim.step(PACK_LAB_FIXED_DT);
          steppedSimDt += PACK_LAB_FIXED_DT;
        }
      } else if (!isPausedRef.current) {
        accumulatorSec += realDt * speedMultRef.current;
        let substeps = 0;
        const maxSubsteps = 8;
        while (accumulatorSec >= PACK_LAB_FIXED_DT && substeps < maxSubsteps) {
          sim.step(PACK_LAB_FIXED_DT);
          accumulatorSec -= PACK_LAB_FIXED_DT;
          steppedSimDt += PACK_LAB_FIXED_DT;
          substeps++;
        }
        if (substeps === maxSubsteps) {
          accumulatorSec = 0;
        }
      }

      const result = labScene.renderFrame(sim, steppedSimDt, realDt);
      syncDomLabels(result.labels, result.labelCount, debugFlagsRef.current);

      if (nowMs - lastHudCommitMs >= 100 || (steppedSimDt > 0 && isPausedRef.current)) {
        lastHudCommitMs = nowMs;
        setHud(result.hud);
      }

      if (isSoftwareGl) {
        timerId = window.setTimeout(() => frame(performance.now()), 20);
      } else {
        rafId = window.requestAnimationFrame(frame);
      }
    };

    const initial = labScene.renderFrame(sim, 0, PACK_LAB_FIXED_DT);
    syncDomLabels(initial.labels, initial.labelCount, debugFlagsRef.current);
    setHud(initial.hud);

    if (isSoftwareGl) {
      timerId = window.setTimeout(() => frame(performance.now()), 20);
    } else {
      rafId = window.requestAnimationFrame(frame);
    }

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (timerId) window.clearTimeout(timerId);
      labScene.dispose();
      sceneRef.current = null;
      simRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-initialize scenario whenever situation, seed, riderCount, or road geometry/surface changes
  const firstScenarioEffectRef = useRef(true);
  useEffect(() => {
    if (firstScenarioEffectRef.current) {
      firstScenarioEffectRef.current = false;
      return;
    }
    const sim = simRef.current;
    const labScene = sceneRef.current;
    if (!sim || !labScene) return;

    applyPackTuningOverrides({ roadWidthScale: roadConfig.roadWidthScale });
    const courseChanged = sim.reset(
      situation,
      riderCount,
      seed,
      roadConfig,
      placedOverridesRef.current
    );
    if (courseChanged || true) {
      labScene.buildCourseGeometry(sim.spline, sim.course, roadConfig.isWet);
    }
    labScene.resetPelotonVisuals();
    const res = labScene.renderFrame(sim, 0, PACK_LAB_FIXED_DT);
    syncDomLabels(res.labels, res.labelCount, debugFlagsRef.current);
    setHud(res.hud);
  }, [situation, seed, riderCount, roadConfig, syncDomLabels]);

  // Sync Ghosts mode
  useEffect(() => {
    simRef.current?.setGhostMode(ghostMode);
  }, [ghostMode]);

  // Sync Place riders mode
  useEffect(() => {
    sceneRef.current?.setPlaceRidersMode(placeMode);
    if (placeMode) {
      setIsPaused(true);
    }
  }, [placeMode]);

  // Sync debug overlay flags
  useEffect(() => {
    sceneRef.current?.setDebugFlags(debugFlags);
    if (!debugFlags.draft && !debugFlags.names && !debugFlags.whatHappened) {
      syncDomLabels([], 0, debugFlags);
    }
  }, [debugFlags, syncDomLabels]);

  // Sync camera mode
  useEffect(() => {
    sceneRef.current?.setCameraMode(cameraMode);
  }, [cameraMode]);

  const handleRestart = useCallback(() => {
    const sim = simRef.current;
    const labScene = sceneRef.current;
    if (!sim || !labScene) return;
    sim.reset(sim.situation, sim.riderCount, sim.seed, sim.roadConfig, placedOverridesRef.current);
    labScene.resetPelotonVisuals();
    const res = labScene.renderFrame(sim, 0, PACK_LAB_FIXED_DT);
    syncDomLabels(res.labels, res.labelCount, debugFlagsRef.current);
    setHud(res.hud);
  }, [syncDomLabels]);

  const handleUndoPlacement = useCallback(() => {
    const sim = simRef.current;
    const labScene = sceneRef.current;
    let nextPlaced: PlacedRiderOverride[] = [];
    if (placedHistory.length > 0) {
      nextPlaced = placedHistory[placedHistory.length - 1];
      setPlacedHistory((h) => h.slice(0, -1));
    } else {
      nextPlaced = [];
    }
    setPlacedOverrides(nextPlaced);
    if (sim && labScene) {
      sim.reset(sim.situation, sim.riderCount, sim.seed, sim.roadConfig, nextPlaced);
      labScene.resetPelotonVisuals();
      const res = labScene.renderFrame(sim, 0, PACK_LAB_FIXED_DT);
      syncDomLabels(res.labels, res.labelCount, debugFlagsRef.current);
      setHud(res.hud);
    }
  }, [placedHistory, syncDomLabels]);

  const handleRewind5s = useCallback(() => {
    const sim = simRef.current;
    const labScene = sceneRef.current;
    if (!sim || !labScene) return;
    sim.rewindSeconds(5);
    labScene.resetPelotonVisuals();
    const res = labScene.renderFrame(sim, 0, PACK_LAB_FIXED_DT);
    syncDomLabels(res.labels, res.labelCount, debugFlagsRef.current);
    setHud(res.hud);
  }, [syncDomLabels]);

  const handleTogglePause = useCallback(() => {
    setIsPaused((prev) => {
      if (prev && placeMode) setPlaceMode(false);
      return !prev;
    });
  }, [placeMode]);

  const handleSingleStep = useCallback(() => {
    setIsPaused(true);
    pendingStepTicksRef.current += 1;
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPaused((prev) => !prev);
      } else if (e.key === '.') {
        e.preventDefault();
        setIsPaused(true);
        pendingStepTicksRef.current += 1;
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleRestart();
      } else if (e.key === '1') {
        setCameraMode('overhead');
      } else if (e.key === '2') {
        setCameraMode('chase');
      } else if (e.key === '3') {
        setCameraMode('free');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRestart]);

  const handleSliderChange = useCallback((key: keyof PackTuningConfig, value: number) => {
    applyPackTuningOverrides({ [key]: value });
    setTuning((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleResetTuning = useCallback(() => {
    const currentRoadScale = roadConfig.roadWidthScale;
    resetPackTuning();
    applyPackTuningOverrides({ roadWidthScale: currentRoadScale });
    setTuning(getPackTuningSnapshot());
  }, [roadConfig.roadWidthScale]);

  const handleCopySettings = useCallback(async () => {
    const diff = getModifiedPackTuning(tuning);
    delete diff.roadWidthScale;
    const payload =
      Object.keys(diff).length > 0
        ? diff
        : (() => {
            const full = { ...tuning } as Partial<PackTuningConfig>;
            delete full.roadWidthScale;
            return full;
          })();
    const formatted = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(formatted);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = formatted;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedState('copied');
    window.setTimeout(() => setCopiedState('idle'), 1800);
  }, [tuning]);

  const toggleFlag = useCallback((key: keyof DebugOverlayFlags) => {
    setDebugFlags((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const toggleGroup = useCallback((groupId: string) => {
    setOpenGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }, []);

  const handleSituationChange = useCallback((nextSit: PackLabSituationId) => {
    setPlacedOverrides([]);
    setPlacedHistory([]);
    setSituation(nextSit);
  }, []);

  const roadModified =
    Math.abs(roadConfig.roadWidthScale - 1.0) > 1e-4 ||
    Math.abs(roadConfig.bendRadiusScale - 1.0) > 1e-4 ||
    roadConfig.surface !== 'preset' ||
    roadConfig.isWet;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#1e2633] font-sans text-slate-100 select-none">
      <div ref={canvasHostRef} className="absolute inset-0 h-full w-full" />

      {/* Projected 2D Rider Labels Layer */}
      <div
        ref={labelLayerRef}
        className="pointer-events-none absolute inset-0 overflow-hidden"
        aria-hidden="true"
      >
        {Array.from({ length: MAX_DOM_LABELS }).map((_, i) => (
          <div
            key={i}
            ref={(el) => {
              if (el) labelNodesRef.current[i] = el;
            }}
            style={{ display: 'none', willChange: 'transform' }}
            className="absolute top-0 left-0 items-center rounded border bg-[#0c111b]/90 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium whitespace-nowrap text-slate-100 shadow-sm tabular-nums"
          />
        ))}
      </div>

      {/* Place riders active hint banner */}
      {placeMode && (
        <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded border border-amber-400/60 bg-[#0d131f]/95 px-3 py-1.5 text-xs font-medium text-amber-200 shadow-lg">
          Drag any rider on the road to reposition · Press Space or Play when ready
        </div>
      )}

      {/* LEFT PANEL */}
      <aside className="pointer-events-auto absolute top-3 left-3 z-20 flex items-start gap-1.5">
        {leftOpen ? (
          <div className="flex max-h-[calc(100vh-5.5rem)] w-64 flex-col overflow-y-auto rounded-lg border border-slate-700/80 bg-[#0d131f]/92 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2.5">
              <div>
                <h1 className="text-[13px] font-semibold tracking-tight text-white">
                  Pack Dynamics Lab
                </h1>
                <p className="text-[10px] text-slate-400">Dev sandbox · Real sim + 3D riders</p>
              </div>
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                title="Collapse left panel"
                className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </div>

            {/* Scenario Setup + Ghosts + Place riders */}
            <div className="space-y-2.5 border-b border-slate-800 px-3 py-3">
              <div>
                <label
                  htmlFor="pack-lab-situation"
                  className="mb-1 block text-[11px] font-medium text-slate-300"
                >
                  Situation
                </label>
                <select
                  id="pack-lab-situation"
                  value={situation}
                  onChange={(e) => handleSituationChange(e.target.value as PackLabSituationId)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  {PACK_LAB_SITUATIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
                  {situationMeta.description}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="pack-lab-seed"
                    className="mb-1 block text-[11px] font-medium text-slate-300"
                  >
                    Seed
                  </label>
                  <input
                    id="pack-lab-seed"
                    type="number"
                    min={1}
                    max={999999}
                    step={1}
                    value={seed}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) setSeed(Math.max(1, val));
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 tabular-nums outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pack-lab-riders"
                    className="mb-1 block text-[11px] font-medium text-slate-300"
                  >
                    Riders
                  </label>
                  <input
                    id="pack-lab-riders"
                    type="number"
                    min={4}
                    max={80}
                    step={1}
                    value={riderCount}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) setRiderCount(Math.max(4, Math.min(80, val)));
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 tabular-nums outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="pack-lab-ghosts"
                  className="mb-1 block text-[11px] font-medium text-slate-300"
                >
                  Ghosts
                </label>
                <select
                  id="pack-lab-ghosts"
                  value={ghostMode}
                  onChange={(e) => setGhostMode(e.target.value as PackLabGhostMode)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="none">None</option>
                  <option value="baseline">Baseline (defaults)</option>
                </select>
              </div>

              {/* Place riders + Undo changes */}
              <div className="flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => setPlaceMode((p) => !p)}
                  className={`flex flex-1 items-center justify-center gap-1 rounded border px-2 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    placeMode
                      ? 'border-amber-400 bg-amber-400 text-slate-950'
                      : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Move className="h-3 w-3" />
                  <span>Place riders</span>
                </button>
                <button
                  type="button"
                  onClick={handleUndoPlacement}
                  disabled={placedOverrides.length === 0 && placedHistory.length === 0}
                  title="Undo last rider placement"
                  className="flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-medium whitespace-nowrap text-slate-200 transition-colors hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>Undo</span>
                </button>
              </div>
            </div>

            {/* Collapsible Road Controls */}
            <div className="border-b border-slate-800 px-3 py-2">
              <button
                type="button"
                onClick={() => setRoadOpen((o) => !o)}
                className="flex w-full items-center justify-between py-0.5 text-left text-[11px] font-semibold tracking-wide text-slate-300 uppercase hover:text-white"
              >
                <span className="flex items-center gap-1.5">
                  Road
                  {roadModified && (
                    <span className="font-mono text-[10px] font-normal text-amber-300 normal-case">
                      (custom)
                    </span>
                  )}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    roadOpen ? '' : '-rotate-90'
                  }`}
                />
              </button>

              {roadOpen && (
                <div className="mt-2 space-y-2.5 pb-1">
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300">Road width</span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {(7.5 * roadConfig.roadWidthScale).toFixed(1)} m
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={1.4}
                      step={0.05}
                      value={roadConfig.roadWidthScale}
                      onChange={(e) => {
                        const scale = parseFloat(e.target.value);
                        setRoadConfig((prev) => ({ ...prev, roadWidthScale: scale }));
                      }}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-sky-400"
                    />
                  </div>

                  {situationMeta.hasBends && (
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-300">Bend radius</span>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {Math.round(roadConfig.bendRadiusScale * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.6}
                        max={1.8}
                        step={0.05}
                        value={roadConfig.bendRadiusScale}
                        onChange={(e) => {
                          const scale = parseFloat(e.target.value);
                          setRoadConfig((prev) => ({ ...prev, bendRadiusScale: scale }));
                        }}
                        className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-sky-400"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="pack-lab-surface" className="text-[11px] text-slate-300">
                      Surface
                    </label>
                    <select
                      id="pack-lab-surface"
                      value={roadConfig.surface}
                      onChange={(e) =>
                        setRoadConfig((prev) => ({
                          ...prev,
                          surface: e.target.value as PackLabSurfaceOverride,
                        }))
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500"
                    >
                      <option value="preset">Preset</option>
                      <option value="tarmac">Tarmac</option>
                      <option value="cobbles">Cobbles</option>
                      <option value="sterrato">Gravel</option>
                    </select>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded px-1 py-0.5 hover:bg-slate-800/70">
                    <span className="text-[11px] text-slate-300">Wet road</span>
                    <input
                      type="checkbox"
                      checked={roadConfig.isWet}
                      onChange={(e) =>
                        setRoadConfig((prev) => ({ ...prev, isWet: e.target.checked }))
                      }
                      className="h-3.5 w-3.5 accent-sky-400"
                    />
                  </label>

                  {roadModified && (
                    <button
                      type="button"
                      onClick={() => setRoadConfig({ ...DEFAULT_PACK_LAB_ROAD_CONFIG })}
                      className="w-full rounded border border-slate-700 bg-slate-900 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      Reset road
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Visual Debug Overlays */}
            <div className="space-y-2 border-b border-slate-800 px-3 py-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-slate-300 uppercase">
                <Eye className="h-3.5 w-3.5 text-sky-400" />
                Show
              </div>

              <div className="space-y-1">
                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="text-xs text-slate-200">Riding mode</span>
                  <input
                    type="checkbox"
                    checked={debugFlags.ridingMode}
                    onChange={() => toggleFlag('ridingMode')}
                    className="h-3.5 w-3.5 accent-sky-400"
                  />
                </label>

                {debugFlags.ridingMode && (
                  <div className="grid grid-cols-3 gap-x-2 gap-y-1 rounded bg-slate-900/90 px-2 py-1.5">
                    {MODE_LEGEND.map((item) => (
                      <div key={item.mode} className="flex items-center gap-1.5 text-[10px] text-slate-300">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: RIDING_MODE_COLORS[item.mode] }}
                        />
                        <span>{item.label}</span>
                      </div>
                    ))}
                  </div>
                )}

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="flex items-center gap-2 text-xs text-slate-200">
                    <span className="h-0.5 w-3 rounded bg-sky-400" />
                    Wheel followed
                  </span>
                  <input
                    type="checkbox"
                    checked={debugFlags.wheelFollowed}
                    onChange={() => toggleFlag('wheelFollowed')}
                    className="h-3.5 w-3.5 accent-sky-400"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="flex items-center gap-2 text-xs text-slate-200">
                    <span className="h-2 w-2 rounded-full bg-pink-400" />
                    Place aimed for
                  </span>
                  <input
                    type="checkbox"
                    checked={debugFlags.placeAimedFor}
                    onChange={() => toggleFlag('placeAimedFor')}
                    className="h-3.5 w-3.5 accent-pink-400"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="flex items-center gap-2 text-xs text-slate-200">
                    <span className="h-2 w-2 rounded-full bg-red-500" />
                    Braking
                  </span>
                  <input
                    type="checkbox"
                    checked={debugFlags.braking}
                    onChange={() => toggleFlag('braking')}
                    className="h-3.5 w-3.5 accent-red-500"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="text-xs text-slate-200">Draft %</span>
                  <input
                    type="checkbox"
                    checked={debugFlags.draft}
                    onChange={() => toggleFlag('draft')}
                    className="h-3.5 w-3.5 accent-sky-400"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="flex items-center gap-2 text-xs text-slate-200">
                    <span className="h-0.5 w-3 rounded bg-yellow-400" />
                    Racing line
                  </span>
                  <input
                    type="checkbox"
                    checked={debugFlags.racingLine}
                    onChange={() => toggleFlag('racingLine')}
                    className="h-3.5 w-3.5 accent-yellow-400"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="text-xs text-slate-200">What happened</span>
                  <input
                    type="checkbox"
                    checked={debugFlags.whatHappened}
                    onChange={() => toggleFlag('whatHappened')}
                    className="h-3.5 w-3.5 accent-amber-400"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-slate-800/70">
                  <span className="text-xs text-slate-200">Names / IDs</span>
                  <input
                    type="checkbox"
                    checked={debugFlags.names}
                    onChange={() => toggleFlag('names')}
                    className="h-3.5 w-3.5 accent-sky-400"
                  />
                </label>
              </div>
            </div>

            {/* Compact Pack Telemetry */}
            <div className="grid grid-cols-2 gap-2 px-3 py-2.5 text-[11px] tabular-nums">
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Pack speed</div>
                <div className="font-mono text-xs font-semibold text-white">
                  {hud.avgSpeedKmh.toFixed(1)} km/h
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Avg draft</div>
                <div className="font-mono text-xs font-semibold text-sky-300">
                  {hud.avgDraftPct}%
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Braking / Boxed</div>
                <div className="font-mono text-xs font-semibold text-slate-100">
                  <span className={hud.brakingCount > 0 ? 'text-red-400' : 'text-slate-300'}>
                    {hud.brakingCount}
                  </span>
                  <span className="text-slate-500"> / </span>
                  <span className={hud.boxedCount > 0 ? 'text-amber-300' : 'text-slate-300'}>
                    {hud.boxedCount}
                  </span>
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Road / Curve</div>
                <div className="font-mono text-xs font-semibold text-slate-100">
                  {hud.roadWidthM.toFixed(1)}m
                  {hud.curveRadiusM !== null ? ` · R${hud.curveRadiusM}` : ''}
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Touch frames</div>
                <div
                  className={`font-mono text-xs font-semibold ${
                    hud.touchingFrames > 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {hud.touchingFrames}
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Swerves / r·min</div>
                <div className="font-mono text-xs font-semibold text-slate-100">
                  {hud.swervesPerRiderMin.toFixed(1)}
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Riders abreast</div>
                <div className="font-mono text-xs font-semibold text-slate-100">
                  {hud.ridersAbreast.toFixed(2)}
                </div>
              </div>
              <div className="rounded bg-slate-900/90 px-2 py-1.5">
                <div className="text-[10px] text-slate-400">Pack L × W</div>
                <div className="font-mono text-xs font-semibold text-slate-100">
                  {hud.packLengthM.toFixed(1)} × {hud.packWidthM.toFixed(1)}m
                </div>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setLeftOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0d131f]/92 px-2.5 py-2 text-xs font-medium text-slate-200 shadow-lg hover:bg-slate-800"
          >
            <Eye className="h-3.5 w-3.5 text-sky-400" />
            <span>Overlays</span>
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          </button>
        )}
      </aside>

      {/* RIGHT PANEL */}
      <aside className="pointer-events-auto absolute top-3 right-3 z-20 flex items-start gap-1.5">
        {rightOpen ? (
          <div className="flex max-h-[calc(100vh-5.5rem)] w-72 flex-col rounded-lg border border-slate-700/80 bg-[#0d131f]/92 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2.5">
              <div className="flex items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-[13px] font-semibold text-white">Live Tuning</span>
                {modifiedCount > 0 && (
                  <span className="font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                    ({modifiedCount})
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setRightOpen(false)}
                title="Collapse tuning panel"
                className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
              <button
                type="button"
                onClick={handleCopySettings}
                className="flex flex-1 items-center justify-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-sky-200 transition-colors hover:bg-sky-500/25"
              >
                {copiedState === 'copied' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied JSON</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy settings</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleResetTuning}
                disabled={modifiedCount === 0}
                className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-300 transition-colors hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                Reset
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-2">
              {PACK_TUNING_GROUPS.map((group) => {
                const isOpen = openGroups[group.id] ?? true;
                return (
                  <div key={group.id} className="mb-2 border-b border-slate-800/80 pb-2 last:mb-0 last:border-b-0">
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.id)}
                      className="flex w-full items-center justify-between py-1 text-left text-[11px] font-semibold tracking-wide text-slate-300 uppercase hover:text-white"
                    >
                      <span>{group.title}</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                          isOpen ? '' : '-rotate-90'
                        }`}
                      />
                    </button>

                    {isOpen && (
                      <div className="mt-1.5 space-y-2.5">
                        {group.items.map((slider) => {
                          const val = tuning[slider.key];
                          const defVal = DEFAULT_PACK_TUNING[slider.key];
                          const isModified = Math.abs(val - defVal) > 1e-6;
                          return (
                            <div key={slider.key} className="space-y-0.5">
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <button
                                  type="button"
                                  onDoubleClick={() => handleSliderChange(slider.key, defVal)}
                                  title={`Default: ${defVal.toFixed(slider.decimals)}${slider.unit ? ` ${slider.unit}` : ''} (double-click to reset)`}
                                  className={`truncate text-left ${
                                    isModified ? 'font-medium text-amber-300' : 'text-slate-300'
                                  }`}
                                >
                                  {slider.label}
                                </button>
                                <span
                                  className={`shrink-0 font-mono text-[11px] tabular-nums ${
                                    isModified ? 'font-semibold text-amber-300' : 'text-slate-400'
                                  }`}
                                >
                                  {val.toFixed(slider.decimals)}
                                  {slider.unit ? ` ${slider.unit}` : ''}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={slider.min}
                                max={slider.max}
                                step={slider.step}
                                value={val}
                                onChange={(e) =>
                                  handleSliderChange(slider.key, parseFloat(e.target.value))
                                }
                                className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-sky-400"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setRightOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0d131f]/92 px-2.5 py-2 text-xs font-medium text-slate-200 shadow-lg hover:bg-slate-800"
          >
            <ChevronLeft className="h-3.5 w-3.5 text-slate-400" />
            <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" />
            <span>Tuning{modifiedCount > 0 ? ` (${modifiedCount})` : ''}</span>
          </button>
        )}
      </aside>

      {/* BOTTOM BAR */}
      <footer className="pointer-events-auto absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-lg border border-slate-700/80 bg-[#0d131f]/94 px-3 py-2 shadow-2xl">
        <div className="flex items-center gap-1">
          <Camera className="mr-1 h-3.5 w-3.5 text-slate-400" />
          {(['overhead', 'chase', 'free'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setCameraMode(mode)}
              className={`rounded px-2.5 py-1 text-xs font-medium capitalize whitespace-nowrap transition-colors ${
                cameraMode === mode
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>

        <div className="h-5 w-px bg-slate-700/80" />

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleRestart}
            title="Restart scenario (R)"
            className="flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-xs font-medium whitespace-nowrap text-slate-200 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Restart</span>
          </button>
          <button
            type="button"
            onClick={handleRewind5s}
            title="Rewind 5 seconds"
            className="flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-xs font-medium whitespace-nowrap text-slate-200 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <SkipBack className="h-3.5 w-3.5" />
            <span>-5 s</span>
          </button>
          <button
            type="button"
            onClick={handleTogglePause}
            title="Pause / Play (Space)"
            className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
              isPaused
                ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
            }`}
          >
            {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{isPaused ? 'Play' : 'Pause'}</span>
          </button>
          <button
            type="button"
            onClick={handleSingleStep}
            title="Single simulation tick (.)"
            className="flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-xs font-medium whitespace-nowrap text-slate-200 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <StepForward className="h-3.5 w-3.5" />
            <span>Step</span>
          </button>
        </div>

        <div className="h-5 w-px bg-slate-700/80" />

        <div className="flex items-center gap-0.5">
          {SPEED_OPTIONS.map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => setSpeedMult(spd)}
              className={`rounded px-2 py-1 font-mono text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
                speedMult === spd
                  ? 'bg-slate-200 text-slate-950'
                  : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {spd}x
            </button>
          ))}
        </div>

        <div className="h-5 w-px bg-slate-700/80" />

        <div
          className="min-w-[4.5rem] text-right font-mono text-xs font-semibold text-white tabular-nums"
          title="Simulation elapsed time"
        >
          {formatElapsedTime(hud.elapsedSec)}
        </div>
      </footer>
    </div>
  );
}
