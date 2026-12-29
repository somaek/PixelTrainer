/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { RiderState, PelotonGroup, CourseSector, TacticalRole, CourseRoute } from '../game/types.ts';
import {
  COURSE_SECTORS,
  TRACK_TOTAL_DISTANCE_KM,
  getActiveRoute,
  generateElevationProfileRange,
  computeRollingProfileZoomRange,
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
} from '../game/track.ts';
import { resolveCourseFeedStations } from '../game/nutrition.ts';
import { resolveRouteBanners, KOM_CATEGORY_LABELS } from '../game/stageRace.ts';
import { buildProfileGradientStops } from '../game/gradientColors.ts';
import {
  ROAD_SURFACE_STRIP_STYLE,
  clipNonTarmacSurfaceSegments,
  extractNonTarmacSurfaceSegments,
  type ClippedNonTarmacSurfaceSegment,
} from '../game/courseProfileGeometry.ts';

interface StaticProfileStop {
  offsetPercent: string | number;
  color: string;
}

const StaticElevationDefs = React.memo(function StaticElevationDefs({
  gradientStops,
  paddingX,
  svgWidth,
}: {
  gradientStops: StaticProfileStop[];
  paddingX: number;
  svgWidth: number;
}) {
  return (
    <defs>
      <linearGradient
        id="profileFillSpectrum"
        gradientUnits="userSpaceOnUse"
        x1={paddingX}
        y1="0"
        x2={svgWidth - paddingX}
        y2="0"
      >
        {gradientStops.map((stop, idx) => (
          <stop
            key={`f-${idx}`}
            offset={`${stop.offsetPercent}%`}
            stopColor={stop.color}
            stopOpacity="0.48"
          />
        ))}
      </linearGradient>

      <linearGradient id="profileVerticalFade" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="#020617" stopOpacity="0" />
        <stop offset="85%" stopColor="#020617" stopOpacity="0.18" />
        <stop offset="100%" stopColor="#020617" stopOpacity="0.38" />
      </linearGradient>

      <linearGradient
        id="profileStrokeSpectrum"
        gradientUnits="userSpaceOnUse"
        x1={paddingX}
        y1="0"
        x2={svgWidth - paddingX}
        y2="0"
      >
        {gradientStops.map((stop, idx) => (
          <stop
            key={`s-${idx}`}
            offset={`${stop.offsetPercent}%`}
            stopColor={stop.color}
          />
        ))}
      </linearGradient>
    </defs>
  );
});

const StaticElevationBackdrop = React.memo(function StaticElevationBackdrop({
  gridElevations,
  paddingX,
  svgWidth,
  svgHeight,
  paddingTop,
  paddingBottom,
  minEle,
  maxEle,
}: {
  gridElevations: number[];
  paddingX: number;
  svgWidth: number;
  svgHeight: number;
  paddingTop: number;
  paddingBottom: number;
  minEle: number;
  maxEle: number;
}) {
  const range = Math.max(20, maxEle - minEle);
  const plotH = Math.max(8, svgHeight - paddingTop - paddingBottom);
  return (
    <>
      {gridElevations.map((ele) => {
        const y = svgHeight - paddingBottom - ((ele - minEle) / range) * plotH;
        return (
          <g key={`grid-${ele}`}>
            <line
              x1={paddingX}
              y1={y}
              x2={svgWidth - paddingX}
              y2={y}
              stroke="rgba(148, 163, 184, 0.28)"
              strokeDasharray="3 3"
            />
            <text
              x={paddingX - 5}
              y={y + 3.5}
              fill="#cbd5e1"
              paintOrder="stroke"
              stroke="rgba(2, 6, 23, 0.85)"
              strokeWidth="2.5"
              fontSize="10"
              textAnchor="end"
              fontFamily="monospace"
            >
              {ele}m
            </text>
          </g>
        );
      })}
    </>
  );
});

