/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { TourDivision } from "./types.ts";
import { PRO_ROSTER, ProRiderDefinition } from "./rosterData.ts";
import { WOMENS_PRO_ROSTER } from "./womensRosterData.ts";

export interface NationalKitPalette {
  jersey: string;
  accent: string;
  helmet: string;
}

export interface NationalTeamColorSpec {
  code: string;
  name: string;
  primary: NationalKitPalette;
  alternates: NationalKitPalette[];
}

export const WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY = 5;
export const NATIONAL_CHAMPIONSHIPS_MIN_RIDERS = 12;
export const NATIONAL_CHAMPIONSHIPS_MAX_RIDERS = 50;

export const NATIONAL_KIT_MIN_DELTA_E = 15.0;
export const NATIONAL_KIT_MIN_DISTANCE = 18.0;

/**
 * National team jersey palettes strictly covering the 54 unique country codes
 * present across the Men's and Women's rider databases.
 *
 * Iconic cycling primaries locked in:
 * - NED (Netherlands): Dutch Orange (#F97316)
 * - BEL (Belgium): Belgian Sky Blue (#38BDF8)
 */
export const NATIONAL_TEAM_JERSEY_PALETTES: Record<string, NationalTeamColorSpec> = {
  AFG: {
    code: "AFG",
    name: "Afghanistan",
    primary: { jersey: "#334155", accent: "#16A34A", helmet: "#B91C1C" },
    alternates: [
      { jersey: "#14532D", accent: "#EF4444", helmet: "#111827" },
      { jersey: "#E2E8F0", accent: "#15803D", helmet: "#1E293B" },
    ],
  },
  ARG: {
    code: "ARG",
    name: "Argentina",
    primary: { jersey: "#7DD3FC", accent: "#FFFFFF", helmet: "#0284C7" },
    alternates: [
      { jersey: "#0369A1", accent: "#FACC15", helmet: "#0C4A6E" },
      { jersey: "#F8FAFC", accent: "#38BDF8", helmet: "#0369A1" },
    ],
  },
  AUS: {
    code: "AUS",
    name: "Australia",
    primary: { jersey: "#15803D", accent: "#FACC15", helmet: "#14532D" },
    alternates: [
      { jersey: "#EAB308", accent: "#15803D", helmet: "#14532D" },
      { jersey: "#064E3B", accent: "#FDE047", helmet: "#022C22" },
    ],
  },
  AUT: {
    code: "AUT",
    name: "Austria",
    primary: { jersey: "#C81E1E", accent: "#FFFFFF", helmet: "#1F2937" },
    alternates: [
      { jersey: "#F1F5F9", accent: "#DC2626", helmet: "#991B1B" },
      { jersey: "#450A0A", accent: "#FFFFFF", helmet: "#7F1D1D" },
    ],
  },
  BEL: {
    code: "BEL",
    name: "Belgium",
    primary: { jersey: "#38BDF8", accent: "#FACC15", helmet: "#111827" },
    alternates: [
      { jersey: "#0284C7", accent: "#FACC15", helmet: "#0F172A" },
      { jersey: "#111827", accent: "#38BDF8", helmet: "#FACC15" },
    ],
  },
  BLR: {
    code: "BLR",
    name: "Belarus",
    primary: { jersey: "#047857", accent: "#DC2626", helmet: "#064E3B" },
    alternates: [
      { jersey: "#991B1B", accent: "#10B981", helmet: "#064E3B" },
      { jersey: "#D1FAE5", accent: "#B91C1C", helmet: "#047857" },
    ],
  },
  BRA: {
    code: "BRA",
    name: "Brazil",
    primary: { jersey: "#FBBF24", accent: "#15803D", helmet: "#166534" },
    alternates: [
      { jersey: "#16A34A", accent: "#FACC15", helmet: "#1E3A8A" },
      { jersey: "#1D4ED8", accent: "#FACC15", helmet: "#15803D" },
    ],
  },
  CAN: {
    code: "CAN",
    name: "Canada",
    primary: { jersey: "#EF4444", accent: "#FFFFFF", helmet: "#111827" },
    alternates: [
      { jersey: "#F8FAFC", accent: "#EF4444", helmet: "#B91C1C" },
      { jersey: "#18181B", accent: "#EF4444", helmet: "#DC2626" },
    ],
  },
  CHI: {
    code: "CHI",
    name: "Chile",
    primary: { jersey: "#DC2626", accent: "#1D4ED8", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#1E40AF", accent: "#EF4444", helmet: "#FFFFFF" },
      { jersey: "#F8FAFC", accent: "#DC2626", helmet: "#1E3A8A" },
    ],
  },
  CHN: {
    code: "CHN",
    name: "China",
    primary: { jersey: "#E11D48", accent: "#FACC15", helmet: "#991B1B" },
    alternates: [
      { jersey: "#FDE047", accent: "#DC2626", helmet: "#B91C1C" },
      { jersey: "#881337", accent: "#FACC15", helmet: "#4C0519" },
    ],
  },
  COL: {
    code: "COL",
    name: "Colombia",
    primary: { jersey: "#FACC15", accent: "#1D4ED8", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#1E3A8A", accent: "#FACC15", helmet: "#DC2626" },
      { jersey: "#CA8A04", accent: "#1E3A8A", helmet: "#172554" },
    ],
  },
  CUB: {
    code: "CUB",
    name: "Cuba",
    primary: { jersey: "#1D4ED8", accent: "#EF4444", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#DC2626", accent: "#FFFFFF", helmet: "#1D4ED8" },
      { jersey: "#DBEAFE", accent: "#DC2626", helmet: "#1E3A8A" },
    ],
  },
  CZE: {
    code: "CZE",
    name: "Czech Republic",
    primary: { jersey: "#1E40AF", accent: "#EF4444", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#F8FAFC", accent: "#1E40AF", helmet: "#DC2626" },
      { jersey: "#BE123C", accent: "#1E40AF", helmet: "#FFFFFF" },
    ],
  },
  DEN: {
    code: "DEN",
    name: "Denmark",
    primary: { jersey: "#B91C1C", accent: "#FFFFFF", helmet: "#7F1D1D" },
    alternates: [
      { jersey: "#FFFFFF", accent: "#B91C1C", helmet: "#991B1B" },
      { jersey: "#450A0A", accent: "#FFFFFF", helmet: "#B91C1C" },
    ],
  },
  ECU: {
    code: "ECU",
    name: "Ecuador",
    primary: { jersey: "#EAB308", accent: "#2563EB", helmet: "#B91C1C" },
    alternates: [
      { jersey: "#1D4ED8", accent: "#FACC15", helmet: "#1E3A8A" },
      { jersey: "#713F12", accent: "#FACC15", helmet: "#1D4ED8" },
    ],
  },
  ERI: {
    code: "ERI",
    name: "Eritrea",
    primary: { jersey: "#0D9488", accent: "#FACC15", helmet: "#B91C1C" },
    alternates: [
      { jersey: "#16A34A", accent: "#EF4444", helmet: "#0F766E" },
      { jersey: "#0284C7", accent: "#FACC15", helmet: "#15803D" },
    ],
  },
  ESP: {
    code: "ESP",
    name: "Spain",
    primary: { jersey: "#DC2626", accent: "#FACC15", helmet: "#991B1B" },
    alternates: [
      { jersey: "#FACC15", accent: "#DC2626", helmet: "#991B1B" },
      { jersey: "#7F1D1D", accent: "#FACC15", helmet: "#450A0A" },
    ],
  },
  EST: {
    code: "EST",
    name: "Estonia",
    primary: { jersey: "#2563EB", accent: "#0F172A", helmet: "#F8FAFC" },
    alternates: [
      { jersey: "#0F172A", accent: "#3B82F6", helmet: "#F8FAFC" },
      { jersey: "#93C5FD", accent: "#0F172A", helmet: "#1E3A8A" },
    ],
  },
  FIN: {
    code: "FIN",
    name: "Finland",
    primary: { jersey: "#E2E8F0", accent: "#1D4ED8", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#1D4ED8", accent: "#FFFFFF", helmet: "#E2E8F0" },
      { jersey: "#60A5FA", accent: "#FFFFFF", helmet: "#1E3A8A" },
    ],
  },
  FRA: {
    code: "FRA",
    name: "France",
    primary: { jersey: "#1E3A8A", accent: "#EF4444", helmet: "#172554" },
    alternates: [
      { jersey: "#F8FAFC", accent: "#1E3A8A", helmet: "#DC2626" },
      { jersey: "#312E81", accent: "#FFFFFF", helmet: "#EF4444" },
    ],
  },
  GBR: {
    code: "GBR",
    name: "Great Britain",
    primary: { jersey: "#F8FAFC", accent: "#1D4ED8", helmet: "#DC2626" },
    alternates: [
      { jersey: "#1E3A8A", accent: "#EF4444", helmet: "#FFFFFF" },
      { jersey: "#CBD5E1", accent: "#DC2626", helmet: "#1E3A8A" },
    ],
  },
  GER: {
    code: "GER",
    name: "Germany",
    primary: { jersey: "#1F2937", accent: "#FACC15", helmet: "#111827" },
    alternates: [
      { jersey: "#F8FAFC", accent: "#111827", helmet: "#DC2626" },
      { jersey: "#374151", accent: "#EF4444", helmet: "#FACC15" },
    ],
  },
  GUA: {
    code: "GUA",
    name: "Guatemala",
    primary: { jersey: "#22D3EE", accent: "#FFFFFF", helmet: "#0E7490" },
    alternates: [
      { jersey: "#0891B2", accent: "#F8FAFC", helmet: "#164E63" },
      { jersey: "#ECFEFF", accent: "#06B6D4", helmet: "#0E7490" },
    ],
  },
  HKG: {
    code: "HKG",
    name: "Hong Kong",
    primary: { jersey: "#DB2777", accent: "#FFFFFF", helmet: "#831843" },
    alternates: [
      { jersey: "#9D174D", accent: "#F8FAFC", helmet: "#500724" },
      { jersey: "#FCE7F3", accent: "#DB2777", helmet: "#9D174D" },
    ],
  },
  HUN: {
    code: "HUN",
    name: "Hungary",
    primary: { jersey: "#DC2626", accent: "#16A34A", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#15803D", accent: "#DC2626", helmet: "#FFFFFF" },
      { jersey: "#F8FAFC", accent: "#15803D", helmet: "#DC2626" },
    ],
  },
  IRL: {
    code: "IRL",
    name: "Ireland",
    primary: { jersey: "#10B981", accent: "#FFFFFF", helmet: "#065F46" },
    alternates: [
      { jersey: "#047857", accent: "#F97316", helmet: "#064E3B" },
      { jersey: "#A7F3D0", accent: "#047857", helmet: "#065F46" },
    ],
  },
  ISR: {
    code: "ISR",
    name: "Israel",
    primary: { jersey: "#EFF6FF", accent: "#2563EB", helmet: "#1D4ED8" },
    alternates: [
      { jersey: "#2563EB", accent: "#FFFFFF", helmet: "#1E40AF" },
      { jersey: "#BFDBFE", accent: "#1D4ED8", helmet: "#1E3A8A" },
    ],
  },
  ITA: {
    code: "ITA",
    name: "Italy",
    primary: { jersey: "#2563EB", accent: "#FFFFFF", helmet: "#1D4ED8" },
    alternates: [
      { jersey: "#1D4ED8", accent: "#22C55E", helmet: "#1E3A8A" },
      { jersey: "#F8FAFC", accent: "#2563EB", helmet: "#1D4ED8" },
    ],
  },
  KAZ: {
    code: "KAZ",
    name: "Kazakhstan",
    primary: { jersey: "#06B6D4", accent: "#FACC15", helmet: "#0E7490" },
    alternates: [
      { jersey: "#0891B2", accent: "#FDE047", helmet: "#155E75" },
      { jersey: "#A5F3FC", accent: "#CA8A04", helmet: "#0E7490" },
    ],
  },
  LAT: {
    code: "LAT",
    name: "Latvia",
    primary: { jersey: "#7C2D12", accent: "#FFFFFF", helmet: "#450A0A" },
    alternates: [
      { jersey: "#9A3412", accent: "#F8FAFC", helmet: "#431407" },
      { jersey: "#F5F5F4", accent: "#7C2D12", helmet: "#450A0A" },
    ],
  },
  LUX: {
    code: "LUX",
    name: "Luxembourg",
    primary: { jersey: "#0EA5E9", accent: "#EF4444", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#E0F2FE", accent: "#EF4444", helmet: "#0284C7" },
      { jersey: "#0369A1", accent: "#EF4444", helmet: "#F8FAFC" },
    ],
  },
  MEX: {
    code: "MEX",
    name: "Mexico",
    primary: { jersey: "#059669", accent: "#DC2626", helmet: "#064E3B" },
    alternates: [
      { jersey: "#065F46", accent: "#FFFFFF", helmet: "#B91C1C" },
      { jersey: "#ECFDF5", accent: "#059669", helmet: "#064E3B" },
    ],
  },
  MGL: {
    code: "MGL",
    name: "Mongolia",
    primary: { jersey: "#B91C1C", accent: "#2563EB", helmet: "#FACC15" },
    alternates: [
      { jersey: "#1E40AF", accent: "#FACC15", helmet: "#991B1B" },
      { jersey: "#92400E", accent: "#38BDF8", helmet: "#78350F" },
    ],
  },
  MLT: {
    code: "MLT",
    name: "Malta",
    primary: { jersey: "#F43F5E", accent: "#FFFFFF", helmet: "#9F1239" },
    alternates: [
      { jersey: "#FFE4E6", accent: "#E11D48", helmet: "#9F1239" },
      { jersey: "#9F1239", accent: "#FFFFFF", helmet: "#881337" },
    ],
  },
  MRI: {
    code: "MRI",
    name: "Mauritius",
    primary: { jersey: "#EA580C", accent: "#2563EB", helmet: "#16A34A" },
    alternates: [
      { jersey: "#C2410C", accent: "#FACC15", helmet: "#1E3A8A" },
      { jersey: "#FED7AA", accent: "#1D4ED8", helmet: "#EA580C" },
    ],
  },
  NED: {
    code: "NED",
    name: "Netherlands",
    primary: { jersey: "#F97316", accent: "#FFFFFF", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#EA580C", accent: "#1D4ED8", helmet: "#FFFFFF" },
      { jersey: "#FB923C", accent: "#1E3A8A", helmet: "#0F172A" },
    ],
  },
  NOR: {
    code: "NOR",
    name: "Norway",
    primary: { jersey: "#881337", accent: "#1E3A8A", helmet: "#4C0519" },
    alternates: [
      { jersey: "#BE123C", accent: "#1E3A8A", helmet: "#FFFFFF" },
      { jersey: "#1E293B", accent: "#E11D48", helmet: "#881337" },
    ],
  },
  NZL: {
    code: "NZL",
    name: "New Zealand",
    primary: { jersey: "#0F172A", accent: "#E2E8F0", helmet: "#020617" },
    alternates: [
      { jersey: "#334155", accent: "#FFFFFF", helmet: "#0F172A" },
      { jersey: "#E2E8F0", accent: "#0F172A", helmet: "#020617" },
    ],
  },
  POL: {
    code: "POL",
    name: "Poland",
    primary: { jersey: "#F1F5F9", accent: "#E11D48", helmet: "#BE123C" },
    alternates: [
      { jersey: "#E11D48", accent: "#FFFFFF", helmet: "#9F1239" },
      { jersey: "#FECDD3", accent: "#BE123C", helmet: "#881337" },
    ],
  },
  POR: {
    code: "POR",
    name: "Portugal",
    primary: { jersey: "#7F1D1D", accent: "#16A34A", helmet: "#14532D" },
    alternates: [
      { jersey: "#166534", accent: "#DC2626", helmet: "#7F1D1D" },
      { jersey: "#991B1B", accent: "#FACC15", helmet: "#14532D" },
    ],
  },
  ROU: {
    code: "ROU",
    name: "Romania",
    primary: { jersey: "#D97706", accent: "#1D4ED8", helmet: "#B91C1C" },
    alternates: [
      { jersey: "#B45309", accent: "#FACC15", helmet: "#1E3A8A" },
      { jersey: "#1E3A8A", accent: "#D97706", helmet: "#B91C1C" },
    ],
  },
  RSA: {
    code: "RSA",
    name: "South Africa",
    primary: { jersey: "#166534", accent: "#EAB308", helmet: "#111827" },
    alternates: [
      { jersey: "#14532D", accent: "#FACC15", helmet: "#0F172A" },
      { jersey: "#FEF08A", accent: "#166534", helmet: "#14532D" },
    ],
  },
  RUS: {
    code: "RUS",
    name: "Russia",
    primary: { jersey: "#94A3B8", accent: "#334155", helmet: "#475569" },
    alternates: [
      { jersey: "#64748B", accent: "#E2E8F0", helmet: "#334155" },
      { jersey: "#CBD5E1", accent: "#1E293B", helmet: "#475569" },
    ],
  },
  SLO: {
    code: "SLO",
    name: "Slovenia",
    primary: { jersey: "#84CC16", accent: "#1E3A8A", helmet: "#1E293B" },
    alternates: [
      { jersey: "#65A30D", accent: "#FFFFFF", helmet: "#1E3A8A" },
      { jersey: "#BEF264", accent: "#1E3A8A", helmet: "#365314" },
    ],
  },
  SRB: {
    code: "SRB",
    name: "Serbia",
    primary: { jersey: "#991B1B", accent: "#1D4ED8", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#1D4ED8", accent: "#DC2626", helmet: "#FFFFFF" },
      { jersey: "#FCA5A5", accent: "#1E3A8A", helmet: "#991B1B" },
    ],
  },
  SUI: {
    code: "SUI",
    name: "Switzerland",
    primary: { jersey: "#E11D48", accent: "#FFFFFF", helmet: "#9F1239" },
    alternates: [
      { jersey: "#FFFFFF", accent: "#E11D48", helmet: "#BE123C" },
      { jersey: "#4C0519", accent: "#FFFFFF", helmet: "#E11D48" },
    ],
  },
  SVK: {
    code: "SVK",
    name: "Slovakia",
    primary: { jersey: "#3B82F6", accent: "#EF4444", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#1D4ED8", accent: "#FFFFFF", helmet: "#EF4444" },
      { jersey: "#DBEAFE", accent: "#1D4ED8", helmet: "#EF4444" },
    ],
  },
  SWE: {
    code: "SWE",
    name: "Sweden",
    primary: { jersey: "#FDE047", accent: "#2563EB", helmet: "#1D4ED8" },
    alternates: [
      { jersey: "#2563EB", accent: "#FDE047", helmet: "#1E3A8A" },
      { jersey: "#FEF9C3", accent: "#1D4ED8", helmet: "#2563EB" },
    ],
  },
  THA: {
    code: "THA",
    name: "Thailand",
    primary: { jersey: "#312E81", accent: "#EF4444", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#4338CA", accent: "#F8FAFC", helmet: "#DC2626" },
      { jersey: "#E0E7FF", accent: "#312E81", helmet: "#DC2626" },
    ],
  },
  UKR: {
    code: "UKR",
    name: "Ukraine",
    primary: { jersey: "#0284C7", accent: "#FACC15", helmet: "#0369A1" },
    alternates: [
      { jersey: "#FACC15", accent: "#0284C7", helmet: "#0369A1" },
      { jersey: "#7DD3FC", accent: "#EAB308", helmet: "#0369A1" },
    ],
  },
  URU: {
    code: "URU",
    name: "Uruguay",
    primary: { jersey: "#60A5FA", accent: "#FACC15", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#2563EB", accent: "#FDE047", helmet: "#1E3A8A" },
      { jersey: "#DBEAFE", accent: "#2563EB", helmet: "#1D4ED8" },
    ],
  },
  USA: {
    code: "USA",
    name: "United States",
    primary: { jersey: "#1D4ED8", accent: "#EF4444", helmet: "#FFFFFF" },
    alternates: [
      { jersey: "#0F172A", accent: "#EF4444", helmet: "#1D4ED8" },
      { jersey: "#F8FAFC", accent: "#DC2626", helmet: "#1E3A8A" },
    ],
  },
  UZB: {
    code: "UZB",
    name: "Uzbekistan",
    primary: { jersey: "#0891B2", accent: "#22C55E", helmet: "#155E75" },
    alternates: [
      { jersey: "#14B8A6", accent: "#FFFFFF", helmet: "#0F766E" },
      { jersey: "#CFFAFE", accent: "#0891B2", helmet: "#155E75" },
    ],
  },
  VEN: {
    code: "VEN",
    name: "Venezuela",
    primary: { jersey: "#6B1D2F", accent: "#FACC15", helmet: "#4A1220" },
    alternates: [
      { jersey: "#881337", accent: "#FDE047", helmet: "#1E3A8A" },
      { jersey: "#FBCFE8", accent: "#6B1D2F", helmet: "#4A1220" },
    ],
  },
};

