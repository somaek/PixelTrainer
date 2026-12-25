/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { calculateRiderRating } from '../roster.ts';
import { PRO_ROSTER, TEAM_COLOR_PALETTES } from '../rosterData.ts';
import { WOMENS_PRO_ROSTER, WOMENS_TEAM_COLOR_PALETTES } from '../womensRosterData.ts';
import { resolveRiderSkinToneForRender } from '../riderSkinTones.ts';
import type { RiderState, StageRaceJerseyType, TourDivision } from '../types.ts';

export interface RiderKitColors {
  jersey: THREE.Color;
  accent: THREE.Color;
  bib: THREE.Color;
  helmet: THREE.Color;
  skin: THREE.Color;
  sleeve: THREE.Color;
  sock: THREE.Color;
}

export interface KitHexSpec {
  jersey: string;
  accent: string;
  sleeve: string;
  bib: string;
  helmet: string;
  sock: string;
}

export interface TeamKitEntry3D extends KitHexSpec {
  team: string;
  division: TourDivision;
  rank: number;
  avgRating: number;
  maxRating: number;
  primaryBaseHex: string;
  shiftedToAlternate: boolean;
  shiftNote: string;
  minOklabDistanceToHigherRank: number;
}

interface CuratedKitCandidate {
  spec: KitHexSpec;
  note?: string;
}

interface CuratedTeamDef {
  primary: KitHexSpec;
  alternates?: CuratedKitCandidate[];
}

export const LAMBERT_DARK_FLOOR_HEX = '#1f242e';
export const LAMBERT_WHITE_CEIL_HEX = '#eef2f6';
const DEFAULT_BIB_HEX = '#1f242e';
const DEFAULT_SOCK_HEX = '#eef2f6';
const SKIN_FALLBACK_HEX = '#e5b899';

/**
 * Min weighted OKLab signature distance required between a lower-ranked team
 * and every higher-ranked team in the same division before shifting to an alternate.
 */
export const MIN_SIGNATURE_OKLAB_DIST = 0.135;

