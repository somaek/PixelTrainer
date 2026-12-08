/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RiderState } from './types.ts';
import { STAGE_RACE_JERSEY_META } from './stageRace.ts';
import {
  getRiderLastName,
  getRiderOverheadBadgeRect,
  getRiderActiveBadgeEmoji,
  NameCardRect,
} from './pixelRenderer.ts';

/**
 * Controls the offscreen resolution of the V2 sprite pass.
 * 1.0 renders at full native resolution (multiplied by devicePixelRatio up to 2x)
 * so the rider body and bike geometry match the exact sharpness of the road and peloton.
 */
export const PIXEL_SCALE = 1.0;

/**
 * Controls the crisp 1 logical-pixel outline opacity around the rider silhouette (0.0 = off, 1.0 = solid).
 */
export const OUTLINE_ALPHA = 0.55;

const LOGICAL_BOX_SIZE = 128;
const LOGICAL_ANCHOR_X = 64;
const LOGICAL_ANCHOR_Y = 96;
const OUTLINE_COLOR = '#1a1826';

// True 700c road-bike wheel proportions (~17.6px diameter = ~39% of 45px hoods rider height)
// with the tire bottom pinned strictly to the exact legacy road contact line (y = +7.0).
const ROAD_CONTACT_Y = 7.0;
const WHEEL_TIRE_STROKE_RADIUS = 8.0;
const WHEEL_TIRE_LINE_WIDTH = 1.6;
const WHEEL_OUTER_RADIUS = WHEEL_TIRE_STROKE_RADIUS + WHEEL_TIRE_LINE_WIDTH / 2; // 8.8px -> 17.6px diameter
const WHEEL_RIM_STROKE_RADIUS = 6.7;
const WHEEL_RIM_LINE_WIDTH = 1.1;
const WHEEL_HUB_Y = ROAD_CONTACT_Y - WHEEL_OUTER_RADIUS; // -1.8px so tire bottom stays pinned at +7.0
const REAR_WHEEL_X = -14;
const FRONT_WHEEL_X = 18;

const BOTTOM_BRACKET_X = 1.5;
const BOTTOM_BRACKET_Y = -2.0;
const BASE_SEAT_TUBE_TOP_X = -3;
const BASE_SEAT_TUBE_TOP_Y = -16;
const BASE_HEAD_TUBE_TOP_X = 12.5;
const BASE_HEAD_TUBE_TOP_Y = -18.5;

// Consistent top-left directional light unit vector for 16-bit highlights & shadows
const LIGHT_DIR_X = -0.7071;
const LIGHT_DIR_Y = -0.7071;

// Smooth posture transition durations (seconds)
const SPRINT_BLEND_TAU_SEC = 0.14;
const CLIMB_STAND_BLEND_DURATION_SEC = 0.3;
const PLAYER_CLIMB_HYSTERESIS_HOLD_SEC = 0.35;

// Module-level reusable offscreen scratch canvases (never allocated per rider or per frame)
const spriteCanvas: HTMLCanvasElement | null =
  typeof document !== 'undefined' ? document.createElement('canvas') : null;
const outlineCanvas: HTMLCanvasElement | null =
  typeof document !== 'undefined' ? document.createElement('canvas') : null;

let spriteCtx: CanvasRenderingContext2D | null = null;
let outlineCtx: CanvasRenderingContext2D | null = null;
let initializedPixelScale = 0;
let initializedDpr = 0;

function ensureScratchCanvases(): {
  sCanvas: HTMLCanvasElement;
  oCanvas: HTMLCanvasElement;
  sCtx: CanvasRenderingContext2D;
  oCtx: CanvasRenderingContext2D;
  texW: number;
  texH: number;
  dpr: number;
} | null {
  if (!spriteCanvas || !outlineCanvas) return null;

  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const effectiveScale = PIXEL_SCALE * dpr;
  const texW = Math.max(16, Math.round(LOGICAL_BOX_SIZE * effectiveScale));
  const texH = Math.max(16, Math.round(LOGICAL_BOX_SIZE * effectiveScale));

  if (
    initializedPixelScale !== PIXEL_SCALE ||
    initializedDpr !== dpr ||
    spriteCanvas.width !== texW ||
    spriteCanvas.height !== texH
  ) {
    spriteCanvas.width = texW;
    spriteCanvas.height = texH;
    outlineCanvas.width = texW;
    outlineCanvas.height = texH;
    spriteCtx = spriteCanvas.getContext('2d');
    outlineCtx = outlineCanvas.getContext('2d');
    initializedPixelScale = PIXEL_SCALE;
    initializedDpr = dpr;
  }

  if (!spriteCtx || !outlineCtx) return null;
  return {
    sCanvas: spriteCanvas,
    oCanvas: outlineCanvas,
    sCtx: spriteCtx,
    oCtx: outlineCtx,
    texW,
    texH,
    dpr,
  };
}

interface RiderVisualPostureState {
  sprintBlend: number;
  isStandingClimb: boolean;
  climbStandRawBlend: number;
  climbStandBlend: number;
  playerPendingStanding: boolean | null;
  playerPendingHoldSec: number;
  aiBoutRemainingSec: number;
  aiBoutCounter: number;
  aiOnClimb: boolean;
  lastMs: number;
}

const SHADED_COLOR_CACHE = new Map<string, string>();
const TEAM_KIT_STYLE_CACHE = new Map<string, TeamKitVisualStyle>();
const RIDER_BUILD_SCALE_CACHE = new Map<string, number>();
const RIDER_DANCE_TENDENCY_CACHE = new Map<string, number>();
const RIDER_VISUAL_POSTURE_STATE = new Map<string | number, RiderVisualPostureState>();

export type JerseyKitPattern =
  | 'solid-sleeve'
  | 'chest-band'
  | 'yoke'
  | 'sash'
  | 'chest-stripes'
  | 'leader';

interface TeamKitVisualStyle {
  pattern: JerseyKitPattern;
  helmetColor: string;
  helmetStripeColor: string | null;
  sockColor: string;
  sockBandColor: string;
  shoeUpperColor: string;
  shoeSoleColor: string;
  sleeveColor: string;
  sleeveCuffColor: string | null;
}

/**
 * Deterministic 32-bit FNV-1a hash for stable per-team kit and per-rider build/climbing traits.
 */
function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Derives a deterministic height/torso scale modifier in [0.96, 1.05] from each rider's ID.
 */
function getRiderBuildScale(riderId: string): number {
  const cached = RIDER_BUILD_SCALE_CACHE.get(riderId);
  if (cached !== undefined) return cached;
  const h = hashString(riderId || 'rider');
  const scale = 0.96 + (h % 91) / 1000; // 0.960 .. 1.050
  RIDER_BUILD_SCALE_CACHE.set(riderId, scale);
  return scale;
}

/**
 * Derives a deterministic climbing personality trait `danceTendency` in [0.25, 1.0] from rider ID
 * so some AI riders spin seated while others frequently dance on the pedals.
 */
function getRiderDanceTendency(riderId: string): number {
  const cached = RIDER_DANCE_TENDENCY_CACHE.get(riderId);
  if (cached !== undefined) return cached;
  const h = hashString(`${riderId || 'rider'}|dance-tendency`);
  const tendency = 0.25 + (h % 751) / 1000; // 0.250 .. 1.000
  RIDER_DANCE_TENDENCY_CACHE.set(riderId, tendency);
  return tendency;
}