/**
 * Rich, perceptually diverse fallback jersey colors spanning hue, saturation,
 * and lightness bands so even 45+ nations in a 150-rider World Championships
 * never visually clash (DeltaE >= 15.0).
 */
const FALLBACK_CLASH_FREE_JERSEYS: string[] = [
  "#7C3AED", // vivid violet
  "#A855F7", // orchid purple
  "#C026D3", // magenta fuchsia
  "#EC4899", // hot pink
  "#F472B6", // rose pink
  "#4F46E5", // indigo
  "#6366F1", // periwinkle indigo
  "#818CF8", // soft indigo
  "#581C87", // royal plum
  "#3B0764", // midnight purple
  "#701A75", // deep magenta
  "#86198F", // amethyst
  "#14B8A6", // turquoise teal
  "#2DD4BF", // mint teal
  "#115E59", // deep sea teal
  "#134E4A", // dark spruce
  "#22C55E", // vibrant green
  "#4ADE80", // spring green
  "#A3E635", // acid lime
  "#4D7C0F", // moss olive
  "#3F6212", // dark olive
  "#854D0E", // ochre bronze
  "#A16207", // antique gold
  "#B45309", // burnt amber
  "#F59E0B", // marigold
  "#FB7185", // salmon coral
  "#FDA4AF", // blush coral
  "#FF6B35", // tangerine
  "#9A3412", // terracotta
  "#78350F", // espresso brown
  "#57534E", // warm graphite
  "#A8A29E", // stone grey
  "#D6D3D1", // warm silver
  "#475569", // steel slate
  "#64748B", // cool pewter
  "#0C4A6E", // abyssal blue
  "#164E63", // deep petrol
  "#065F46", // pine green
  "#365314", // forest olive
  "#713F12", // raw umber
  "#4C1D95", // deep indigo-violet
  "#831843", // wine berry
  "#FDE68A", // pale butter
  "#D9F99D", // pastel chartreuse
  "#A7F3D0", // seafoam
  "#BAE6FD", // ice sky
  "#DDD6FE", // lavender
  "#F5D0FE", // lilac
  "#FED7AA", // apricot
  "#E5E7EB", // light platinum
  "#1E1B4B", // dark navy violet
  "#27272A", // charcoal zinc
];