interface CachedKitColors {
  jersey: THREE.Color;
  accent: THREE.Color;
  sleeve: THREE.Color;
  bib: THREE.Color;
  helmet: THREE.Color;
  sock: THREE.Color;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function normalizeHex(hex: string | undefined, fallback: string): string {
  if (!hex || typeof hex !== 'string') return fallback;
  const trimmed = hex.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return fallback;
}

function parseHexChannels(hex: string): [number, number, number] {
  const clean = normalizeHex(hex, LAMBERT_DARK_FLOOR_HEX);
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  return [r, g, b];
}

function toHex(r: number, g: number, b: number): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  return (
    '#' +
    cr.toString(16).padStart(2, '0') +
    cg.toString(16).padStart(2, '0') +
    cb.toString(16).padStart(2, '0')
  );
}

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function hexRelativeLuminance(hex: string): number {
  const [r, g, b] = parseHexChannels(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

/**
 * Converts #rrggbb to OKLab [L, a, b] (Björn Ottosson's exact matrix).
 */
export function hexToOklab(hex: string): [number, number, number] {
  const [r8, g8, b8] = parseHexChannels(hex);
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabDistance(hexA: string, hexB: string): number {
  const [la, aa, ba] = hexToOklab(hexA);
  const [lb, ab, bb] = hexToOklab(hexB);
  const dL = la - lb;
  const da = aa - ab;
  const db = ba - bb;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * Weighted OKLab signature distance prioritizing the behind-the-pack view:
 * torso back (45%), horizontal back/chest band (25%), shoulders/sleeves (15%),
 * helmet (10%), bib shorts (5%).
 */
export function computeKitSignatureOklabDistance(a: KitHexSpec, b: KitHexSpec): number {
  const dj = oklabDistance(a.jersey, b.jersey);
  const da = oklabDistance(a.accent, b.accent);
  const ds = oklabDistance(a.sleeve, b.sleeve);
  const dh = oklabDistance(a.helmet, b.helmet);
  const db = oklabDistance(a.bib, b.bib);
  return Math.sqrt(
    0.45 * dj * dj + 0.25 * da * da + 0.15 * ds * ds + 0.1 * dh * dh + 0.05 * db * db
  );
}

/**
 * Clamps and tunes sRGB colors for MeshLambertMaterial + ACESFilmicToneMapping:
 * - Prevents crushed pure-black silhouettes (minimum luminance >= #1f242e).
 * - Tones down pure-white #ffffff into soft off-white #eef2f6 to prevent sunlit glare blowout.
 * - Keeps sock/shoe vertex multiplier bright enough so cycling shoes never muddy.
 */
export function tuneHexForLambert3D(
  hex: string | undefined,
  role: 'jersey' | 'accent' | 'sleeve' | 'bib' | 'helmet' | 'sock',
  fallback: string
): string {
  const norm = normalizeHex(hex, fallback);
  const [r, g, b] = parseHexChannels(norm);

  if (role === 'sock') {
    const lum = hexRelativeLuminance(norm);
    if (lum < 0.48) {
      // Tint white/pastel sock so merged cycling shoe upper stays bright white
      return toHex(170 + r * 0.3, 175 + g * 0.3, 182 + b * 0.28);
    }
    if (r >= 242 && g >= 244 && b >= 248) return LAMBERT_WHITE_CEIL_HEX;
    return norm;
  }

  // Ceil glare-prone pure whites to soft #eef2f6
  if (r >= 240 && g >= 242 && b >= 245) {
    return LAMBERT_WHITE_CEIL_HEX;
  }

  // Raise overly dark swatches above #1f242e while preserving cool-dark hue tint
  const [fr, fg, fb] = parseHexChannels(LAMBERT_DARK_FLOOR_HEX);
  const floorLum = hexRelativeLuminance(LAMBERT_DARK_FLOOR_HEX);
  const lum = hexRelativeLuminance(norm);
  if (lum < floorLum) {
    const t = clamp01((floorLum - lum) / Math.max(1e-5, floorLum));
    const blend = Math.max(0.55, t);
    let cr = Math.round(r + (fr - r) * blend);
    let cg = Math.round(g + (fg - g) * blend);
    let cb = Math.round(b + (fb - b) * blend);
    let candidate = toHex(cr, cg, cb);
    let guard = 0;
    while (hexRelativeLuminance(candidate) < floorLum && guard < 24) {
      cr = Math.min(255, cr + 1);
      cg = Math.min(255, cg + 1);
      cb = Math.min(255, cb + 1);
      candidate = toHex(cr, cg, cb);
      guard++;
    }
    return candidate;
  }

  return norm;
}

function tuneKitSpec(spec: KitHexSpec): KitHexSpec {
  return {
    jersey: tuneHexForLambert3D(spec.jersey, 'jersey', '#3b82f6'),
    accent: tuneHexForLambert3D(spec.accent, 'accent', '#eef2f6'),
    sleeve: tuneHexForLambert3D(spec.sleeve, 'sleeve', spec.jersey),
    bib: tuneHexForLambert3D(spec.bib, 'bib', DEFAULT_BIB_HEX),
    helmet: tuneHexForLambert3D(spec.helmet, 'helmet', '#232934'),
    sock: tuneHexForLambert3D(spec.sock, 'sock', DEFAULT_SOCK_HEX),
  };
}

/**
 * Curated real-life 2025/2026 Men's & Women's pro team colorways tuned for behind-the-pack 3D clarity.
 * Lower-ranked teams include authentic secondary/alternate kits when a higher-rated team occupies a nearby OKLab region.
 */
const CURATED_TEAM_DEFS: Record<string, CuratedTeamDef> = {
  // ─── Top Men's WorldTour / ProTeams (and unified Women's squads) ─────────────────
  'UAE Team Emirates - XRG': {
    primary: {
      jersey: '#eef2f6', // Clean pearl-white body
      accent: '#dc2626', // Bold UAE scarlet chest/back band
      sleeve: '#eef2f6',
      bib: '#202530', // Cool black-navy bibs
      helmet: '#232934', // Carbon helmet
      sock: '#eef2f6',
    },
  },
  'Netcompany INEOS': {
    primary: {
      jersey: '#ea580c', // TotalEnergies/INEOS flame orange
      accent: '#222938', // Deep navy sash
      sleeve: '#222938', // Signature dark shoulder/sleeve fade
      bib: '#1f242e',
      helmet: '#c2410c', // Grenadier ember helmet
      sock: '#eef2f6',
    },
  },
  'Lidl - Trek': {
    primary: {
      jersey: '#dc2626', // Lidl crimson red torso
      accent: '#facc15', // Sunburst Lidl yellow chest block
      sleeve: '#1e3a8a', // Signature cobalt navy sleeves/shoulders
      bib: '#1f242e',
      helmet: '#1e3a8a', // Cobalt helmet with tri-color contrast
      sock: '#eef2f6',
    },
  },
  'Red Bull - BORA - hansgrohe': {
    primary: {
      jersey: '#223266', // Rich midnight indigo (Lambert-safe dark navy)
      accent: '#ef4444', // Red Bull racing scarlet band
      sleeve: '#334e8d', // Two-tone aero slate-blue sleeve
      bib: '#1f242e',
      helmet: '#e2e8f0', // Signature metallic Red Bull silver-white lid
      sock: '#eef2f6',
    },
  },
  'Team Visma | Lease a Bike': {
    primary: {
      jersey: '#eab308', // Iconic Killer-Bee yellow
      accent: '#232732', // Honeycomb black-slate band
      sleeve: '#eab308',
      bib: '#1f242e',
      helmet: '#232732',
      sock: '#fef08a', // Yellow-white pro sock
    },
  },
  'Bahrain Victorious': {
    primary: {
      jersey: '#881c28', // Pearl-Burgundy maroon
      accent: '#2dd4bf', // Bahrain turquoise-mint wave band
      sleeve: '#881c28',
      bib: '#25212b',
      helmet: '#232934',
      sock: '#eef2f6',
    },
  },
  'Decathlon CMA CGM Team': {
    primary: {
      jersey: '#14b8a6', // Decathlon glacier teal
      accent: '#eef2f6', // Crisp white band
      sleeve: '#1d4ed8', // CMA CGM cobalt shoulder accent
      bib: '#1f242e',
      helmet: '#eef2f6', // Classic pro white lid
      sock: '#eef2f6',
    },
  },
  'EF Education - EasyPost': {
    primary: {
      jersey: '#ec4899', // EF hot magenta pink
      accent: '#facc15', // EF hi-vis volt yellow
      sleeve: '#ec4899',
      bib: '#272134',
      helmet: '#db2777',
      sock: '#fbcfe8', // Rosy pro sock
    },
  },
  'Team Jayco AlUla': {
    primary: {
      jersey: '#4f46e5', // Electric violet-indigo
      accent: '#38bdf8', // AlUla oasis sky band
      sleeve: '#4f46e5',
      bib: '#222538',
      helmet: '#312e81',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#4f46e5', // Electric violet-indigo with crisp white sleeves/helmet
          accent: '#eef2f6',
          sleeve: '#eef2f6',
          bib: '#222538',
          helmet: '#eef2f6',
          sock: '#eef2f6',
        },
        note: 'High-contrast indigo + white sleeve/helmet alternate separating from #7 Alpecin - Premier Tech',
      },
    ],
  },
  'Uno-X Mobility': {
    primary: {
      jersey: '#f59e0b', // Mustard-amber Uno-X gold
      accent: '#dc2626', // Uno-X crimson chest band
      sleeve: '#dc2626', // Bold crimson sleeves
      bib: '#1f242e',
      helmet: '#dc2626',
      sock: '#fef08a',
    },
    alternates: [
      {
        spec: {
          jersey: '#84cc16', // High-contrast citrus-lime variant vs Visma yellow
          accent: '#dc2626',
          sleeve: '#dc2626',
          bib: '#1f242e',
          helmet: '#3f6212',
          sock: '#eef2f6',
        },
        note: 'High-contrast chartreuse-lime + crimson sleeve alternate separating from #5 Visma yellow',
      },
    ],
  },
  'Movistar Team': {
    primary: {
      jersey: '#0284c7', // Telefónica cerulean blue
      accent: '#22d3ee', // Glowing M cyan chest stripe
      sleeve: '#0284c7',
      bib: '#1f2534',
      helmet: '#eef2f6',
      sock: '#bae6fd',
    },
  },
  'XDS Astana Team': {
    primary: {
      jersey: '#06b6d4', // Iconic Kazakhstan sky turquoise
      accent: '#fde047', // Golden steppe sun band
      sleeve: '#06b6d4',
      bib: '#1f2634',
      helmet: '#0891b2',
      sock: '#eef2f6',
    },
  },
  'Lotto Intermarché': {
    primary: {
      jersey: '#be185d', // Lotto carmine-berry
      accent: '#a3e635', // Intermarché neon lime chest block
      sleeve: '#a3e635', // Unmistakable rear shoulder split
      bib: '#24212c',
      helmet: '#881337',
      sock: '#eef2f6',
    },
  },
  'Soudal Quick-Step': {
    primary: {
      jersey: '#2563eb', // Wolfpack royal blue
      accent: '#eef2f6', // Crisp white sponsor chest band
      sleeve: '#eef2f6', // Classic white-sleeved Quick-Step top
      bib: '#1f242e',
      helmet: '#1d4ed8',
      sock: '#eef2f6',
    },
  },
  'Groupama - FDJ United': {
    primary: {
      jersey: '#e2e8f0', // Ice silver-white body
      accent: '#1d4ed8', // French tricolore royal blue chest band
      sleeve: '#dc2626', // French crimson right/left sleeves
      bib: '#1f2536',
      helmet: '#dc2626',
      sock: '#eef2f6',
    },
  },
  'Tudor Pro Cycling Team': {
    primary: {
      jersey: '#252a34', // Matte stealth charcoal (clamped >= #1f242e)
      accent: '#ef4444', // Swiss Tudor shield scarlet band
      sleeve: '#252a34',
      bib: '#1f242e',
      helmet: '#232832',
      sock: '#fecdd3',
    },
  },
  'Pinarello Q36.5 Pro Cycling Team': {
    primary: {
      jersey: '#1d5c38', // British racing forest green
      accent: '#fbbf24', // Gold Pinarello trim
      sleeve: '#1d5c38',
      bib: '#1f2723',
      helmet: '#1f2723',
      sock: '#eef2f6',
    },
  },
  Cofidis: {
    primary: {
      jersey: '#f43f5e', // Cofidis vermilion coral
      accent: '#eef2f6', // Clean white chest panel
      sleeve: '#eef2f6', // White shoulders
      bib: '#25222d',
      helmet: '#9f1239',
      sock: '#eef2f6',
    },
  },
  'Alpecin - Premier Tech': {
    primary: {
      jersey: '#1e40af', // Deep Alpecin cobalt denim
      accent: '#38bdf8', // Premier Tech ice-blue stripe
      sleeve: '#1e40af',
      bib: '#1f242e',
      helmet: '#232934',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#475569', // Authentic Alpecin-Deceuninck washed denim-grey
          accent: '#38bdf8', // Premier Tech azure band
          sleeve: '#38bdf8', // Light blue aero sleeves
          bib: '#1f242e',
          helmet: '#38bdf8',
          sock: '#eef2f6',
        },
        note: 'Washed slate-denim + azure Premier Tech alternate separating from #4 Red Bull & #14 Soudal',
      },
    ],
  },
  'NSN Cycling Team': {
    primary: {
      jersey: '#059669', // Emerald green
      accent: '#fbbf24', // Warm amber band
      sleeve: '#059669',
      bib: '#1f2624',
      helmet: '#1b4332',
      sock: '#eef2f6',
    },
  },
  TotalEnergies: {
    primary: {
      jersey: '#38bdf8', // Clean sky azure
      accent: '#ef4444', // TotalEnergies red dash
      sleeve: '#1d4ed8', // Cobalt sleeves
      bib: '#1f242e',
      helmet: '#1e3a8a',
      sock: '#eef2f6',
    },
  },
  'Unibet Rose Rockets': {
    primary: {
      jersey: '#5eead4', // Pastel mint turquoise
      accent: '#f43f5e', // Rose pink contrast band
      sleeve: '#5eead4',
      bib: '#1f2626',
      helmet: '#047857',
      sock: '#eef2f6',
    },
  },
  'Team Picnic PostNL': {
    primary: {
      jersey: '#57534e', // Warm stone slate
      accent: '#f97316', // Twin-stripe PostNL orange
      sleeve: '#f97316', // Bold orange sleeves for easy rear ID
      bib: '#222329',
      helmet: '#262523',
      sock: '#eef2f6',
    },
  },
  'Caja Rural - Seguros RGA': {
    primary: {
      jersey: '#16a34a', // Navarra emerald-clover green
      accent: '#eef2f6', // Crisp white chest panel
      sleeve: '#16a34a',
      bib: '#1f2622',
      helmet: '#14532d',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#22c55e', // Brighter Kelly green + white sleeves vs #17 Q36.5 & #20 NSN
          accent: '#eef2f6',
          sleeve: '#eef2f6',
          bib: '#1f2622',
          helmet: '#15803d',
          sock: '#eef2f6',
        },
        note: 'Kelly green + white sleeve alternate separating from #17 Q36.5 & #20 NSN emerald',
      },
    ],
  },
  'Burgos Burpellet BH': {
    primary: {
      jersey: '#9333ea', // Signature Burgos purple
      accent: '#f472b6', // Magenta BH band
      sleeve: '#9333ea',
      bib: '#262030',
      helmet: '#581c87',
      sock: '#fbcfe8',
    },
  },
  'Team Polti VisitMalta': {
    primary: {
      jersey: '#b45309', // Malta amber-terracotta
      accent: '#facc15', // Sun yellow sash
      sleeve: '#b45309',
      bib: '#262120',
      helmet: '#431407',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#eef2f6', // Authentic Polti Tour clean white + warm terracotta sleeves/band
          accent: '#dc2626',
          sleeve: '#b45309',
          bib: '#252120',
          helmet: '#b45309',
          sock: '#eef2f6',
        },
        note: 'White/terracotta alternate avoiding overlap with #2 INEOS flame orange',
      },
    ],
  },
  'Equipo Kern Pharma': {
    primary: {
      jersey: '#a7f3d0', // Signature pastel mint-pharma
      accent: '#15803d', // Pine sash
      sleeve: '#a7f3d0',
      bib: '#1f2523',
      helmet: '#15803d',
      sock: '#eef2f6',
    },
  },
  'Euskaltel - Euskadi': {
    primary: {
      jersey: '#fb923c', // Tide Basque tangerine
      accent: '#262b36', // Slate-black Basque stripe
      sleeve: '#fb923c',
      bib: '#1f242e',
      helmet: '#c2410c',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#fdba74', // Lighter sunlit Basque apricot + slate sleeves vs #2 INEOS
          accent: '#15803d', // Basque ikurriña green trim
          sleeve: '#262b36',
          bib: '#1f242e',
          helmet: '#ea580c',
          sock: '#eef2f6',
        },
        note: 'Light Basque apricot + dark slate sleeves preserving orange exclusivity for #2 Netcompany INEOS',
      },
    ],
  },
  'MBH Bank CSB Telecom Fort': {
    primary: {
      jersey: '#a21caf', // Deep plum-fuchsia
      accent: '#38bdf8', // Azure band
      sleeve: '#a21caf',
      bib: '#26202c',
      helmet: '#701a75',
      sock: '#eef2f6',
    },
  },
  'Bardiani CSF 7 Saber': {
    primary: {
      jersey: '#4d7c0f', // Military/olive green
      accent: '#ec4899', // Neon Giro pink sash
      sleeve: '#4d7c0f',
      bib: '#22261e',
      helmet: '#365314',
      sock: '#eef2f6',
    },
  },
  'Solution Tech NIPPO Rali': {
    primary: {
      jersey: '#93c5fd', // Powder ice-blue
      accent: '#1d4ed8', // NIPPO cobalt band
      sleeve: '#93c5fd',
      bib: '#1f2532',
      helmet: '#1d4ed8',
      sock: '#eef2f6',
    },
  },
  'Li Ning Star': {
    primary: {
      jersey: '#fde68a', // Warm imperial champagne gold
      accent: '#dc2626', // Li Ning scarlet dragon band
      sleeve: '#dc2626',
      bib: '#252122',
      helmet: '#b91c1c',
      sock: '#fef08a',
    },
    alternates: [
      {
        spec: {
          jersey: '#eef2f6', // Crisp pearl-cream + scarlet dragon band & sleeves separating from yellow/amber squads
          accent: '#dc2626',
          sleeve: '#b91c1c',
          bib: '#252122',
          helmet: '#b91c1c',
          sock: '#fef08a',
        },
        note: 'Pearl-white + scarlet dragon sleeve alternate separating from #32 gold/amber overlaps',
      },
    ],
  },
  'Roojai Insurance Winspace': {
    primary: {
      jersey: '#c084fc', // Lavender violet
      accent: '#272c38', // Slate stripe
      sleeve: '#c084fc',
      bib: '#24222e',
      helmet: '#581c87',
      sock: '#eef2f6',
    },
  },
  'Terengganu Cycling Team': {
    primary: {
      jersey: '#0f766e', // Deep lagoon teal
      accent: '#facc15', // Gold sultan stripe
      sleeve: '#0f766e',
      bib: '#1f2626',
      helmet: '#134e4a',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#134e4a', // Deep pine-teal + bright yellow sleeves vs #7 Decathlon & #20 NSN
          accent: '#fde047',
          sleeve: '#fde047',
          bib: '#1f2626',
          helmet: '#facc15',
          sock: '#fef08a',
        },
        note: 'Deep pine-teal + bright gold shoulder alternate separating from #7 Decathlon',
      },
    ],
  },

  // ─── Women's WorldTour & ProTeams (28 squads) ───────────────────────────────────
  'CANYON//SRAM': {
    primary: {
      jersey: '#581c87', // Geometric deep purple
      accent: '#22d3ee', // Electric neon cyan stroke
      sleeve: '#ec4899', // Signature Canyon//SRAM hot pink sleeve contrast
      bib: '#241f32',
      helmet: '#ec4899',
      sock: '#eef2f6',
    },
  },
  'FDJ United - SUEZ': {
    primary: {
      jersey: '#1d4ed8', // French cobalt royal blue
      accent: '#ef4444', // Scarlet sponsor stripe
      sleeve: '#eef2f6', // Crisp white pro sleeves
      bib: '#1f2536',
      helmet: '#eef2f6',
      sock: '#eef2f6',
    },
  },
  "UAE Team L'IMAD": {
    primary: {
      jersey: '#eef2f6', // Pearl white Emirates base
      accent: '#dc2626', // UAE crimson chest stripe
      sleeve: '#fbbf24', // Warm gold shoulder accent distinguishing ADQ/L'IMAD
      bib: '#202530',
      helmet: '#232934',
      sock: '#eef2f6',
    },
  },
  'Team SD Worx - Protime': {
    primary: {
      jersey: '#db2777', // SD Worx raspberry magenta
      accent: '#fbbf24', // Sunrise amber-gold wave
      sleeve: '#f472b6', // Sunset rose shoulders
      bib: '#291e2a',
      helmet: '#831843',
      sock: '#fbcfe8',
    },
  },
  'EF Education-Oatly': {
    primary: {
      jersey: '#f9a8d4', // Oatly pastel flamingo pink
      accent: '#fef08a', // Cream oat pale yellow
      sleeve: '#f9a8d4',
      bib: '#28202c',
      helmet: '#db2777',
      sock: '#eef2f6',
    },
  },
  'AG Insurance - Soudal Team': {
    primary: {
      jersey: '#0369a1', // Deep cerulean
      accent: '#fbbf24', // AG gold stripe
      sleeve: '#38bdf8', // Crisp light azure sleeves
      bib: '#1f2532',
      helmet: '#0c4a6e',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#38bdf8', // Sky-azure Soudal variant + gold band separating from #8 Movistar
          accent: '#fbbf24',
          sleeve: '#1e3a8a',
          bib: '#1f2532',
          helmet: '#facc15',
          sock: '#eef2f6',
        },
        note: 'Sky-azure + gold chest band alternate separating from #8 Movistar cerulean',
      },
    ],
  },
  'Liv AlUla Jayco': {
    primary: {
      jersey: '#14b8a6', // Liv celeste-turquoise
      accent: '#6d28d9', // AlUla imperial purple band
      sleeve: '#6d28d9', // Two-tone Liv/Jayco purple shoulders
      bib: '#232030',
      helmet: '#0f766e',
      sock: '#eef2f6',
    },
  },
  'Fenix-Premier Tech': {
    primary: {
      jersey: '#9a3412', // Signature Fenix Sienna/terracotta
      accent: '#fdba74', // Warm apricot band
      sleeve: '#9a3412',
      bib: '#242022',
      helmet: '#431407',
      sock: '#eef2f6',
    },
  },
  'Human Powered Health': {
    primary: {
      jersey: '#f97316', // Vibrant sunset orange
      accent: '#7e22ce', // Health ultraviolet band
      sleeve: '#f97316',
      bib: '#26202a',
      helmet: '#c2410c',
      sock: '#eef2f6',
    },
  },
  'Laboral Kutxa - Fundación Euskadi': {
    primary: {
      jersey: '#a21caf', // Kutxa mulberry purple
      accent: '#fb923c', // Euskadi tangerine stripe
      sleeve: '#a21caf',
      bib: '#26202a',
      helmet: '#4a044e',
      sock: '#eef2f6',
    },
  },
  'Cofidis Women Team': {
    primary: {
      jersey: '#f43f5e', // Cofidis coral red
      accent: '#eef2f6', // Crisp white band
      sleeve: '#eef2f6',
      bib: '#25222d',
      helmet: '#9f1239',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#fb7185', // Coral-rose alternate with white sleeves separating from #5 Lidl-Trek
          accent: '#eef2f6',
          sleeve: '#eef2f6',
          bib: '#25222d',
          helmet: '#be123c',
          sock: '#eef2f6',
        },
        note: 'Rose-coral + white sleeve alternate separating from #5 Lidl-Trek red',
      },
    ],
  },
  'St Michel - Preference Home - Auber93': {
    primary: {
      jersey: '#38bdf8', // Azure blue
      accent: '#ea580c', // St Michel biscuit orange band
      sleeve: '#38bdf8',
      bib: '#1f2530',
      helmet: '#0369a1',
      sock: '#eef2f6',
    },
  },
  'VolkerWessels Cycling Team': {
    primary: {
      jersey: '#0891b2', // Dutch teal-cyan
      accent: '#f43f5e', // Crimson-coral chevron
      sleeve: '#0891b2',
      bib: '#1f262c',
      helmet: '#164e63',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#0d9488', // Deep Dutch canal teal + warm coral-pink shoulders separating from #8 Movistar
          accent: '#fb7185',
          sleeve: '#fb7185',
          bib: '#1f262c',
          helmet: '#134e4a',
          sock: '#eef2f6',
        },
        note: 'Deep canal-teal + coral-pink sleeve alternate separating from #8 Movistar blue',
      },
    ],
  },
  'Lotto Intermarché Ladies': {
    primary: {
      jersey: '#7f1d1d', // Classic Lotto Bordeaux red
      accent: '#bef264', // Acid lime contrast band
      sleeve: '#7f1d1d',
      bib: '#242024',
      helmet: '#450a0a',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#be185d', // Matching Lotto carmine-berry + acid lime sleeves separating from #11 Fenix terracotta
          accent: '#a3e635',
          sleeve: '#a3e635',
          bib: '#24212c',
          helmet: '#881337',
          sock: '#eef2f6',
        },
        note: 'Carmine-berry + acid lime shoulder alternate matching Lotto Intermarché identity away from #11 Fenix',
      },
    ],
  },
  'Ma Petite Entreprise': {
    primary: {
      jersey: '#10b981', // Fresh emerald green
      accent: '#fef08a', // Canary yellow trim
      sleeve: '#10b981',
      bib: '#1f2724',
      helmet: '#064e3b',
      sock: '#eef2f6',
    },
  },
  'Mayenne Monbana My Pie': {
    primary: {
      jersey: '#b45309', // Rich caramel bronze
      accent: '#6ee7b7', // Mint-emerald sash
      sleeve: '#b45309',
      bib: '#252220',
      helmet: '#78350f',
      sock: '#eef2f6',
    },
  },
  "Liv AlUla Jayco Women's Continental Team": {
    primary: {
      jersey: '#2dd4bf', // Bright aqua-celeste
      accent: '#7c3aed', // Violet band
      sleeve: '#2dd4bf',
      bib: '#232030',
      helmet: '#134e4a',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#6d28d9', // Inverted AlUla royal purple base + aqua band vs #10 senior Liv squad
          accent: '#2dd4bf',
          sleeve: '#2dd4bf',
          bib: '#232030',
          helmet: '#5b21b6',
          sock: '#eef2f6',
        },
        note: 'Inverted AlUla purple primary + aqua chest band distinguishing Continental squad from #10 Liv senior',
      },
    ],
  },
  'Vini Fantini - BePink': {
    primary: {
      jersey: '#d946ef', // Neon BePink orchid
      accent: '#34d399', // Mint green stripe
      sleeve: '#d946ef',
      bib: '#26202c',
      helmet: '#86198f',
      sock: '#fbcfe8',
    },
  },
  "O'Shea Red Chilli Bikes": {
    primary: {
      jersey: '#450a0a', // Deep chilli garnet
      accent: '#ef4444', // Flame scarlet stripe
      sleeve: '#450a0a',
      bib: '#222024',
      helmet: '#fbbf24',
      sock: '#eef2f6',
    },
  },
  'Citymesh - Customm Pro Cycling Team': {
    primary: {
      jersey: '#a78bfa', // Periwinkle lilac
      accent: '#262444', // Indigo band (Lambert-safe)
      sleeve: '#a78bfa',
      bib: '#222234',
      helmet: '#5b21b6',
      sock: '#eef2f6',
    },
  },
  'AG Insurance Soudal Devo Team': {
    primary: {
      jersey: '#0284c7', // Cerulean blue
      accent: '#facc15', // Yellow sash
      sleeve: '#0284c7',
      bib: '#1f2532',
      helmet: '#075985',
      sock: '#eef2f6',
    },
    alternates: [
      {
        spec: {
          jersey: '#eef2f6', // White AG Devo kit + cerulean & gold sleeves separating from #8 Movistar & #9 AG Senior
          accent: '#0284c7',
          sleeve: '#facc15',
          bib: '#1f2532',
          helmet: '#0284c7',
          sock: '#eef2f6',
        },
        note: 'Crisp off-white AG Devo alternate with cerulean/gold trim separating from #8 Movistar & #9 AG Senior',
      },
    ],
  },
  'Hitec Products - Fluid Control': {
    primary: {
      jersey: '#94a3b8', // Silver Nordic steel
      accent: '#0369a1', // Deep fjord blue stripe for high behind-the-pack contrast
      sleeve: '#94a3b8',
      bib: '#222630',
      helmet: '#f97316', // High-vis Nordic orange lid
      sock: '#eef2f6',
    },
  },
  'DAS - Hutchinson': {
    primary: {
      jersey: '#15803d', // Racing British green
      accent: '#e2e8f0', // Silver stripe
      sleeve: '#15803d',
      bib: '#1f2622',
      helmet: '#1f2723',
      sock: '#eef2f6',
    },
  },
};

