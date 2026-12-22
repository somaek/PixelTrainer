/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import type { Scene3DProfilerSnapshot } from '../game/render3d/sceneManager.ts';

interface PerfProfiler3DOverlayProps {
  visible: boolean;
  getSnapshot: () => Scene3DProfilerSnapshot | null;
}

function formatTris(tris: number): string {
  if (tris >= 1_000_000) return `${(tris / 1_000_000).toFixed(2)}M`;
  if (tris >= 1_000) return `${(tris / 1_000).toFixed(1)}k`;
  return String(Math.round(tris));
}

function formatMs(ms: number): string {
  return ms >= 10 ? ms.toFixed(1) : ms.toFixed(2);
}

/**
 * Toggleable live 3D performance profiler (Shift+F, default OFF).
 * Polls ThreeSceneRenderer at 5 Hz only while visible; zero runtime overhead when hidden.
 */
export const PerfProfiler3DOverlay: React.FC<PerfProfiler3DOverlayProps> = ({
  visible,
  getSnapshot,
}) => {
  const [snap, setSnap] = useState<Scene3DProfilerSnapshot | null>(null);

  useEffect(() => {
    if (!visible) {
      setSnap(null);
      return;
    }
    const poll = () => {
      setSnap(getSnapshot());
    };
    poll();
    const timer = window.setInterval(poll, 200);
    return () => {
      window.clearInterval(timer);
    };
  }, [visible, getSnapshot]);

  if (!visible) return null;

  const fps = snap ? Math.round(snap.fps) : 0;
  const fpsColor =
    fps >= 55 ? 'text-emerald-300' : fps >= 35 ? 'text-amber-300' : 'text-rose-300';
  const p95Color =
    !snap || snap.p95FrameMs <= 20
      ? 'text-emerald-300'
      : snap.p95FrameMs <= 33
      ? 'text-amber-300'
      : 'text-rose-300';

  const drawCallsColor =
    !snap || snap.drawCalls < 100
      ? 'text-emerald-300'
      : snap.drawCalls <= 130
      ? 'text-amber-300'
      : 'text-rose-300';

  return (
    <div
      data-testid="perf-profiler-3d"
      aria-label="3D performance profiler"
      className="pointer-events-none fixed bottom-9 right-2.5 z-[60] w-60 rounded-md bg-slate-950/88 border border-white/15 px-2.5 py-2 font-mono text-[10px] leading-tight text-slate-200 tabular-nums shadow-md select-none"
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-1 mb-1.5">
        <span className="font-bold tracking-wide text-cyan-300 uppercase">
          {snap?.worldEngineV2 ? 'World V2 Perf' : '3D Profiler'}
        </span>
        <span className="text-[9px] text-slate-400">
          {snap
            ? `${snap.graphicsPreset.toUpperCase()} · ${snap.pixelRatio.toFixed(2)}x · ${snap.cameraMode}`
            : 'Shift+F'}
        </span>
      </div>

      {!snap ? (
        <div className="text-slate-400 text-[10px]">Active in 3D view (Shift+F to hide)</div>
      ) : (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">FPS / JS / p95</span>
            <span>
              <span className={`font-bold ${fpsColor}`}>{fps}</span>
              <span className="text-slate-500"> · </span>
              <span className="text-slate-100">{formatMs(snap.avgFrameMs)}ms</span>
              <span className="text-slate-500"> · </span>
              <span className={`font-semibold ${p95Color}`}>{formatMs(snap.p95FrameMs)}ms</span>
            </span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">Calls / Tris</span>
            <span className="text-slate-100">
              <span className={`font-bold ${drawCallsColor}`}>{snap.drawCalls}</span>
              {snap.worldEngineV2 && <span className="text-slate-500 text-[9px]">/100</span>}
              <span className="text-slate-500"> · </span>
              <span>{formatTris(snap.triangles)}</span>
            </span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">Tex / Geo Mem</span>
            <span className="text-slate-200">
              {snap.textures} <span className="text-slate-500">/</span> {snap.geometries}
            </span>
          </div>

          {snap.worldEngineV2 && (
            <div
              data-testid="v2-perf-telemetry"
              className="border-t border-cyan-500/20 pt-1 mt-1 space-y-0.5 text-[9.5px]"
            >
              <div className="flex items-center justify-between">
                <span className="text-slate-400">LOD 0 / 1 / 2</span>
                <span className="text-cyan-200 font-semibold">
                  {snap.v2Lod0Chunks} / {snap.v2Lod1Chunks} / {snap.v2Lod2Chunks}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Worker Q / Run</span>
                <span>
                  <span className={snap.v2QueuedChunks > 0 ? 'text-amber-200' : 'text-emerald-300'}>
                    {snap.v2QueuedChunks}
                  </span>
                  <span className="text-slate-500"> / </span>
                  <span>{snap.v2InFlightChunks}</span>
                  <span className="text-slate-500 text-[9px]">
                    {' '}({snap.v2TotalBuilt}↑ {snap.v2TotalEvicted}↓)
                  </span>
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Towns / Bldgs</span>
                <span className="text-slate-100">
                  {snap.v2TownChunks} ch · {snap.v2BuildingCount}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Fol / Grass DC</span>
                <span className="text-slate-200">
                  {snap.v2FoliageDrawCalls}+{snap.v2GrassDrawCalls}
                  <span className="text-slate-500 text-[9px]">
                    {' '}({formatTris(snap.v2FoliageInstances)} / {formatTris(snap.v2GrassTufts)})
                  </span>
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">DEM / RoadY / Off</span>
                <span className={snap.v2DemCalibrated ? 'text-slate-200' : 'text-amber-200'}>
                  {snap.v2DemY !== null ? snap.v2DemY.toFixed(1) : '--'}
                  <span className="text-slate-500"> / </span>
                  {snap.v2RoadY !== null ? snap.v2RoadY.toFixed(1) : '--'}
                  <span className="text-slate-500"> / </span>
                  {snap.v2DemCalibrated
                    ? `${snap.v2DemOffsetM >= 0 ? '+' : ''}${snap.v2DemOffsetM.toFixed(1)}m`
                    : 'cal…'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Clim</span>
                <span className="text-emerald-200">{snap.v2ClimateText}</span>
              </div>
            </div>
          )}

          <div className="border-t border-white/10 pt-1 mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[9.5px]">
            <div className="flex justify-between">
              <span className="text-slate-400">pack</span>
              <span>{formatMs(snap.packMs)}ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">peloton</span>
              <span>{formatMs(snap.pelotonMs)}ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">clutter</span>
              <span>{formatMs(snap.clutterMs)}ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">terrain</span>
              <span>{formatMs(snap.terrainMs)}ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">webgl (gpu)</span>
              <span className="text-cyan-200">{formatMs(snap.webglRenderMs)}ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">hud2d</span>
              <span>{formatMs(snap.hud2dMs)}ms</span>
            </div>
            <div className="col-span-2 flex justify-between border-t border-white/5 pt-0.5 mt-0.5">
              <span className="text-slate-400">cpu (non-gl)</span>
              <span className="text-slate-200">
                {formatMs(
                  snap.packMs + snap.pelotonMs + snap.clutterMs + snap.terrainMs + snap.hud2dMs
                )}
                ms
              </span>
            </div>
          </div>

          <div className="border-t border-white/10 pt-1 mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[9.5px]">
            <div className="flex justify-between">
              <span className="text-slate-400">p3 ovlp</span>
              <span>{snap.pass3Overlaps}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">p4b / cap</span>
              <span>
                {snap.pass4bCorrections}
                <span className="text-slate-500">/</span>
                <span className={snap.pass4bCapHits > 0 ? 'text-amber-300' : ''}>
                  {snap.pass4bCapHits}
                </span>
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Δlat max</span>
              <span className={snap.maxLatJumpM > 0.08 ? 'text-rose-300' : ''}>
                {snap.maxLatJumpM.toFixed(3)}m
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Δlon max</span>
              <span className={snap.maxLongJumpM > 0.12 ? 'text-rose-300' : ''}>
                {snap.maxLongJumpM.toFixed(3)}m
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