function deterministicBoutRandom(riderId: string, boutIdx: number, salt: number): number {
  return (hashString(`${riderId}|bout:${boutIdx}|s:${salt}`) % 10000) / 10000;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Computes the target fraction of AI riders standing on a climb at a given gradient (%)
 * modulated by each rider's deterministic `danceTendency` (0.25..1.0):
 * - < 4.0%: 0%
 * - 4.0%–6.5%: ~10%–25% of pack standing
 * - 6.5%–9.5%: ~35%–55% of pack standing
 * - > 9.5%: ~65%–85% of pack standing
 */
function computeAiStandingTargetProbability(gradePct: number, danceTendency: number): number {
  if (gradePct < 4.0) return 0;

  let packBaseProb: number;
  if (gradePct < 6.5) {
    const t = (gradePct - 4.0) / 2.5;
    packBaseProb = lerp(0.11, 0.25, t);
  } else if (gradePct < 9.5) {
    const t = (gradePct - 6.5) / 3.0;
    packBaseProb = lerp(0.35, 0.56, t);
  } else {
    const t = Math.min(1, (gradePct - 9.5) / 4.0);
    packBaseProb = lerp(0.65, 0.85, t);
  }

  // Center around mean danceTendency (~0.625) so pack-wide average tracks target percentages
  const tendencyScale = 0.45 + 0.88 * danceTendency; // 0.67x (seated spinner) .. 1.33x (dancer)
  return Math.max(0.04, Math.min(0.92, packBaseProb * tendencyScale));
}

/**
 * Steps lightweight per-rider visual posture blends (sprint & out-of-the-saddle standing climb)
 * using module-level state so core simulation physics & rider state stay untouched.
 */
function stepRiderVisualPostureState(
  rider: RiderState,
  isWinnerCelebrating: boolean,
  isSprinting: boolean
): { sprintBlend: number; climbStandBlend: number; isStandingClimb: boolean } {
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const riderId = rider.id || rider.name || 'rider';
  const gradePct = (rider.currentGradient || 0) * 100;
  const cadence = rider.cadence || 0;
  const cp = rider.criticalPower || 300;
  const liveEffortWatts =
    typeof rider.targetPower === 'number' ? rider.targetPower : rider.power || 0;

  // Player cadence hysteresis applies to human-controlled riders (Smart Trainer or Manual Sim).
  // In AI Auto Sim (`isPlayer && isTrainerControlled === false && controlMode === 'tactical'`),
  // the AI drives the player's avatar so it uses the AI rhythmic climbing bout state machine.
  const isTrainerPlayer = Boolean(rider.isPlayer && rider.isTrainerControlled !== false);
  const isManualSimPlayer = Boolean(
    rider.isPlayer && rider.isTrainerControlled === false && rider.controlMode === 'manual'
  );
  const usesPlayerClimbTrigger = isTrainerPlayer || isManualSimPlayer;

  const evaluatePlayerClimbWants = (currentlyStanding: boolean): boolean => {
    if (isManualSimPlayer) {
      // Manual Sim controls watts rather than cadence (cadence is speed-derived), so trigger
      // standing climb on low-speed grinding (< 75 RPM) OR sustained climbing effort on >= 4% climbs.
      const wantsEnter =
        gradePct > 3.0 &&
        cadence > 20 &&
        (cadence < 75 ||
          rider.posture === 'standing' ||
          (gradePct >= 4.0 && liveEffortWatts >= cp * 0.92));
      const wantsExit =
        gradePct < 2.5 ||
        cadence < 15 ||
        (cadence >= 79 &&
          rider.posture !== 'standing' &&
          !(gradePct >= 3.5 && liveEffortWatts >= cp * 0.85));
      return currentlyStanding ? !wantsExit : wantsEnter;
    }
    // Smart Trainer player hysteresis:
    // Enter when grade > 3.0% AND 20 < cadence < 75.
    // Stay standing until grade < 2.5% OR cadence >= 79 OR cadence < 15.
    const wantsEnter = gradePct > 3.0 && cadence > 20 && cadence < 75;
    const wantsExit = gradePct < 2.5 || cadence >= 79 || cadence < 15;
    return currentlyStanding ? !wantsExit : wantsEnter;
  };

  let state = RIDER_VISUAL_POSTURE_STATE.get(riderId);
  if (!state || nowMs < state.lastMs || nowMs - state.lastMs > 2000) {
    const initialSprint = isSprinting ? 1 : 0;
    let initialStandingClimb = false;
    let initialBoutSec = 0;
    let initialOnClimb = false;

    if (!isWinnerCelebrating) {
      if (usesPlayerClimbTrigger) {
        initialStandingClimb = evaluatePlayerClimbWants(false);
      } else if (gradePct >= 4.0 && rider.speed > 0.8) {
        initialOnClimb = true;
        const tendency = getRiderDanceTendency(riderId);
        const prob = computeAiStandingTargetProbability(gradePct, tendency);
        initialStandingClimb = deterministicBoutRandom(riderId, 0, 1) < prob;
        // Stagger initial phase across the pack so riders never flip in lockstep
        initialBoutSec = 2 + deterministicBoutRandom(riderId, 0, 2) * 12;
      }
    }

    state = {
      sprintBlend: initialSprint,
      isStandingClimb: initialStandingClimb,
      climbStandRawBlend: initialStandingClimb ? 1 : 0,
      climbStandBlend: initialStandingClimb ? 1 : 0,
      playerPendingStanding: null,
      playerPendingHoldSec: 0,
      aiBoutRemainingSec: initialBoutSec,
      aiBoutCounter: 1,
      aiOnClimb: initialOnClimb,
      lastMs: nowMs,
    };
    RIDER_VISUAL_POSTURE_STATE.set(riderId, state);
    return {
      sprintBlend: state.sprintBlend,
      climbStandBlend: state.climbStandBlend,
      isStandingClimb: state.isStandingClimb,
    };
  }

  const dtSec = Math.min(0.1, Math.max(0, (nowMs - state.lastMs) / 1000));
  state.lastMs = nowMs;

  // 1. Smooth sprint blend (sprint always overrides standingClimb)
  const sprintTarget = isSprinting ? 1 : 0;
  if (dtSec > 0) {
    const alpha = 1 - Math.exp(-dtSec / SPRINT_BLEND_TAU_SEC);
    state.sprintBlend += (sprintTarget - state.sprintBlend) * alpha;
    if (Math.abs(sprintTarget - state.sprintBlend) < 0.005) {
      state.sprintBlend = sprintTarget;
    }
  }

  // 2. Standing Climb ("dancing on the pedals") trigger & hysteresis state machine
  if (isWinnerCelebrating) {
    state.isStandingClimb = false;
    state.playerPendingStanding = null;
    state.playerPendingHoldSec = 0;
    state.aiOnClimb = false;
    state.aiBoutRemainingSec = 0;
  } else if (usesPlayerClimbTrigger) {
    // Require ~0.35s sustained hold before toggling to eliminate threshold flicker.
    const desiredStanding = evaluatePlayerClimbWants(state.isStandingClimb);

    if (desiredStanding !== state.isStandingClimb) {
      if (state.playerPendingStanding === desiredStanding) {
        state.playerPendingHoldSec += dtSec;
      } else {
        state.playerPendingStanding = desiredStanding;
        state.playerPendingHoldSec = dtSec;
      }
      if (state.playerPendingHoldSec >= PLAYER_CLIMB_HYSTERESIS_HOLD_SEC) {
        state.isStandingClimb = desiredStanding;
        state.playerPendingStanding = null;
        state.playerPendingHoldSec = 0;
      }
    } else {
      state.playerPendingStanding = null;
      state.playerPendingHoldSec = 0;
    }
  } else {
    // AI avatars (and AI Auto Sim player): never stand below 4.0% grade; above 4.0%, stagger 6–16s standing bouts
    if (gradePct < 4.0 || rider.speed < 0.8) {
      state.isStandingClimb = false;
      state.aiOnClimb = false;
      state.aiBoutRemainingSec = 0;
    } else {
      const danceTendency = getRiderDanceTendency(riderId);
      const standProb = computeAiStandingTargetProbability(gradePct, danceTendency);
      const avgStandSec = 11;
      const idealSitSec = avgStandSec * ((1 - standProb) / Math.max(0.08, standProb));

      if (!state.aiOnClimb) {
        // Entering a >= 4% climb: stagger initial state & remaining duration across riders
        state.aiOnClimb = true;
        const rStart = deterministicBoutRandom(riderId, state.aiBoutCounter, 3);
        const rDur = deterministicBoutRandom(riderId, state.aiBoutCounter, 4);
        state.aiBoutCounter++;
        state.isStandingClimb = rStart < standProb;
        if (state.isStandingClimb) {
          state.aiBoutRemainingSec = 6 + rDur * 10; // 6..16s standing bout
        } else {
          // Initial staggered seated lead-in before first standing bout
          state.aiBoutRemainingSec = Math.max(2, Math.min(36, idealSitSec * (0.25 + rDur * 0.75)));
        }
      } else {
        // If a climb steepens (e.g. ramps from 4% -> 8% -> 11%), compress overly long seated timers
        // locked in at the gentler foot of the climb so riders rise naturally on steeper pitches.
        if (!state.isStandingClimb) {
          const maxSeatedRemaining = Math.max(2.5, Math.min(36, idealSitSec * 1.15));
          if (state.aiBoutRemainingSec > maxSeatedRemaining) {
            const rCompress = deterministicBoutRandom(riderId, state.aiBoutCounter, 6);
            state.aiBoutRemainingSec = maxSeatedRemaining * (0.35 + 0.65 * rCompress);
          }
        }

        state.aiBoutRemainingSec -= dtSec;
        if (state.aiBoutRemainingSec <= 0) {
          const rDur = deterministicBoutRandom(riderId, state.aiBoutCounter, 5);
          state.aiBoutCounter++;
          if (state.isStandingClimb) {
            // Finish standing bout -> sit down for a grade-scaled seated stretch
            state.isStandingClimb = false;
            state.aiBoutRemainingSec = Math.max(
              3.5,
              Math.min(48, idealSitSec * (0.7 + rDur * 0.6))
            );
          } else {
            // Start a fresh 6 to 16-second standing climb bout
            state.isStandingClimb = true;
            state.aiBoutRemainingSec = 6 + rDur * 10;
          }
        }
      }
    }
  }

  // 3. Smooth ~0.3s organic interpolation for rising out of or sitting back onto the saddle
  const climbTarget = state.isStandingClimb ? 1 : 0;
  if (dtSec > 0) {
    const step = dtSec / CLIMB_STAND_BLEND_DURATION_SEC;
    if (state.climbStandRawBlend < climbTarget) {
      state.climbStandRawBlend = Math.min(1, state.climbStandRawBlend + step);
    } else if (state.climbStandRawBlend > climbTarget) {
      state.climbStandRawBlend = Math.max(0, state.climbStandRawBlend - step);
    }
    state.climbStandBlend = smoothstep01(state.climbStandRawBlend);
  }

  return {
    sprintBlend: state.sprintBlend,
    climbStandBlend: state.climbStandBlend,
    isStandingClimb: state.isStandingClimb,
  };
}

const TEAM_KIT_PATTERNS: readonly Exclude<JerseyKitPattern, 'leader'>[] = [
  'solid-sleeve',
  'chest-band',
  'yoke',
  'sash',
  'chest-stripes',
];

/**
 * Resolves deterministic per-team jersey pattern, helmet color, sock color, and shoe color.
 * Special leader/KOM/points jerseys stay unmistakable (solid primary + clean accent band).
 */
function resolveRiderKitStyle(rider: RiderState): TeamKitVisualStyle {
  const teamKey = rider.team || rider.jerseyColor || 'default';
  const activeKey = rider.activeJersey || 'team';
  const cacheKey = `${teamKey}|${activeKey}|${rider.jerseyColor}|${rider.accentColor}|${rider.helmetColor}`;
  const cached = TEAM_KIT_STYLE_CACHE.get(cacheKey);
  if (cached) return cached;

  // Preserve special stage-race leader / points / KOM jerseys as solid + clean accent band
  if (rider.activeJersey) {
    const leaderStyle: TeamKitVisualStyle = {
      pattern: 'leader',
      helmetColor: rider.helmetColor || rider.jerseyColor,
      helmetStripeColor: rider.accentColor,
      sockColor: '#f8fafc',
      sockBandColor: rider.jerseyColor,
      shoeUpperColor: '#ffffff',
      shoeSoleColor: '#1e293b',
      sleeveColor: rider.jerseyColor,
      sleeveCuffColor: rider.accentColor,
    };
    TEAM_KIT_STYLE_CACHE.set(cacheKey, leaderStyle);
    return leaderStyle;
  }

  const teamHash = hashString(teamKey);
  const pattern = TEAM_KIT_PATTERNS[teamHash % TEAM_KIT_PATTERNS.length];

  // Decoupled helmet color per team: team primary, crisp pro white, or stealth dark charcoal
  const helmetVariant = (teamHash >>> 3) % 3;
  let helmetColor = rider.helmetColor || rider.jerseyColor;
  let helmetStripeColor: string | null = null;
  if (helmetVariant === 1) {
    helmetColor = '#f1f5f9';
    helmetStripeColor = rider.jerseyColor;
  } else if (helmetVariant === 2) {
    helmetColor = '#262b38';
    helmetStripeColor = rider.accentColor;
  }

  // Decoupled sock & cuff color per team
  const sockVariant = (teamHash >>> 6) % 4;
  let sockColor = '#f8fafc';
  let sockBandColor = rider.jerseyColor;
  if (sockVariant === 1) {
    sockColor = '#f8fafc';
    sockBandColor = rider.accentColor;
  } else if (sockVariant === 2) {
    sockColor = '#1f2533';
    sockBandColor = rider.accentColor;
  } else if (sockVariant === 3) {
    sockColor = shadeColor(rider.jerseyColor, 26);
    sockBandColor = '#ffffff';
  }

  // Decoupled shoe color per team
  const shoeVariant = (teamHash >>> 9) % 4;
  let shoeUpperColor = '#ffffff';
  let shoeSoleColor = '#1e293b';
  if (shoeVariant === 2) {
    shoeUpperColor = '#1e2430';
    shoeSoleColor = '#0f172a';
  } else if (shoeVariant === 3) {
    shoeUpperColor = '#e2e8f0';
    shoeSoleColor = '#1e293b';
  }

  // Sleeve styling harmonizes with kit pattern
  let sleeveColor = rider.jerseyColor;
  let sleeveCuffColor: string | null = null;
  if (pattern === 'solid-sleeve') {
    sleeveCuffColor = rider.accentColor;
  } else if (pattern === 'yoke') {
    sleeveColor = rider.accentColor;
    sleeveCuffColor = rider.jerseyColor;
  } else if (pattern === 'chest-band' || pattern === 'sash') {
    sleeveCuffColor = rider.accentColor;
  }

  const style: TeamKitVisualStyle = {
    pattern,
    helmetColor,
    helmetStripeColor,
    sockColor,
    sockBandColor,
    shoeUpperColor,
    shoeSoleColor,
    sleeveColor,
    sleeveCuffColor,
  };
  TEAM_KIT_STYLE_CACHE.set(cacheKey, style);
  return style;
}

function parseRgbChannels(color: string): [number, number, number] {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const match = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (match) {
    return [parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10)];
  }
  return [128, 128, 128];
}