function fallbackSpecForTeam(
  team: string,
  basePalette: { jersey: string; accent: string; helmet: string } | undefined
): KitHexSpec {
  const j = basePalette?.jersey ?? '#3b82f6';
  const a = basePalette?.accent ?? '#eef2f6';
  const h = basePalette?.helmet ?? '#232934';
  const s = team.length % 2 === 0 ? j : a;
  return tuneKitSpec({
    jersey: j,
    accent: a,
    sleeve: s,
    bib: DEFAULT_BIB_HEX,
    helmet: h,
    sock: DEFAULT_SOCK_HEX,
  });
}

function resolveDivisionTable(
  division: TourDivision,
  roster: ReadonlyArray<{ team: string; criticalPower: number; weightKg: number; phenotype: string }>,
  basePalettes: Record<string, { jersey: string; accent: string; helmet: string }>
): TeamKitEntry3D[] {
  const byTeam = new Map<string, number[]>();
  for (const r of roster) {
    let arr = byTeam.get(r.team);
    if (!arr) {
      arr = [];
      byTeam.set(r.team, arr);
    }
    arr.push(calculateRiderRating(r).rating);
  }

  const ranked = Array.from(byTeam.entries())
    .map(([team, ratings]) => {
      ratings.sort((a, b) => b - a);
      const top8 = ratings.slice(0, 8);
      const avg = top8.reduce((sum, v) => sum + v, 0) / top8.length;
      return {
        team,
        avgRating: Number(avg.toFixed(2)),
        maxRating: Number((ratings[0] ?? 0).toFixed(2)),
      };
    })
    .sort((a, b) => b.avgRating - a.avgRating || b.maxRating - a.maxRating || a.team.localeCompare(b.team));

  const resolved: TeamKitEntry3D[] = [];
  for (let i = 0; i < ranked.length; i++) {
    const info = ranked[i]!;
    const def = CURATED_TEAM_DEFS[info.team];
    const basePalette = basePalettes[info.team];
    const primary = def ? tuneKitSpec(def.primary) : fallbackSpecForTeam(info.team, basePalette);

    const minDist = (candidate: KitHexSpec): number => {
      if (resolved.length === 0) return 1.0;
      let best = Number.POSITIVE_INFINITY;
      for (let prevIdx = 0; prevIdx < resolved.length; prevIdx++) {
        const d = computeKitSignatureOklabDistance(candidate, resolved[prevIdx]!);
        if (d < best) best = d;
      }
      return best;
    };

    let chosen = primary;
    let bestDist = minDist(primary);
    let shiftedToAlternate = false;
    let shiftNote = 'Primary icon palette';

    if (bestDist < MIN_SIGNATURE_OKLAB_DIST && def?.alternates && def.alternates.length > 0) {
      for (const alt of def.alternates) {
        const tunedAlt = tuneKitSpec(alt.spec);
        const altDist = minDist(tunedAlt);
        if (altDist > bestDist + 0.01) {
          chosen = tunedAlt;
          bestDist = altDist;
          shiftedToAlternate = true;
          shiftNote = alt.note ?? 'Shifted to alternate accent to avoid collision with higher-rated team';
        }
      }
    }

    resolved.push({
      team: info.team,
      division,
      rank: i + 1,
      avgRating: info.avgRating,
      maxRating: info.maxRating,
      primaryBaseHex: normalizeHex(basePalette?.jersey, primary.jersey),
      shiftedToAlternate,
      shiftNote,
      minOklabDistanceToHigherRank: Number(bestDist.toFixed(3)),
      ...chosen,
    });
  }

  return resolved;
}

