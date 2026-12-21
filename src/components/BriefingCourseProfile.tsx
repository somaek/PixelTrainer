/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { CourseBanner, CourseRoute, StageTacticalProfile } from '../game/types.ts';
import {
  generateElevationProfileRange,
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
} from '../game/track.ts';
import { buildProfileGradientStops, getGradientSpectrumColor } from '../game/gradientColors.ts';
import { KOM_CATEGORY_LABELS } from '../game/stageRace.ts';
import { getRoadSurfaceLabel } from '../game/physics.ts';
import {
  computeDistanceAxisTicks,
  computeProfileElevationBounds,
  computeStaggeredBannerPins,
  extractNonTarmacSurfaceSegments,
} from '../game/courseProfileGeometry.ts';
import { soundManager } from '../game/audio.ts';

export interface BriefingCourseProfileProps {
  route: CourseRoute;
  banners: CourseBanner[];
  feedStationsKm: number[];
  tacticalProfile: StageTacticalProfile;
  showRaceBanners: boolean;
  highlightedBannerId?: string | null;
  onHoverBanner?: (bannerId: string | null) => void;
}

export const BriefingCourseProfile: React.FC<BriefingCourseProfileProps> = ({
  route,
  banners,
  feedStationsKm,
  tacticalProfile,
  showRaceBanners,
  highlightedBannerId = null,
  onHoverBanner,
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const uniqueGradId = useId().replace(/:/g, '');

  useEffect(() => {
    setHoveredKm(null);
  }, [route.id]);

  const totalKm = Math.max(0.2, route.totalDistanceKm || 1);

  const profilePoints = useMemo(
    () => generateElevationProfileRange(route, 0, totalKm, 200),
    [route, totalKm]
  );

  const { minEle, maxEle, gridElevations } = useMemo(
    () => computeProfileElevationBounds(profilePoints, isExpanded ? 5 : 3),
    [profilePoints, isExpanded]
  );

  const gradientStops = useMemo(
    () => buildProfileGradientStops(profilePoints, totalKm),
    [profilePoints, totalKm]
  );

  const nonTarmacSegments = useMemo(
    () => extractNonTarmacSurfaceSegments(route.sectors, totalKm),
    [route.sectors, totalKm]
  );

  const hasCobbles = useMemo(
    () => nonTarmacSegments.some((s) => s.roadType === 'cobbles'),
    [nonTarmacSegments]
  );
  const hasSterrato = useMemo(
    () => nonTarmacSegments.some((s) => s.roadType === 'sterrato'),
    [nonTarmacSegments]
  );
  const hasRibinou = useMemo(
    () => nonTarmacSegments.some((s) => s.roadType === 'ribinou'),
    [nonTarmacSegments]
  );

  const staggeredPins = useMemo(
    () =>
      showRaceBanners
        ? computeStaggeredBannerPins(banners, totalKm, isExpanded ? 0.11 : 0.085)
        : [],
    [showRaceBanners, banners, totalKm, isExpanded]
  );

  const distanceTicks = useMemo(
    () => computeDistanceAxisTicks(totalKm, isExpanded ? 6 : 5),
    [totalKm, isExpanded]
  );

  // SVG coordinate space
  const svgWidth = 920;
  const svgHeight = isExpanded ? 226 : 120;
  const padLeft = 40;
  const padRight = 18;
  const padTop = isExpanded ? 46 : 30;
  const padBottom = isExpanded ? 28 : 22;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotBottomY = svgHeight - padBottom;
  const plotHeight = Math.max(28, plotBottomY - padTop);

  const getSvgX = (km: number) =>
    padLeft + (Math.max(0, Math.min(totalKm, km)) / totalKm) * plotWidth;

  const getSvgY = (eleM: number) => {
    const span = Math.max(20, maxEle - minEle);
    const frac = Math.max(0, Math.min(1, (eleM - minEle) / span));
    return plotBottomY - frac * plotHeight;
  };

  const linePath = useMemo(() => {
    if (profilePoints.length === 0) return '';
    return profilePoints
      .map(
        (p, idx) =>
          `${idx === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(
            p.elevationM
          ).toFixed(1)}`
      )
      .join(' ');
  }, [profilePoints, minEle, maxEle, totalKm, svgHeight]);

  const fillPath = useMemo(() => {
    if (!linePath) return '';
    return `${linePath} L ${getSvgX(totalKm).toFixed(1)} ${plotBottomY.toFixed(
      1
    )} L ${getSvgX(0).toFixed(1)} ${plotBottomY.toFixed(1)} Z`;
  }, [linePath, totalKm, plotBottomY]);

  // Hover point telemetry
  const hoverData = useMemo(() => {
    if (hoveredKm === null) return null;
    const distM = hoveredKm * 1000;
    const ele = getElevationAtDistance(distM, route);
    const grade = getGradientAtDistance(distM, route);
    const sector = getSectorAtDistance(distM, route);
    return {
      km: hoveredKm,
      ele: Math.round(ele),
      gradePct: Math.round(grade * 1000) / 10,
      gradeColor: getGradientSpectrumColor(grade),
      sectorName: sector.name,
      roadType: sector.roadType || 'tarmac',
      surfaceLabel: getRoadSurfaceLabel(sector.roadType),
      x: getSvgX(hoveredKm),
      y: getSvgY(ele),
    };
  }, [hoveredKm, route, minEle, maxEle, totalKm, svgHeight]);

  const highlightedBanner = useMemo(() => {
    if (!highlightedBannerId || !showRaceBanners) return null;
    return banners.find((b) => b.id === highlightedBannerId) || null;
  }, [highlightedBannerId, showRaceBanners, banners]);

  const hasKeyClimb =
    showRaceBanners &&
    Boolean(tacticalProfile.biggestClimbName) &&
    tacticalProfile.biggestClimbEndKm > tacticalProfile.biggestClimbStartKm + 0.1;

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relSvgX = ((e.clientX - rect.left) / rect.width) * svgWidth;
    const clampedX = Math.max(padLeft, Math.min(svgWidth - padRight, relSvgX));
    const km = ((clampedX - padLeft) / plotWidth) * totalKm;
    setHoveredKm(Math.round(km * 10) / 10);
  };

  return (
    <div
      className="mt-2 pt-2 border-t border-[#2C3B59] select-none"
      data-testid="briefing-course-profile"
    >
      {/* Profile Header Strip: Live Scrub Readout OR Compact Surface/Feature Legend + Expand Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 min-h-[22px]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono tabular-nums min-w-0">
          {hoverData ? (
            <>
              <span className="font-bold text-[#00E5FF]">
                {hoverData.km.toFixed(1)} km
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-100 font-bold">{hoverData.ele}m</span>
              <span className="text-slate-500">·</span>
              <span className="font-bold" style={{ color: hoverData.gradeColor }}>
                {hoverData.gradePct > 0 ? `+${hoverData.gradePct.toFixed(1)}%` : `${hoverData.gradePct.toFixed(1)}%`}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300 truncate max-w-[200px]">
                {hoverData.sectorName}
              </span>
              {hoverData.roadType !== 'tarmac' && (
                <>
                  <span className="text-slate-500">·</span>
                  <span
                    className={
                      hoverData.roadType === 'cobbles'
                        ? 'text-amber-300 font-bold'
                        : hoverData.roadType === 'ribinou'
                        ? 'text-lime-300 font-bold'
                        : 'text-yellow-300 font-bold'
                    }
                  >
                    {hoverData.surfaceLabel}
                  </span>
                </>
              )}
            </>
          ) : highlightedBanner ? (
            <>
              <span
                className={
                  highlightedBanner.type === 'kom'
                    ? 'text-rose-300 font-bold'
                    : 'text-emerald-300 font-bold'
                }
              >
                {highlightedBanner.type === 'kom' ? '🔴 KOM' : '🟢 SPRINT'}: {highlightedBanner.name}
                {highlightedBanner.type === 'kom' && highlightedBanner.category
                  ? ` (${KOM_CATEGORY_LABELS[highlightedBanner.category]})`
                  : ''}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-[#FFD700] font-bold">
                @ {highlightedBanner.distanceKm.toFixed(1)} km
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300">
                {Math.round(getElevationAtDistance(highlightedBanner.distanceKm * 1000, route))}m
              </span>
            </>
          ) : (
            <>
              <span className="font-pixel text-[10px] text-[#00E5FF] tracking-wide">
                COURSE PROFILE
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">Hover to inspect grade &amp; surface</span>
              {hasCobbles && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-amber-300 font-bold">
                    <span className="inline-block w-2.5 h-1.5 bg-amber-500 border border-amber-200/70" />
                    Cobbles
                  </span>
                </>
              )}
              {hasSterrato && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-yellow-300 font-bold">
                    <span className="inline-block w-2.5 h-1.5 bg-yellow-500 border border-yellow-200/70" />
                    Sterrato
                  </span>
                </>
              )}
              {hasRibinou && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-lime-300 font-bold">
                    <span className="inline-block w-2.5 h-1.5 bg-lime-600 border border-lime-200/70" />
                    Ribinou
                  </span>
                </>
              )}
              {hasKeyClimb && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-rose-300">
                    <span className="inline-block w-2.5 h-2 bg-[#E52521]/35 border border-[#E52521]" />
                    Key Climb
                  </span>
                </>
              )}
            </>
          )}
        </div>

        <button
          type="button"
          data-testid="briefing-profile-expand-btn"
          onClick={() => {
            soundManager.playClick();
            setIsExpanded((prev) => !prev);
          }}
          className="px-2 py-0.5 bg-[#161F30] hover:bg-[#243049] border border-[#3A4D73] hover:border-[#00E5FF] text-[10px] font-pixel text-slate-200 hover:text-[#00E5FF] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
        >
          {isExpanded ? '▾ COMPACT PROFILE' : '▴ EXPAND PROFILE'}
        </button>
      </div>

      {/* Interactive SVG Elevation Profile */}
      <div className="relative bg-[#070B14] border border-[#2C3B59] overflow-hidden">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full h-auto block cursor-crosshair"
          role="img"
          aria-label={`Elevation profile for ${route.name}`}
          onMouseMove={handleSvgMouseMove}
          onMouseLeave={() => {
            setHoveredKm(null);
            onHoverBanner?.(null);
          }}
        >
          <defs>
            <linearGradient id={`briefing-grad-${uniqueGradId}`} x1="0%" y1="0%" x2="100%" y2="0%">
              {gradientStops.map((stop, idx) => (
                <stop
                  key={idx}
                  offset={`${stop.offsetPercent}%`}
                  stopColor={stop.color}
                  stopOpacity={0.78}
                />
              ))}
            </linearGradient>
            <linearGradient id={`briefing-fade-${uniqueGradId}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity={0.95} />
              <stop offset="100%" stopColor="#ffffff" stopOpacity={0.22} />
            </linearGradient>
            <mask id={`briefing-mask-${uniqueGradId}`}>
              <path d={fillPath} fill={`url(#briefing-fade-${uniqueGradId})`} />
            </mask>
            <pattern
              id={`cobbles-pat-${uniqueGradId}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
            >
              <rect width="6" height="6" fill="#B45309" />
              <rect x="0" y="0" width="3" height="3" fill="#F59E0B" />
              <rect x="3" y="3" width="3" height="3" fill="#F59E0B" />
            </pattern>
            <pattern
              id={`sterrato-pat-${uniqueGradId}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
            >
              <rect width="6" height="6" fill="#A16207" />
              <circle cx="1.5" cy="2" r="1" fill="#FDE047" />
              <circle cx="4.5" cy="4.5" r="1" fill="#FEF08A" />
            </pattern>
            <pattern
              id={`ribinou-pat-${uniqueGradId}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
            >
              <rect width="6" height="6" fill="#d6c5a3" />
              <rect x="0" y="2" width="6" height="2" fill="#4d7c0f" />
            </pattern>
          </defs>

          {/* Background Elevation Grid Lines */}
          {gridElevations.map((ele) => {
            const y = getSvgY(ele);
            return (
              <g key={ele}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgWidth - padRight}
                  y2={y}
                  stroke="#1E293B"
                  strokeWidth={1}
                  strokeDasharray="3,4"
                />
                <text
                  x={padLeft - 5}
                  y={y + 3}
                  textAnchor="end"
                  fill="#64748B"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  {ele}m
                </text>
              </g>
            );
          })}

          {/* Baseline & Y-axis frame */}
          <line
            x1={padLeft}
            y1={plotBottomY}
            x2={svgWidth - padRight}
            y2={plotBottomY}
            stroke="#334155"
            strokeWidth={1.2}
          />

          {/* Layer 1: Key Climb Shaded Band */}
          {hasKeyClimb && (() => {
            const x1 = getSvgX(tacticalProfile.biggestClimbStartKm);
            const x2 = getSvgX(tacticalProfile.biggestClimbEndKm);
            const width = Math.max(4, x2 - x1);
            return (
              <g data-testid="briefing-profile-key-climb">
                <rect
                  x={x1}
                  y={padTop - 4}
                  width={width}
                  height={plotHeight + 4}
                  fill="#E52521"
                  fillOpacity={0.14}
                  stroke="#E52521"
                  strokeOpacity={0.45}
                  strokeWidth={1}
                  strokeDasharray="3,2"
                />
                {isExpanded && width > 42 && (
                  <text
                    x={x1 + width / 2}
                    y={padTop + 9}
                    textAnchor="middle"
                    fill="#FDA4AF"
                    fontSize="9"
                    fontFamily="monospace"
                    fontWeight="bold"
                  >
                    KEY CLIMB
                  </text>
                )}
              </g>
            );
          })()}

          {/* Layer 1B: Subtle Vertical Surface Shading for Cobbles / Sterrato */}
          {nonTarmacSegments.map((seg, idx) => {
            const x1 = getSvgX(seg.startKm);
            const x2 = getSvgX(seg.endKm);
            const w = Math.max(3, x2 - x1);
            return (
              <rect
                key={`surface-tint-${idx}`}
                x={x1}
                y={padTop}
                width={w}
                height={plotHeight}
                fill={
                  seg.roadType === 'cobbles'
                    ? '#D97706'
                    : seg.roadType === 'ribinou'
                    ? '#65A30D'
                    : '#CA8A04'
                }
                fillOpacity={0.12}
              />
            );
          })}

          {/* Layer 2: Gradient-Colored Elevation Polygon & Crisp Ridge Line */}
          {fillPath && (
            <rect
              x={padLeft}
              y={padTop - 6}
              width={plotWidth}
              height={plotHeight + 10}
              fill={`url(#briefing-grad-${uniqueGradId})`}
              mask={`url(#briefing-mask-${uniqueGradId})`}
            />
          )}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="#F8FAFC"
              strokeWidth={isExpanded ? 2 : 1.75}
              strokeLinejoin="round"
            />
          )}

          {/* Layer 3: Non-Tarmac Surface Baseline Bands (Cobbles & Sterrato / Gravel) */}
          {nonTarmacSegments.map((seg, idx) => {
            const x1 = getSvgX(seg.startKm);
            const x2 = getSvgX(seg.endKm);
            const w = Math.max(4, x2 - x1);
            const isCobble = seg.roadType === 'cobbles';
            const isRibinou = seg.roadType === 'ribinou';
            const patId = isCobble
              ? `cobbles-pat-${uniqueGradId}`
              : isRibinou
              ? `ribinou-pat-${uniqueGradId}`
              : `sterrato-pat-${uniqueGradId}`;
            const accent = isCobble ? '#FCD34D' : isRibinou ? '#BEF264' : '#FEF08A';
            return (
              <g key={`surface-bar-${idx}`} data-testid={`briefing-surface-${seg.roadType}`}>
                <rect
                  x={x1}
                  y={plotBottomY - 5}
                  width={w}
                  height={5}
                  fill={`url(#${patId})`}
                  stroke={accent}
                  strokeWidth={0.75}
                />
                {isExpanded && w >= 42 && (
                  <text
                    x={x1 + w / 2}
                    y={plotBottomY - 8}
                    textAnchor="middle"
                    fill={accent}
                    fontSize="8.5"
                    fontFamily="monospace"
                    fontWeight="bold"
                  >
                    {isCobble ? 'COBBLE' : 'GRAVEL'}
                  </text>
                )}
              </g>
            );
          })}

          {/* Layer 4A: Feed Zone Markers along Baseline */}
          {feedStationsKm.map((km, idx) => {
            const x = getSvgX(km);
            const ele = getElevationAtDistance(km * 1000, route);
            const y = getSvgY(ele);
            return (
              <g key={`feed-${idx}`} data-testid="briefing-profile-feed-marker">
                <line
                  x1={x}
                  y1={y}
                  x2={x}
                  y2={plotBottomY}
                  stroke="#FFD700"
                  strokeOpacity={0.5}
                  strokeWidth={1}
                  strokeDasharray="2,2"
                />
                <circle
                  cx={x}
                  cy={plotBottomY}
                  r={isExpanded ? 4 : 3}
                  fill="#FFD700"
                  stroke="#070B14"
                  strokeWidth={1}
                />
                {isExpanded && (
                  <text
                    x={x}
                    y={plotBottomY - 7}
                    textAnchor="middle"
                    fontSize="9"
                  >
                    🍌
                  </text>
                )}
              </g>
            );
          })}

          {/* Layer 4B: Staggered KOM & Sprint Banner Pins */}
          {staggeredPins.map(({ banner, staggerRow }) => {
            const x = getSvgX(banner.distanceKm);
            const ele = getElevationAtDistance(banner.distanceKm * 1000, route);
            const curveY = getSvgY(ele);
            const isKom = banner.type === 'kom';
            const isHighlighted = highlightedBannerId === banner.id;

            const rowSpacing = isExpanded ? 14 : 11;
            const pinTopY = Math.max(8, 10 + staggerRow * rowSpacing);
            const pinColor = isKom ? '#E52521' : '#10B981';
            const textColor = isKom ? '#FECACA' : '#A7F3D0';
            const badgeText = isKom
              ? banner.category
                ? KOM_CATEGORY_LABELS[banner.category]
                : 'KOM'
              : 'SPR';

            const labelWidth = isExpanded
              ? Math.min(110, Math.max(36, badgeText.length * 6.5 + 32))
              : Math.max(26, badgeText.length * 6 + 10);
            const clampedBoxX = Math.max(
              padLeft + 2,
              Math.min(svgWidth - padRight - labelWidth - 2, x - labelWidth / 2)
            );

            return (
              <g
                key={banner.id}
                data-testid={`briefing-profile-pin-${banner.type}`}
                className="cursor-pointer"
                onMouseEnter={() => onHoverBanner?.(banner.id)}
                onMouseLeave={() => onHoverBanner?.(null)}
              >
                <line
                  x1={x}
                  y1={pinTopY + 10}
                  x2={x}
                  y2={curveY}
                  stroke={pinColor}
                  strokeWidth={isHighlighted ? 2.2 : 1.2}
                  strokeOpacity={isHighlighted ? 1 : 0.78}
                  strokeDasharray={isHighlighted ? undefined : '2,2'}
                />
                <circle
                  cx={x}
                  cy={curveY}
                  r={isHighlighted ? 4.5 : 3}
                  fill={pinColor}
                  stroke="#FFFFFF"
                  strokeWidth={isHighlighted ? 1.6 : 1}
                />
                <rect
                  x={clampedBoxX}
                  y={pinTopY - 2}
                  width={labelWidth}
                  height={isExpanded ? 14 : 12}
                  rx={1.5}
                  fill={isHighlighted ? pinColor : '#0F172A'}
                  stroke={isHighlighted ? '#FFFFFF' : pinColor}
                  strokeWidth={isHighlighted ? 1.4 : 1}
                />
                <text
                  x={clampedBoxX + labelWidth / 2}
                  y={pinTopY + (isExpanded ? 8.2 : 7)}
                  textAnchor="middle"
                  fill={isHighlighted ? '#FFFFFF' : textColor}
                  fontSize={isExpanded ? '8.5' : '7.5'}
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {isExpanded ? `${badgeText} ${banner.distanceKm.toFixed(0)}k` : badgeText}
                </text>
              </g>
            );
          })}

          {/* Finish Flag Marker */}
          <g>
            <line
              x1={getSvgX(totalKm)}
              y1={padTop - 8}
              x2={getSvgX(totalKm)}
              y2={plotBottomY}
              stroke="#FFD700"
              strokeWidth={1.5}
              strokeOpacity={0.75}
            />
            <text
              x={getSvgX(totalKm) - 2}
              y={padTop - 10}
              textAnchor="end"
              fill="#FFD700"
              fontSize="9"
              fontFamily="monospace"
              fontWeight="bold"
            >
              🏁
            </text>
          </g>

          {/* Bottom X-Axis Distance Ticks */}
          {distanceTicks.map((km, idx) => {
            const x = getSvgX(km);
            const anchor =
              idx === 0 ? 'start' : idx === distanceTicks.length - 1 ? 'end' : 'middle';
            return (
              <g key={`tick-${km}`}>
                <line
                  x1={x}
                  y1={plotBottomY}
                  x2={x}
                  y2={plotBottomY + 4}
                  stroke="#475569"
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={svgHeight - 6}
                  textAnchor={anchor}
                  fill="#94A3B8"
                  fontSize="9.5"
                  fontFamily="monospace"
                >
                  {km === 0 ? '0km' : `${Number.isInteger(km) ? km : km.toFixed(1)}km`}
                </text>
              </g>
            );
          })}

          {/* Layer 5: Interactive Hover Crosshair & Floating Edge-Clamped Callout */}
          {hoverData && (() => {
            const boxW = 148;
            const boxH = hoverData.roadType !== 'tarmac' ? 40 : 30;
            const placeLeft = hoverData.x > svgWidth - padRight - boxW - 14;
            const boxX = placeLeft
              ? Math.max(padLeft + 4, hoverData.x - boxW - 10)
              : Math.min(svgWidth - padRight - boxW - 4, hoverData.x + 10);
            const boxY = Math.max(
              padTop,
              Math.min(plotBottomY - boxH - 4, hoverData.y - boxH / 2)
            );
            return (
              <g pointerEvents="none" data-testid="briefing-profile-hover-tooltip">
                <line
                  x1={hoverData.x}
                  y1={padTop - 6}
                  x2={hoverData.x}
                  y2={plotBottomY}
                  stroke="#00E5FF"
                  strokeWidth={1.2}
                  strokeDasharray="3,2"
                />
                <circle
                  cx={hoverData.x}
                  cy={hoverData.y}
                  r={4.2}
                  fill={hoverData.gradeColor}
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
                <rect
                  x={boxX}
                  y={boxY}
                  width={boxW}
                  height={boxH}
                  rx={2}
                  fill="#0B0F1A"
                  fillOpacity={0.94}
                  stroke="#00E5FF"
                  strokeWidth={1.1}
                />
                <text
                  x={boxX + 6}
                  y={boxY + 12}
                  fill="#F8FAFC"
                  fontSize="9.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {hoverData.km.toFixed(1)}km · {hoverData.ele}m
                </text>
                <text
                  x={boxX + boxW - 6}
                  y={boxY + 12}
                  textAnchor="end"
                  fill={hoverData.gradeColor}
                  fontSize="9.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {hoverData.gradePct > 0
                    ? `+${hoverData.gradePct.toFixed(1)}%`
                    : `${hoverData.gradePct.toFixed(1)}%`}
                </text>
                <text
                  x={boxX + 6}
                  y={boxY + 24}
                  fill="#94A3B8"
                  fontSize="8.5"
                  fontFamily="monospace"
                >
                  {hoverData.sectorName.length > 22
                    ? `${hoverData.sectorName.slice(0, 21)}…`
                    : hoverData.sectorName}
                </text>
                {hoverData.roadType !== 'tarmac' && (
                  <text
                    x={boxX + 6}
                    y={boxY + 35}
                    fill={
                      hoverData.roadType === 'cobbles'
                        ? '#FCD34D'
                        : hoverData.roadType === 'ribinou'
                        ? '#BEF264'
                        : '#FEF08A'
                    }
                    fontSize="8.5"
                    fontFamily="monospace"
                    fontWeight="bold"
                  >
                    Surface: {hoverData.surfaceLabel}
                  </text>
                )}
              </g>
            );
          })()}
        </svg>
      </div>
    </div>
  );
};