/**
 * 16-bit hue-shifted color helper with module-level caching (zero per-frame allocations).
 * Positive `percent` (e.g. +18) lifts toward warm sunlight; negative `percent` (e.g. -22)
 * deepens with a subtle cool indigo shadow shift.
 */
export function shadeColor(hex: string, percent: number): string {
  const key = `${hex}|${percent}`;
  const cached = SHADED_COLOR_CACHE.get(key);
  if (cached) return cached;

  const [r, g, b] = parseRgbChannels(hex);
  let nr = r;
  let ng = g;
  let nb = b;

  if (percent > 0) {
    const t = Math.min(1, percent / 100);
    nr = r + (255 - r) * t * 0.94 + 8 * t;
    ng = g + (250 - g) * t * 0.9 + 4 * t;
    nb = b + (232 - b) * t * 0.72;
  } else if (percent < 0) {
    const t = Math.min(1, Math.abs(percent) / 100);
    nr = r * (1 - t * 1.07) + 4 * t;
    ng = g * (1 - t * 1.01) + 6 * t;
    nb = b * (1 - t * 0.87) + 14 * t;
  }

  const cr = Math.max(0, Math.min(255, Math.round(nr)));
  const cg = Math.max(0, Math.min(255, Math.round(ng)));
  const cb = Math.max(0, Math.min(255, Math.round(nb)));
  const result = `rgb(${cr}, ${cg}, ${cb})`;
  SHADED_COLOR_CACHE.set(key, result);
  return result;
}

/**
 * Draws a clean tapered limb segment polygon from (x1, y1) to (x2, y2) with optional
 * 16-bit top-left lit edge highlight.
 */
function fillTaperedSegment(
  targetCtx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rStart: number,
  rEnd: number,
  fillStyle: string,
  highlightStyle?: string
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) return;

  // Choose unit normal pointing closest to top-left light source
  let nx = -dy / len;
  let ny = dx / len;
  if (nx * LIGHT_DIR_X + ny * LIGHT_DIR_Y < 0) {
    nx = -nx;
    ny = -ny;
  }

  const p1x = x1 + nx * rStart;
  const p1y = y1 + ny * rStart;
  const p2x = x2 + nx * rEnd;
  const p2y = y2 + ny * rEnd;
  const p3x = x2 - nx * rEnd;
  const p3y = y2 - ny * rEnd;
  const p4x = x1 - nx * rStart;
  const p4y = y1 - ny * rStart;

  targetCtx.fillStyle = fillStyle;
  targetCtx.beginPath();
  targetCtx.moveTo(p1x, p1y);
  targetCtx.lineTo(p2x, p2y);
  targetCtx.lineTo(p3x, p3y);
  targetCtx.lineTo(p4x, p4y);
  targetCtx.closePath();
  targetCtx.fill();

  if (highlightStyle) {
    const inset = 0.4;
    targetCtx.strokeStyle = highlightStyle;
    targetCtx.lineWidth = 0.95;
    targetCtx.beginPath();
    targetCtx.moveTo(p1x - nx * inset, p1y - ny * inset);
    targetCtx.lineTo(p2x - nx * inset, p2y - ny * inset);
    targetCtx.stroke();
  }
}

/**
 * Exact 2-bone analytical knee solver for cycling leg kinematics.
 * Keeps both hip and pedal tightly anchored throughout the full 360° crank stroke
 * across seated, standing-climb, and raised-forward sprint hip positions with zero detachment.
 */
function solveCyclistKnee(
  hipX: number,
  hipY: number,
  pedalX: number,
  pedalY: number,
  thighLen: number,
  shinLen: number
): { x: number; y: number } {
  const dx = pedalX - hipX;
  const dy = pedalY - hipY;
  const rawDist = Math.hypot(dx, dy);
  if (rawDist < 0.001) {
    return { x: hipX + 4, y: hipY + 2 };
  }

  // Ensure segment reach always bridges hip->pedal cleanly even at peak downstroke extension
  const minSum = rawDist + 0.35;
  let l1 = thighLen;
  let l2 = shinLen;
  if (l1 + l2 < minSum) {
    const boost = minSum / (l1 + l2);
    l1 *= boost;
    l2 *= boost;
  }

  const d = Math.max(Math.abs(l1 - l2) + 0.35, Math.min(l1 + l2 - 0.12, rawDist));
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));

  const ux = dx / rawDist;
  const uy = dy / rawDist;
  // Forward-bending perpendicular normal (positive X when hip->pedal points downward)
  const fx = uy;
  const fy = -ux;

  return {
    x: hipX + ux * a + fx * h,
    y: hipY + uy * a + fy * h,
  };
}

interface CyclistPosturePoints {
  rearWheelX: number;
  frontWheelX: number;
  bottomBracketX: number;
  seatTubeTopX: number;
  seatTubeTopY: number;
  headTubeTopX: number;
  headTubeTopY: number;
  hipX: number;
  hipY: number;
  shoulderX: number;
  shoulderY: number;
  headX: number;
  headY: number;
  /** Un-bobbed steady Y anchor for overhead name badges & HUD icons */
  badgeAnchorHeadY: number;
  /** Hand anchor on hoods or lower curve of drop bars (follows bike rock/surge cleanly) */
  nearHandX: number;
  nearHandY: number;
  farHandX: number;
  farHandY: number;
  elbowBendBack: number;
  elbowBendDrop: number;
  thighLen: number;
  shinLen: number;
  backArch: number;
  bellyDepth: number;
  buildScale: number;
  bikeSurgeX: number;
  sprintBlend: number;
  climbStandBlend: number;
  isSprinting: boolean;
  isWinnerCelebrating: boolean;
}

/**
 * Scales a vertical Y coordinate strictly around the road contact line (ROAD_CONTACT_Y = +7.0)
 * so build variety (0.96..1.05) adjusts rider/frame height without ever floating or sinking tires.
 */
function scaleYFromRoad(y: number, buildScale: number): number {
  return ROAD_CONTACT_Y + (y - ROAD_CONTACT_Y) * buildScale;
}