const MENS_TEAM_KIT_TABLE: TeamKitEntry3D[] = resolveDivisionTable('mens', PRO_ROSTER, TEAM_COLOR_PALETTES);
const WOMENS_TEAM_KIT_TABLE: TeamKitEntry3D[] = resolveDivisionTable(
  'womens',
  WOMENS_PRO_ROSTER,
  WOMENS_TEAM_COLOR_PALETTES
);

const TEAM_KIT_CACHE = new Map<string, CachedKitColors>();

function makeCachedKitColors(spec: KitHexSpec): CachedKitColors {
  return {
    jersey: new THREE.Color(spec.jersey),
    accent: new THREE.Color(spec.accent),
    sleeve: new THREE.Color(spec.sleeve),
    bib: new THREE.Color(spec.bib),
    helmet: new THREE.Color(spec.helmet),
    sock: new THREE.Color(spec.sock),
  };
}

// Register Women's first then Men's so shared flagship squads (Lidl-Trek, Visma, Movistar, Uno-X, Picnic PostNL)
// use their cohesive WorldTour primary kits when looked up by team name alone.
for (const entry of WOMENS_TEAM_KIT_TABLE) {
  TEAM_KIT_CACHE.set(entry.team, makeCachedKitColors(entry));
}
for (const entry of MENS_TEAM_KIT_TABLE) {
  TEAM_KIT_CACHE.set(entry.team, makeCachedKitColors(entry));
}

