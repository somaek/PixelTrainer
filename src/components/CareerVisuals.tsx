/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  getProRiderSprintPower,
  resolveRiderCda,
  resolveRiderWPrimeJoules,
} from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';

/**
 * Formats a full rider name into a compact label (e.g., "T. Pogačar") for tight chart callouts.
 */
export function formatShortRiderName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return fullName.trim();
  const initial = parts[0].charAt(0).toUpperCase();
  const surname = parts.slice(1).join(' ');
  return `${initial}. ${surname}`;
}

interface MiniTeamJerseySvgProps {
  primaryColor: string;
  accentColor: string;
  className?: string;
  title?: string;
}

/**
 * Crisp inline SVG cycling jersey silhouette colored from team primary & accent kit colors.
 * Zero external assets or filters — safe for 60 FPS trainer UI.
 */
export const MiniTeamJerseySvg: React.FC<MiniTeamJerseySvgProps> = ({
  primaryColor,
  accentColor,
  className = 'w-9 h-9',
  title,
}) => {
  return (
    <svg
      viewBox="0 0 40 40"
      className={`shrink-0 ${className}`}
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {/* Outer jersey silhouette */}
      <path
        d="M14 5 L10 6 L3 13 L8 20 L11 17 L11 35 L29 35 L29 17 L32 20 L37 13 L30 6 L26 5 C25 8 23 10 20 10 C17 10 15 8 14 5 Z"
        fill={primaryColor}
        stroke="#0B111D"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {/* Chest band accent */}
      <rect x="11" y="18" width="18" height="6.5" fill={accentColor} />
      {/* Sleeve cuff accents */}
      <path d="M5.2 15.8 L8.5 19.2 L10.2 17.5 L6.9 14.1 Z" fill={accentColor} />
      <path d="M34.8 15.8 L31.5 19.2 L29.8 17.5 L33.1 14.1 Z" fill={accentColor} />
      {/* Subtle hem band */}
      <rect x="11" y="32" width="18" height="3" fill="#0B111D" fillOpacity="0.35" />
      {/* Collar inner shadow & neckline */}
      <path
        d="M14 5 C15 9 17.5 11.2 20 11.2 C22.5 11.2 25 9 26 5 C24.6 5.6 22.4 6.2 20 6.2 C17.6 6.2 15.4 5.6 14 5 Z"
        fill="#0B111D"
        fillOpacity="0.45"
      />
      {/* Half-zip seam */}
      <line
        x1="20"
        y1="11.2"
        x2="20"
        y2="18"
        stroke="#FFFFFF"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      {/* Light specular edge outline for contrast on dark slate */}
      <path
        d="M14 5 L10 6 L3 13 L8 20 L11 17 L11 35 L29 35 L29 17 L32 20 L37 13 L30 6 L26 5 C25 8 23 10 20 10 C17 10 15 8 14 5 Z"
        fill="none"
        stroke="#FFFFFF"
        strokeOpacity="0.35"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export interface RiderRadarAxisValue {
  key: 'cp' | 'wPrime' | 'sprint' | 'aero' | 'climbing';
  label: string;
  playerNorm: number; // 0.14..1.0
  squadAvgNorm: number; // 0.14..1.0
  playerRawText: string;
  squadAvgRawText: string;
}

export interface RiderRadarProfileInput {
  criticalPower: number;
  wPrimeJoules: number;
  maxSprintPower: number;
  effectiveCda: number;
  weightKg: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function safeMinMax(
  values: number[],
  fallbackMin: number,
  fallbackMax: number
): [number, number] {
  if (values.length === 0) return [fallbackMin, fallbackMax];
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return [fallbackMin, fallbackMax];
  }
  return [min, max];
}

function normalizeAxis(value: number, min: number, max: number, invert = false): number {
  const span = Math.max(1e-6, max - min);
  const raw = invert ? (max - value) / span : (value - min) / span;
  return clamp(0.14 + clamp(raw, 0, 1) * 0.86, 0.14, 1);
}

/**
 * Pure UI helper computing 5-axis normalized radar values against the live division peloton range,
 * alongside the player's current squad average polygon.
 */
export function buildRiderRadarAxes(params: {
  player: RiderRadarProfileInput;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  currentTeam: string;
}): RiderRadarAxisValue[] {
  const { player, liveRoster, currentTeam } = params;

  const extracted = liveRoster.map((r) => {
    const cp = Number.isFinite(r.criticalPower) && r.criticalPower > 0 ? r.criticalPower : 300;
    const weight = Number.isFinite(r.weightKg) && r.weightKg > 0 ? r.weightKg : 68;
    const wPrimeJ = resolveRiderWPrimeJoules(r);
    const sprint = getProRiderSprintPower(r);
    const cda = resolveRiderCda(r);
    const wkg = cp / weight;
    return { team: r.team, cp, wPrimeJ, sprint, cda, wkg };
  });

  const squad = extracted.filter((r) => r.team === currentTeam);
  const avgPool = squad.length > 0 ? squad : extracted;

  const mean = (arr: number[], fb: number) =>
    arr.length > 0 ? arr.reduce((s, n) => s + n, 0) / arr.length : fb;

  const playerWkg = player.criticalPower / Math.max(35, player.weightKg);

  const avgCp = mean(avgPool.map((r) => r.cp), player.criticalPower);
  const avgWPrimeJ = mean(avgPool.map((r) => r.wPrimeJ), player.wPrimeJoules);
  const avgSprint = mean(avgPool.map((r) => r.sprint), player.maxSprintPower);
  const avgCda = mean(avgPool.map((r) => r.cda), player.effectiveCda);
  const avgWkg = mean(avgPool.map((r) => r.wkg), playerWkg);

  const [cpMin, cpMax] = safeMinMax(extracted.map((r) => r.cp), 220, 440);
  const [wpMin, wpMax] = safeMinMax(extracted.map((r) => r.wPrimeJ), 14000, 28000);
  const [spMin, spMax] = safeMinMax(extracted.map((r) => r.sprint), 800, 1650);
  const [cdMin, cdMax] = safeMinMax(extracted.map((r) => r.cda), 0.245, 0.32);
  const [wkMin, wkMax] = safeMinMax(extracted.map((r) => r.wkg), 4.0, 6.6);

  return [
    {
      key: 'climbing',
      label: 'W/kg',
      playerNorm: normalizeAxis(playerWkg, wkMin, wkMax),
      squadAvgNorm: normalizeAxis(avgWkg, wkMin, wkMax),
      playerRawText: `${playerWkg.toFixed(2)} W/kg`,
      squadAvgRawText: `${avgWkg.toFixed(2)} W/kg`,
    },
    {
      key: 'cp',
      label: 'CP',
      playerNorm: normalizeAxis(player.criticalPower, cpMin, cpMax),
      squadAvgNorm: normalizeAxis(avgCp, cpMin, cpMax),
      playerRawText: `${Math.round(player.criticalPower)} W`,
      squadAvgRawText: `${Math.round(avgCp)} W`,
    },
    {
      key: 'wPrime',
      label: "W'",
      playerNorm: normalizeAxis(player.wPrimeJoules, wpMin, wpMax),
      squadAvgNorm: normalizeAxis(avgWPrimeJ, wpMin, wpMax),
      playerRawText: `${(player.wPrimeJoules / 1000).toFixed(1)} kJ`,
      squadAvgRawText: `${(avgWPrimeJ / 1000).toFixed(1)} kJ`,
    },
    {
      key: 'sprint',
      label: 'Sprint',
      playerNorm: normalizeAxis(player.maxSprintPower, spMin, spMax),
      squadAvgNorm: normalizeAxis(avgSprint, spMin, spMax),
      playerRawText: `${Math.round(player.maxSprintPower)} W`,
      squadAvgRawText: `${Math.round(avgSprint)} W`,
    },
    {
      key: 'aero',
      label: 'Aero',
      playerNorm: normalizeAxis(player.effectiveCda, cdMin, cdMax, true),
      squadAvgNorm: normalizeAxis(avgCda, cdMin, cdMax, true),
      playerRawText: `${player.effectiveCda.toFixed(3)} m²`,
      squadAvgRawText: `${avgCda.toFixed(3)} m²`,
    },
  ];
}

interface RiderProfileRadarChartProps {
  axes: ReadonlyArray<RiderRadarAxisValue>;
  size?: number;
  className?: string;
}

/**
 * Lightweight 5-axis inline SVG radar chart comparing the player's physiological profile
 * (cyan/gold) against the squad average ghost polygon across division peloton bounds.
 */
export const RiderProfileRadarChart: React.FC<RiderProfileRadarChartProps> = ({
  axes,
  size = 168,
  className = '',
}) => {
  const geometry = useMemo(() => {
    const cx = 100;
    const cy = 96;
    const radius = 64;
    const n = axes.length;
    const angleFor = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const pointAt = (i: number, rNorm: number) => {
      const a = angleFor(i);
      return {
        x: cx + Math.cos(a) * radius * rNorm,
        y: cy + Math.sin(a) * radius * rNorm,
      };
    };

    const gridRings = [0.33, 0.66, 1].map((ring) =>
      axes
        .map((_, i) => {
          const p = pointAt(i, ring);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ')
    );

    const spokes = axes.map((_, i) => {
      const end = pointAt(i, 1);
      return { x1: cx, y1: cy, x2: end.x, y2: end.y };
    });

    const playerPoints = axes.map((axis, i) => pointAt(i, axis.playerNorm));
    const avgPoints = axes.map((axis, i) => pointAt(i, axis.squadAvgNorm));

    const toPoly = (pts: Array<{ x: number; y: number }>) =>
      pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

    const labelCoords = axes.map((axis, i) => {
      const p = pointAt(i, 1.24);
      const cos = Math.cos(angleFor(i));
      const textAnchor: 'middle' | 'start' | 'end' =
        Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end';
      return {
        axis,
        x: p.x,
        y: p.y + (Math.sin(angleFor(i)) > 0.7 ? 5 : Math.sin(angleFor(i)) < -0.7 ? -1 : 3),
        textAnchor,
      };
    });

    return {
      gridRings,
      spokes,
      playerPoints,
      playerPoly: toPoly(playerPoints),
      avgPoly: toPoly(avgPoints),
      labelCoords,
    };
  }, [axes]);

  if (axes.length < 3) return null;

  return (
    <div className={`flex flex-col items-center ${className}`}>
      <svg
        viewBox="0 0 200 184"
        width={size}
        height={Math.round((size * 184) / 200)}
        className="max-w-full overflow-visible"
        role="img"
        aria-label="5-axis rider profile radar chart compared to squad average"
      >
        <title>Rider Profile vs Squad Average (Division Peloton Scale)</title>

        {/* Concentric pentagon grid rings */}
        {geometry.gridRings.map((pts, idx) => (
          <polygon
            key={idx}
            points={pts}
            fill={idx === 2 ? '#121824' : 'none'}
            fillOpacity={idx === 2 ? 0.55 : 0}
            stroke="#2C3B59"
            strokeWidth={idx === 2 ? 1.1 : 0.8}
          />
        ))}

        {/* Radial spokes */}
        {geometry.spokes.map((s, idx) => (
          <line
            key={idx}
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke="#2C3B59"
            strokeWidth="0.8"
          />
        ))}

        {/* Squad Average Ghost Polygon */}
        <polygon
          points={geometry.avgPoly}
          fill="#94A3B8"
          fillOpacity="0.16"
          stroke="#94A3B8"
          strokeWidth="1.25"
          strokeDasharray="3 2.5"
        />

        {/* Player Polygon */}
        <polygon
          points={geometry.playerPoly}
          fill="#00E5FF"
          fillOpacity="0.22"
          stroke="#00E5FF"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />

        {/* Player vertex markers */}
        {geometry.playerPoints.map((pt, idx) => (
          <circle
            key={idx}
            cx={pt.x}
            cy={pt.y}
            r="2.8"
            fill="#FFD700"
            stroke="#121824"
            strokeWidth="1"
          >
            <title>
              {axes[idx].label}: You {axes[idx].playerRawText} · Squad Avg {axes[idx].squadAvgRawText}
            </title>
          </circle>
        ))}

        {/* Axis labels */}
        {geometry.labelCoords.map(({ axis, x, y, textAnchor }) => (
          <text
            key={axis.key}
            x={x}
            y={y}
            textAnchor={textAnchor}
            fill="#CBD5E1"
            fontSize="10"
            fontWeight="700"
            className="font-mono"
          >
            <title>
              {axis.label}: You {axis.playerRawText} · Squad Avg {axis.squadAvgRawText}
            </title>
            {axis.label}
          </text>
        ))}
      </svg>

      {/* Compact legend */}
      <div className="flex items-center gap-3 text-[10px] text-slate-400 font-mono -mt-0.5">
        <span className="flex items-center gap-1">
          <span className="inline-block w-2.5 h-0.5 bg-[#00E5FF]" aria-hidden="true" />
          You
        </span>
        <span className="flex items-center gap-1">
          <span
            className="inline-block w-2.5 border-t border-dashed border-slate-400"
            aria-hidden="true"
          />
          Squad avg
        </span>
      </div>
    </div>
  );
};

interface HierarchyRangeBarProps {
  label: string;
  playerRank: number;
  squadSize: number;
  playerValueText: string;
  squadAvgText: string;
  deltaVsAvgText: string;
  isBetterThanAvg: boolean;
  leaderName: string;
  leaderValueText: string;
  isPlayerLeader: boolean;
  /** Squad numeric min/max/avg/player values in raw units */
  minValue: number;
  maxValue: number;
  avgValue: number;
  playerValue: number;
  lowerIsBetter?: boolean;
  onInspectLeader?: () => void;
}

function formatOrdinalShort(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/**
 * Horizontal range bar replacing stacked 3-line text readouts in Team Hierarchy & Standing.
 * Plots squad min (0%) to squad leader ceiling (100%), with a subtle average tick and highlighted player dot.
 */
export const HierarchyRangeBar: React.FC<HierarchyRangeBarProps> = ({
  label,
  playerRank,
  squadSize,
  playerValueText,
  squadAvgText,
  deltaVsAvgText,
  isBetterThanAvg,
  leaderName,
  leaderValueText,
  isPlayerLeader,
  minValue,
  maxValue,
  avgValue,
  playerValue,
  lowerIsBetter = false,
  onInspectLeader,
}) => {
  const posPct = (v: number) => {
    const span = maxValue - minValue;
    if (!Number.isFinite(span) || Math.abs(span) < 1e-6) return 50;
    const raw = lowerIsBetter ? (maxValue - v) / span : (v - minValue) / span;
    return clamp(raw * 100, 3, 97);
  };

  const avgPct = posPct(avgValue);
  const playerPct = isPlayerLeader ? 97 : posPct(playerValue);
  const fillLeft = Math.min(avgPct, playerPct);
  const fillWidth = Math.max(0, Math.abs(playerPct - avgPct));
  const rankColor =
    playerRank === 1
      ? 'text-[#FFD700]'
      : playerRank <= 3
        ? 'text-[#00E5FF]'
        : 'text-white';

  return (
    <div className="py-2.5 space-y-1.5">
      {/* Row header: label + player rank & value */}
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-outfit text-xs font-semibold text-slate-100 truncate">
          {label}
        </span>
        <div className="flex items-baseline gap-2 font-mono tabular-nums shrink-0">
          <span className="text-xs font-bold text-white">{playerValueText}</span>
          <span
            className={`text-[10px] font-bold ${
              isBetterThanAvg ? 'text-emerald-300' : 'text-amber-300'
            }`}
          >
            {deltaVsAvgText}
          </span>
          <span className={`text-[11px] font-bold ${rankColor}`}>
            {formatOrdinalShort(playerRank)}
            <span className="text-slate-500 font-normal">/{squadSize}</span>
          </span>
        </div>
      </div>

      {/* Horizontal Range Track */}
      <div className="relative h-4 flex items-center" aria-hidden="true">
        {/* Base rail */}
        <div className="w-full h-1.5 bg-[#121824] border border-[#2C3B59] rounded-full relative overflow-hidden">
          {/* Delta span between squad average and player */}
          <div
            className={`absolute inset-y-0 ${
              isBetterThanAvg ? 'bg-emerald-400/45' : 'bg-amber-400/40'
            }`}
            style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
          />
        </div>

        {/* Squad average tick */}
        <div
          className="absolute top-0.5 bottom-0.5 w-[2px] bg-slate-300/80 rounded-sm -translate-x-1/2"
          style={{ left: `${avgPct}%` }}
          title={`Squad Avg: ${squadAvgText}`}
        />

        {/* Ceiling cap marker */}
        <div
          className="absolute right-0 w-1 h-2.5 bg-[#FFD700]/70 rounded-xs"
          title={`Leader: ${leaderName} (${leaderValueText})`}
        />

        {/* Player marker dot */}
        <div
          className={`absolute w-3 h-3 rounded-full -translate-x-1/2 border-2 border-[#121824] ${
            isPlayerLeader ? 'bg-[#FFD700]' : 'bg-[#00E5FF]'
          }`}
          style={{ left: `${playerPct}%` }}
          title={`You: ${playerValueText}`}
        />
      </div>

      {/* Quiet caption row: Avg + Leader ceiling */}
      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
        <span className="font-mono tabular-nums">
          Avg {squadAvgText}
        </span>
        <span className="truncate font-mono tabular-nums">
          Top:{' '}
          {isPlayerLeader ? (
            <span className="font-outfit font-semibold text-[#FFD700]">You</span>
          ) : onInspectLeader ? (
            <button
              type="button"
              onClick={onInspectLeader}
              className="font-outfit font-medium text-[#00E5FF] hover:underline cursor-pointer"
            >
              {formatShortRiderName(leaderName)}
            </button>
          ) : (
            <span className="font-outfit text-slate-300">
              {formatShortRiderName(leaderName)}
            </span>
          )}{' '}
          <span className="text-slate-300">{leaderValueText}</span>
        </span>
      </div>
    </div>
  );
};

function normalizeRaceSegmentKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function editDistanceWithinLimit(a: string, b: string, maxDist: number): boolean {
  if (Math.abs(a.length - b.length) > maxDist) return false;
  if (a === b) return true;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return false;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length] <= maxDist;
}

function areSimilarRaceSegments(a: string, b: string): boolean {
  const na = normalizeRaceSegmentKey(a);
  const nb = normalizeRaceSegmentKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const minLen = Math.min(na.length, nb.length);
  if (minLen >= 8) {
    const allowed = Math.max(1, Math.floor(minLen * 0.16));
    return editDistanceWithinLimit(na, nb, allowed);
  }
  return false;
}

/**
 * Display-only formatter that strips route file extensions (.gpx/.tcx/.fit)
 * and collapses duplicated/near-duplicate dash-separated title segments
 * without mutating stored event IDs, names, or route paths.
 */
export function formatRaceDisplayName(rawName: string): string {
  const stripped = rawName
    .trim()
    .replace(/\.(gpx|tcx|fit|crs)$/i, '')
    .replace(/\s+/g, ' ');
  if (!stripped) return rawName;

  const rawParts = stripped
    .split(/\s*[–—]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  const kept: string[] = [];
  for (const part of rawParts) {
    const hyphenChunks = part
      .split(/\s*-\s*/)
      .map((c) => c.trim())
      .filter(Boolean);
    const dedupedChunks: string[] = [];
    for (const chunk of hyphenChunks) {
      const prevChunk = dedupedChunks[dedupedChunks.length - 1];
      if (prevChunk && areSimilarRaceSegments(prevChunk, chunk)) {
        continue;
      }
      dedupedChunks.push(chunk);
    }
    const cleanPart =
      dedupedChunks.length > 0 && hyphenChunks.length > dedupedChunks.length
        ? dedupedChunks.join(' - ')
        : part;

    if (kept.some((existing) => areSimilarRaceSegments(existing, cleanPart))) {
      continue;
    }
    if (
      dedupedChunks.length > 0 &&
      dedupedChunks.every((chunk) =>
        kept.some((existing) => areSimilarRaceSegments(existing, chunk))
      )
    ) {
      continue;
    }
    kept.push(cleanPart);
  }

  return kept.length > 0 ? kept.join(' – ') : stripped;
}

/**
 * Compact inline SVG zone-profile bar illustrating the Course Recon workout:
 * 5m ramp 50%→70% CP, followed by repeating 3m @ 88% / 3m @ 70% blocks.
 */
export const ReconZoneProfileBar: React.FC = () => {
  const totalMin = 23;
  const viewW = 230;
  const viewH = 34;
  const maxPct = 100;
  const yForPct = (pct: number) => viewH - Math.max(3, (pct / maxPct) * (viewH - 4));
  const xForMin = (min: number) => (min / totalMin) * viewW;

  const blocks: Array<{ start: number; end: number; pct: number; color: string }> = [
    { start: 5, end: 8, pct: 88, color: '#38bdf8' },
    { start: 8, end: 11, pct: 70, color: '#34d399' },
    { start: 11, end: 14, pct: 88, color: '#38bdf8' },
    { start: 14, end: 17, pct: 70, color: '#34d399' },
    { start: 17, end: 20, pct: 88, color: '#38bdf8' },
    { start: 20, end: 23, pct: 70, color: '#34d399' },
  ];
  const buffX = xForMin(15);

  return (
    <div className="space-y-1">
      <div className="relative">
        <svg
          viewBox={`0 0 ${viewW} ${viewH}`}
          className="w-full h-9 bg-[#121824] border border-[#2C3B59] block"
          preserveAspectRatio="none"
          role="img"
          aria-label="Course Recon profile: 5 minute ramp 50 to 70 percent CP, then repeating 3 minutes at 88 percent and 3 minutes at 70 percent"
        >
          <line
            x1={0}
            y1={yForPct(75)}
            x2={viewW}
            y2={yForPct(75)}
            stroke="#475569"
            strokeWidth={0.6}
            strokeDasharray="2 2"
          />
          <polygon
            points={`${xForMin(0)},${viewH} ${xForMin(0)},${yForPct(50)} ${xForMin(5)},${yForPct(70)} ${xForMin(5)},${viewH}`}
            fill="#34d399"
            fillOpacity={0.78}
          />
          {blocks.map((b) => (
            <rect
              key={b.start}
              x={xForMin(b.start) + 0.6}
              y={yForPct(b.pct)}
              width={Math.max(1, xForMin(b.end - b.start) - 1.2)}
              height={viewH - yForPct(b.pct)}
              fill={b.color}
              fillOpacity={b.pct >= 85 ? 0.88 : 0.72}
            />
          ))}
          <line
            x1={buffX}
            y1={0}
            x2={buffX}
            y2={viewH}
            stroke="#FFD700"
            strokeWidth={1.3}
            strokeDasharray="2 1.5"
          />
        </svg>
        <span
          className="absolute top-0.5 font-mono text-[8px] font-bold text-[#FFD700] bg-[#121824]/90 px-1 leading-tight pointer-events-none"
          style={{ left: `calc(${(15 / totalMin) * 100}% + 3px)` }}
        >
          15m
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] text-slate-400 tabular-nums">
        <span>5m ramp 50→70%</span>
        <span className="text-[#38bdf8]">3m @ 88%</span>
        <span className="text-emerald-300">3m @ 70%</span>
      </div>
    </div>
  );
};
