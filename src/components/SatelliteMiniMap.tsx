/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CourseRoute, PelotonGroup, RiderState } from '../game/types.ts';
import type { MiniMapOrientationMode, MiniMapZoomMode } from '../game/hudDisplayPrefs.ts';
import {
  esriSatelliteUrl,
  sharedEsriSatelliteTilePool,
} from '../game/render3d/demGridSampler3d.ts';
import {
  MINI_MAP_ZOOM_CONFIGS,
  buildFallbackMiniMapCourseData,
  buildMiniMapCourseDataFromSpline,
  buildMiniMapGroupMarkers,
  buildMiniMapTeammateMarkers,
  clampMarkerToCanvasBorder,
  computeMiniMapViewportTransform,
  computeVisibleSatelliteTiles,
  dampAngleRad,
  projectWorldToMiniMapPx,
  sampleMiniMapCoursePose,
  type MiniMapCourseData,
  type MiniMapGroupRole,
  type MiniMapSplineLike,
} from '../game/miniMapGeometry.ts';

export interface SatelliteMiniMapProps {
  route: CourseRoute;
  spline: MiniMapSplineLike | null;
  player: RiderState;
  allRiders: ReadonlyArray<RiderState>;
  groups: ReadonlyArray<PelotonGroup>;
  protectedLeaderId?: string | null;
  orientation: MiniMapOrientationMode;
  zoomMode: MiniMapZoomMode;
  smallScreenMode?: boolean;
  onToggleOrientation: () => void;
  onToggleZoom: () => void;
  onHide: () => void;
}

const GROUP_ROLE_STYLE: Record<
  MiniMapGroupRole,
  { fill: string; stroke: string; labelColor: string }
> = {
  lead: { fill: '#00E5FF', stroke: '#070B14', labelColor: '#00E5FF' },
  peloton: { fill: '#F8FAFC', stroke: '#070B14', labelColor: '#F8FAFC' },
  chase: { fill: '#F59E0B', stroke: '#070B14', labelColor: '#FCD34D' },
  dropped: { fill: '#94A3B8', stroke: '#070B14', labelColor: '#CBD5E1' },
  'player-group': {
    fill: 'rgba(255, 215, 0, 0.28)',
    stroke: 'rgba(255, 215, 0, 0.72)',
    labelColor: '#FFD700',
  },
};

function drawCheckeredFinishFlag(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.translate(cx, cy);

  ctx.beginPath();
  ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.92)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FFD700';
  ctx.stroke();

  const cell = 3;
  const startX = -cell * 1.5;
  const startY = -cell;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#FFFFFF' : '#0F172A';
      ctx.fillRect(startX + col * cell, startY + row * cell, cell, cell);
    }
  }
  ctx.restore();
}

function drawPlayerChevron(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rotationRad: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);

  ctx.beginPath();
  ctx.moveTo(0, -8.5);
  ctx.lineTo(6.2, 6.2);
  ctx.lineTo(0, 3.2);
  ctx.lineTo(-6.2, 6.2);
  ctx.closePath();

  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = '#070B14';
  ctx.stroke();

  ctx.fillStyle = '#FFD700';
  ctx.fill();

  ctx.lineWidth = 0.9;
  ctx.strokeStyle = '#FEF08A';
  ctx.stroke();
  ctx.restore();
}

function drawTeammateDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  jerseyColor: string,
  isProtectedLeader: boolean
): void {
  const r = isProtectedLeader ? 5.0 : 3.8;
  ctx.save();
  ctx.translate(cx, cy);

  if (isProtectedLeader) {
    ctx.beginPath();
    ctx.arc(0, 0, r + 2.6, 0, Math.PI * 2);
    ctx.strokeStyle = '#FFD700';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r, 0);
  ctx.lineTo(0, r);
  ctx.lineTo(-r, 0);
  ctx.closePath();

  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#070B14';
  ctx.stroke();

  ctx.fillStyle = jerseyColor;
  ctx.fill();

  ctx.lineWidth = 1.1;
  ctx.strokeStyle = isProtectedLeader ? '#FFD700' : '#FFFFFF';
  ctx.stroke();
  ctx.restore();
}