const LEADER_KIT_CACHE: Record<StageRaceJerseyType, CachedKitColors> = {
  gc: makeCachedKitColors(
    tuneKitSpec({
      jersey: '#facc15',
      accent: '#232732',
      sleeve: '#facc15',
      bib: '#1f242e',
      helmet: '#facc15',
      sock: '#eef2f6',
    })
  ),
  sprint: makeCachedKitColors(
    tuneKitSpec({
      jersey: '#22c55e',
      accent: '#232732',
      sleeve: '#22c55e',
      bib: '#1f242e',
      helmet: '#22c55e',
      sock: '#eef2f6',
    })
  ),
  kom: makeCachedKitColors(
    tuneKitSpec({
      jersey: '#ef4444',
      accent: '#eef2f6',
      sleeve: '#eef2f6',
      bib: '#1f242e',
      helmet: '#ef4444',
      sock: '#eef2f6',
    })
  ),
};

const CUSTOM_KIT_CACHE = new Map<string, CachedKitColors>();
const SKIN_COLOR_CACHE = new Map<string, THREE.Color>();
const SKIN_FALLBACK_COLOR = new THREE.Color(SKIN_FALLBACK_HEX);

function getCachedSkinColor(skinTone: string | undefined): THREE.Color {
  if (!skinTone || typeof skinTone !== 'string') return SKIN_FALLBACK_COLOR;
  let cached = SKIN_COLOR_CACHE.get(skinTone);
  if (!cached) {
    cached = new THREE.Color();
    try {
      cached.setStyle(skinTone);
    } catch {
      cached.copy(SKIN_FALLBACK_COLOR);
    }
    SKIN_COLOR_CACHE.set(skinTone, cached);
  }
  return cached;
}