function resolveCyclistPosturePoints(rider: RiderState): CyclistPosturePoints {
  const buildScale = getRiderBuildScale(rider.id);
  const isWinnerCelebrating = Boolean(
    rider.raceMode !== 'group-ride' && rider.hasFinished && rider.finishRank === 1
  );
  // Active sprint always takes priority over standingClimb.
  // In training rides (`group-ride`), core sim deliberately withholds `targetRole = 'attack'`
  // to suppress competitive attack alerts/chasing, so also detect player sprint power surges
  // using the exact same >= 1.28x CP threshold (or >= 85% maxSprintPower).
  const cp = rider.criticalPower || 300;
  const maxSprint = rider.maxSprintPower || cp * 2.5;
  const liveTargetWatts =
    typeof rider.targetPower === 'number' ? rider.targetPower : rider.power || 0;
  const isTrainingRideSprint =
    rider.raceMode === 'group-ride' &&
    !rider.isBonked &&
    (rider.isPlayer
      ? liveTargetWatts >= cp * 1.28 || (rider.power || 0) >= maxSprint * 0.85
      : (rider.power || 0) >= maxSprint * 0.85);
  const isSprinting =
    !isWinnerCelebrating && (rider.targetRole === 'attack' || isTrainingRideSprint);
  const { sprintBlend, climbStandBlend } = stepRiderVisualPostureState(
    rider,
    isWinnerCelebrating,
    isSprinting
  );

  // 1. Seated / base posture geometry (hoods ~45px, drops ~39px, super-tuck ~33px)
  // Note: when rider.posture === 'standing', seated baseline stays on hoods so V2's dedicated
  // standingClimb state machine (hysteresis for player, staggered 6–16s bouts for AI) owns rising
  // out of the saddle smoothly.
  let baseHipX = BASE_SEAT_TUBE_TOP_X;
  let baseHipY = BASE_SEAT_TUBE_TOP_Y - 2; // -18
  let baseShoulderX = 6;
  let baseShoulderY = -28;
  let baseHeadX = 9;
  let baseHeadY = -34;
  let baseBackArch = 3.2;
  let baseBellyDepth = 3.9;
  let baseHandOffsetX = 2.0; // Brake hoods
  let baseHandOffsetY = -1.6;
  let baseElbowBack = 0.6;
  let baseElbowDrop = 1.2;

  if (isWinnerCelebrating) {
    baseHipX = BASE_SEAT_TUBE_TOP_X;
    baseHipY = BASE_SEAT_TUBE_TOP_Y - 2;
    baseShoulderX = 0;
    baseShoulderY = -30;
    baseHeadX = 1;
    baseHeadY = -36;
    baseBackArch = 1.6;
    baseBellyDepth = 4.3;
  } else if (rider.posture === 'super-tuck') {
    baseHipX = 2;
    baseHipY = -18;
    baseShoulderX = 10;
    baseShoulderY = -20;
    baseHeadX = 14;
    baseHeadY = -22;
    baseBackArch = 2.4;
    baseBellyDepth = 2.8;
    baseHandOffsetX = 1.8;
    baseHandOffsetY = -1.8;
    baseElbowBack = 1.4;
    baseElbowDrop = 2.0;
  } else if (rider.posture === 'drops') {
    baseShoulderY = -24;
    baseHeadY = -28;
    baseHeadX = 11;
    baseBackArch = 3.7;
    baseBellyDepth = 3.4;
    baseHandOffsetX = 2.5; // Lower drops
    baseHandOffsetY = 1.5;
    baseElbowBack = 1.6;
    baseElbowDrop = 2.2;
  }

  // 2. "Dancing on the Pedals" Standing Climb Geometry (~49px height at 1.0x zoom):
  // - Hips cleanly off the saddle (+5px up, +3px forward over bottom bracket) -> open air over seat
  // - Tall, upright torso with head lifted looking up the climb (headY = -38 -> helmet top -42 -> 49px)
  // - Hands anchored cleanly on the brake hoods with slightly relaxed elbows
  const climbHipX = BASE_SEAT_TUBE_TOP_X + 3.0; // 0.0 (forward toward BB = 1.5)
  const climbHipY = BASE_SEAT_TUBE_TOP_Y - 2 - 5.0; // -23.0 (+5px above seated hip -18)
  const climbShoulderX = 6.2;
  const climbShoulderY = -32.2;
  const climbHeadX = 9.2;
  const climbHeadY = -38.0; // Helmet top -42.0 to tire bottom +7.0 = 49.0px
  const climbBackArch = 2.6;
  const climbBellyDepth = 3.9;
  const climbHandOffsetX = 2.0; // Brake hoods (NOT drops)
  const climbHandOffsetY = -1.7;
  const climbElbowBack = 0.85; // Relaxed upright climbing elbows
  const climbElbowDrop = 1.45;

  // Blend seated base -> standingClimb smoothly over ~0.3s via climbStandBlend
  const climbHipXBlended = lerp(baseHipX, climbHipX, climbStandBlend);
  const climbHipYBlended = lerp(baseHipY, climbHipY, climbStandBlend);
  const climbShoulderXBlended = lerp(baseShoulderX, climbShoulderX, climbStandBlend);
  const climbShoulderYBlended = lerp(baseShoulderY, climbShoulderY, climbStandBlend);
  const climbHeadXBlended = lerp(baseHeadX, climbHeadX, climbStandBlend);
  const climbHeadYBlended = lerp(baseHeadY, climbHeadY, climbStandBlend);
  const climbBackArchBlended = lerp(baseBackArch, climbBackArch, climbStandBlend);
  const climbBellyDepthBlended = lerp(baseBellyDepth, climbBellyDepth, climbStandBlend);
  const climbHandOffsetXBlended = lerp(baseHandOffsetX, climbHandOffsetX, climbStandBlend);
  const climbHandOffsetYBlended = lerp(baseHandOffsetY, climbHandOffsetY, climbStandBlend);
  const climbElbowBackBlended = lerp(baseElbowBack, climbElbowBack, climbStandBlend);
  const climbElbowDropBlended = lerp(baseElbowDrop, climbElbowDrop, climbStandBlend);

  // 3. Dedicated Out-of-the-Saddle Sprint Geometry (takes priority over standingClimb):
  // - Hips raised ~5.5px off saddle & driven forward ~4.5px over BB
  // - Low, aggressive nearly-flat torso (~drops height) with head tucked toward front hub
  // - Hands anchored firmly in lower drops with noticeably bent elbows
  const sprintHipX = 1.5;
  const sprintHipY = -23.5;
  const sprintShoulderX = 10.6;
  const sprintShoulderY = -25.0;
  const sprintHeadX = 15.0;
  const sprintHeadY = -27.4;
  const sprintBackArch = 2.5;
  const sprintBellyDepth = 3.2;
  const sprintHandOffsetX = 2.6;
  const sprintHandOffsetY = 1.6;
  const sprintElbowBack = 2.3;
  const sprintElbowDrop = 2.9;

  // Priority blend: sprint overrides standingClimb cleanly without snapping back to saddle
  const blendedHipX = lerp(climbHipXBlended, sprintHipX, sprintBlend);
  const blendedHipY = lerp(climbHipYBlended, sprintHipY, sprintBlend);
  const blendedShoulderX = lerp(climbShoulderXBlended, sprintShoulderX, sprintBlend);
  const blendedShoulderY = lerp(climbShoulderYBlended, sprintShoulderY, sprintBlend);
  const blendedHeadX = lerp(climbHeadXBlended, sprintHeadX, sprintBlend);
  const blendedHeadY = lerp(climbHeadYBlended, sprintHeadY, sprintBlend);
  const blendedBackArch = lerp(climbBackArchBlended, sprintBackArch, sprintBlend);
  const blendedBellyDepth = lerp(climbBellyDepthBlended, sprintBellyDepth, sprintBlend);
  const handOffsetX = lerp(climbHandOffsetXBlended, sprintHandOffsetX, sprintBlend);
  const handOffsetY = lerp(climbHandOffsetYBlended, sprintHandOffsetY, sprintBlend);
  const elbowBendBack = lerp(climbElbowBackBlended, sprintElbowBack, sprintBlend);
  const elbowBendDrop = lerp(climbElbowDropBlended, sprintElbowDrop, sprintBlend);

  // 4. Crank-Synced Secondary Motion (pedalAngle * 2):
  // - Sprint: snappy ~1.75px hip pump & ±1.2px fore-aft bike throw underneath steady head
  // - Standing Climb: gentle, buoyant ~1.2px rise-and-fall & subtle ±0.6px fore-aft bike rock
  const doubleCrankPhase = rider.pedalAngle * 2;
  const downstrokePulse = -Math.cos(doubleCrankPhase); // +1 on both left & right downstrokes
  const climbWeight = climbStandBlend * (1 - sprintBlend);

  const hipBobY = downstrokePulse * (1.75 * sprintBlend + 1.2 * climbWeight);
  const shoulderBobY = downstrokePulse * (1.45 * sprintBlend + 1.15 * climbWeight);
  const headBobY = downstrokePulse * (0.25 * sprintBlend + 0.85 * climbWeight);
  const bikeSurgeX = Math.sin(doubleCrankPhase) * (1.2 * sprintBlend + 0.6 * climbWeight);

  // Apply subtle build scale anchored strictly at ROAD_CONTACT_Y (wheels remain 700c on road)
  const rearWheelX = REAR_WHEEL_X + bikeSurgeX;
  const frontWheelX = FRONT_WHEEL_X + bikeSurgeX;
  const bottomBracketX = BOTTOM_BRACKET_X + bikeSurgeX;
  const seatTubeTopX = BASE_SEAT_TUBE_TOP_X + bikeSurgeX;
  const seatTubeTopY = scaleYFromRoad(BASE_SEAT_TUBE_TOP_Y, buildScale);
  const headTubeTopX = BASE_HEAD_TUBE_TOP_X + (buildScale - 1.0) * 12 + bikeSurgeX;
  const headTubeTopY = scaleYFromRoad(BASE_HEAD_TUBE_TOP_Y, buildScale);

  // Steady rider anchor positions (head/shoulders stay stable while bike rocks/throws beneath)
  const hipX = blendedHipX - bikeSurgeX * 0.2;
  const hipY = scaleYFromRoad(blendedHipY, buildScale) + hipBobY;
  const shoulderX = blendedHipX + (blendedShoulderX - blendedHipX) * buildScale - bikeSurgeX * 0.15;
  const shoulderY = scaleYFromRoad(blendedShoulderY, buildScale) + shoulderBobY;
  const headX =
    blendedHipX +
    (blendedShoulderX - blendedHipX) * buildScale +
    (blendedHeadX - blendedShoulderX) * buildScale;
  // Un-bobbed steady Y anchor so overhead name badges never jitter with climb or sprint bob
  const badgeAnchorHeadY = scaleYFromRoad(blendedHeadY, buildScale);
  const headY = badgeAnchorHeadY + headBobY;

  const nearHandX = headTubeTopX + handOffsetX;
  const nearHandY = headTubeTopY + handOffsetY;
  const farHandX = headTubeTopX + handOffsetX - 0.8;
  const farHandY = headTubeTopY + handOffsetY - 0.9;

  const outOfSaddleFactor = Math.max(climbStandBlend, sprintBlend);
  const thighLen = (11.5 + 2.35 * outOfSaddleFactor) * buildScale;
  const shinLen = (11.3 + 2.25 * outOfSaddleFactor) * buildScale;

  return {
    rearWheelX,
    frontWheelX,
    bottomBracketX,
    seatTubeTopX,
    seatTubeTopY,
    headTubeTopX,
    headTubeTopY,
    hipX,
    hipY,
    shoulderX,
    shoulderY,
    headX,
    headY,
    badgeAnchorHeadY,
    nearHandX,
    nearHandY,
    farHandX,
    farHandY,
    elbowBendBack,
    elbowBendDrop,
    thighLen,
    shinLen,
    backArch: blendedBackArch * buildScale,
    bellyDepth: blendedBellyDepth * buildScale,
    buildScale,
    bikeSurgeX,
    sprintBlend,
    climbStandBlend,
    isSprinting,
    isWinnerCelebrating,
  };
}

/**
 * Draws a sleek, hollow 700c road-bike wheel using thin circular tire and rim strokes so open
 * tarmac shows cleanly through the wheel interior, plus a subtle rotating speed glint.
 */
function drawHollowRoadWheel(
  targetCtx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  wheelAngle: number
) {
  // Thin dark charcoal tire stroke (outer radius 8.8px -> bottom pinned at ROAD_CONTACT_Y = +7.0)
  targetCtx.strokeStyle = '#22242c';
  targetCtx.lineWidth = WHEEL_TIRE_LINE_WIDTH;
  targetCtx.beginPath();
  targetCtx.arc(centerX, centerY, WHEEL_TIRE_STROKE_RADIUS, 0, Math.PI * 2);
  targetCtx.stroke();

  // Thin muted mid-grey carbon/alloy rim stroke leaving hollow center open to road tarmac
  targetCtx.strokeStyle = '#586070';
  targetCtx.lineWidth = WHEEL_RIM_LINE_WIDTH;
  targetCtx.beginPath();
  targetCtx.arc(centerX, centerY, WHEEL_RIM_STROKE_RADIUS, 0, Math.PI * 2);
  targetCtx.stroke();

  // Subtle 2px lighter glint rotating along the rim to convey wheel speed
  const glintX = centerX + Math.cos(wheelAngle) * WHEEL_RIM_STROKE_RADIUS - 1;
  const glintY = centerY + Math.sin(wheelAngle) * WHEEL_RIM_STROKE_RADIUS - 1;
  targetCtx.fillStyle = '#94a3b8';
  targetCtx.fillRect(glintX, glintY, 2, 2);

  // Compact wheel hub
  targetCtx.fillStyle = '#475569';
  targetCtx.fillRect(centerX - 1, centerY - 1, 2, 2);
}

/**
 * Draws a tapered cycling shoe polygon with a slim dark carbon sole.
 */
function drawCyclingShoe(
  targetCtx: CanvasRenderingContext2D,
  pedalX: number,
  pedalY: number,
  upperColor: string,
  soleColor: string
) {
  targetCtx.fillStyle = upperColor;
  targetCtx.beginPath();
  targetCtx.moveTo(pedalX - 2.6, pedalY - 1.6);
  targetCtx.lineTo(pedalX + 0.6, pedalY - 1.5);
  targetCtx.lineTo(pedalX + 3.4, pedalY + 0.2);
  targetCtx.lineTo(pedalX + 3.2, pedalY + 1.5);
  targetCtx.lineTo(pedalX - 2.4, pedalY + 1.4);
  targetCtx.closePath();
  targetCtx.fill();

  // Slim carbon sole strip
  targetCtx.fillStyle = soleColor;
  targetCtx.fillRect(pedalX - 2.4, pedalY + 1.1, 5.6, 0.9);
}

/**
 * Pass A: Far-side tapered limbs (~30% cool-darkened) and sleek 700c dark-carbon road bicycle
 * with crank-synced fore-aft rock/surge (rendered WITHOUT outline).
 */