function drawOffscreenEdgePip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRad: number,
  fill: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.beginPath();
  ctx.moveTo(4.2, 0);
  ctx.lineTo(-2.8, -3.2);
  ctx.lineTo(-2.8, 3.2);
  ctx.closePath();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = '#070B14';
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawTopoFallbackGrid(
  ctx: CanvasRenderingContext2D,
  widthPx: number,
  heightPx: number,
  anchorX: number,
  anchorY: number,
  pxPerMeter: number,
  gridStepM: number,
  centerX: number,
  centerZ: number,
  mapRotationRad: number
): void {
  ctx.fillStyle = '#0B1220';
  ctx.fillRect(0, 0, widthPx, heightPx);

  ctx.save();
  ctx.translate(anchorX, anchorY);
  ctx.rotate(mapRotationRad);
  ctx.scale(pxPerMeter, pxPerMeter);
  ctx.translate(-centerX, -centerZ);

  const worldRadius =
    (Math.hypot(widthPx, heightPx) / Math.max(1e-5, pxPerMeter)) * 0.65;
  const startX = Math.floor((centerX - worldRadius) / gridStepM) * gridStepM;
  const endX = Math.ceil((centerX + worldRadius) / gridStepM) * gridStepM;
  const startZ = Math.floor((centerZ - worldRadius) / gridStepM) * gridStepM;
  const endZ = Math.ceil((centerZ + worldRadius) / gridStepM) * gridStepM;

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
  ctx.lineWidth = 1 / Math.max(1e-5, pxPerMeter);
  ctx.beginPath();
  for (let gx = startX; gx <= endX; gx += gridStepM) {
    ctx.moveTo(gx, startZ);
    ctx.lineTo(gx, endZ);
  }
  for (let gz = startZ; gz <= endZ; gz += gridStepM) {
    ctx.moveTo(startX, gz);
    ctx.lineTo(endX, gz);
  }
  ctx.stroke();
  ctx.restore();

  // Subtle concentric distance rings around player anchor
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  const ringStepPx = Math.max(22, gridStepM * pxPerMeter);
  const maxRingPx = Math.hypot(widthPx, heightPx) * 0.85;
  for (let r = ringStepPx; r < maxRingPx; r += ringStepPx) {
    ctx.beginPath();
    ctx.arc(anchorX, anchorY, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export const SatelliteMiniMap: React.FC<SatelliteMiniMapProps> = React.memo(
  function SatelliteMiniMap({
    route,
    spline,
    player,
    allRiders,
    groups,
    protectedLeaderId,
    orientation,
    zoomMode,
    smallScreenMode = false,
    onToggleOrientation,
    onToggleZoom,
    onHide,
  }) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const smoothedBearingRef = useRef<number | null>(null);
    const lastRenderTimeMsRef = useRef<number>(0);
    const lastFetchTimeMsRef = useRef<number>(0);
    const [tileRevision, setTileRevision] = useState(0);
    const [northDegDisplay, setNorthDegDisplay] = useState(0);
    const lastNorthDegRef = useRef<number>(0);
    const [mapSize, setMapSize] = useState<{ width: number; height: number }>(() => ({
      width: smallScreenMode ? 272 : 304,
      height: smallScreenMode ? 84 : 124,
    }));

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const syncSize = (w: number, h: number) => {
        const rw = Math.max(120, Math.round(w));
        const rh = Math.max(64, Math.round(h));
        setMapSize((prev) =>
          prev.width === rw && prev.height === rh ? prev : { width: rw, height: rh }
        );
      };
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        syncSize(rect.width, rect.height);
      }
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            syncSize(cr.width, cr.height);
          }
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, []);

    const widthPx = mapSize.width;
    const heightPx = mapSize.height;
    const totalDistanceM = Math.max(100, (route?.totalDistanceKm ?? 10) * 1000);
    const zoomConfig = MINI_MAP_ZOOM_CONFIGS[zoomMode] ?? MINI_MAP_ZOOM_CONFIGS.local;

    const courseData: MiniMapCourseData = useMemo(() => {
      if (spline) {
        return buildMiniMapCourseDataFromSpline(spline, totalDistanceM);
      }
      return buildFallbackMiniMapCourseData(totalDistanceM);
    }, [spline, totalDistanceM]);

    // Subscribe to shared Esri satellite tile pool so tiles streamed by 3D terrain repaint immediately
    useEffect(() => {
      let pendingRaf: number | null = null;
      const unsub = sharedEsriSatelliteTilePool.subscribe(() => {
        if (pendingRaf !== null) return;
        pendingRaf = window.requestAnimationFrame(() => {
          pendingRaf = null;
          setTileRevision((prev) => prev + 1);
        });
      });
      return () => {
        unsub();
        if (pendingRaf !== null) {
          window.cancelAnimationFrame(pendingRaf);
        }
      };
    }, []);

    // Reset smoothed heading on route change so the first frame snaps cleanly
    useEffect(() => {
      smoothedBearingRef.current = null;
    }, [courseData]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const backingW = Math.round(widthPx * dpr);
      const backingH = Math.round(heightPx * dpr);
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
      }

      const nowMs = performance.now();
      const dtSec =
        lastRenderTimeMsRef.current > 0
          ? Math.min(0.25, Math.max(0.008, (nowMs - lastRenderTimeMsRef.current) / 1000))
          : 0.05;
      lastRenderTimeMsRef.current = nowMs;

      const playerPose = sampleMiniMapCoursePose(courseData, player.distance);
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (smoothedBearingRef.current === null || prefersReducedMotion) {
        smoothedBearingRef.current = playerPose.bearingRad;
      } else {
        smoothedBearingRef.current = dampAngleRad(
          smoothedBearingRef.current,
          playerPose.bearingRad,
          dtSec,
          7.5
        );
      }

      const activeBearingRad =
        orientation === 'heading-up' ? smoothedBearingRef.current : playerPose.bearingRad;

      const transform = computeMiniMapViewportTransform({
        playerX: playerPose.x,
        playerZ: playerPose.z,
        bearingRad: activeBearingRad,
        orientation,
        zoomMode,
        viewportSizePx: heightPx,
        viewportWidthPx: widthPx,
        viewportHeightPx: heightPx,
      });

      const nextNorthDeg = Math.round((transform.northNeedleRotationRad * 180) / Math.PI);
      if (Math.abs(nextNorthDeg - lastNorthDegRef.current) >= 2) {
        lastNorthDegRef.current = nextNorthDeg;
        setNorthDegDisplay(nextNorthDeg);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Backdrop: Topographic grid fallback first (guaranteed instant frame-1 visual)
      drawTopoFallbackGrid(
        ctx,
        widthPx,
        heightPx,
        transform.anchorPxX,
        transform.anchorPxY,
        transform.pxPerMeter,
        zoomConfig.scaleBarMeters,
        transform.centerX,
        transform.centerZ,
        transform.mapRotationRad
      );

      // 2. Satellite imagery layer (shared directly with 3D terrain tile pool)
      if (courseData.hasRealGeo) {
        let drawnAnyTile = false;
        const missingRequests: Array<{ key: string; url: string }> = [];

        ctx.save();
        ctx.translate(transform.anchorPxX, transform.anchorPxY);
        ctx.rotate(transform.mapRotationRad);
        ctx.scale(transform.pxPerMeter, transform.pxPerMeter);
        ctx.translate(-transform.centerX, -transform.centerZ);
        ctx.imageSmoothingEnabled = true;

        const overlapM = 0.75 / Math.max(1e-5, transform.pxPerMeter);

        for (let lIdx = 0; lIdx < zoomConfig.drawZoomLayers.length; lIdx++) {
          const z = zoomConfig.drawZoomLayers[lIdx];
          const tiles = computeVisibleSatelliteTiles({
            centerX: transform.centerX,
            centerZ: transform.centerZ,
            spanMeters: zoomConfig.spanMeters,
            zoom: z,
            originLat: courseData.originLat,
            originLon: courseData.originLon,
            cosMeanLat: courseData.cosMeanLat,
            viewportWidthPx: widthPx,
            viewportHeightPx: heightPx,
          });

          for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
            const tile = tiles[tIdx];
            const img = sharedEsriSatelliteTilePool.get(tile.key);
            if (img) {
              const w = tile.worldMaxX - tile.worldMinX;
              const h = tile.worldMaxZ - tile.worldMinZ;
              ctx.drawImage(
                img,
                tile.worldMinX - overlapM,
                tile.worldMinZ - overlapM,
                w + overlapM * 2,
                h + overlapM * 2
              );
              drawnAnyTile = true;
            } else if (
              z === zoomConfig.targetTileZoom &&
              !sharedEsriSatelliteTilePool.has(tile.key)
            ) {
              missingRequests.push({
                key: tile.key,
                url: esriSatelliteUrl(tile.z, tile.wrappedTx, tile.ty),
              });
            }
          }
        }
        ctx.restore();

        // Subtle darkening scrim over bright satellite imagery so the white road & markers pop cleanly
        if (drawnAnyTile) {
          ctx.fillStyle = 'rgba(7, 11, 20, 0.18)';
          ctx.fillRect(0, 0, widthPx, heightPx);
        }

        // Queue deduplicated fetch only for missing target-zoom tiles (throttled every 250ms)
        if (missingRequests.length > 0 && nowMs - lastFetchTimeMsRef.current >= 250) {
          lastFetchTimeMsRef.current = nowMs;
          void sharedEsriSatelliteTilePool.fetchAll(missingRequests);
        }
      }

      // 3. Course road polyline in world-meter space: dark casing + crisp white road ribbon
      const pts = courseData.points;
      if (pts.length >= 2) {
        const roadLineWidthPx = zoomMode === 'local' ? 3.2 : 2.5;
        const casingWidthPx = roadLineWidthPx + 2.4;
        const invScale = 1 / Math.max(1e-5, transform.pxPerMeter);

        let splitIdx = 0;
        let lo = 0;
        let hi = pts.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (pts[mid].distM <= player.distance) lo = mid;
          else hi = mid;
        }
        splitIdx = lo;

        ctx.save();
        ctx.translate(transform.anchorPxX, transform.anchorPxY);
        ctx.rotate(transform.mapRotationRad);
        ctx.scale(transform.pxPerMeter, transform.pxPerMeter);
        ctx.translate(-transform.centerX, -transform.centerZ);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].z);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].z);
        }
        ctx.strokeStyle = 'rgba(7, 11, 20, 0.88)';
        ctx.lineWidth = casingWidthPx * invScale;
        ctx.stroke();

        if (splitIdx > 0 || player.distance > pts[0].distM) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].z);
          for (let i = 1; i <= splitIdx; i++) {
            ctx.lineTo(pts[i].x, pts[i].z);
          }
          ctx.lineTo(playerPose.x, playerPose.z);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.56)';
          ctx.lineWidth = (roadLineWidthPx - 0.4) * invScale;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.moveTo(playerPose.x, playerPose.z);
        for (let i = splitIdx + 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].z);
        }
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = roadLineWidthPx * invScale;
        ctx.stroke();
        ctx.restore();
      }

      // 4. Finish line marker (when within canvas or within 2.5km offscreen edge pip)
      const finishPx = projectWorldToMiniMapPx(courseData.finishX, courseData.finishZ, transform);
      const finishEdge = clampMarkerToCanvasBorder(
        finishPx.px,
        finishPx.py,
        transform.anchorPxX,
        transform.anchorPxY,
        widthPx,
        11,
        heightPx
      );
      if (!finishEdge.isOffscreen) {
        drawCheckeredFinishFlag(ctx, finishPx.px, finishPx.py);
      } else if (totalDistanceM - player.distance <= 2500) {
        drawOffscreenEdgePip(ctx, finishEdge.x, finishEdge.y, finishEdge.angleRad, '#FFD700');
      }

      // 5. Race Group Dots (breakaways ahead, peloton, chase, dropped behind)
      const groupMarkers = buildMiniMapGroupMarkers({
        groups,
        allRiders,
        player,
        courseData,
      });

      for (let i = groupMarkers.length - 1; i >= 0; i--) {
        const gm = groupMarkers[i];
        const pt = projectWorldToMiniMapPx(gm.x, gm.z, transform);
        const style = GROUP_ROLE_STYLE[gm.role];
        const edge = clampMarkerToCanvasBorder(
          pt.px,
          pt.py,
          transform.anchorPxX,
          transform.anchorPxY,
          widthPx,
          8,
          heightPx
        );

        if (gm.role === 'player-group') {
          if (!edge.isOffscreen) {
            ctx.beginPath();
            ctx.arc(pt.px, pt.py, Math.max(7.5, gm.radiusPx + 2.5), 0, Math.PI * 2);
            ctx.fillStyle = style.fill;
            ctx.fill();
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = style.stroke;
            ctx.stroke();
          }
          continue;
        }

        if (edge.isOffscreen) {
          drawOffscreenEdgePip(ctx, edge.x, edge.y, edge.angleRad, style.fill);
          continue;
        }

        ctx.beginPath();
        ctx.arc(pt.px, pt.py, gm.radiusPx, 0, Math.PI * 2);
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = style.stroke;
        ctx.stroke();
        ctx.fillStyle = style.fill;
        ctx.fill();

        const distFromPlayerPx = Math.hypot(
          pt.px - transform.anchorPxX,
          pt.py - transform.anchorPxY
        );
        if (distFromPlayerPx >= 18) {
          ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textBaseline = 'middle';
          const labelOnLeft = pt.px > widthPx - 36;
          ctx.textAlign = labelOnLeft ? 'right' : 'left';
          const tx = labelOnLeft ? pt.px - gm.radiusPx - 3 : pt.px + gm.radiusPx + 3;
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = 'rgba(7, 11, 20, 0.92)';
          ctx.strokeText(gm.label, tx, pt.py);
          ctx.fillStyle = style.labelColor;
          ctx.fillText(gm.label, tx, pt.py);
        }
      }

      // 6. Teammate diamonds (with protected leader L1 gold halo)
      const teammateMarkers = buildMiniMapTeammateMarkers({
        allRiders,
        player,
        courseData,
        protectedLeaderId,
      });

      for (let i = 0; i < teammateMarkers.length; i++) {
        const tm = teammateMarkers[i];
        const pt = projectWorldToMiniMapPx(tm.x, tm.z, transform);
        if (pt.px < 4 || pt.px > widthPx - 4 || pt.py < 4 || pt.py > heightPx - 4) {
          if (tm.isProtectedLeader) {
            const edge = clampMarkerToCanvasBorder(
              pt.px,
              pt.py,
              transform.anchorPxX,
              transform.anchorPxY,
              widthPx,
              9,
              heightPx
            );
            drawOffscreenEdgePip(ctx, edge.x, edge.y, edge.angleRad, '#FFD700');
          }
          continue;
        }
        drawTeammateDiamond(ctx, pt.px, pt.py, tm.jerseyColor, tm.isProtectedLeader);
      }

      // 7. Player directional arrow always on top
      drawPlayerChevron(
        ctx,
        transform.anchorPxX,
        transform.anchorPxY,
        transform.playerArrowRotationRad
      );

      ctx.restore();
    }, [
      courseData,
      player,
      allRiders,
      groups,
      protectedLeaderId,
      orientation,
      zoomMode,
      zoomConfig,
      widthPx,
      heightPx,
      totalDistanceM,
      tileRevision,
    ]);

    const scaleBarWidthPx = Math.max(
      24,
      Math.min(widthPx - 96, Math.round((zoomConfig.scaleBarMeters / zoomConfig.spanMeters) * heightPx))
    );

    return (
      <div
        ref={containerRef}
        data-testid="hud-satellite-minimap"
        data-orientation={orientation}
        data-zoom={zoomMode}
        data-has-geo={courseData.hasRealGeo ? 'true' : 'false'}
        aria-label="Course mini-map"
        className="pointer-events-auto relative w-full h-full rounded-lg overflow-hidden bg-slate-950/85 border border-white/15 shadow-lg backdrop-blur-sm select-none"
      >
        <canvas
          ref={canvasRef}
          width={widthPx}
          height={heightPx}
          className="block w-full h-full"
        />

        {/* Top control scrim: Orientation (HDG / N), Zoom (LOCAL / WIDE), Hide */}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between px-1.5 py-1 bg-gradient-to-b from-slate-950/85 via-slate-950/45 to-transparent">
          <button
            type="button"
            data-testid="minimap-orientation-toggle"
            onClick={onToggleOrientation}
            title={
              orientation === 'heading-up'
                ? 'Heading-Up mode — click to switch to North-Up'
                : 'North-Up mode — click to switch to Heading-Up'
            }
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/80 hover:bg-slate-900 border border-white/15 hover:border-[#00E5FF]/80 text-[10px] font-mono font-bold text-slate-100 cursor-pointer whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#00E5FF]"
          >
            <span
              aria-hidden="true"
              style={{
                transform: `rotate(${orientation === 'heading-up' ? northDegDisplay : 0}deg)`,
              }}
              className="inline-flex items-center justify-center w-3 h-3 text-[9px] leading-none text-rose-400 transition-transform duration-150"
            >
              ▲
            </span>
            <span>{orientation === 'heading-up' ? 'HDG' : 'N'}</span>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="minimap-zoom-toggle"
              onClick={onToggleZoom}
              title={
                zoomMode === 'local'
                  ? 'Local zoom (~650m vertical) — click for Wide tactical zoom (~2.2km vertical)'
                  : 'Wide tactical zoom (~2.2km vertical) — click for Local corner zoom (~650m vertical)'
              }
              className="px-1.5 py-0.5 rounded bg-slate-950/80 hover:bg-slate-900 border border-white/15 hover:border-[#FFD700]/80 text-[10px] font-mono font-bold text-[#00E5FF] tabular-nums cursor-pointer whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#FFD700]"
            >
              {zoomMode === 'local' ? 'LOCAL' : 'WIDE'}
            </button>
            <button
              type="button"
              data-testid="minimap-close-btn"
              onClick={onHide}
              aria-label="Hide mini-map"
              title="Hide Mini-Map [G]"
              className="w-5 h-5 flex items-center justify-center rounded bg-slate-950/80 hover:bg-slate-900 border border-white/15 hover:border-white/40 text-[11px] leading-none font-mono text-slate-300 hover:text-white cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            >
              ×
            </button>
          </div>
        </div>

        {/* Bottom-left dynamic scale bar (keeps bottom-right corner clear for optional FPS badge) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-start px-2 pb-1.5 pt-3 bg-gradient-to-t from-slate-950/80 via-slate-950/25 to-transparent">
          <div className="flex flex-col items-start gap-0.5">
            <span
              data-testid="minimap-scale-label"
              className="text-[9.5px] font-mono font-semibold text-slate-200 leading-none tabular-nums drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]"
            >
              {zoomConfig.scaleBarLabel}
            </span>
            <span
              aria-hidden="true"
              style={{ width: `${scaleBarWidthPx}px` }}
              className="block h-[4px] border-b-[1.5px] border-l-[1.5px] border-r-[1.5px] border-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]"
            />
          </div>
        </div>
      </div>
    );
  }
);