function getOrCreateCustomKit(rider: RiderState): CachedKitColors {
  const key = `${rider.jerseyColor}|${rider.accentColor}|${rider.helmetColor}`;
  let cached = CUSTOM_KIT_CACHE.get(key);
  if (!cached) {
    const jHex = tuneHexForLambert3D(rider.jerseyColor, 'jersey', '#3b82f6');
    const aHex = tuneHexForLambert3D(rider.accentColor, 'accent', '#eef2f6');
    const hHex = tuneHexForLambert3D(rider.helmetColor, 'helmet', '#232934');
    cached = makeCachedKitColors({
      jersey: jHex,
      accent: aHex,
      sleeve: jHex,
      bib: DEFAULT_BIB_HEX,
      helmet: hHex,
      sock: DEFAULT_SOCK_HEX,
    });
    CUSTOM_KIT_CACHE.set(key, cached);
  }
  return cached;
}

function copyCachedKit(src: CachedKitColors, skin: THREE.Color, out: RiderKitColors): void {
  out.jersey.copy(src.jersey);
  out.accent.copy(src.accent);
  out.sleeve.copy(src.sleeve);
  out.bib.copy(src.bib);
  out.helmet.copy(src.helmet);
  out.sock.copy(src.sock);
  out.skin.copy(skin);
}

