/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface GradientColorStop {
  grade: number;
  rgb: [number, number, number];
}

/**
 * Continuous color spectrum for elevation profile gradient visualization:
 * - Descents (-8% to -2.5%): Deep cobalt blue -> bright sky blue
 * - Flat (~0%): Vivid emerald green
 * - Moderate climbs (+2.5% to +5%): Lime -> bright yellow
 * - Steep climbs (+7.5% to +10%+): Orange -> crimson red
 */
export const GRADIENT_SPECTRUM_STOPS: GradientColorStop[] = [
  { grade: -0.08, rgb: [37, 99, 235] },   // #2563eb Steep descent blue
  { grade: -0.025, rgb: [56, 189, 248] }, // #38bdf8 Gentle descent sky blue
  { grade: 0.0, rgb: [34, 197, 94] },     // #22c55e Flat green
  { grade: 0.025, rgb: [163, 230, 53] },  // #a3e635 False flat lime
  { grade: 0.05, rgb: [250, 204, 21] },   // #facc15 Moderate climb yellow
  { grade: 0.075, rgb: [249, 115, 22] },  // #f97316 Hard climb orange
  { grade: 0.10, rgb: [239, 68, 68] },    // #ef4444 Steep climb red
];

function toHex([r, g, b]: [number, number, number]): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clampByte(r).toString(16).padStart(2, '0')}${clampByte(g)
    .toString(16)
    .padStart(2, '0')}${clampByte(b).toString(16).padStart(2, '0')}`;
}

/**
 * Maps a decimal road gradient fraction (e.g. -0.06 for -6%, 0.08 for +8%)
 * smoothly onto the Blue -> Green -> Yellow -> Red spectrum.
 */
export function getGradientSpectrumColor(gradeFraction: number): string {
  const grade = Number.isFinite(gradeFraction) ? gradeFraction : 0;
  const stops = GRADIENT_SPECTRUM_STOPS;

  if (grade <= stops[0].grade) {
    return toHex(stops[0].rgb);
  }
  const last = stops[stops.length - 1];
  if (grade >= last.grade) {
    return toHex(last.rgb);
  }

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (grade >= a.grade && grade <= b.grade) {
      const span = b.grade - a.grade || 1;
      const t = Math.max(0, Math.min(1, (grade - a.grade) / span));
      return toHex([
        a.rgb[0] + (b.rgb[0] - a.rgb[0]) * t,
        a.rgb[1] + (b.rgb[1] - a.rgb[1]) * t,
        a.rgb[2] + (b.rgb[2] - a.rgb[2]) * t,
      ]);
    }
  }

  return toHex(stops[2].rgb);
}

export interface SvgGradientStop {
  offsetPercent: number;
  color: string;
}

/**
 * Generates horizontal SVG linearGradient stops aligned with sampled elevation profile points.
 */
export function buildProfileGradientStops(
  points: Array<{ distanceKm: number; gradient: number }>,
  totalDistanceKm: number
): SvgGradientStop[] {
  if (!points || points.length === 0) {
    return [{ offsetPercent: 0, color: getGradientSpectrumColor(0) }];
  }
  const denom = Math.max(0.1, totalDistanceKm);
  const stops: SvgGradientStop[] = [];
  let lastOffset = -1;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const offset = Math.round(Math.max(0, Math.min(1, p.distanceKm / denom)) * 1000) / 10;
    if (i > 0 && offset <= lastOffset) continue;
    lastOffset = offset;
    stops.push({
      offsetPercent: offset,
      color: getGradientSpectrumColor(p.gradient),
    });
  }

  return stops;
}