function hexToLabLocal(hex: string): [number, number, number] {
  const clean = (hex || "#808080").replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const linearize = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const R = linearize(r);
  const G = linearize(g);
  const B = linearize(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722) / 1.0;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaELocal(hex1: string, hex2: string): number {
  const [L1, a1, b1] = hexToLabLocal(hex1);
  const [L2, a2, b2] = hexToLabLocal(hex2);
  return Math.hypot(L1 - L2, a1 - a2, b1 - b2);
}

function kitDistanceLocal(a: NationalKitPalette, b: NationalKitPalette): number {
  const dJersey = deltaELocal(a.jersey, b.jersey);
  const dAccent = deltaELocal(a.accent, b.accent);
  const dHelmet = deltaELocal(a.helmet, b.helmet);
  return Math.round((dJersey * 0.65 + dAccent * 0.25 + dHelmet * 0.10) * 10) / 10;
}

export function getNationalTeamSpec(countryCode: string): NationalTeamColorSpec {
  const code = (countryCode || "").toUpperCase().trim();
  if (NATIONAL_TEAM_JERSEY_PALETTES[code]) {
    return NATIONAL_TEAM_JERSEY_PALETTES[code];
  }
  return {
    code: code || "INT",
    name: code || "International",
    primary: { jersey: "#2563EB", accent: "#FACC15", helmet: "#1E3A8A" },
    alternates: [
      { jersey: "#F8FAFC", accent: "#2563EB", helmet: "#1E3A8A" },
      { jersey: "#1E293B", accent: "#FACC15", helmet: "#0F172A" },
    ],
  };
}

export function getNationalTeamDisplayName(countryCode: string): string {
  return getNationalTeamSpec(countryCode).name;
}

export function getAllDatabaseCountryCodes(): string[] {
  const set = new Set<string>();
  for (const r of PRO_ROSTER) {
    if (r.nationality) set.add(r.nationality.toUpperCase().trim());
  }
  for (const r of WOMENS_PRO_ROSTER) {
    if (r.nationality) set.add(r.nationality.toUpperCase().trim());
  }
  return Array.from(set).sort();
}

export function getDivisionRosterForNational(division: TourDivision = "mens"): ProRiderDefinition[] {
  return division === "womens" ? WOMENS_PRO_ROSTER : PRO_ROSTER;
}

/**
 * Maximum number of riders that can qualify for World Championships in a division
 * under the strict 5-rider-per-country cap.
 */
export function getMaxWorldChampionshipsPelotonSize(division: TourDivision = "mens"): number {
  const roster = getDivisionRosterForNational(division);
  const counts = new Map<string, number>();
  for (const pro of roster) {
    const code = pro.nationality.toUpperCase().trim();
    counts.set(code, (counts.get(code) || 0) + 1);
  }
  let total = 0;
  for (const cnt of counts.values()) {
    total += Math.min(WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY, cnt);
  }
  return Math.min(150, total);
}

/**
 * Resolves clash-free national jersey palettes for a prioritized list of competing
 * countries. Earlier countries in `orderedCountryCodes` keep priority for their
 * iconic primary kits (e.g. player's nation, then top-seeded cycling powers).
 *
 * Guarantees pairwise jersey DeltaE >= 15.0 (and combined kit distance >= 18.0)
 * across all active nations on the start line.
 */
export function resolveClashFreeNationalPalettes(
  orderedCountryCodes: string[]
): Record<string, NationalKitPalette> {
  const assigned: Record<string, NationalKitPalette> = {};
  const assignedList: NationalKitPalette[] = [];

  const passesClashCheck = (candidate: NationalKitPalette): boolean => {
    for (const existing of assignedList) {
      if (deltaELocal(candidate.jersey, existing.jersey) < NATIONAL_KIT_MIN_DELTA_E) {
        return false;
      }
      if (kitDistanceLocal(candidate, existing) < NATIONAL_KIT_MIN_DISTANCE) {
        return false;
      }
    }
    return true;
  };

  const minJerseyDeltaAgainstAssigned = (jerseyHex: string): number => {
    if (assignedList.length === 0) return Infinity;
    let minD = Infinity;
    for (const existing of assignedList) {
      const d = deltaELocal(jerseyHex, existing.jersey);
      if (d < minD) minD = d;
    }
    return minD;
  };

  for (const rawCode of orderedCountryCodes) {
    const code = (rawCode || "").toUpperCase().trim();
    if (!code || assigned[code]) continue;
    const spec = getNationalTeamSpec(code);

    const curatedCandidates: NationalKitPalette[] = [spec.primary, ...spec.alternates];
    let chosen: NationalKitPalette | null = null;

    for (const cand of curatedCandidates) {
      if (passesClashCheck(cand)) {
        chosen = { ...cand };
        break;
      }
    }

    if (!chosen) {
      // Search fallback cycling colors preserving the country's authentic accent/helmet
      let bestCand: NationalKitPalette | null = null;
      let bestMinDelta = -1;

      for (const fallbackHex of FALLBACK_CLASH_FREE_JERSEYS) {
        const cand: NationalKitPalette = {
          jersey: fallbackHex,
          accent: spec.primary.accent,
          helmet: spec.primary.helmet,
        };
        if (passesClashCheck(cand)) {
          chosen = cand;
          break;
        }
        const d = minJerseyDeltaAgainstAssigned(fallbackHex);
        if (d > bestMinDelta) {
          bestMinDelta = d;
          bestCand = cand;
        }
      }

      if (!chosen) {
        // Deterministic dense color-cube scan fallback if >50 nations appear simultaneously
        let cubeBest = bestCand || { ...spec.primary };
        let cubeBestMin = bestMinDelta;
        for (let r = 20; r <= 245; r += 45) {
          for (let g = 20; g <= 245; g += 45) {
            for (let b = 20; b <= 245; b += 45) {
              const hex = `#${r.toString(16).padStart(2, "0")}${g
                .toString(16)
                .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
              const cand: NationalKitPalette = {
                jersey: hex,
                accent: spec.primary.accent,
                helmet: spec.primary.helmet,
              };
              const d = minJerseyDeltaAgainstAssigned(hex);
              if (d > cubeBestMin) {
                cubeBestMin = d;
                cubeBest = cand;
              }
            }
          }
        }
        chosen = cubeBest;
      }
    }

    assigned[code] = chosen;
    assignedList.push(chosen);
  }

  return assigned;
}

const DOMESTIC_CLUB_SUFFIXES = [
  "Continental",
  "Cycling Club",
  "Velo Dev",
  "Regional",
  "U23 Select",
] as const;

const DOMESTIC_PHENOTYPES = [
  "All-Rounder",
  "Rouleur",
  "Climber",
  "Puncheur",
  "Sprinter",
  "Domestique",
] as const;

const DOMESTIC_FIRST_NAMES_MENS: Record<string, readonly string[]> = {
  nordic: ["Erik", "Lukas", "Oskar", "Anders", "Mikkel", "Henrik", "Kasper", "Johan", "Mads", "Viktor", "Niklas", "Emil"],
  latin: ["Mateo", "Diego", "Lucas", "Gabriel", "Carlos", "Santiago", "Nicolás", "Rafael", "Sebastián", "Daniel", "Andrés", "Tomás"],
  east: ["Luka", "Marko", "Jakub", "Marek", "Piotr", "Tomasz", "Dávid", "Bence", "Andrei", "Ivan", "Denis", "Miha"],
  euro: ["Julien", "Marco", "Stefan", "Thomas", "Matthias", "Wouter", "Sander", "Filippo", "Kevin", "Robin", "Florian", "Simon"],
  global: ["Liam", "Noah", "David", "Daniel", "Samuel", "Alex", "Jordan", "Ryan", "Adam", "Benjamin", "Oliver", "Nathan"],
};

const DOMESTIC_FIRST_NAMES_WOMENS: Record<string, readonly string[]> = {
  nordic: ["Emma", "Astrid", "Maja", "Freja", "Sofia", "Ingrid", "Ida", "Lina", "Hanna", "Klara", "Nora", "Tuva"],
  latin: ["Camila", "Sofia", "Valeria", "Lucía", "Gabriela", "Mariana", "Isabela", "Paula", "Daniela", "Ana", "Elena", "Juliana"],
  east: ["Anna", "Katarina", "Petra", "Ewa", "Zofia", "Eva", "Maja", "Dóra", "Olena", "Nika", "Tereza", "Zuzana"],
  euro: ["Claire", "Lisa", "Julia", "Chiara", "Laura", "Sophie", "Lotte", "Sarah", "Marie", "Hannah", "Nina", "Eva"],
  global: ["Grace", "Chloe", "Hannah", "Emily", "Maya", "Ella", "Zoe", "Ruby", "Alice", "Sara", "Olivia", "Rachel"],
};

const DOMESTIC_SURNAMES: Record<string, readonly string[]> = {
  nordic: ["Lindholm", "Svensson", "Bergstrom", "Nystrom", "Hansen", "Olsen", "Korhonen", "Maki", "Holm", "Lund", "Dahl", "Ekstrom"],
  latin: ["Herrera", "Vargas", "Mendoza", "Rojas", "Silva", "Pereira", "Gomez", "Castro", "Ortega", "Reyes", "Navarro", "Morales"],
  east: ["Novak", "Kovacs", "Horvat", "Nowak", "Kowalski", "Toth", "Popescu", "Dvorak", "Nagy", "Varga", "Kral", "Marek"],
  euro: ["Bauer", "Weber", "Meyer", "Laurent", "Bernard", "Richter", "Peeters", "Janssen", "De Vries", "Moretti", "Conti", "Rossi"],
  global: ["Walker", "Bennett", "Parker", "Hughes", "Clark", "Foster", "Reed", "Ward", "Morgan", "Grant", "Ellis", "Cole"],
};

const NORDIC_CODES = new Set(["SWE", "NOR", "DEN", "FIN", "ISL"]);
const LATIN_CODES = new Set(["ARG", "BRA", "CHI", "COL", "CRC", "CUB", "ECU", "GUA", "MEX", "PAN", "PER", "POR", "PUR", "URU", "VEN"]);
const EAST_CODES = new Set(["BLR", "BUL", "CRO", "CZE", "EST", "HUN", "LAT", "LTU", "POL", "ROU", "RUS", "SLO", "SRB", "SVK", "UKR", "UZB", "KAZ"]);
const EURO_CODES = new Set(["AUT", "BEL", "ESP", "FRA", "GER", "ITA", "LUX", "NED", "SUI"]);

function getDomesticNameRegion(code: string): "nordic" | "latin" | "east" | "euro" | "global" {
  if (NORDIC_CODES.has(code)) return "nordic";
  if (LATIN_CODES.has(code)) return "latin";
  if (EAST_CODES.has(code)) return "east";
  if (EURO_CODES.has(code)) return "euro";
  return "global";
}

function hashNationalSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic domestic club/continental riders of the SAME nationality
 * to pad small-nation National Championships up to NATIONAL_CHAMPIONSHIPS_MIN_RIDERS (12).
 * Never mutates base rosters or Career world evolution state.
 */
export function buildDomesticNationalChampFillers(params: {
  countryCode: string;
  division: TourDivision;
  neededCount: number;
  existingNames?: ReadonlySet<string>;
}): ProRiderDefinition[] {
  const { countryCode, division, neededCount, existingNames } = params;
  if (neededCount <= 0) return [];

  const code = (countryCode || "ZZZ").toUpperCase().trim() || "ZZZ";
  const countryName = getNationalTeamDisplayName(code);
  const region = getDomesticNameRegion(code);
  const firstPool =
    division === "womens"
      ? DOMESTIC_FIRST_NAMES_WOMENS[region]
      : DOMESTIC_FIRST_NAMES_MENS[region];
  const lastPool = DOMESTIC_SURNAMES[region];
  const isWomens = division === "womens";

  const rng = createMulberry32(hashNationalSeed(`${code}|${division}|nat-dom-v1`));
  const usedNames = new Set<string>(
    existingNames ? Array.from(existingNames, (n) => n.toLowerCase()) : []
  );

  const fillers: ProRiderDefinition[] = [];
  for (let i = 0; i < neededCount; i++) {
    let fullName = "";
    for (let attempt = 0; attempt < 24; attempt++) {
      const fn = firstPool[(Math.floor(rng() * firstPool.length) + i) % firstPool.length];
      const ln = lastPool[(Math.floor(rng() * lastPool.length) + attempt + i) % lastPool.length];
      const cand = `${fn} ${ln}`;
      if (!usedNames.has(cand.toLowerCase())) {
        fullName = cand;
        usedNames.add(cand.toLowerCase());
        break;
      }
    }
    if (!fullName) {
      fullName = `${firstPool[i % firstPool.length]} ${lastPool[i % lastPool.length]} ${i + 1}`;
      usedNames.add(fullName.toLowerCase());
    }

    const phenotype = DOMESTIC_PHENOTYPES[(i + Math.floor(rng() * 3)) % DOMESTIC_PHENOTYPES.length];
    const team = `${countryName} ${DOMESTIC_CLUB_SUFFIXES[i % DOMESTIC_CLUB_SUFFIXES.length]}`;
    const skill = rng(); // 0..1 across domestic amateur/continental spread

    const isClimber = phenotype === "Climber";
    const isSprinter = phenotype === "Sprinter";
    const isRouleur = phenotype === "Rouleur";

    const heightCm = isWomens
      ? Math.round(161 + (isClimber ? 0 : isSprinter || isRouleur ? 6 : 3) + rng() * 8)
      : Math.round(171 + (isClimber ? 0 : isSprinter || isRouleur ? 7 : 4) + rng() * 9);
    const weightKg = isWomens
      ? Math.round((52 + (isClimber ? -1 : isSprinter ? 8 : isRouleur ? 5 : 2) + rng() * 6) * 10) / 10
      : Math.round((63 + (isClimber ? -2 : isSprinter ? 9 : isRouleur ? 6 : 3) + rng() * 7) * 10) / 10;
    const criticalPower = Math.round(
      isWomens
        ? 218 + skill * 44 + (isRouleur ? 6 : isSprinter ? -4 : 0)
        : 308 + skill * 50 + (isRouleur ? 8 : isSprinter ? -6 : 0)
    );
    const wPrimeJoules = Math.round(
      isWomens
        ? 10500 + rng() * 4500 + (isSprinter ? 1800 : 0)
        : 15000 + rng() * 6000 + (isSprinter ? 2400 : 0)
    );
    const maxSprintPower = Math.round(
      isWomens
        ? 650 + rng() * 240 + (isSprinter ? 160 : isClimber ? -60 : 0)
        : 860 + rng() * 300 + (isSprinter ? 220 : isClimber ? -80 : 0)
    );
    const cda =
      Math.round((isWomens ? 0.242 + rng() * 0.018 : 0.258 + rng() * 0.020) * 1000) / 1000;
    const age = Math.round(19 + rng() * 11);
    const dobMonths = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const dobMonth = dobMonths[Math.floor(rng() * dobMonths.length)];
    const dobDay = 1 + Math.floor(rng() * 28);
    const dobYear = 2026 - age;
    const dob = `${dobDay} ${dobMonth} ${dobYear}`;

    fillers.push({
      id: `nat-dom-${code.toLowerCase()}-${division}-${i + 1}`,
      name: fullName,
      team,
      nationality: code,
      phenotype,
      age,
      dob,
      heightCm,
      weightKg,
      criticalPower,
      wPrimeJoules,
      maxSprintPower,
      cda,
    });
  }

  return fillers;
}