/**
 * Returns the rating-sorted 3D kit table for a division (or both divisions).
 */
export function getRankedTeamKit3DTable(division?: TourDivision): TeamKitEntry3D[] {
  if (division === 'mens') return MENS_TEAM_KIT_TABLE.slice();
  if (division === 'womens') return WOMENS_TEAM_KIT_TABLE.slice();
  return MENS_TEAM_KIT_TABLE.concat(WOMENS_TEAM_KIT_TABLE);
}

/**
 * Zero-allocation runtime lookup for Three.js InstancedMesh rider colors.
 * Priority:
 *  1. Active classification jersey (Yellow GC, Green Sprint, Red KOM)
 *  2. World / National Championships country-flag kit (tuned for Lambert 3D)
 *  3. Rating-ordered 3D pro team kit palette (cached THREE.Color map)
 *  4. Custom / fallback rider colors (cached on first lookup)
 */
export function resolveRiderKitColors3D(rider: RiderState, out: RiderKitColors): void {
  const skin = getCachedSkinColor(resolveRiderSkinToneForRender(rider));

  if (rider.activeJersey && rider.activeJersey in LEADER_KIT_CACHE) {
    copyCachedKit(LEADER_KIT_CACHE[rider.activeJersey], skin, out);
    return;
  }

  const isChampionship =
    rider.raceMode === 'world-championships' || rider.raceMode === 'national-championships';
  if (!isChampionship && rider.team) {
    const teamKit = TEAM_KIT_CACHE.get(rider.team);
    if (teamKit) {
      copyCachedKit(teamKit, skin, out);
      return;
    }
  }

  copyCachedKit(getOrCreateCustomKit(rider), skin, out);
}