const StaticElevationPathsAndSurface = React.memo(function StaticElevationPathsAndSurface({
  fillPath,
  linePath,
  visibleSurfaceSegments,
  paddingX,
  svgWidth,
  svgHeight,
  paddingBottom,
  viewStartKm,
  viewSpanKm,
}: {
  fillPath: string;
  linePath: string;
  visibleSurfaceSegments: ClippedNonTarmacSurfaceSegment[];
  paddingX: number;
  svgWidth: number;
  svgHeight: number;
  paddingBottom: number;
  viewStartKm: number;
  viewSpanKm: number;
}) {
  const plotW = svgWidth - paddingX * 2;
  const toSvgX = (km: number) => paddingX + ((km - viewStartKm) / viewSpanKm) * plotW;
  return (
    <>
      {/* Gradient-Colored Elevation Area and Stroke with contrast dark halo */}
      <path d={fillPath} fill="url(#profileFillSpectrum)" />
      <path d={fillPath} fill="url(#profileVerticalFade)" />
      <path
        d={linePath}
        fill="none"
        stroke="rgba(2, 6, 23, 0.72)"
        strokeWidth="4.4"
        strokeLinejoin="round"
      />
      <path d={linePath} fill="none" stroke="url(#profileStrokeSpectrum)" strokeWidth="2.6" strokeLinejoin="round" />

      {/* Profile Baseline & Bottom Road Surface Strip (Pavé Cobbles & Sterrato Gravel) */}
      <line
        x1={paddingX}
        y1={svgHeight - paddingBottom}
        x2={svgWidth - paddingX}
        y2={svgHeight - paddingBottom}
        stroke="rgba(148, 163, 184, 0.45)"
        strokeWidth="1"
      />
      {visibleSurfaceSegments.map((seg, idx) => {
        const rawX1 = toSvgX(seg.startKm);
        const rawX2 = toSvgX(seg.endKm);
        const width = Math.max(3, rawX2 - rawX1);
        const x = Math.max(paddingX, Math.min(svgWidth - paddingX - width, rawX1));
        const surfaceStyle = ROAD_SURFACE_STRIP_STYLE[seg.roadType];
        return (
          <rect
            key={`surface-strip-${seg.roadType}-${idx}`}
            data-testid={`elevation-surface-${seg.roadType}`}
            x={x}
            y={svgHeight - paddingBottom + 1.5}
            width={width}
            height={5}
            fill={surfaceStyle.stripColor}
            stroke="#070B14"
            strokeWidth="0.6"
          >
            <title>
              {`${surfaceStyle.label}: ${seg.originalStartKm.toFixed(1)}–${seg.originalEndKm.toFixed(1)} km`}
            </title>
          </rect>
        );
      })}
    </>
  );
});

const StaticElevationAxisLabels = React.memo(function StaticElevationAxisLabels({
  paddingX,
  svgWidth,
  svgHeight,
  viewStartKm,
  viewEndKm,
  viewSpanKm,
}: {
  paddingX: number;
  svgWidth: number;
  svgHeight: number;
  viewStartKm: number;
  viewEndKm: number;
  viewSpanKm: number;
}) {
  const plotW = svgWidth - paddingX * 2;
  const toSvgX = (km: number) => paddingX + ((km - viewStartKm) / viewSpanKm) * plotW;
  const formatAxisKm = (km: number) => (km <= 0.01 ? '0 km' : `${km.toFixed(1)} km`);
  return (
    <>
      <text
        x={paddingX}
        y={svgHeight - 4}
        fill="#cbd5e1"
        paintOrder="stroke"
        stroke="rgba(2, 6, 23, 0.85)"
        strokeWidth="2.5"
        fontSize="10"
        fontFamily="monospace"
      >
        {formatAxisKm(viewStartKm)}
      </text>
      <text
        x={toSvgX(viewStartKm + viewSpanKm * 0.33)}
        y={svgHeight - 4}
        fill="#cbd5e1"
        paintOrder="stroke"
        stroke="rgba(2, 6, 23, 0.85)"
        strokeWidth="2.5"
        fontSize="10"
        textAnchor="middle"
        fontFamily="monospace"
      >
        {(viewStartKm + viewSpanKm * 0.33).toFixed(1)} km
      </text>
      <text
        x={toSvgX(viewStartKm + viewSpanKm * 0.67)}
        y={svgHeight - 4}
        fill="#cbd5e1"
        paintOrder="stroke"
        stroke="rgba(2, 6, 23, 0.85)"
        strokeWidth="2.5"
        fontSize="10"
        textAnchor="middle"
        fontFamily="monospace"
      >
        {(viewStartKm + viewSpanKm * 0.67).toFixed(1)} km
      </text>
      <text
        x={svgWidth - paddingX}
        y={svgHeight - 4}
        fill="#fde047"
        paintOrder="stroke"
        stroke="rgba(2, 6, 23, 0.85)"
        strokeWidth="2.5"
        fontSize="10"
        textAnchor="end"
        fontFamily="monospace"
      >
        {viewEndKm.toFixed(1)} km
      </text>
    </>
  );
});