function drawBikeAndFarLimbsPassA(
  targetCtx: CanvasRenderingContext2D,
  rider: RiderState,
  posture: CyclistPosturePoints,
  kit: TeamKitVisualStyle
) {
  const pedalPhase = rider.pedalAngle;
  const farPedalPhase = pedalPhase + Math.PI;
  const crankLength = 5;

  const {
    rearWheelX,
    frontWheelX,
    bottomBracketX,
    seatTubeTopX,
    seatTubeTopY,
    headTubeTopX,
    headTubeTopY,
    hipX,
    hipY,
    shoulderX,
    shoulderY,
    farHandX,
    farHandY,
    elbowBendBack,
    elbowBendDrop,
    thighLen,
    shinLen,
    isWinnerCelebrating,
  } = posture;

  const farSkinColor = shadeColor(rider.skinTone, -30);
  const farBibColor = shadeColor('#141c2f', -30);
  const farSleeveColor = shadeColor(kit.sleeveColor, -30);
  const farShoeColor = shadeColor(kit.shoeUpperColor, -30);
  const farSockColor = shadeColor(kit.sockColor, -30);
  const farSockBandColor = shadeColor(kit.sockBandColor, -34);
  const farCrankColor = shadeColor('#cbd5e1', -30);

  // 1. Far-Side Limbs (Crank, 2-Bone IK Tapered Leg, High Sock, Shoe, and Arm darkened ~30%)
  const pedalFarX = bottomBracketX + Math.cos(farPedalPhase) * crankLength;
  const pedalFarY = BOTTOM_BRACKET_Y + Math.sin(farPedalPhase) * crankLength;

  // Far-side Crank Arm
  targetCtx.strokeStyle = farCrankColor;
  targetCtx.lineWidth = 1.8;
  targetCtx.beginPath();
  targetCtx.moveTo(bottomBracketX, BOTTOM_BRACKET_Y);
  targetCtx.lineTo(pedalFarX, pedalFarY);
  targetCtx.stroke();

  // Far-side Leg (exact 2-bone IK from raised/seated hip to moving crank pedal)
  const farHipX = hipX + 0.5;
  const farHipY = hipY - 0.5;
  const farKnee = solveCyclistKnee(farHipX, farHipY, pedalFarX, pedalFarY, thighLen, shinLen);

  // Far-side Tapered Bib Thigh
  fillTaperedSegment(targetCtx, farHipX, farHipY, farKnee.x, farKnee.y, 2.2, 1.4, farBibColor);

  // Far-side Tapered Calf (upper shin skin)
  const farSockStartX = farKnee.x + (pedalFarX - farKnee.x) * 0.54;
  const farSockStartY = farKnee.y + (pedalFarY - farKnee.y) * 0.54;
  fillTaperedSegment(targetCtx, farKnee.x, farKnee.y, farSockStartX, farSockStartY, 1.55, 1.25, farSkinColor);

  // Far-side High Cycling Sock + Team Band
  fillTaperedSegment(targetCtx, farSockStartX, farSockStartY, pedalFarX, pedalFarY, 1.3, 1.0, farSockColor);
  const farBandEndX = farKnee.x + (pedalFarX - farKnee.x) * 0.65;
  const farBandEndY = farKnee.y + (pedalFarY - farKnee.y) * 0.65;
  fillTaperedSegment(targetCtx, farSockStartX, farSockStartY, farBandEndX, farBandEndY, 1.35, 1.28, farSockBandColor);

  // Far-side Cycling Shoe
  drawCyclingShoe(targetCtx, pedalFarX, pedalFarY, farShoeColor, '#0f172a');

  // Far-side Arm (hoods during standing climb, lower drops during sprint)
  if (isWinnerCelebrating) {
    const wave = Math.sin(Date.now() * 0.01) * 1.8;
    const elbowX = shoulderX - 5.5;
    const elbowY = shoulderY - 8.5;
    const handX = shoulderX - 9;
    const handY = shoulderY - 18 + wave;
    fillTaperedSegment(targetCtx, shoulderX - 1, shoulderY + 1, elbowX, elbowY, 1.65, 1.2, farSkinColor);
    fillTaperedSegment(targetCtx, elbowX, elbowY, handX, handY, 1.2, 0.9, farSkinColor);
    fillTaperedSegment(
      targetCtx,
      shoulderX - 1,
      shoulderY + 1,
      shoulderX - 3.8,
      shoulderY - 4.8,
      1.8,
      1.35,
      farSleeveColor
    );

    targetCtx.fillStyle = '#fde047';
    targetCtx.fillRect(shoulderX - 11, shoulderY - 22 + wave, 3, 3);
  } else {
    const armStartX = shoulderX + 1.0;
    const armStartY = shoulderY + 1.0;
    const farElbowX = (armStartX + farHandX) * 0.5 - elbowBendBack * 0.85;
    const farElbowY = (armStartY + farHandY) * 0.5 + elbowBendDrop * 0.85;
    fillTaperedSegment(targetCtx, armStartX, armStartY, farElbowX, farElbowY, 1.45, 1.12, farSkinColor);
    fillTaperedSegment(targetCtx, farElbowX, farElbowY, farHandX, farHandY, 1.12, 0.85, farSkinColor);

    const sleeveEndX = armStartX + (farElbowX - armStartX) * 0.78;
    const sleeveEndY = armStartY + (farElbowY - armStartY) * 0.78;
    fillTaperedSegment(targetCtx, armStartX, armStartY, sleeveEndX, sleeveEndY, 1.7, 1.32, farSleeveColor);
  }

  // 2. Sleek Hollow 700c Road Wheels & Dark Carbon Frame (tire bottoms strictly pinned at ROAD_CONTACT_Y)
  const wheelAngle = rider.distance > 0 ? rider.distance * 2.95 : pedalPhase * 2.5;
  drawHollowRoadWheel(targetCtx, rearWheelX, WHEEL_HUB_Y, wheelAngle);
  drawHollowRoadWheel(targetCtx, frontWheelX, WHEEL_HUB_Y, wheelAngle + 1.1);

  // Bicycle Frame (Dark carbon #2d313d so rider jersey pops)
  targetCtx.strokeStyle = '#2d313d';
  targetCtx.lineWidth = 2.1;
  targetCtx.beginPath();
  targetCtx.moveTo(rearWheelX, WHEEL_HUB_Y);
  targetCtx.lineTo(bottomBracketX, BOTTOM_BRACKET_Y);
  targetCtx.lineTo(seatTubeTopX, seatTubeTopY);
  targetCtx.lineTo(headTubeTopX, headTubeTopY);
  targetCtx.lineTo(bottomBracketX, BOTTOM_BRACKET_Y);
  targetCtx.moveTo(headTubeTopX, headTubeTopY);
  targetCtx.lineTo(frontWheelX, WHEEL_HUB_Y);
  targetCtx.moveTo(seatTubeTopX, seatTubeTopY);
  targetCtx.lineTo(rearWheelX, WHEEL_HUB_Y);
  targetCtx.stroke();

  // Subtle team-color accent along the upper fork blade & downtube band
  targetCtx.strokeStyle = rider.jerseyColor;
  targetCtx.lineWidth = 1.7;
  targetCtx.beginPath();
  targetCtx.moveTo(
    headTubeTopX + (frontWheelX - headTubeTopX) * 0.22,
    headTubeTopY + (WHEEL_HUB_Y - headTubeTopY) * 0.22
  );
  targetCtx.lineTo(
    headTubeTopX + (frontWheelX - headTubeTopX) * 0.56,
    headTubeTopY + (WHEEL_HUB_Y - headTubeTopY) * 0.56
  );
  targetCtx.moveTo(
    bottomBracketX + (headTubeTopX - bottomBracketX) * 0.36,
    BOTTOM_BRACKET_Y + (headTubeTopY - BOTTOM_BRACKET_Y) * 0.36
  );
  targetCtx.lineTo(
    bottomBracketX + (headTubeTopX - bottomBracketX) * 0.66,
    BOTTOM_BRACKET_Y + (headTubeTopY - BOTTOM_BRACKET_Y) * 0.66
  );
  targetCtx.stroke();

  // Saddle (clearly visible open-air gap beneath hips during standing climb & sprint)
  targetCtx.fillStyle = '#0f172a';
  targetCtx.fillRect(seatTubeTopX - 4, seatTubeTopY - 2, 8, 2.8);

  // Handlebars (Stem, Hoods, and Lower Curved Drop Hook)
  targetCtx.strokeStyle = '#334155';
  targetCtx.lineWidth = 1.7;
  targetCtx.beginPath();
  targetCtx.moveTo(headTubeTopX, headTubeTopY);
  targetCtx.lineTo(headTubeTopX + 2.8, headTubeTopY - 1.6);
  targetCtx.quadraticCurveTo(
    headTubeTopX + 5.2,
    headTubeTopY - 0.6,
    headTubeTopX + 3.6,
    headTubeTopY + 1.8
  );
  targetCtx.lineTo(headTubeTopX + 1.2, headTubeTopY + 1.9);
  targetCtx.stroke();

  // Brake hood lever tip
  targetCtx.fillStyle = '#1e293b';
  targetCtx.fillRect(headTubeTopX + 2.2, headTubeTopY - 3.3, 1.8, 2.2);

  // Near-side Crank Arm (part of bicycle hardware, sits beneath near-side shoe)
  const pedalLeftX = bottomBracketX + Math.cos(pedalPhase) * crankLength;
  const pedalLeftY = BOTTOM_BRACKET_Y + Math.sin(pedalPhase) * crankLength;
  targetCtx.strokeStyle = '#cbd5e1';
  targetCtx.lineWidth = 1.8;
  targetCtx.beginPath();
  targetCtx.moveTo(bottomBracketX, BOTTOM_BRACKET_Y);
  targetCtx.lineTo(pedalLeftX, pedalLeftY);
  targetCtx.stroke();
}

/**
 * Pass B: 16-bit shaded arched cyclist torso with clipped procedural kit patterns,
 * decoupled team helmet/sock/shoe accents, aero-tail helmet with sunglasses,
 * and 2-bone IK tapered near-side limbs (gets crisp 1px outer outline).
 */
