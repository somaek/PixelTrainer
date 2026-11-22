/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import { RiderState, PelotonGroup, CourseSector, TacticalRole, CourseRoute } from '../game/types.ts';
import {
  COURSE_SECTORS,
  TRACK_TOTAL_DISTANCE_KM,
  getActiveRoute,
  generateElevationProfile,
  getElevationAtDistance,
  getGradientAtDistance,
} from '../game/track.ts';
import { resolveCourseFeedStations } from '../game/nutrition.ts';
import { resolveRouteBanners, KOM_CATEGORY_LABELS } from '../game/stageRace.ts';
import { buildProfileGradientStops } from '../game/gradientColors.ts';
import { getCrrForRoadType, getRoadSurfaceLabel } from '../game/physics.ts';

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
  const [selectedSectorId, setSelectedSectorId] = useState<string>(activeSector.id);

  // Generate SVG path for the elevation profile
  const profilePoints = useMemo(() => generateElevationProfile(currentRoute, 180), [currentRoute]);

  const svgWidth = 920;
  const svgHeight = 110;
  const paddingX = 35;
  const paddingTop = 16;
  const paddingBottom = 16;

  const minEle = useMemo(() => {
    const rawMin = Math.min(...profilePoints.map((p) => p.elevationM));
    return Math.floor(rawMin / 20) * 20 - 10;
  }, [profilePoints]);

  const maxEle = useMemo(() => {
    const rawMax = Math.max(...profilePoints.map((p) => p.elevationM));
    return Math.ceil(rawMax / 20) * 20 + 20;
  }, [profilePoints]);

  const getSvgX = (km: number) => {
    return paddingX + (km / totalKm) * (svgWidth - paddingX * 2);
  };

  const getSvgY = (eleM: number) => {
    const range = Math.max(20, maxEle - minEle);
    const fraction = (eleM - minEle) / range;
    return svgHeight - paddingBottom - fraction * (svgHeight - paddingTop - paddingBottom);
  };

  // Build SVG path strings
  const linePath = useMemo(() => {
    return profilePoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(p.elevationM).toFixed(1)}`)
      .join(' ');
  }, [profilePoints, minEle, maxEle, totalKm]);

  const fillPath = useMemo(() => {
    const baseLine = getSvgY(minEle);
    return `${linePath} L ${getSvgX(totalKm)} ${baseLine} L ${getSvgX(0)} ${baseLine} Z`;
  }, [linePath, totalKm, minEle]);

  const gradientStops = useMemo(
    () => buildProfileGradientStops(profilePoints, totalKm),
    [profilePoints, totalKm]
  );

  // Selected sector details
  const selectedSector = sectors.find((s) => s.id === selectedSectorId) || activeSector;
  const selectedSurfaceLabel = getRoadSurfaceLabel(selectedSector.roadType);
  const selectedSurfaceCrr = getCrrForRoadType(selectedSector.roadType);

  const feedStationsKm = useMemo(
    () => resolveCourseFeedStations(currentRoute),
    [currentRoute]
  );

  const routeBanners = useMemo(
    () => resolveRouteBanners(currentRoute),
    [currentRoute]
  );

  const playerKm = playerRider.distance / 1000;
  const nextFeedKm = feedStationsKm.find((km) => km > playerKm) ?? null;
  const playerSvgX = getSvgX(playerKm);
  const playerEle = getElevationAtDistance(playerRider.distance, currentRoute);
  const playerSvgY = getSvgY(playerEle);

  // Hover data
  const hoverData = useMemo(() => {
    if (hoveredKm === null) return null;
    const distanceM = hoveredKm * 1000;
    const ele = getElevationAtDistance(distanceM, currentRoute);
    const grad = getGradientAtDistance(distanceM, currentRoute);
    return {
      km: hoveredKm,
      ele: Math.round(ele),
      grade: Math.round(grad * 1000) / 10,
    };
  }, [hoveredKm, currentRoute]);

  return (
    <div className="pixel-box p-1.5 sm:p-2 bg-amber-50 rounded-none text-stone-900 flex flex-col justify-between h-full overflow-hidden">
      {/* Header bar */}
      <div className="flex items-center justify-between gap-1 border-b border-amber-900/60 pb-1 mb-1 flex-shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="font-pixel text-xs text-amber-950 flex items-center gap-1 whitespace-nowrap">
            <span className="inline-block w-2 h-2 bg-amber-600 border border-amber-950"></span>
            COURSE ELEVATION
          </span>
          <span className="text-[11px] text-amber-800 font-mono truncate max-w-md tabular-nums">
            {totalKm}km · +{currentRoute.totalAscentMeters}m D+
            {feedStationsKm.length > 0 && (
              <>
                {' · '}
                <span className="text-amber-700 font-bold">
                  {nextFeedKm !== null
                    ? `Next Feed: ${nextFeedKm.toFixed(1)}km`
                    : `${feedStationsKm.length} Feed Zone${feedStationsKm.length > 1 ? 's' : ''} cleared`}
                </span>
              </>
            )}
            {' · '}
            {currentRoute.name}
          </span>
        </div>

        {/* Sector Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto text-[11px] font-mono">
          {sectors.map((s) => {
            const isCurrent = activeSector.id === s.id;
            const isSelected = selectedSectorId === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setSelectedSectorId(s.id)}
                className={`px-1.5 py-0.5 text-[11px] font-bold transition-all whitespace-nowrap shrink-0 ${
                  isSelected
                    ? 'bg-amber-800 text-amber-100 border border-amber-950 shadow-xs'
                    : isCurrent
                    ? 'bg-amber-200 text-amber-900 border border-amber-700'
                    : 'bg-amber-100/80 text-amber-800 hover:bg-amber-200 border border-amber-300'
                }`}
                title={`${s.name} (${s.startKm}-${s.endKm}km)`}
              >
                {s.category === 'cat2' ? '🏔️ Cat 2' : s.category === 'cat1' || s.category === 'hc' ? '🏔️ Climbs' : s.name.split(' ')[0]}
                {isCurrent && <span className="ml-0.5 text-emerald-700 font-black">●</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* SVG Elevation Chart */}
      <div className="relative w-full bg-stone-900 border border-amber-950 overflow-hidden cursor-crosshair flex-1 min-h-[50px]">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full h-full select-none"
          preserveAspectRatio="none"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const clickX = e.clientX - rect.left;
            const fraction = Math.max(0, Math.min(1, (clickX - (paddingX / svgWidth) * rect.width) / (((svgWidth - paddingX * 2) / svgWidth) * rect.width)));
            setHoveredKm(Math.round(fraction * totalKm * 10) / 10);
          }}
          onMouseLeave={() => setHoveredKm(null)}
          onClick={() => {
            if (hoveredKm !== null) {
              const matched = sectors.find((s) => hoveredKm >= s.startKm && hoveredKm <= s.endKm);
              if (matched) setSelectedSectorId(matched.id);
            }
          }}
        >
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
                  stopOpacity="0.42"
                />
              ))}
            </linearGradient>

            <linearGradient id="profileVerticalFade" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#0f172a" stopOpacity="0" />
              <stop offset="85%" stopColor="#0f172a" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#0f172a" stopOpacity="0.55" />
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

          {/* Grid lines */}
          <line x1={paddingX} y1={getSvgY(200)} x2={svgWidth - paddingX} y2={getSvgY(200)} stroke="#334155" strokeDasharray="3 3" />
          <line x1={paddingX} y1={getSvgY(320)} x2={svgWidth - paddingX} y2={getSvgY(320)} stroke="#334155" strokeDasharray="3 3" />
          <line x1={paddingX} y1={getSvgY(450)} x2={svgWidth - paddingX} y2={getSvgY(450)} stroke="#334155" strokeDasharray="3 3" />

          {/* Sector Highlight Range */}
          {sectors.map((sec) => {
            const x1 = getSvgX(sec.startKm);
            const x2 = getSvgX(sec.endKm);
            const isHighlight = sec.id === selectedSectorId;
            return (
              <g key={sec.id}>
                {isHighlight && (
                  <rect
                    x={x1}
                    y={paddingTop - 4}
                    width={x2 - x1}
                    height={svgHeight - paddingTop - paddingBottom + 8}
                    fill="rgba(245, 158, 11, 0.20)"
                    stroke="#f59e0b"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                )}
                <line x1={x1} y1={paddingTop} x2={x1} y2={svgHeight - paddingBottom} stroke="#475569" strokeWidth="1" />
              </g>
            );
          })}

          {/* Gradient-Colored Elevation Area and Stroke */}
          <path d={fillPath} fill="url(#profileFillSpectrum)" />
          <path d={fillPath} fill="url(#profileVerticalFade)" />
          <path d={linePath} fill="none" stroke="url(#profileStrokeSpectrum)" strokeWidth="2.6" strokeLinejoin="round" />

          {/* Finish Line */}
          <g transform={`translate(${getSvgX(totalKm)}, ${getSvgY(getElevationAtDistance(totalKm * 1000, currentRoute)) - 6})`}>
            <rect x="-26" y="-12" width="26" height="11" fill="#f59e0b" rx="1.5" stroke="#000000" strokeWidth="0.8" />
            <text x="-13" y="-3.5" fill="#000000" fontSize="7" fontWeight="bold" textAnchor="middle" fontFamily="monospace">
              🏁 FIN
            </text>
          </g>

          {/* Competitor & Teammate dots */}
          {allRiders
            .filter((r) => !r.isPlayer)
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
                  r={isTeammate ? '3.4' : '2.5'}
                  fill={r.jerseyColor}
                  stroke={isTeammate ? '#38bdf8' : '#0f172a'}
                  strokeWidth={isTeammate ? '1.3' : '0.8'}
                  opacity={isTeammate ? '1' : '0.85'}
                />
              );
            })}

          {/* Player Pin */}
          <g transform={`translate(${playerSvgX}, ${playerSvgY})`}>
            <circle cx="0" cy="0" r="5" fill="#2563eb" stroke="#ffffff" strokeWidth="1.5" />
            <polygon points="0,-5 3,-9 -3,-9" fill="#fbbf24" stroke="#78350f" strokeWidth="0.8" />
            <text x="0" y="-11" fill="#fef08a" fontSize="7.5" fontWeight="bold" textAnchor="middle" fontFamily="monospace">
              YOU
            </text>
          </g>

          {/* Feed Zone Station Pins */}
          {feedStationsKm.map((fsKm, idx) => {
            const fx = getSvgX(fsKm);
            const fEle = getElevationAtDistance(fsKm * 1000, currentRoute);
            const fy = getSvgY(fEle);
            const isCleared = playerKm >= fsKm;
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
                  r="3.2"
                  fill={isCleared ? '#fef08a' : '#facc15'}
                  stroke="#713f12"
                  strokeWidth="1"
                />
                <rect
                  x={fx - 13}
                  y={Math.max(2, fy - 17)}
                  width="26"
                  height="10"
                  rx="1.5"
                  fill="#facc15"
                  stroke="#0f172a"
                  strokeWidth="0.8"
                />
                <text
                  x={fx}
                  y={Math.max(9.5, fy - 9.5)}
                  fill="#0f172a"
                  fontSize="6.5"
                  fontWeight="bold"
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  FEED
                </text>
                <title>{`Feed Zone #${idx + 1} at ${fsKm.toFixed(1)} km (+1 Gel)`}</title>
              </g>
            );
          })}

          {/* KOM & Intermediate Sprint Banner Pins */}
          {routeBanners.map((b, idx) => {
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
                  r="3.2"
                  fill={isKom ? '#dc2626' : '#16a34a'}
                  stroke="#ffffff"
                  strokeWidth="1"
                />
                <rect
                  x={bx - 15}
                  y={Math.max(1, by - 27)}
                  width="30"
                  height="10"
                  rx="1.5"
                  fill={isKom ? '#dc2626' : '#16a34a'}
                  stroke="#ffffff"
                  strokeWidth="0.7"
                />
                <text
                  x={bx}
                  y={Math.max(8.5, by - 19.5)}
                  fill="#ffffff"
                  fontSize="6"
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

          {/* Axis Labels */}
          <text x={paddingX} y={svgHeight - 4} fill="#94a3b8" fontSize="7" fontFamily="monospace">0 km</text>
          <text x={getSvgX(totalKm * 0.33)} y={svgHeight - 4} fill="#94a3b8" fontSize="7" fontFamily="monospace">
            {(totalKm * 0.33).toFixed(0)} km
          </text>
          <text x={getSvgX(totalKm * 0.67)} y={svgHeight - 4} fill="#94a3b8" fontSize="7" fontFamily="monospace">
            {(totalKm * 0.67).toFixed(0)} km
          </text>
          <text x={getSvgX(totalKm) - 26} y={svgHeight - 4} fill="#fde047" fontSize="7" fontFamily="monospace">
            {totalKm.toFixed(1)} km
          </text>
        </svg>

        {/* Gradient Spectrum Key */}
        <div className="absolute top-1 left-1 bg-stone-950/80 text-stone-300 text-[10px] font-mono px-1.5 py-0.5 border border-stone-700/80 pointer-events-none flex items-center gap-1.5">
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
        </div>

        {/* Hover Readout Tooltip */}
        {hoverData && (
          <div className="absolute top-1 right-1 bg-stone-950/90 text-amber-200 text-[11px] font-mono px-1.5 py-0.5 border border-amber-700 pointer-events-none shadow-sm">
            <span>{hoverData.km.toFixed(1)}km</span> · <span>{hoverData.ele}m</span> ·{' '}
            <span className={hoverData.grade > 5 ? 'text-red-400 font-bold' : hoverData.grade < 0 ? 'text-sky-400' : 'text-emerald-400'}>
              {hoverData.grade > 0 ? `+${hoverData.grade}` : hoverData.grade}%
            </span>
          </div>
        )}
      </div>

      {/* Sector & Surface SIM Telemetry Strip */}
      <div
        data-testid="elevation-sector-strip"
        className="mt-1 px-2 py-1 bg-amber-100/90 border border-amber-900 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono flex-shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-pixel text-[10.5px] text-amber-950 uppercase truncate">
            {selectedSector.id === activeSector.id ? '● ACTIVE SECTOR: ' : 'SECTOR: '}
            {selectedSector.name}
          </span>
          <span className="text-[11px] text-amber-900 tabular-nums">
            {selectedSector.startKm.toFixed(1)}–{selectedSector.endKm.toFixed(1)} km
          </span>
        </div>

        <div className="flex items-center gap-3 flex-wrap tabular-nums text-[11px] text-stone-800">
          <span>
            Avg Grade:{' '}
            <strong className="text-amber-950">
              {selectedSector.avgGradient > 0 ? '+' : ''}
              {(selectedSector.avgGradient * 100).toFixed(1)}%
            </strong>{' '}
            (max {(selectedSector.maxGradient * 100).toFixed(1)}%)
          </span>
          <span>
            Surface:{' '}
            <strong className="text-emerald-900">
              {selectedSurfaceLabel} (Crr {selectedSurfaceCrr.toFixed(4)})
            </strong>
          </span>
          <span className="text-stone-600 hidden sm:inline">
            Click profile to inspect sectors · SIM resistance auto-syncs to trainer
          </span>
        </div>
      </div>
    </div>
  );
};