interface ElevationMapProps {
  playerRider: RiderState;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  activeSector: CourseSector;
  onSetTargetPower?: (watts: number) => void;
  onSetTacticalRole?: (role: TacticalRole) => void;
  pacingPlans?: Record<string, { targetWatts: number; role: TacticalRole }>;
  onUpdatePacingPlan?: (sectorId: string, watts: number, role: TacticalRole) => void;
  route?: CourseRoute;
}

export const InteractiveElevationMap: React.FC<ElevationMapProps> = ({
  playerRider,
  allRiders,
  activeSector,
  route,
}) => {
  const currentRoute = route || getActiveRoute();
  const totalKm = currentRoute.totalDistanceKm || TRACK_TOTAL_DISTANCE_KM;
  const sectors = currentRoute.sectors || COURSE_SECTORS;

  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [isZoomed, setIsZoomed] = useState<boolean>(false);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const [chartSize, setChartSize] = useState<{ width: number; height: number }>({
    width: 920,
    height: 114,
  });

  useEffect(() => {
    setIsZoomed(false);
    setHoveredKm(null);
  }, [currentRoute.id]);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;
    const syncSize = (w: number, h: number) => {
      const rw = Math.max(240, Math.round(w));
      const rh = Math.max(56, Math.round(h));
      setChartSize((prev) => (prev.width === rw && prev.height === rh ? prev : { width: rw, height: rh }));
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

  const quantizedPlayerKm = Math.round((playerRider.distance / 1000) / 0.02) * 0.02;
  const rollingZoomRange = useMemo(
    () => computeRollingProfileZoomRange(quantizedPlayerKm, totalKm, 2, 3),
    [quantizedPlayerKm, totalKm]
  );

  const viewStartKm = isZoomed ? rollingZoomRange.startKm : 0;
  const viewEndKm = isZoomed ? rollingZoomRange.endKm : totalKm;
  const viewSpanKm = Math.max(0.1, viewEndKm - viewStartKm);

  // Sample high-resolution elevation profile strictly across the visible [viewStartKm, viewEndKm] window
  const profilePoints = useMemo(
    () => generateElevationProfileRange(currentRoute, viewStartKm, viewEndKm, 180),
    [currentRoute, viewStartKm, viewEndKm]
  );

  const svgWidth = Math.max(240, Math.round(chartSize.width));
  const svgHeight = Math.max(56, Math.round(chartSize.height));
  const paddingX = 46;
  const paddingTop = svgHeight <= 84 ? 18 : 24;
  const paddingBottom = 20;

  const { minEle, maxEle } = useMemo(() => {
    if (profilePoints.length === 0) {
      return { minEle: 0, maxEle: 100 };
    }
    const rawMin = Math.min(...profilePoints.map((p) => p.elevationM));
    const rawMax = Math.max(...profilePoints.map((p) => p.elevationM));
    const rawSpan = rawMax - rawMin;
    const minSpan = isZoomed ? 25 : 40;
    const paddedMin = rawMin - Math.max(8, rawSpan * 0.12);
    const paddedMax = Math.max(paddedMin + minSpan, rawMax + Math.max(12, rawSpan * 0.18));
    return {
      minEle: Math.floor(paddedMin / 10) * 10,
      maxEle: Math.ceil(paddedMax / 10) * 10,
    };
  }, [profilePoints, isZoomed]);

  const getSvgX = (km: number) => {
    return paddingX + ((km - viewStartKm) / viewSpanKm) * (svgWidth - paddingX * 2);
  };

  const getSvgY = (eleM: number) => {
    const range = Math.max(20, maxEle - minEle);
    const fraction = (eleM - minEle) / range;
    return svgHeight - paddingBottom - fraction * Math.max(8, svgHeight - paddingTop - paddingBottom);
  };

  // Dynamic interior elevation grid lines scaling with live container height
  const gridElevations = useMemo(() => {
    const span = maxEle - minEle;
    const chartPlotH = Math.max(20, svgHeight - paddingTop - paddingBottom);
    const maxLines = Math.max(2, Math.min(7, Math.floor(chartPlotH / 26)));
    const candidateSteps = [10, 20, 25, 50, 100, 200, 250, 500];
    let step = candidateSteps[candidateSteps.length - 1];
    for (const s of candidateSteps) {
      if (span / s <= maxLines + 0.5) {
        step = s;
        break;
      }
    }
    const levels: number[] = [];
    const first = Math.ceil((minEle + step * 0.35) / step) * step;
    for (let ele = first; ele < maxEle - step * 0.2; ele += step) {
      levels.push(ele);
      if (levels.length >= maxLines) break;
    }
    return levels;
  }, [minEle, maxEle, svgHeight, paddingTop, paddingBottom]);

  // Build SVG path strings cleanly at native container resolution
  const linePath = useMemo(() => {
    return profilePoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(p.elevationM).toFixed(1)}`)
      .join(' ');
  }, [profilePoints, minEle, maxEle, viewStartKm, viewEndKm, svgWidth, svgHeight, paddingX, paddingTop, paddingBottom]);

  const fillPath = useMemo(() => {
    if (!linePath) return '';
    const baseLine = getSvgY(minEle);
    return `${linePath} L ${getSvgX(viewEndKm).toFixed(1)} ${baseLine.toFixed(1)} L ${getSvgX(viewStartKm).toFixed(1)} ${baseLine.toFixed(1)} Z`;
  }, [linePath, viewStartKm, viewEndKm, minEle, svgWidth, svgHeight, paddingX, paddingTop, paddingBottom]);

  const gradientStops = useMemo(() => {
    const relativePoints = profilePoints.map((p) => ({
      distanceKm: p.distanceKm - viewStartKm,
      gradient: p.gradient,
    }));
    return buildProfileGradientStops(relativePoints, viewSpanKm);
  }, [profilePoints, viewStartKm, viewSpanKm]);

  const feedStationsKm = useMemo(
    () => resolveCourseFeedStations(currentRoute),
    [currentRoute]
  );

  const routeBanners = useMemo(
    () => resolveRouteBanners(currentRoute),
    [currentRoute]
  );

  const playerKm = playerRider.distance / 1000;
  const playerSvgX = getSvgX(playerKm);
  const playerEle = getElevationAtDistance(playerRider.distance, currentRoute);
  const playerSvgY = getSvgY(playerEle);

  const visibleSectors = useMemo(
    () => sectors.filter((sec) => sec.endKm > viewStartKm && sec.startKm < viewEndKm),
    [sectors, viewStartKm, viewEndKm]
  );

  const nonTarmacSegments = useMemo(
    () => extractNonTarmacSurfaceSegments(sectors, totalKm),
    [sectors, totalKm]
  );

  const visibleSurfaceSegments = useMemo(
    () => clipNonTarmacSurfaceSegments(nonTarmacSegments, viewStartKm, viewEndKm),
    [nonTarmacSegments, viewStartKm, viewEndKm]
  );

  const hasCobbles = useMemo(
    () => nonTarmacSegments.some((seg) => seg.roadType === 'cobbles'),
    [nonTarmacSegments]
  );

  const hasSterrato = useMemo(
    () => nonTarmacSegments.some((seg) => seg.roadType === 'sterrato'),
    [nonTarmacSegments]
  );

  const hasRibinou = useMemo(
    () => nonTarmacSegments.some((seg) => seg.roadType === 'ribinou'),
    [nonTarmacSegments]
  );

  const hasVisibleCobbles = useMemo(
    () => visibleSurfaceSegments.some((seg) => seg.roadType === 'cobbles'),
    [visibleSurfaceSegments]
  );

  const hasVisibleSterrato = useMemo(
    () => visibleSurfaceSegments.some((seg) => seg.roadType === 'sterrato'),
    [visibleSurfaceSegments]
  );

  const hasVisibleRibinou = useMemo(
    () => visibleSurfaceSegments.some((seg) => seg.roadType === 'ribinou'),
    [visibleSurfaceSegments]
  );

  // Hover data
  const hoverData = useMemo(() => {
    if (hoveredKm === null) return null;
    const distanceM = hoveredKm * 1000;
    const ele = getElevationAtDistance(distanceM, currentRoute);
    const grad = getGradientAtDistance(distanceM, currentRoute);
    const sector = getSectorAtDistance(distanceM, currentRoute);
    const roadType = sector?.roadType || 'tarmac';
    return {
      km: hoveredKm,
      ele: Math.round(ele),
      grade: Math.round(grad * 1000) / 10,
      sectorName: sector?.name,
      roadType,
      surfaceStyle: ROAD_SURFACE_STRIP_STYLE[roadType],
    };
  }, [hoveredKm, currentRoute]);

  return (
    <div
      data-testid="elevation-profile-container"
      className="group bg-slate-950/64 border border-white/10 rounded-lg p-1 text-slate-100 flex flex-col h-full overflow-hidden shadow-lg"
    >
      {/* Simplified Click-to-Zoom SVG Elevation Chart */}
      <div
        ref={chartContainerRef}
        data-testid="elevation-profile-chart"
        className={`relative w-full bg-transparent overflow-hidden flex-1 min-h-0 ${
          isZoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
        }`}
      >
        <svg
          data-testid="elevation-profile-svg"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="block w-full h-full select-none"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const clickX = e.clientX - rect.left;
            const plotW = Math.max(1, svgWidth - paddingX * 2);
            const fraction = Math.max(0, Math.min(1, (clickX - paddingX) / plotW));
            const km = viewStartKm + fraction * viewSpanKm;
            setHoveredKm(Math.round(km * 10) / 10);
          }}
          onMouseLeave={() => setHoveredKm(null)}
          onClick={() => setIsZoomed((prev) => !prev)}
        >
          <StaticElevationDefs
            gradientStops={gradientStops}
            paddingX={paddingX}
            svgWidth={svgWidth}
          />

          {/* Dynamic elevation grid lines */}
          <StaticElevationBackdrop
            gridElevations={gridElevations}
            paddingX={paddingX}
            svgWidth={svgWidth}
            svgHeight={svgHeight}
            paddingTop={paddingTop}
            paddingBottom={paddingBottom}
            minEle={minEle}
            maxEle={maxEle}
          />

          {/* Visible sector dividers */}
          {visibleSectors.map((sec) => {
            const clampedStart = Math.max(viewStartKm, sec.startKm);
            const x1 = getSvgX(clampedStart);
            const hasLeftBoundary = sec.startKm > viewStartKm + 0.001;
            if (!hasLeftBoundary) return null;
            return (
              <line
                key={sec.id}
                x1={x1}
                y1={paddingTop}
                x2={x1}
                y2={svgHeight - paddingBottom}
                stroke="#64748b"
                strokeOpacity="0.65"
                strokeWidth="1"
              />
            );
          })}

          {/* Rolling 5km zoom preview window (-2km to +3km, clamped to course bounds) */}
          {!isZoomed && totalKm > 5 && (() => {
            const rx1 = getSvgX(rollingZoomRange.startKm);
            const rx2 = getSvgX(rollingZoomRange.endKm);
            return (
              <rect
                data-testid="elevation-rolling-zoom-preview"
                x={rx1}
                y={paddingTop - 4}
                width={Math.max(2, rx2 - rx1)}
                height={Math.max(4, svgHeight - paddingTop - paddingBottom + 6)}
                fill="rgba(245, 158, 11, 0.14)"
                stroke="#f59e0b"
                strokeOpacity="0.65"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            );
          })()}

          <StaticElevationPathsAndSurface
            fillPath={fillPath}
            linePath={linePath}
            visibleSurfaceSegments={visibleSurfaceSegments}
            paddingX={paddingX}
            svgWidth={svgWidth}
            svgHeight={svgHeight}
            paddingBottom={paddingBottom}
            viewStartKm={viewStartKm}
            viewSpanKm={viewSpanKm}
          />

          {/* Finish Line (only when finish falls in visible range) */}
          {totalKm >= viewStartKm - 0.01 && totalKm <= viewEndKm + 0.01 && (() => {
            const rawFinY = getSvgY(getElevationAtDistance(totalKm * 1000, currentRoute)) - 6;
            const finY = Math.max(18, Math.min(svgHeight - paddingBottom - 2, rawFinY));
            return (
              <g transform={`translate(${getSvgX(totalKm)}, ${finY})`}>
                <rect x="-42" y="-14" width="42" height="14" fill="#f59e0b" rx="2" stroke="#000000" strokeWidth="1" />
                <text x="-21" y="-4" fill="#000000" fontSize="9.5" fontWeight="bold" textAnchor="middle" fontFamily="monospace">
                  FIN
                </text>
              </g>
            );
          })()}

          {/* Competitor & Teammate dots within visible range */}
          {allRiders
            .filter((r) => {
              if (r.isPlayer) return false;
              const rKm = r.distance / 1000;
              return rKm >= viewStartKm && rKm <= viewEndKm;
            })
            .map((r) => {
              const rKm = r.distance / 1000;
              const rx = getSvgX(rKm);
              const rEle = getElevationAtDistance(r.distance, currentRoute);
              const ry = getSvgY(rEle);
              const isTeammate = Boolean(r.isUserTeam);
              return (
                <circle
                  key={r.id}
                  cx={rx}
                  cy={ry}
                  r={isTeammate ? '3.8' : '2.7'}
                  fill={r.jerseyColor}
                  stroke={isTeammate ? '#38bdf8' : '#0f172a'}
                  strokeWidth={isTeammate ? '1.4' : '0.9'}
                  opacity={isTeammate ? '1' : '0.85'}
                />
              );
            })}

          {/* Player Pin */}
          {playerKm >= viewStartKm - 0.05 && playerKm <= viewEndKm + 0.05 && (() => {
            const safeLabelY = Math.max(12 - playerSvgY, -13);
            return (
              <g transform={`translate(${playerSvgX}, ${playerSvgY})`}>
                <circle cx="0" cy="0" r="5" fill="#2563eb" stroke="#ffffff" strokeWidth="1.6" />
                <polygon points="0,-5 3.5,-10 -3.5,-10" fill="#fbbf24" stroke="#78350f" strokeWidth="0.9" />
                <text
                  x="0"
                  y={safeLabelY}
                  fill="#fef08a"
                  paintOrder="stroke"
                  stroke="rgba(2, 6, 23, 0.9)"
                  strokeWidth="2.5"
                  fontSize="9.5"
                  fontWeight="bold"
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  YOU
                </text>
              </g>
            );
          })()}

          {/* Multi-Lap Boundary Markers (L2, L3, ...) */}
          {currentRoute.lapCount &&
            currentRoute.lapCount > 1 &&
            Array.from({ length: currentRoute.lapCount - 1 }, (_, idx) => {
              const lapNum = idx + 2;
              const lapKm =
                currentRoute.singleLapDistanceKm && currentRoute.singleLapDistanceKm > 0
                  ? currentRoute.singleLapDistanceKm
                  : currentRoute.totalDistanceKm / currentRoute.lapCount!;
              const markerKm = lapKm * (idx + 1);
              if (markerKm < viewStartKm || markerKm > viewEndKm) return null;
              const lx = getSvgX(markerKm);
              return (
                <g key={`lap-mark-${lapNum}`} opacity={0.82}>
                  <line
                    x1={lx}
                    y1={paddingTop}
                    x2={lx}
                    y2={svgHeight - paddingBottom}
                    stroke="#38bdf8"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={lx}
                    y={paddingTop + 10}
                    fill="#7dd3fc"
                    fontSize="9.5"
                    fontWeight="bold"
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    {`L${lapNum}`}
                  </text>
                  <title>{`Start of Lap ${lapNum} (${markerKm.toFixed(1)} km)`}</title>
                </g>
              );
            })}

          {/* Feed Zone Station Pins within visible range */}
          {feedStationsKm
            .filter((fsKm) => fsKm >= viewStartKm && fsKm <= viewEndKm)
            .map((fsKm, idx) => {
              const fx = getSvgX(fsKm);
              const fEle = getElevationAtDistance(fsKm * 1000, currentRoute);
              const fy = getSvgY(fEle);
              const isCleared = playerKm >= fsKm;
              const boxY = Math.max(3, fy - 20);
              return (
                <g key={`fz-${fsKm}-${idx}`} opacity={isCleared ? 0.45 : 0.96}>
                  <line
                    x1={fx}
                    y1={paddingTop}
                    x2={fx}
                    y2={svgHeight - paddingBottom}
                    stroke="#facc15"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={fx}
                    cy={fy}
                    r="3.5"
                    fill={isCleared ? '#fef08a' : '#facc15'}
                    stroke="#713f12"
                    strokeWidth="1"
                  />
                  <rect
                    x={fx - 17}
                    y={boxY}
                    width="34"
                    height="13"
                    rx="2"
                    fill="#facc15"
                    stroke="#0f172a"
                    strokeWidth="0.9"
                  />
                  <text
                    x={fx}
                    y={boxY + 9.5}
                    fill="#0f172a"
                    fontSize="8.5"
                    fontWeight="bold"
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    FEED
                  </text>
                  <title>{`Feed Zone at ${fsKm.toFixed(1)} km (+1 Gel)`}</title>
                </g>
              );
            })}

          {/* KOM & Intermediate Sprint Banner Pins within visible range */}
          {routeBanners
            .filter((b) => b.distanceKm >= viewStartKm && b.distanceKm <= viewEndKm)
            .map((b, idx) => {
              const bx = getSvgX(b.distanceKm);
              const bEle = getElevationAtDistance(b.distanceKm * 1000, currentRoute);
              const by = getSvgY(bEle);
              const isCleared = playerKm >= b.distanceKm;
              const isKom = b.type === 'kom';
              const tag = isKom
                ? b.category
                  ? KOM_CATEGORY_LABELS[b.category].toUpperCase()
                  : 'KOM'
                : 'SPR';
              const boxY = Math.max(2, by - 32);
              return (
                <g key={`banner-${b.id}-${idx}`} opacity={isCleared ? 0.45 : 0.96}>
                  <line
                    x1={bx}
                    y1={paddingTop}
                    x2={bx}
                    y2={svgHeight - paddingBottom}
                    stroke={isKom ? '#ef4444' : '#22c55e'}
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                  <circle
                    cx={bx}
                    cy={by}
                    r="3.5"
                    fill={isKom ? '#dc2626' : '#16a34a'}
                    stroke="#ffffff"
                    strokeWidth="1"
                  />
                  <rect
                    x={bx - 19}
                    y={boxY}
                    width="38"
                    height="13"
                    rx="2"
                    fill={isKom ? '#dc2626' : '#16a34a'}
                    stroke="#ffffff"
                    strokeWidth="0.8"
                  />
                  <text
                    x={bx}
                    y={boxY + 9.5}
                    fill="#ffffff"
                    fontSize="8.5"
                    fontWeight="bold"
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    {tag}
                  </text>
                  <title>
                    {`${isKom ? `KOM (${tag})` : 'Sprint'}: ${b.name} at ${b.distanceKm.toFixed(1)} km`}
                  </title>
                </g>
              );
            })}

          {/* Dynamic Axis Labels */}
          <StaticElevationAxisLabels
            paddingX={paddingX}
            svgWidth={svgWidth}
            svgHeight={svgHeight}
            viewStartKm={viewStartKm}
            viewEndKm={viewEndKm}
            viewSpanKm={viewSpanKm}
          />
        </svg>

        {/* Compact Zoom / Gradient & Surface Key Corner Overlay (hidden by default, fades in on hover) */}
        <div
          data-testid="elevation-zoom-indicator"
          className={`absolute top-1 left-1 bg-slate-950/78 text-slate-200 text-[10px] font-mono px-1.5 py-0.5 border border-white/15 rounded pointer-events-none flex items-center gap-1.5 tabular-nums transition-opacity duration-200 ${
            isZoomed ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {isZoomed ? (
            <>
              <span className="text-[#FFD700] font-bold">
                ZOOMED {viewSpanKm.toFixed(1)}km ({viewStartKm.toFixed(1)}–{viewEndKm.toFixed(1)} km) · Click for full
              </span>
              {(hasVisibleCobbles || hasVisibleSterrato || hasVisibleRibinou) && (
                <>
                  <span className="text-slate-500">·</span>
                  {hasVisibleCobbles && (
                    <span className="inline-flex items-center gap-0.5 text-slate-200">
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.cobbles.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.cobbles.shortLabel}</span>
                    </span>
                  )}
                  {hasVisibleSterrato && (
                    <span className="inline-flex items-center gap-0.5 text-amber-300">
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.sterrato.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.sterrato.shortLabel}</span>
                    </span>
                  )}
                  {hasVisibleRibinou && (
                    <span className="inline-flex items-center gap-0.5 text-lime-300">
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.ribinou.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.ribinou.shortLabel}</span>
                    </span>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-0.5">
                <span className="w-2 h-2 bg-sky-400 inline-block" />
                <span>Desc</span>
              </span>
              <span className="inline-flex items-center gap-0.5">
                <span className="w-2 h-2 bg-green-500 inline-block" />
                <span>Flat</span>
              </span>
              <span className="inline-flex items-center gap-0.5">
                <span className="w-2 h-2 bg-yellow-400 inline-block" />
                <span>Mod</span>
              </span>
              <span className="inline-flex items-center gap-0.5">
                <span className="w-2 h-2 bg-red-500 inline-block" />
                <span>Steep</span>
              </span>
              {(hasCobbles || hasSterrato || hasRibinou) && (
                <>
                  <span className="text-slate-500">·</span>
                  {hasCobbles && (
                    <span
                      data-testid="elevation-legend-cobbles"
                      className="inline-flex items-center gap-0.5 text-slate-200"
                    >
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.cobbles.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.cobbles.shortLabel}</span>
                    </span>
                  )}
                  {hasSterrato && (
                    <span
                      data-testid="elevation-legend-sterrato"
                      className="inline-flex items-center gap-0.5 text-amber-300"
                    >
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.sterrato.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.sterrato.shortLabel}</span>
                    </span>
                  )}
                  {hasRibinou && (
                    <span
                      data-testid="elevation-legend-ribinou"
                      className="inline-flex items-center gap-0.5 text-lime-300"
                    >
                      <span
                        className="w-2.5 h-1.5 inline-block border border-black/40"
                        style={{ backgroundColor: ROAD_SURFACE_STRIP_STYLE.ribinou.stripColor }}
                      />
                      <span>{ROAD_SURFACE_STRIP_STYLE.ribinou.shortLabel}</span>
                    </span>
                  )}
                </>
              )}
              <span className="text-slate-400 hidden sm:inline">· Click to zoom sectors</span>
            </>
          )}
        </div>

        {/* Hover Readout Tooltip */}
        {hoverData && (
          <div className="absolute top-1 right-1 bg-slate-950/72 text-[#FFD700] text-[11px] font-mono px-1.5 py-0.5 border border-white/15 rounded pointer-events-none shadow-sm tabular-nums">
            <span className="text-[#00E5FF]">{hoverData.km.toFixed(1)}km</span> · <span>{hoverData.ele}m</span> ·{' '}
            <span className={hoverData.grade > 5 ? 'text-red-400 font-bold' : hoverData.grade < 0 ? 'text-sky-400' : 'text-emerald-400'}>
              {hoverData.grade > 0 ? `+${hoverData.grade}` : hoverData.grade}%
            </span>
            {hoverData.sectorName && <span className="text-slate-400"> · {hoverData.sectorName}</span>}
            {hoverData.roadType !== 'tarmac' && (
              <>
                <span className="text-slate-500"> · </span>
                <span className="font-bold" style={{ color: hoverData.surfaceStyle.textColor }}>
                  {hoverData.surfaceStyle.label}
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