function drawRiderBodyAndNearLimbsPassB(
  targetCtx: CanvasRenderingContext2D,
  rider: RiderState,
  posture: CyclistPosturePoints,
  kit: TeamKitVisualStyle
) {
  const pedalPhase = rider.pedalAngle;
  const crankLength = 5;
  const {
    bottomBracketX,
    hipX,
    hipY,
    shoulderX,
    shoulderY,
    headX,
    headY,
    nearHandX,
    nearHandY,
    elbowBendBack,
    elbowBendDrop,
    thighLen,
    shinLen,
    backArch,
    bellyDepth,
    isWinnerCelebrating,
  } = posture;

  const jerseyBase = rider.jerseyColor;
  const jerseyAccent = rider.accentColor;
  const jerseyHighlight = shadeColor(jerseyBase, 18);
  const jerseyShadow = shadeColor(jerseyBase, -22);
  const skinBase = rider.skinTone;
  const skinHighlight = shadeColor(skinBase, 15);
  const skinShadow = shadeColor(skinBase, -20);
  const helmetBase = kit.helmetColor;
  const helmetHighlight = shadeColor(helmetBase, 22);
  const helmetShadow = shadeColor(helmetBase, -22);
  const bibBase = '#141c2f';
  const bibHighlight = shadeColor(bibBase, 22);

  // --- 1. Arched Cyclist-Back Torso Polygon + Clipped Kit Pattern ---
  const vx = shoulderX - hipX;
  const vy = shoulderY - hipY;
  const spineLen = Math.max(1, Math.hypot(vx, vy));
  const tx = vx / spineLen;
  const ty = vy / spineLen;
  // Upper-back normal (points up-left across all postures including upright climb & flat sprint)
  const nx = ty;
  const ny = -tx;
  // Underside/chest normal (points down-right)
  const bx = -nx;
  const by = -ny;

  const pHipBackX = hipX - 2.0;
  const pHipBackY = hipY - 0.3;
  const pBack1X = hipX + vx * 0.34 + nx * (backArch * 0.86);
  const pBack1Y = hipY + vy * 0.34 + ny * (backArch * 0.86);
  const pBack2X = hipX + vx * 0.72 + nx * backArch;
  const pBack2Y = hipY + vy * 0.72 + ny * backArch;
  const pShoulderTopX = shoulderX + nx * 1.5;
  const pShoulderTopY = shoulderY + ny * 1.5;
  const pChestTopX = shoulderX + tx * 1.2 + bx * 2.8;
  const pChestTopY = shoulderY + ty * 1.2 + by * 2.8;
  const pBellyMidX = hipX + vx * 0.48 + bx * bellyDepth;
  const pBellyMidY = hipY + vy * 0.48 + by * bellyDepth;
  const pHipFrontX = hipX + 2.6;
  const pHipFrontY = hipY + 0.6;

  const traceTorsoPolygon = () => {
    targetCtx.beginPath();
    targetCtx.moveTo(pHipBackX, pHipBackY);
    targetCtx.lineTo(pBack1X, pBack1Y);
    targetCtx.lineTo(pBack2X, pBack2Y);
    targetCtx.lineTo(pShoulderTopX, pShoulderTopY);
    targetCtx.lineTo(pChestTopX, pChestTopY);
    targetCtx.lineTo(pBellyMidX, pBellyMidY);
    targetCtx.lineTo(pHipFrontX, pHipFrontY);
    targetCtx.closePath();
  };

  // Base arched torso fill
  targetCtx.fillStyle = jerseyBase;
  traceTorsoPolygon();
  targetCtx.fill();

  // Clip procedural jersey patterns & 2-tone shading cleanly inside the arched torso polygon
  targetCtx.save();
  traceTorsoPolygon();
  targetCtx.clip();

  const drawSpineBand = (t0: number, t1: number, color: string) => {
    const extBack = backArch + 4;
    const extBelly = bellyDepth + 4;
    const a1x = hipX + vx * t0 + nx * extBack;
    const a1y = hipY + vy * t0 + ny * extBack;
    const a2x = hipX + vx * t1 + nx * extBack;
    const a2y = hipY + vy * t1 + ny * extBack;
    const a3x = hipX + vx * t1 + bx * extBelly;
    const a3y = hipY + vy * t1 + by * extBelly;
    const a4x = hipX + vx * t0 + bx * extBelly;
    const a4y = hipY + vy * t0 + by * extBelly;
    targetCtx.fillStyle = color;
    targetCtx.beginPath();
    targetCtx.moveTo(a1x, a1y);
    targetCtx.lineTo(a2x, a2y);
    targetCtx.lineTo(a3x, a3y);
    targetCtx.lineTo(a4x, a4y);
    targetCtx.closePath();
    targetCtx.fill();
  };

  if (kit.pattern === 'leader') {
    drawSpineBand(0.46, 0.58, jerseyAccent);
  } else if (kit.pattern === 'solid-sleeve') {
    drawSpineBand(0.06, 0.16, jerseyAccent);
  } else if (kit.pattern === 'chest-band') {
    drawSpineBand(0.36, 0.64, jerseyAccent);
  } else if (kit.pattern === 'yoke') {
    drawSpineBand(0.62, 1.18, jerseyAccent);
  } else if (kit.pattern === 'sash') {
    const extBack = backArch + 3;
    const extBelly = bellyDepth + 3;
    targetCtx.fillStyle = jerseyAccent;
    targetCtx.beginPath();
    targetCtx.moveTo(hipX + vx * 0.12 + nx * extBack, hipY + vy * 0.12 + ny * extBack);
    targetCtx.lineTo(hipX + vx * 0.38 + nx * extBack, hipY + vy * 0.38 + ny * extBack);
    targetCtx.lineTo(hipX + vx * 0.92 + bx * extBelly, hipY + vy * 0.92 + by * extBelly);
    targetCtx.lineTo(hipX + vx * 0.64 + bx * extBelly, hipY + vy * 0.64 + by * extBelly);
    targetCtx.closePath();
    targetCtx.fill();
  } else if (kit.pattern === 'chest-stripes') {
    drawSpineBand(0.32, 0.40, jerseyAccent);
    drawSpineBand(0.47, 0.54, shadeColor(jerseyAccent, 22));
    drawSpineBand(0.61, 0.68, jerseyAccent);
  }

  // Underside shadow strip (-22% equivalent cool-navy tint)
  const shadowInset = 1.65;
  targetCtx.fillStyle = kit.pattern === 'solid-sleeve' ? jerseyShadow : 'rgba(15, 20, 42, 0.28)';
  targetCtx.beginPath();
  targetCtx.moveTo(pHipFrontX, pHipFrontY);
  targetCtx.lineTo(pBellyMidX, pBellyMidY);
  targetCtx.lineTo(pChestTopX, pChestTopY);
  targetCtx.lineTo(pChestTopX + nx * shadowInset, pChestTopY + ny * shadowInset);
  targetCtx.lineTo(pBellyMidX + nx * (shadowInset + 0.35), pBellyMidY + ny * (shadowInset + 0.35));
  targetCtx.lineTo(pHipFrontX + nx * shadowInset, pHipFrontY + ny * shadowInset);
  targetCtx.closePath();
  targetCtx.fill();

  // Upper back / shoulder warm highlight strip (+18% warm sunlit lift)
  const hiInset = 1.35;
  targetCtx.fillStyle =
    kit.pattern === 'solid-sleeve' || kit.pattern === 'leader'
      ? jerseyHighlight
      : 'rgba(255, 250, 232, 0.26)';
  targetCtx.beginPath();
  targetCtx.moveTo(pHipBackX + tx * 1.4, pHipBackY + ty * 1.4);
  targetCtx.lineTo(pBack1X, pBack1Y);
  targetCtx.lineTo(pBack2X, pBack2Y);
  targetCtx.lineTo(pShoulderTopX, pShoulderTopY);
  targetCtx.lineTo(pShoulderTopX + bx * hiInset, pShoulderTopY + by * hiInset);
  targetCtx.lineTo(pBack2X + bx * hiInset, pBack2Y + by * hiInset);
  targetCtx.lineTo(pBack1X + bx * hiInset, pBack1Y + by * hiInset);
  targetCtx.lineTo(pHipBackX + tx * 1.4 + bx * 1.1, pHipBackY + ty * 1.4 + by * 1.1);
  targetCtx.closePath();
  targetCtx.fill();

  targetCtx.restore();

  // Bib shorts hip/glute wrap anchoring torso smoothly into thighs
  targetCtx.fillStyle = bibBase;
  targetCtx.beginPath();
  targetCtx.ellipse(hipX + 0.3, hipY + 0.3, 2.7, 2.2, 0, 0, Math.PI * 2);
  targetCtx.fill();

  // --- 2. Head, Cycling Sunglasses & Decoupled Aero-Tail Helmet (exact headY - 4 crown) ---
  targetCtx.fillStyle = skinBase;
  targetCtx.beginPath();
  targetCtx.moveTo(headX - 2.6, headY - 0.5);
  targetCtx.lineTo(headX + 3.1, headY - 0.5);
  targetCtx.lineTo(headX + 3.3, headY + 4.2);
  targetCtx.lineTo(headX + 1.4, headY + 5.6);
  targetCtx.lineTo(headX - 2.4, headY + 5.2);
  targetCtx.closePath();
  targetCtx.fill();

  // Cool chin shadow
  targetCtx.fillStyle = skinShadow;
  targetCtx.fillRect(headX - 1.2, headY + 4.1, 3.8, 1.3);

  // Dark 1.5–2 logical-pixel wraparound cycling sunglasses band across face
  targetCtx.fillStyle = '#0f172a';
  targetCtx.fillRect(headX - 0.8, headY + 0.8, 4.5, 1.8);
  targetCtx.fillStyle = '#38bdf8';
  targetCtx.fillRect(headX + 1.6, headY + 1.0, 1.4, 0.9);

  // Aero Helmet Shell with subtle rear aero tail (crown pinned strictly at headY - 4.0)
  targetCtx.fillStyle = helmetBase;
  targetCtx.beginPath();
  targetCtx.moveTo(headX + 4.3, headY + 0.6); // Front visor lip
  targetCtx.lineTo(headX + 3.4, headY - 2.7); // Front aero brow
  targetCtx.lineTo(headX - 0.8, headY - 4.0); // Top crown
  targetCtx.lineTo(headX - 5.2, headY - 2.5); // Rear aero tail upper edge
  targetCtx.lineTo(headX - 6.0, headY - 1.0); // Tapered aero tail tip
  targetCtx.lineTo(headX - 3.2, headY + 0.6); // Rear ear rim
  targetCtx.closePath();
  targetCtx.fill();

  // Optional subtle team accent band on white/charcoal helmets
  if (kit.helmetStripeColor) {
    targetCtx.fillStyle = kit.helmetStripeColor;
    targetCtx.fillRect(headX - 3.6, headY - 1.4, 5.8, 1.2);
  }

  // Helmet lower underside shadow (-22%)
  targetCtx.fillStyle = helmetShadow;
  targetCtx.beginPath();
  targetCtx.moveTo(headX - 6.0, headY - 1.0);
  targetCtx.lineTo(headX - 3.2, headY + 0.6);
  targetCtx.lineTo(headX + 4.3, headY + 0.6);
  targetCtx.lineTo(headX + 3.8, headY - 0.5);
  targetCtx.lineTo(headX - 4.5, headY - 0.8);
  targetCtx.closePath();
  targetCtx.fill();

  // Helmet top-left highlight pixel strip (+22% warm sunlit edge)
  targetCtx.fillStyle = helmetHighlight;
  targetCtx.beginPath();
  targetCtx.moveTo(headX - 4.4, headY - 2.4);
  targetCtx.lineTo(headX - 0.8, headY - 3.9);
  targetCtx.lineTo(headX + 2.3, headY - 3.0);
  targetCtx.lineTo(headX + 1.6, headY - 2.0);
  targetCtx.lineTo(headX - 1.0, headY - 2.7);
  targetCtx.lineTo(headX - 3.8, headY - 1.7);
  targetCtx.closePath();
  targetCtx.fill();

  // Subtle aero vent specular glint
  targetCtx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  targetCtx.fillRect(headX - 1.5, headY - 3.2, 2.6, 1.1);

  // --- 3. Near-Side 2-Bone IK Tapered Leg, Top Thigh Highlight, Team Sock & Shoe ---
  const pedalLeftX = bottomBracketX + Math.cos(pedalPhase) * crankLength;
  const pedalLeftY = BOTTOM_BRACKET_Y + Math.sin(pedalPhase) * crankLength;
  const knee = solveCyclistKnee(hipX, hipY, pedalLeftX, pedalLeftY, thighLen, shinLen);

  // Near-side Tapered Bib Thigh with top-left highlight edge
  fillTaperedSegment(targetCtx, hipX, hipY, knee.x, knee.y, 2.45, 1.5, bibBase, bibHighlight);

  // Exposed knee joint cap
  targetCtx.fillStyle = skinBase;
  targetCtx.beginPath();
  targetCtx.arc(knee.x, knee.y, 1.4, 0, Math.PI * 2);
  targetCtx.fill();

  // Near-side Tapered Calf (knee down to mid-shin sock line)
  const sockStartX = knee.x + (pedalLeftX - knee.x) * 0.54;
  const sockStartY = knee.y + (pedalLeftY - knee.y) * 0.54;
  fillTaperedSegment(
    targetCtx,
    knee.x,
    knee.y,
    sockStartX,
    sockStartY,
    1.65,
    1.28,
    skinBase,
    skinHighlight
  );

  // Visible High Pro Cycling Sock (decoupled per team)
  const sockHighlight = shadeColor(kit.sockColor, 16);
  fillTaperedSegment(
    targetCtx,
    sockStartX,
    sockStartY,
    pedalLeftX,
    pedalLeftY,
    1.36,
    1.05,
    kit.sockColor,
    sockHighlight
  );

  // Contrasting top cuff band on high sock
  const bandEndX = knee.x + (pedalLeftX - knee.x) * 0.65;
  const bandEndY = knee.y + (pedalLeftY - knee.y) * 0.65;
  fillTaperedSegment(
    targetCtx,
    sockStartX,
    sockStartY,
    bandEndX,
    bandEndY,
    1.42,
    1.34,
    kit.sockBandColor
  );

  // Near-side Cycling Shoe (decoupled per team) with slim dark carbon sole
  drawCyclingShoe(targetCtx, pedalLeftX, pedalLeftY, kit.shoeUpperColor, kit.shoeSoleColor);

  // --- 4. Near-Side Tapered Arm & Kit-Matched Sleeve (hoods in standing climb, drops in sprint) ---
  const sleeveBase = kit.sleeveColor;
  const sleeveHighlight = shadeColor(sleeveBase, 18);

  if (isWinnerCelebrating) {
    const wave = Math.sin(Date.now() * 0.01) * 1.8;
    const elbowX = shoulderX + 8.8;
    const elbowY = shoulderY - 8.8;
    const handX = shoulderX + 12;
    const handY = shoulderY - 18 - wave;

    fillTaperedSegment(
      targetCtx,
      shoulderX + 3.5,
      shoulderY + 1,
      elbowX,
      elbowY,
      1.65,
      1.25,
      skinBase,
      skinHighlight
    );
    fillTaperedSegment(targetCtx, elbowX, elbowY, handX, handY, 1.25, 0.95, skinBase, skinHighlight);
    fillTaperedSegment(
      targetCtx,
      shoulderX + 3.5,
      shoulderY + 1,
      shoulderX + 6.8,
      shoulderY - 5,
      1.9,
      1.45,
      sleeveBase,
      sleeveHighlight
    );

    if (kit.sleeveCuffColor) {
      fillTaperedSegment(
        targetCtx,
        shoulderX + 5.7,
        shoulderY - 3.2,
        shoulderX + 6.9,
        shoulderY - 5.2,
        1.55,
        1.45,
        kit.sleeveCuffColor
      );
    }

    targetCtx.fillStyle = '#fde047';
    targetCtx.fillRect(shoulderX + 11, shoulderY - 22 - wave, 3, 3);
  } else {
    const armStartX = shoulderX + 1.8;
    const armStartY = shoulderY + 2.0;
    const elbowX = (armStartX + nearHandX) * 0.5 - elbowBendBack;
    const elbowY = (armStartY + nearHandY) * 0.5 + elbowBendDrop;

    fillTaperedSegment(targetCtx, armStartX, armStartY, elbowX, elbowY, 1.65, 1.25, skinBase, skinHighlight);
    fillTaperedSegment(targetCtx, elbowX, elbowY, nearHandX, nearHandY, 1.25, 0.92, skinBase, skinHighlight);

    // Tapered near-side jersey sleeve with sunlit top edge
    const sleeveEndX = armStartX + (elbowX - armStartX) * 0.8;
    const sleeveEndY = armStartY + (elbowY - armStartY) * 0.8;
    fillTaperedSegment(
      targetCtx,
      armStartX,
      armStartY,
      sleeveEndX,
      sleeveEndY,
      1.95,
      1.5,
      sleeveBase,
      sleeveHighlight
    );

    // Contrasting sleeve cuff band
    if (kit.sleeveCuffColor) {
      const cuffStartX = armStartX + (elbowX - armStartX) * 0.58;
      const cuffStartY = armStartY + (elbowY - armStartY) * 0.58;
      fillTaperedSegment(
        targetCtx,
        cuffStartX,
        cuffStartY,
        sleeveEndX,
        sleeveEndY,
        1.64,
        1.52,
        kit.sleeveCuffColor
      );
    }
  }
}

/**
 * Draws crisp 16-bit horizontal wind/speed streaks ONLY during active sprinting
 * (never drawn during a standing climb).
 */
function drawSprintSpeedStreaks(
  ctx: CanvasRenderingContext2D,
  rider: RiderState,
  posture: CyclistPosturePoints
) {
  if (posture.sprintBlend < 0.08) return;

  const phase = rider.pedalAngle * 2;
  const p1 = 0.5 + 0.5 * Math.sin(phase);
  const p2 = 0.5 + 0.5 * Math.sin(phase + 2.1);
  const p3 = 0.5 + 0.5 * Math.sin(phase + 4.2);
  const intensity = posture.sprintBlend;

  // 1. Rear helmet aero streak (light-yellow dash trailing off helmet tail)
  const helmetLen = 6 + p1 * 5;
  const helmetTailX = posture.headX - 8.5 - p1 * 2.5;
  const helmetTailY = posture.headY - 2.0;
  ctx.fillStyle = `rgba(254, 240, 138, ${(0.45 + 0.35 * p1) * intensity})`;
  ctx.fillRect(helmetTailX - helmetLen, helmetTailY, helmetLen, 1.3);

  // 2. Rear shoulder / upper-back wind dash (crisp semi-transparent white)
  const backLen = 7 + p2 * 5;
  const backTailX = posture.hipX - 6.5 - p2 * 3.0;
  const backTailY = posture.shoulderY - 0.5;
  ctx.fillStyle = `rgba(248, 250, 252, ${(0.38 + 0.34 * p2) * intensity})`;
  ctx.fillRect(backTailX - backLen, backTailY, backLen, 1.3);

  // 3. Rear wheel speed wake dash (soft warm white/yellow near rear tire)
  const wheelLen = 5.5 + p3 * 4.5;
  const wheelTailX = posture.rearWheelX - 10.5 - p3 * 2.5;
  const wheelTailY = WHEEL_HUB_Y - 1.0;
  ctx.fillStyle = `rgba(254, 249, 195, ${(0.32 + 0.28 * p3) * intensity})`;
  ctx.fillRect(wheelTailX - wheelLen, wheelTailY, wheelLen, 1.2);
}

/**
 * V2 procedural cyclist renderer with:
 * - Dedicated out-of-the-saddle sprint posture & 2x crank-synced bike throw (highest priority)
 * - Rhythmic "dancing on the pedals" standing climb posture (hysteresis for player, staggered
 *   6–16s bouts for AI, smooth ~0.3s blend, tall ~49px silhouette on the hoods, buoyant rock)
 * - 16-bit two-tone shading, 5 clipped procedural team kit patterns, decoupled accents,
 *   tire-anchored build variety, DPR-sharp two-pass compositing, hollow 700c wheels & steady HUD badges
 */
export interface OnRoadPacelineBadgeSpec {
  label: string;
  bgColor: string;
  textColor: string;
  borderColor?: string;
  isSlackerEchelon: boolean;
}

/**
 * Resolves the on-road paceline turn/slacker badge and rear-echelon offset for a rider.
 * In small/medium groups (2-8 riders) where working riders are pulling, riders who are
 * sitting in display a high-contrast SIT-IN badge (or 3s TOKEN when taking a brief token pull)
 * and sit half-a-wheel offset (+0.12) at the rear of the line.
 */
export function resolveRiderOnRoadPacelineBadge(
  rider: RiderState,
  allRiders?: RiderState[]
): OnRoadPacelineBadgeSpec | null {
  if (rider.hasFinished) return null;

  const isGroupRide = rider.raceMode === 'group-ride';
  const groupMates = allRiders
    ? allRiders.filter(
        (o) =>
          !o.hasFinished &&
          (rider.prevGroupId && o.prevGroupId
            ? o.prevGroupId === rider.prevGroupId
            : Math.abs(o.distance - rider.distance) <= 18)
      )
    : [];
  const isSmallOrMediumGroup =
    !isGroupRide && groupMates.length >= 2 && groupMates.length <= 8;
  const isRiderSlacker =
    !isGroupRide &&
    ((rider.isPlayer && rider.breakawayCoopChoice === 'sit-in') ||
      (!(rider.isPlayer && rider.breakawayCoopChoice === 'pull') &&
        (rider.targetRole === 'draft' || rider.targetRole === 'recover')));
  const hasWorkingPullersInGroup =
    isSmallOrMediumGroup &&
    groupMates.some(
      (o) =>
        o.targetRole === 'pull' || (o.isPlayer && o.breakawayCoopChoice === 'pull')
    );

  if (rider.pacelinePhase === 'pulling') {
    if (isSmallOrMediumGroup && isRiderSlacker && hasWorkingPullersInGroup) {
      return {
        label: '⚡ 3s TOKEN',
        bgColor: '#9f1239',
        textColor: '#ffe4e6',
        borderColor: '#fb7185',
        isSlackerEchelon: false,
      };
    }
    return {
      label: rider.isPlayer ? '🔥 PULLING' : 'PULL',
      bgColor: rider.isPlayer ? '#ea580c' : '#f59e0b',
      textColor: rider.isPlayer ? '#ffffff' : '#1e293b',
      isSlackerEchelon: false,
    };
  }

  if (rider.pacelinePhase === 'rotating-off') {
    return {
      label: rider.isPlayer ? '↩️ ROTATING' : 'ROTATE',
      bgColor: rider.isPlayer ? '#7c2d12' : '#ea580c',
      textColor: rider.isPlayer ? '#fef08a' : '#ffffff',
      isSlackerEchelon: false,
    };
  }

  if (
    rider.pacelinePhase === 'following' &&
    isSmallOrMediumGroup &&
    isRiderSlacker &&
    hasWorkingPullersInGroup
  ) {
    return {
      label: 'SIT-IN',
      bgColor: '#881337',
      textColor: '#fda4af',
      borderColor: '#f43f5e',
      isSlackerEchelon: Math.abs(rider.laneOffset) < 0.08,
    };
  }

  return null;
}

export function drawCyclistV2(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  zoom: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  rider: RiderState,
  isSelected: boolean,
  allRiders?: RiderState[]
) {
  // Screen X position relative to camera
  const screenX = cameraX + (rider.distance - cameraDistance) * pixelsPerMeter;

  // Don't draw off-screen
  if (screenX < -100 || screenX > width + 100) return;

  const pacelineBadge = resolveRiderOnRoadPacelineBadge(rider, allRiders);
  const visualLaneOffset =
    rider.laneOffset + (pacelineBadge?.isSlackerEchelon ? 0.12 : 0);

  const yCenter = getRoadCenterY(rider.distance);
  const laneY = yCenter + visualLaneOffset * (roadThickness * 0.28);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(rider.distance + deltaD);
  const yBehind = getRoadCenterY(rider.distance - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);
  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));

  const posture = resolveCyclistPosturePoints(rider);
  const kit = resolveRiderKitStyle(rider);
  // Anchor overhead HUD badges smoothly to steady un-bobbed head height
  const badgeHeadY = posture.badgeAnchorHeadY;

  // 1. Ground contact shadow + slipstream & crisp 16-bit sprint streaks directly on main canvas
  ctx.save();
  ctx.translate(screenX, laneY);
  ctx.rotate(tilt);
  if (spriteScale !== 1.0) {
    ctx.scale(spriteScale, spriteScale);
  }

  // Ground Contact Shadow spanning wheel-to-wheel directly along ROAD_CONTACT_Y (tracks bike rock/surge)
  ctx.fillStyle = 'rgba(15, 18, 28, 0.38)';
  ctx.beginPath();
  ctx.ellipse(2 + posture.bikeSurgeX, ROAD_CONTACT_Y - 0.3, 25, 2.6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Slipstream wind lines if drafting
  if (rider.draftBenefit > 0.15) {
    ctx.strokeStyle = `rgba(56, 189, 248, ${Math.min(0.7, rider.draftBenefit * 1.5)})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(-18, -12);
    ctx.lineTo(-4, -12);
    ctx.moveTo(-22, -18);
    ctx.lineTo(-6, -18);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Crisp 16-bit horizontal sprint wind/speed streaks (strictly sprint-only, never standing climbs)
  drawSprintSpeedStreaks(ctx, rider, posture);
  ctx.restore();

  // 2. Two-Pass DPR-Aware Offscreen Compositing
  const scratch = ensureScratchCanvases();
  if (scratch) {
    const { sCanvas, oCanvas, sCtx, oCtx, texW, texH, dpr } = scratch;
    const scaleX = texW / LOGICAL_BOX_SIZE;
    const scaleY = texH / LOGICAL_BOX_SIZE;

    const destW = LOGICAL_BOX_SIZE * spriteScale;
    const destH = LOGICAL_BOX_SIZE * spriteScale;
    const destX = screenX - LOGICAL_ANCHOR_X * spriteScale;
    const destY = laneY - LOGICAL_ANCHOR_Y * spriteScale;

    const prevSmoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = PIXEL_SCALE >= 1.0 && dpr > 1;

    // --- Pass A: Bike & Far-Side Limbs (NO outline) ---
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.clearRect(0, 0, texW, texH);
    sCtx.save();
    sCtx.scale(scaleX, scaleY);
    sCtx.translate(LOGICAL_ANCHOR_X, LOGICAL_ANCHOR_Y);
    sCtx.rotate(tilt);
    drawBikeAndFarLimbsPassA(sCtx, rider, posture, kit);
    sCtx.restore();

    ctx.drawImage(sCanvas, 0, 0, texW, texH, destX, destY, destW, destH);

    // --- Pass B: Rider Body, Helmet & Near-Side Limbs (Crisp 1 logical-pixel outline) ---
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.clearRect(0, 0, texW, texH);
    sCtx.save();
    sCtx.scale(scaleX, scaleY);
    sCtx.translate(LOGICAL_ANCHOR_X, LOGICAL_ANCHOR_Y);
    sCtx.rotate(tilt);
    drawRiderBodyAndNearLimbsPassB(sCtx, rider, posture, kit);
    sCtx.restore();

    if (OUTLINE_ALPHA > 0) {
      oCtx.setTransform(1, 0, 0, 1, 0, 0);
      oCtx.globalCompositeOperation = 'source-over';
      oCtx.clearRect(0, 0, texW, texH);
      oCtx.imageSmoothingEnabled = false;
      oCtx.drawImage(sCanvas, 0, 0);
      oCtx.globalCompositeOperation = 'source-in';
      oCtx.fillStyle = OUTLINE_COLOR;
      oCtx.fillRect(0, 0, texW, texH);
      oCtx.globalCompositeOperation = 'source-over';

      // Stamp silhouette at strictly 1 logical pixel offset in each cardinal direction
      ctx.globalAlpha = OUTLINE_ALPHA;
      ctx.drawImage(oCanvas, 0, 0, texW, texH, destX - 1, destY, destW, destH);
      ctx.drawImage(oCanvas, 0, 0, texW, texH, destX + 1, destY, destW, destH);
      ctx.drawImage(oCanvas, 0, 0, texW, texH, destX, destY - 1, destW, destH);
      ctx.drawImage(oCanvas, 0, 0, texW, texH, destX, destY + 1, destW, destH);
      ctx.globalAlpha = 1.0;
    }

    ctx.drawImage(sCanvas, 0, 0, texW, texH, destX, destY, destW, destH);
    ctx.imageSmoothingEnabled = prevSmoothing;
  } else {
    // Fallback for headless test environments without offscreen DOM canvas
    ctx.save();
    ctx.translate(screenX, laneY);
    ctx.rotate(tilt);
    if (spriteScale !== 1.0) {
      ctx.scale(spriteScale, spriteScale);
    }
    drawBikeAndFarLimbsPassA(ctx, rider, posture, kit);
    drawRiderBodyAndNearLimbsPassB(ctx, rider, posture, kit);
    ctx.restore();
  }

  // 3. Crisp Overhead HUD Indicator / Rider Last Name Badges & Paceline Tags on Main Canvas
  // Anchored strictly to steady un-bobbed badgeHeadY so climb/sprint bob never jitters the badge
  ctx.save();
  ctx.translate(screenX, laneY);
  ctx.rotate(tilt);
  if (spriteScale !== 1.0) {
    ctx.scale(spriteScale, spriteScale);
  }

  const lastName = getRiderLastName(rider.name);
  const jerseyMeta = rider.activeJersey ? STAGE_RACE_JERSEY_META[rider.activeJersey] : null;
  let nameCardRect: NameCardRect;

  if (isSelected || rider.isPlayer) {
    // Player / Selected camera target glowing chevron
    ctx.fillStyle = rider.isPlayer ? '#f59e0b' : '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(0, badgeHeadY - 14);
    ctx.lineTo(5, badgeHeadY - 19);
    ctx.lineTo(-5, badgeHeadY - 19);
    ctx.closePath();
    ctx.fill();

    // Prominent last name badge above chevron
    const displayName = rider.isPlayer ? `${lastName} (YOU)` : lastName;
    ctx.font = 'bold 8px monospace';
    const textW = ctx.measureText(displayName).width;
    const dotRadius = 2.8;
    const dotGap = 3.4;
    const dotBlockW = jerseyMeta ? dotRadius * 2 + dotGap : 0;
    const badgeW = jerseyMeta ? Math.max(42, textW + dotBlockW + 8) : Math.max(34, textW + 8);
    const badgeH = 11;
    const badgeY = badgeHeadY - 31;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = rider.isPlayer ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    let textCenterX = 0;
    if (jerseyMeta) {
      const contentW = dotBlockW + textW;
      const contentStartX = -contentW / 2;
      const dotCenterX = contentStartX + dotRadius;
      const dotCenterY = badgeY + badgeH / 2;
      ctx.beginPath();
      ctx.arc(dotCenterX, dotCenterY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = jerseyMeta.color;
      ctx.fill();
      ctx.strokeStyle = jerseyMeta.strokeColor;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      textCenterX = contentStartX + dotBlockW + textW / 2;
    }

    ctx.fillStyle = rider.isPlayer ? '#fde047' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.fillText(displayName, textCenterX, badgeY + 8);

    // Paceline turn & slacker status for player / selected rider
    if (pacelineBadge) {
      ctx.font = 'bold 7px monospace';
      const tagW = Math.max(44, ctx.measureText(pacelineBadge.label).width + 8);
      ctx.fillStyle = pacelineBadge.bgColor;
      ctx.fillRect(-tagW / 2, badgeHeadY - 43, tagW, 9);
      if (pacelineBadge.borderColor) {
        ctx.strokeStyle = pacelineBadge.borderColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(-tagW / 2, badgeHeadY - 43, tagW, 9);
      }
      ctx.fillStyle = pacelineBadge.textColor;
      ctx.fillText(pacelineBadge.label, 0, badgeHeadY - 36);
    }
  } else {
    // Competitor Pro Rider Last Name Tag
    ctx.font = 'bold 7.5px monospace';
    const textW = ctx.measureText(lastName).width;
    const dotRadius = 2.4;
    const dotGap = 3.0;
    const dotBlockW = jerseyMeta ? dotRadius * 2 + dotGap : 0;
    const badgeW = jerseyMeta ? Math.max(34, textW + dotBlockW + 6) : Math.max(26, textW + 6);
    const badgeH = 10;
    const badgeY = badgeHeadY - 21;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    const isSquadMate = Boolean(rider.isUserTeam);
    ctx.fillStyle = isSquadMate ? 'rgba(12, 74, 110, 0.88)' : 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = isSquadMate ? '#38bdf8' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = isSquadMate ? 1.2 : 1;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    let textCenterX = 0;
    if (jerseyMeta) {
      const contentW = dotBlockW + textW;
      const contentStartX = -contentW / 2;
      const dotCenterX = contentStartX + dotRadius;
      const dotCenterY = badgeY + badgeH / 2;
      ctx.beginPath();
      ctx.arc(dotCenterX, dotCenterY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = jerseyMeta.color;
      ctx.fill();
      ctx.strokeStyle = jerseyMeta.strokeColor;
      ctx.lineWidth = 0.85;
      ctx.stroke();
      textCenterX = contentStartX + dotBlockW + textW / 2;
    }

    ctx.fillStyle = isSquadMate ? '#e0f2fe' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(lastName, textCenterX, badgeY + 7.5);

    // Paceline indicator tag for AI riders (PULL, 3s TOKEN, ROTATE, or SIT-IN slacker tag)
    if (pacelineBadge) {
      ctx.font = 'bold 6px monospace';
      const tagW = Math.max(28, ctx.measureText(pacelineBadge.label).width + 6);
      ctx.fillStyle = pacelineBadge.bgColor;
      ctx.fillRect(-tagW / 2, badgeHeadY - 31, tagW, 8);
      if (pacelineBadge.borderColor) {
        ctx.strokeStyle = pacelineBadge.borderColor;
        ctx.lineWidth = 0.9;
        ctx.strokeRect(-tagW / 2, badgeHeadY - 31, tagW, 8);
      }
      ctx.fillStyle = pacelineBadge.textColor;
      ctx.fillText(pacelineBadge.label, 0, badgeHeadY - 25);
    }
  }

  // Finisher placing badge (if crossed finish line)
  if (rider.hasFinished) {
    const rank = rider.finishRank || 1;
    const rankLabel = rank === 1 ? '🥇 1ST' : rank === 2 ? '🥈 2ND' : rank === 3 ? '🥉 3RD' : `🏁 #${rank}`;
    const badgeColor = rank === 1 ? '#f59e0b' : rank === 2 ? '#cbd5e1' : rank === 3 ? '#b45309' : '#0284c7';
    const textW = ctx.measureText(rankLabel).width;
    const badgeW = Math.max(30, textW + 8);
    const badgeY = isSelected || rider.isPlayer ? badgeHeadY - 44 : badgeHeadY - 32;

    ctx.fillStyle = badgeColor;
    ctx.fillRect(-badgeW / 2, badgeY, badgeW, 10);
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 1;
    ctx.strokeRect(-badgeW / 2, badgeY, badgeW, 10);

    ctx.fillStyle = rank === 1 ? '#451a03' : '#ffffff';
    ctx.font = 'bold 7px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(rankLabel, 0, badgeY + 7.5);
  }

  // 7. Expressive Emoticon Bubble & Angry Cooperation Alert Badge
  const activeEmoji = getRiderActiveBadgeEmoji(rider);

  if (activeEmoji) {
    const emoRect = getRiderOverheadBadgeRect(nameCardRect, 18, 16);
    const isAngry = activeEmoji === '😠' || activeEmoji === '💢' || activeEmoji === '😤';
    ctx.fillStyle = isAngry ? 'rgba(254, 242, 242, 0.95)' : 'rgba(255, 255, 255, 0.95)';
    ctx.strokeStyle = isAngry ? '#dc2626' : '#334155';
    ctx.lineWidth = isAngry ? 1.5 : 1;
    ctx.fillRect(emoRect.x, emoRect.y, emoRect.width, emoRect.height);
    ctx.strokeRect(emoRect.x, emoRect.y, emoRect.width, emoRect.height);
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(activeEmoji, emoRect.x + emoRect.width / 2, emoRect.y + 12);
  }

  // 8. Speech Bubble (when talking or rotating)
  if (rider.recentSpeech) {
    ctx.fillStyle = '#fffbeb';
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 1.5;
    const textWidth = ctx.measureText(rider.recentSpeech).width;
    const bubbleWidth = Math.max(50, textWidth + 12);
    ctx.fillRect(-bubbleWidth / 2, badgeHeadY - 44, bubbleWidth, 14);
    ctx.strokeRect(-bubbleWidth / 2, badgeHeadY - 44, bubbleWidth, 14);

    ctx.fillStyle = '#78350f';
    ctx.font = 'bold 8px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(rider.recentSpeech, 0, badgeHeadY - 34);
  }

  ctx.restore();
}
