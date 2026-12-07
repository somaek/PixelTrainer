/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseBanner,
  CourseRoute,
  KomCategory,
  SceneryPresetId,
  UrbanZone,
  UrbanZoneDensity,
} from './types.ts';
import {
  getGradientAtDistance,
  getSectorAtDistance,
  TRACK_TOTAL_DISTANCE_METERS,
} from './track.ts';
import { resolveRouteBanners } from './stageRace.ts';
import { resolveCourseSceneryConfig } from './scenerySelector.ts';
import { getEffectiveUrbanZones } from './gpxLocation.ts';
import { drawUrbanSidewalkAndSigns } from './buildingRenderer.ts';
import { shadeColor } from './cyclistRendererV2.ts';

export type SpectatorRole = 'fan' | 'photographer' | 'superfan';

export type CrowdZoneKind =
  | 'open'
  | 'start'
  | 'km0'
  | 'sprint'
  | 'climb'
  | 'finish'
  | 'training';

export interface SpectatorSlot {
  distanceMeters: number;
  row: 0 | 1 | 2;
  depthOffsetPx: number;
  heightScale: number;
  role: SpectatorRole;
  zone: CrowdZoneKind;
  seed: number;
  behindBarrier: boolean;
  archetypeIdx: number;
  hasFlag: boolean;
  flagVariantIdx: number;
}

export interface CamperVanSlot {
  distanceMeters: number;
  depthOffsetPx: number;
  scale: number;
  variantIdx: number;
  seed: number;
}

export interface BarrierSpan {
  startMeters: number;
  endMeters: number;
  kind: 'start' | 'km0' | 'sprint' | 'finish';
}

export interface CourseCrowdLayout {
  cacheKey: string;
  totalDistanceMeters: number;
  isGroupRide: boolean;
  spectators: SpectatorSlot[];
  camperVans: CamperVanSlot[];
  barriers: BarrierSpan[];
}

export interface CrowdRiderSample {
  distance: number;
  isPlayer?: boolean;
  hasFinished?: boolean;
}

export interface DrawRoadsideCrowdsParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  zoom: number;
  roadThickness: number;
  getRoadCenterY: (dist: number) => number;
  course: CourseRoute | null | undefined;
  isGroupRide: boolean;
  neutralEndMeters?: number;
  finishDistanceMeters?: number;
  sceneryScrollMultiplier?: number;
  riders?: readonly CrowdRiderSample[];
  raceTime?: number;
  urbanZones?: readonly UrbanZone[];
  getDropOffSuppression?: (screenX: number) => number;
}

interface ClimbZone {
  startMeters: number;
  peakMeters: number;
  endMeters: number;
  peakIntensity: number;
  allowTwoRows: boolean;
  isMajorKom: boolean;
}

type CrowdPlacementRegime =
  | 'open'
  | 'climb-approach'
  | 'kom-crest'
  | 'sprint-start'
  | 'finish-chute';

interface FeatureDensitySample {
  density: number;
  maxRows: 1 | 2 | 3;
  zone: CrowdZoneKind;
  regime: CrowdPlacementRegime;
  climbIntensity: number; // 0..1 intensity scaling climb cluster gaps (lower/mid -> steep/HC)
}

type HeadwearKind = 'none' | 'cap' | 'casquette' | 'kom-cap' | 'beanie' | 'shades' | 'keffiyeh';
type GarmentKind =
  | 'jacket'
  | 'tee'
  | 'hoodie'
  | 'pro-jersey'
  | 'polka-jersey'
  | 'vest'
  | 'striped';
type AccessoryKind = 'none' | 'backpack' | 'phone' | 'camera' | 'scarf';

interface FanArchetypeSpec {
  id: string;
  heightPx: number; // Standing height in logical px at 1.0x zoom (~34–40px adult, ~26–29px kid)
  isKid?: boolean;
  isKomFan?: boolean;
  garment: GarmentKind;
  topColor: string; // Muted ~15–20% softer than pro team kits
  accentColor: string;
  bottomColor: string;
  shorts?: boolean;
  shoeColor: string;
  skinColor: string;
  hairColor: string;
  longHair?: boolean;
  headwear: HeadwearKind;
  headwearColor: string;
  accessory: AccessoryKind;
  accessoryColor: string;
}

interface PhotographerArchetypeSpec {
  id: string;
  vestColor: string;
  jacketColor: string;
  pantsColor: string;
  skinColor: string;
  hairColor: string;
  capColor: string;
  whiteLens: boolean;
  hasTripod: boolean;
}

type FlagStyleId =
  | 'belgium'
  | 'flanders'
  | 'france'
  | 'italy'
  | 'colombia'
  | 'kom-polka'
  | 'spain'
  | 'switzerland'
  | 'usa'
  | 'australia'
  | 'japan'
  | 'korea'
  | 'nordic'
  | 'uae'
  | 'race-yellow'
  | 'checkered';

interface CachedSpritePair {
  idle: HTMLCanvasElement;
  cheer: HTMLCanvasElement;
}

interface CachedSpectatorEntry {
  front: CachedSpritePair;
  back: CachedSpritePair; // ~9% darker for 2nd/3rd crowd rows
}

interface CachedFlagEntry {
  frameA: HTMLCanvasElement;
  frameB: HTMLCanvasElement;
}

interface CrowdSpriteLibrary {
  dpr: number;
  fans: CachedSpectatorEntry[];
  photographers: CachedSpectatorEntry[];
  superfans: CachedSpritePair[];
  camperVans: HTMLCanvasElement[];
  flags: Record<FlagStyleId, CachedFlagEntry>;
}

// Art direction constants matching cyclistRendererV2.ts (top-left sunlight, soft #1a1826 outline)
const OUTLINE_COLOR = '#1a1826';
const CROWD_OUTLINE_ALPHA_FRONT = 0.4;
const CROWD_OUTLINE_ALPHA_BACK = 0.34;
const BACK_ROW_DARKEN_PERCENT = -9;

// Logical offscreen canvas dimensions per cached sprite (generous padding for raised arms/props)
const FAN_BOX_W = 36;
const FAN_BOX_H = 54;
const FAN_ANCHOR_X = 18;
const FAN_ANCHOR_Y = 49;

const PHOTO_BOX_W = 38;
const PHOTO_BOX_H = 38;
const PHOTO_ANCHOR_X = 21;
const PHOTO_ANCHOR_Y = 34;

const SUPERFAN_BOX_W = 48;
const SUPERFAN_BOX_H = 58;
const SUPERFAN_ANCHOR_X = 24;
const SUPERFAN_ANCHOR_Y = 52;

const CAMPER_BOX_W = 86;
const CAMPER_BOX_H = 48;
const CAMPER_ANCHOR_X = 43;
const CAMPER_ANCHOR_Y = 44;

const FLAG_BOX_W = 24;
const FLAG_BOX_H = 34;
const FLAG_ANCHOR_X = 18; // Hand/pole base grip point
const FLAG_ANCHOR_Y = 31;

// 19 distinct spectator archetypes (15 general adults, 2 kids, 2 KOM polka-dot superfans)
// All colors intentionally ~15–20% softer saturation than pro team jerseys so riders pop clearly
const FAN_ARCHETYPES: readonly FanArchetypeSpec[] = [
  {
    id: 'windbreaker-teal',
    heightPx: 38,
    garment: 'jacket',
    topColor: '#4e7487',
    accentColor: '#7a9bad',
    bottomColor: '#2d3748',
    shoeColor: '#3f3d47',
    skinColor: '#e8be9e',
    hairColor: '#3a2a20',
    headwear: 'casquette',
    headwearColor: '#3d5a6c',
    accessory: 'backpack',
    accessoryColor: '#5c4d42',
  },
  {
    id: 'tee-terracotta-phone',
    heightPx: 37,
    garment: 'tee',
    topColor: '#b36b57',
    accentColor: '#d19885',
    bottomColor: '#384152',
    shorts: true,
    shoeColor: '#d4d6dc',
    skinColor: '#dfb08c',
    hairColor: '#24201f',
    headwear: 'cap',
    headwearColor: '#3b4a61',
    accessory: 'phone',
    accessoryColor: '#1e293b',
  },
  {
    id: 'hiker-olive',
    heightPx: 39,
    garment: 'jacket',
    topColor: '#5f7454',
    accentColor: '#8fa17f',
    bottomColor: '#47433c',
    shoeColor: '#574233',
    skinColor: '#edc7aa',
    hairColor: '#694a2d',
    headwear: 'none',
    headwearColor: '#5f7454',
    accessory: 'backpack',
    accessoryColor: '#8c6244',
  },
  {
    id: 'pro-fan-navy',
    heightPx: 38,
    garment: 'pro-jersey',
    topColor: '#3f5275',
    accentColor: '#c7a44a',
    bottomColor: '#232936',
    shorts: true,
    shoeColor: '#d8dce3',
    skinColor: '#e4b795',
    hairColor: '#2c2520',
    headwear: 'casquette',
    headwearColor: '#3f5275',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'hoodie-burgundy',
    heightPx: 36,
    garment: 'hoodie',
    topColor: '#874c5b',
    accentColor: '#b07a88',
    bottomColor: '#2e3545',
    shoeColor: '#c9cdd4',
    skinColor: '#c79370',
    hairColor: '#1c191c',
    longHair: true,
    headwear: 'none',
    headwearColor: '#874c5b',
    accessory: 'phone',
    accessoryColor: '#1e293b',
  },
  {
    id: 'summer-ochre-cam',
    heightPx: 37,
    garment: 'tee',
    topColor: '#bf9b4d',
    accentColor: '#d9be7b',
    bottomColor: '#3c4657',
    shorts: true,
    shoeColor: '#4c5261',
    skinColor: '#e8bf9c',
    hairColor: '#805a33',
    headwear: 'shades',
    headwearColor: '#1f2430',
    accessory: 'camera',
    accessoryColor: '#222834',
  },
  {
    id: 'alpine-shell-blue',
    heightPx: 40,
    garment: 'jacket',
    topColor: '#587899',
    accentColor: '#89a7c4',
    bottomColor: '#2c3342',
    shoeColor: '#3d3938',
    skinColor: '#ecc5a7',
    hairColor: '#4d3a2c',
    headwear: 'beanie',
    headwearColor: '#7a4b52',
    accessory: 'backpack',
    accessoryColor: '#384759',
  },
  {
    id: 'euro-striped-cap',
    heightPx: 35,
    garment: 'striped',
    topColor: '#d9d7cf',
    accentColor: '#445878',
    bottomColor: '#333d4f',
    shoeColor: '#524943',
    skinColor: '#e6bb9a',
    hairColor: '#36271d',
    longHair: true,
    headwear: 'casquette',
    headwearColor: '#b35750',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'forest-scarf',
    heightPx: 38,
    garment: 'jacket',
    topColor: '#43695b',
    accentColor: '#6b9182',
    bottomColor: '#2e3440',
    shoeColor: '#3c3836',
    skinColor: '#b57e5b',
    hairColor: '#1b1819',
    headwear: 'none',
    headwearColor: '#43695b',
    accessory: 'scarf',
    accessoryColor: '#c48d4b',
  },
  {
    id: 'pro-fan-gold',
    heightPx: 37,
    garment: 'pro-jersey',
    topColor: '#c9ab4b',
    accentColor: '#2d3340',
    bottomColor: '#242936',
    shorts: true,
    shoeColor: '#d5d9e0',
    skinColor: '#e6bd9d',
    hairColor: '#5e432b',
    headwear: 'casquette',
    headwearColor: '#c9ab4b',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'pro-fan-sky',
    heightPx: 36,
    garment: 'pro-jersey',
    topColor: '#6794b5',
    accentColor: '#2b384d',
    bottomColor: '#262d3b',
    shorts: true,
    shoeColor: '#dce0e6',
    skinColor: '#d9a884',
    hairColor: '#292220',
    headwear: 'shades',
    headwearColor: '#1e2430',
    accessory: 'phone',
    accessoryColor: '#1e293b',
  },
  {
    id: 'rose-casual-bag',
    heightPx: 35,
    garment: 'tee',
    topColor: '#a86b78',
    accentColor: '#c9939e',
    bottomColor: '#3a4659',
    shoeColor: '#d4d6dc',
    skinColor: '#eac2a4',
    hairColor: '#473022',
    longHair: true,
    headwear: 'none',
    headwearColor: '#a86b78',
    accessory: 'backpack',
    accessoryColor: '#6e5849',
  },
  {
    id: 'gilet-charcoal',
    heightPx: 39,
    garment: 'vest',
    topColor: '#474f61',
    accentColor: '#cfc9bc',
    bottomColor: '#2f3847',
    shoeColor: '#424754',
    skinColor: '#e2b695',
    hairColor: '#6e5236',
    headwear: 'cap',
    headwearColor: '#5d6b57',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'sand-field-jacket',
    heightPx: 38,
    garment: 'jacket',
    topColor: '#ab9774',
    accentColor: '#c9b795',
    bottomColor: '#363b47',
    shoeColor: '#524135',
    skinColor: '#9e6b4a',
    hairColor: '#1c191a',
    headwear: 'shades',
    headwearColor: '#1d222e',
    accessory: 'camera',
    accessoryColor: '#222834',
  },
  {
    id: 'indigo-anorak',
    heightPx: 36,
    garment: 'hoodie',
    topColor: '#59557a',
    accentColor: '#817da3',
    bottomColor: '#30394a',
    shoeColor: '#cfd3db',
    skinColor: '#e8c1a2',
    hairColor: '#7a4b2a',
    longHair: true,
    headwear: 'cap',
    headwearColor: '#45485c',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'kid-sky-cap',
    heightPx: 28,
    isKid: true,
    garment: 'tee',
    topColor: '#6b93b0',
    accentColor: '#9ab9cf',
    bottomColor: '#3a4457',
    shorts: true,
    shoeColor: '#d9dce3',
    skinColor: '#e9c2a4',
    hairColor: '#4a3524',
    headwear: 'cap',
    headwearColor: '#b36252',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'kid-amber-pack',
    heightPx: 27,
    isKid: true,
    garment: 'hoodie',
    topColor: '#c28d4b',
    accentColor: '#d9b077',
    bottomColor: '#323c4f',
    shoeColor: '#474f5e',
    skinColor: '#d6a481',
    hairColor: '#261f1c',
    headwear: 'none',
    headwearColor: '#c28d4b',
    accessory: 'backpack',
    accessoryColor: '#4b6b7d',
  },
  {
    id: 'kom-polka-1',
    heightPx: 38,
    isKomFan: true,
    garment: 'polka-jersey',
    topColor: '#e6e8ec',
    accentColor: '#c24242',
    bottomColor: '#272d3b',
    shorts: true,
    shoeColor: '#dadde3',
    skinColor: '#e6bd9d',
    hairColor: '#382a20',
    headwear: 'kom-cap',
    headwearColor: '#e6e8ec',
    accessory: 'none',
    accessoryColor: '#000000',
  },
  {
    id: 'kom-polka-2',
    heightPx: 36,
    isKomFan: true,
    garment: 'polka-jersey',
    topColor: '#e3e6eb',
    accentColor: '#be3e42',
    bottomColor: '#31394a',
    shoeColor: '#474c59',
    skinColor: '#d9a886',
    hairColor: '#231e1f',
    longHair: true,
    headwear: 'kom-cap',
    headwearColor: '#e3e6eb',
    accessory: 'backpack',
    accessoryColor: '#4b5568',
  },
];

const GENERAL_FAN_INDICES: readonly number[] = FAN_ARCHETYPES.map((a, idx) =>
  !a.isKomFan ? idx : -1
).filter((idx) => idx >= 0);

const ADULT_GENERAL_INDICES: readonly number[] = FAN_ARCHETYPES.map((a, idx) =>
  !a.isKomFan && !a.isKid ? idx : -1
).filter((idx) => idx >= 0);

const KID_FAN_INDICES: readonly number[] = FAN_ARCHETYPES.map((a, idx) =>
  a.isKid ? idx : -1
).filter((idx) => idx >= 0);

const ADULT_TRAINING_INDICES: readonly number[] = FAN_ARCHETYPES.map((a, idx) =>
  !a.isKomFan && a.garment !== 'pro-jersey' ? idx : -1
).filter((idx) => idx >= 0);

const KOM_FAN_INDICES: readonly number[] = FAN_ARCHETYPES.map((a, idx) =>
  a.isKomFan ? idx : -1
).filter((idx) => idx >= 0);

const PHOTOGRAPHER_ARCHETYPES: readonly PhotographerArchetypeSpec[] = [
  {
    id: 'press-amber',
    vestColor: '#cca030',
    jacketColor: '#2f3747',
    pantsColor: '#232936',
    skinColor: '#e3b896',
    hairColor: '#2a2420',
    capColor: '#2a3140',
    whiteLens: true,
    hasTripod: false,
  },
  {
    id: 'press-lime',
    vestColor: '#95b337',
    jacketColor: '#333b4a',
    pantsColor: '#272c38',
    skinColor: '#cfa07d',
    hairColor: '#1f1c1d',
    capColor: '#3d4557',
    whiteLens: false,
    hasTripod: true,
  },
];

const ALL_FLAG_STYLES: readonly FlagStyleId[] = [
  'belgium',
  'flanders',
  'france',
  'italy',
  'colombia',
  'kom-polka',
  'spain',
  'switzerland',
  'usa',
  'australia',
  'japan',
  'korea',
  'nordic',
  'uae',
  'race-yellow',
  'checkered',
];

// Module-level caches & scratch buffers (zero per-frame canvas or array allocations)
let cachedLayout: CourseCrowdLayout | null = null;
let cachedSpriteLibrary: CrowdSpriteLibrary | null = null;
const activeRiderDistancesBuf: number[] = [];
const visibleSpectatorsBuf: SpectatorSlot[] = [];

/**
 * Deterministic 32-bit FNV-1a string hash.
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
 * Fast deterministic Mulberry32 PRNG (no Math.random calls anywhere).
 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function createOffscreenCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Applies optional back-row darkening (~9%) before 2-tone sunlight shading so back rows
 * recede naturally behind front-row fans.
 */
function toneColor(hex: string, baseDarken: number, lightDelta: number): string {
  const darkened = baseDarken !== 0 ? shadeColor(hex, baseDarken) : hex;
  return lightDelta !== 0 ? shadeColor(darkened, lightDelta) : darkened;
}

/**
 * Draws a crisp 16-bit procedural spectator figure anchored at feet `(0, 0)` onto a scratch canvas.
 * Uses top-left sunlight direction (+16% warm highlight on left/top, -22% cool shadow on right/under).
 */
function paintSpectatorFigure(
  ctx: CanvasRenderingContext2D,
  spec: FanArchetypeSpec,
  frame: 'idle' | 'cheer',
  rowDarken: number
) {
  const scale = spec.heightPx / 37;
  const isCheering = frame === 'cheer';

  const topMain = toneColor(spec.topColor, rowDarken, 0);
  const topHi = toneColor(spec.topColor, rowDarken, 16);
  const topSh = toneColor(spec.topColor, rowDarken, -22);
  const accentMain = toneColor(spec.accentColor, rowDarken, 0);
  const accentHi = toneColor(spec.accentColor, rowDarken, 14);
  const accentSh = toneColor(spec.accentColor, rowDarken, -20);
  const bottomMain = toneColor(spec.bottomColor, rowDarken, 0);
  const bottomHi = toneColor(spec.bottomColor, rowDarken, 14);
  const bottomSh = toneColor(spec.bottomColor, rowDarken, -22);
  const skinMain = toneColor(spec.skinColor, rowDarken, 0);
  const skinHi = toneColor(spec.skinColor, rowDarken, 14);
  const skinSh = toneColor(spec.skinColor, rowDarken, -20);
  const hairMain = toneColor(spec.hairColor, rowDarken, 0);
  const hairHi = toneColor(spec.hairColor, rowDarken, 16);
  const shoeMain = toneColor(spec.shoeColor, rowDarken, 0);
  const shoeSh = toneColor(spec.shoeColor, rowDarken, -24);
  const headwMain = toneColor(spec.headwearColor, rowDarken, 0);
  const headwHi = toneColor(spec.headwearColor, rowDarken, 16);
  const headwSh = toneColor(spec.headwearColor, rowDarken, -22);
  const accMain = toneColor(spec.accessoryColor, rowDarken, 0);
  const accSh = toneColor(spec.accessoryColor, rowDarken, -22);

  ctx.save();
  ctx.scale(scale, scale);

  // Subtle energetic lean/bounce when cheering
  const leanX = isCheering ? -0.7 : 0;
  const bounceY = isCheering ? -0.9 : 0;

  // --- 1. Backpack behind torso (if worn) ---
  if (spec.accessory === 'backpack') {
    ctx.fillStyle = accSh;
    ctx.fillRect(3.2 + leanX, -25.2 + bounceY, 4.4, 10.2);
    ctx.fillStyle = accMain;
    ctx.fillRect(3.4 + leanX, -25.0 + bounceY, 3.2, 8.6);
    ctx.fillStyle = toneColor(spec.accessoryColor, rowDarken, 16);
    ctx.fillRect(3.6 + leanX, -24.8 + bounceY, 2.2, 2.0);
  }

  // --- 2. Legs, shorts/trousers, calves & shoes ---
  const legSpread = isCheering ? 0.5 : 0;
  const lx = -3.4 - legSpread;
  const rx = 0.8 + legSpread;

  // Shoes
  ctx.fillStyle = shoeSh;
  ctx.fillRect(lx - 0.8, -2.5, 4.0, 2.5);
  ctx.fillRect(rx - 0.4, -2.5, 4.0, 2.5);
  ctx.fillStyle = shoeMain;
  ctx.fillRect(lx - 0.6, -2.5, 2.6, 1.7);
  ctx.fillRect(rx - 0.2, -2.5, 2.6, 1.7);

  if (spec.shorts) {
    // Lower bare legs / socks
    ctx.fillStyle = skinMain;
    ctx.fillRect(lx + 0.3, -8.5, 2.6, 6.2);
    ctx.fillRect(rx + 0.3, -8.5, 2.6, 6.2);
    ctx.fillStyle = skinHi;
    ctx.fillRect(lx + 0.3, -8.5, 1.0, 5.6);
    ctx.fillRect(rx + 0.3, -8.5, 1.0, 5.6);
    // Low socks
    ctx.fillStyle = toneColor('#e2e5eb', rowDarken, 0);
    ctx.fillRect(lx + 0.2, -4.4, 2.8, 2.0);
    ctx.fillRect(rx + 0.2, -4.4, 2.8, 2.0);
    // Shorts
    ctx.fillStyle = bottomMain;
    ctx.fillRect(lx - 0.1, -14.8, 3.3, 6.6);
    ctx.fillRect(rx - 0.1, -14.8, 3.3, 6.6);
    ctx.fillRect(-3.2, -15.4, 6.6, 2.6);
    ctx.fillStyle = bottomHi;
    ctx.fillRect(lx - 0.1, -14.8, 1.2, 6.2);
    ctx.fillStyle = bottomSh;
    ctx.fillRect(rx + 1.8, -14.8, 1.4, 6.4);
  } else {
    // Full trousers / jeans
    ctx.fillStyle = bottomMain;
    ctx.fillRect(lx, -14.8, 3.1, 12.5);
    ctx.fillRect(rx, -14.8, 3.1, 12.5);
    ctx.fillRect(-3.2, -15.4, 6.6, 2.6);
    ctx.fillStyle = bottomHi;
    ctx.fillRect(lx, -14.8, 1.2, 12.0);
    ctx.fillRect(rx, -14.4, 1.0, 11.4);
    ctx.fillStyle = bottomSh;
    ctx.fillRect(rx + 1.9, -14.8, 1.2, 12.2);
  }

  // --- 3. Far-side arm (right side of sprite) ---
  if (isCheering) {
    // Raised cheering right arm
    ctx.fillStyle = spec.garment === 'tee' ? skinSh : topSh;
    ctx.beginPath();
    ctx.moveTo(4.0 + leanX, -25.6 + bounceY);
    ctx.lineTo(7.4 + leanX, -33.2 + bounceY);
    ctx.lineTo(9.8 + leanX, -32.2 + bounceY);
    ctx.lineTo(6.2 + leanX, -23.6 + bounceY);
    ctx.closePath();
    ctx.fill();
    // Sleeve cap
    ctx.fillStyle = topSh;
    ctx.fillRect(3.8 + leanX, -26.8 + bounceY, 3.0, 3.8);
    // Hand
    ctx.fillStyle = skinMain;
    ctx.fillRect(7.4 + leanX, -34.8 + bounceY, 2.6, 2.6);
  } else {
    // Relaxed right arm at side
    ctx.fillStyle = spec.garment === 'tee' ? skinSh : topSh;
    ctx.fillRect(4.4 + leanX, -25.2 + bounceY, 2.6, 10.0);
    ctx.fillStyle = topSh;
    ctx.fillRect(4.2 + leanX, -26.4 + bounceY, 3.0, 4.4);
    ctx.fillStyle = skinSh;
    ctx.fillRect(4.5 + leanX, -15.4 + bounceY, 2.4, 2.2);
  }

  // --- 4. Torso with top-left 2-tone shading & garment styling ---
  const tx = -4.6 + leanX;
  const ty = -27.2 + bounceY;
  const tw = 9.4;
  const th = 12.4;

  // Base torso polygon (slightly tapered waist)
  ctx.fillStyle = topMain;
  ctx.beginPath();
  ctx.moveTo(tx + 0.6, ty);
  ctx.lineTo(tx + tw - 0.6, ty);
  ctx.lineTo(tx + tw, ty + 2.6);
  ctx.lineTo(tx + tw - 0.6, ty + th);
  ctx.lineTo(tx + 0.6, ty + th);
  ctx.lineTo(tx, ty + 2.6);
  ctx.closePath();
  ctx.fill();

  // Warm top-left highlight band
  ctx.fillStyle = topHi;
  ctx.fillRect(tx + 0.4, ty + 0.2, 3.2, th - 0.8);
  ctx.fillRect(tx + 0.8, ty, tw - 3.2, 1.8);

  // Cool right/lower shadow edge
  ctx.fillStyle = topSh;
  ctx.fillRect(tx + tw - 2.6, ty + 1.4, 2.3, th - 1.6);
  ctx.fillRect(tx + 0.8, ty + th - 1.8, tw - 1.6, 1.8);

  // Garment-specific details
  if (spec.garment === 'jacket') {
    // Center zipper line & subtle collar/pocket detail
    ctx.fillStyle = topSh;
    ctx.fillRect(tx + tw * 0.46, ty + 1.0, 1.0, th - 1.4);
    ctx.fillStyle = accentMain;
    ctx.fillRect(tx + 1.2, ty, tw - 2.4, 1.6);
  } else if (spec.garment === 'hoodie') {
    // Hood rim & kangaroo pocket shadow
    ctx.fillStyle = accentMain;
    ctx.fillRect(tx + 1.4, ty - 0.4, tw - 2.8, 2.2);
    ctx.fillStyle = topSh;
    ctx.fillRect(tx + 1.8, ty + th - 4.4, tw - 3.6, 2.8);
  } else if (spec.garment === 'pro-jersey') {
    // Crisp horizontal chest band & collar
    ctx.fillStyle = accentMain;
    ctx.fillRect(tx + 0.2, ty + 3.6, tw - 0.4, 3.2);
    ctx.fillStyle = accentHi;
    ctx.fillRect(tx + 0.4, ty + 3.6, 3.0, 3.0);
    ctx.fillStyle = accentSh;
    ctx.fillRect(tx + tw - 2.4, ty + 3.6, 2.2, 3.2);
  } else if (spec.garment === 'polka-jersey') {
    // Iconic KOM red polka dots on off-white jersey
    ctx.fillStyle = accentMain;
    const dots: Array<[number, number]> = [
      [2.1, 2.4],
      [5.4, 2.2],
      [7.8, 3.6],
      [3.6, 5.4],
      [6.6, 6.2],
      [2.0, 8.2],
      [5.0, 9.2],
      [7.7, 9.0],
    ];
    for (let d = 0; d < dots.length; d++) {
      ctx.beginPath();
      ctx.arc(tx + dots[d][0], ty + dots[d][1], 1.15, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (spec.garment === 'striped') {
    // Breton / Euro horizontal chest stripes
    ctx.fillStyle = accentMain;
    ctx.fillRect(tx + 0.3, ty + 2.4, tw - 0.6, 1.5);
    ctx.fillRect(tx + 0.3, ty + 5.6, tw - 0.6, 1.5);
    ctx.fillRect(tx + 0.4, ty + 8.8, tw - 0.8, 1.5);
  } else if (spec.garment === 'vest') {
    // Sleeves / collar undershirt peeking under gilet
    ctx.fillStyle = accentMain;
    ctx.fillRect(tx + 1.8, ty - 0.2, tw - 3.6, 1.6);
    ctx.fillStyle = topSh;
    ctx.fillRect(tx + tw * 0.46, ty + 1.2, 1.0, th - 1.4);
  }

  // Backpack chest straps or warm scarf overlay
  if (spec.accessory === 'backpack') {
    ctx.fillStyle = accMain;
    ctx.fillRect(tx + 1.5, ty + 0.4, 1.3, 8.5);
    ctx.fillRect(tx + tw - 2.8, ty + 0.4, 1.3, 8.5);
  } else if (spec.accessory === 'scarf') {
    ctx.fillStyle = accMain;
    ctx.fillRect(tx + 1.0, ty - 0.6, tw - 2.0, 2.8);
    ctx.fillStyle = toneColor(spec.accessoryColor, rowDarken, 16);
    ctx.fillRect(tx + 1.4, ty - 0.4, 3.4, 2.2);
    ctx.fillStyle = accSh;
    ctx.fillRect(tx + 1.8, ty + 2.0, 2.2, 4.6);
  }

  // --- 5. Head, Hair, Face & Headwear ---
  const headX = 0 + leanX;
  const headY = -31.8 + bounceY;

  // Neck
  ctx.fillStyle = skinSh;
  ctx.fillRect(headX - 1.5, -28.6 + bounceY, 3.0, 2.0);

  // Back long hair behind head if applicable
  if (spec.longHair) {
    ctx.fillStyle = hairMain;
    ctx.fillRect(headX - 3.8, headY - 1.8, 7.6, 6.2);
  }

  // Head circle with 2-tone sunlight
  ctx.fillStyle = skinMain;
  ctx.beginPath();
  ctx.arc(headX, headY, 3.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = skinHi;
  ctx.beginPath();
  ctx.arc(headX - 0.9, headY - 0.8, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = skinSh;
  ctx.fillRect(headX + 1.2, headY + 0.4, 1.8, 2.2);

  // Hair crown
  ctx.fillStyle = hairMain;
  ctx.beginPath();
  ctx.arc(headX + 0.2, headY - 1.2, 3.3, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(headX - 2.8, headY - 2.4, 5.8, 1.5);
  ctx.fillStyle = hairHi;
  ctx.fillRect(headX - 2.2, headY - 3.6, 2.6, 1.1);

  // Headwear & Sunglasses
  if (spec.headwear === 'cap') {
    ctx.fillStyle = headwMain;
    ctx.beginPath();
    ctx.arc(headX, headY - 1.4, 3.5, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = headwHi;
    ctx.fillRect(headX - 2.6, headY - 4.0, 2.6, 1.4);
    // Forward cap visor pointing slightly left toward approaching riders
    ctx.fillStyle = headwSh;
    ctx.fillRect(headX - 5.2, headY - 2.1, 4.6, 1.3);
  } else if (spec.headwear === 'casquette' || spec.headwear === 'kom-cap') {
    ctx.fillStyle = headwMain;
    ctx.beginPath();
    ctx.arc(headX, headY - 1.5, 3.4, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = headwHi;
    ctx.fillRect(headX - 2.2, headY - 4.2, 2.4, 1.4);
    // Classic cycling casquette center stripe or KOM dots
    ctx.fillStyle = spec.headwear === 'kom-cap' ? accentMain : accentMain;
    if (spec.headwear === 'kom-cap') {
      ctx.fillRect(headX - 2.0, headY - 3.6, 1.3, 1.3);
      ctx.fillRect(headX + 0.8, headY - 3.4, 1.3, 1.3);
    } else {
      ctx.fillRect(headX - 0.7, headY - 4.6, 1.4, 2.8);
    }
    // Short upturned cycling peak
    ctx.fillStyle = headwSh;
    ctx.fillRect(headX - 4.5, headY - 2.3, 2.6, 1.2);
  } else if (spec.headwear === 'beanie') {
    ctx.fillStyle = headwMain;
    ctx.beginPath();
    ctx.arc(headX, headY - 1.7, 3.6, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = headwHi;
    ctx.fillRect(headX - 2.4, headY - 4.8, 2.6, 1.5);
    ctx.fillStyle = headwSh;
    ctx.fillRect(headX - 3.5, headY - 2.3, 7.0, 1.5);
  } else if (spec.headwear === 'shades') {
    ctx.fillStyle = '#181c28';
    ctx.fillRect(headX - 2.9, headY - 0.8, 4.8, 1.6);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(headX - 2.4, headY - 0.6, 1.4, 0.7);
  }

  // --- 6. Near-side arm (left side of sprite) + Smartphone / Camera props ---
  const nearArmColor =
    spec.garment === 'tee'
      ? skinMain
      : spec.garment === 'vest'
      ? accentMain
      : topMain;
  const nearArmHi =
    spec.garment === 'tee'
      ? skinHi
      : spec.garment === 'vest'
      ? accentHi
      : topHi;

  if (isCheering) {
    // Raised left cheering arm (or holding smartphone/camera high to film!)
    ctx.fillStyle = nearArmColor;
    ctx.beginPath();
    ctx.moveTo(-4.0 + leanX, -25.4 + bounceY);
    ctx.lineTo(-8.2 + leanX, -33.8 + bounceY);
    ctx.lineTo(-10.5 + leanX, -32.6 + bounceY);
    ctx.lineTo(-6.2 + leanX, -23.4 + bounceY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = nearArmHi;
    ctx.fillRect(-7.8 + leanX, -32.2 + bounceY, 1.3, 5.4);
    // Sleeve shoulder
    ctx.fillStyle = spec.garment === 'vest' ? accentMain : topHi;
    ctx.fillRect(-6.4 + leanX, -26.8 + bounceY, 2.8, 3.6);
    // Hand
    ctx.fillStyle = skinMain;
    ctx.fillRect(-10.4 + leanX, -35.4 + bounceY, 2.6, 2.6);

    if (spec.accessory === 'phone') {
      // Small smartphone held up capturing the peloton
      ctx.fillStyle = '#181e2c';
      ctx.fillRect(-11.8 + leanX, -38.8 + bounceY, 2.8, 4.2);
      ctx.fillStyle = '#93c5fd';
      ctx.fillRect(-11.2 + leanX, -38.2 + bounceY, 1.6, 2.8);
    } else if (spec.accessory === 'camera') {
      // Compact camera held up
      ctx.fillStyle = '#1b202c';
      ctx.fillRect(-12.2 + leanX, -37.2 + bounceY, 4.2, 3.0);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(-13.0 + leanX, -36.5 + bounceY, 1.2, 1.6);
    }
  } else if (spec.accessory === 'phone' || spec.accessory === 'camera') {
    // Idle watching while holding phone or camera at chest/eye level
    ctx.fillStyle = nearArmColor;
    ctx.fillRect(-6.8 + leanX, -25.8 + bounceY, 2.6, 5.2);
    ctx.fillRect(-9.2 + leanX, -23.4 + bounceY, 4.2, 2.4);
    ctx.fillStyle = skinMain;
    ctx.fillRect(-9.8 + leanX, -24.2 + bounceY, 2.2, 2.4);
    if (spec.accessory === 'phone') {
      ctx.fillStyle = '#181e2c';
      ctx.fillRect(-11.0 + leanX, -26.8 + bounceY, 2.4, 3.6);
      ctx.fillStyle = '#7dd3fc';
      ctx.fillRect(-10.5 + leanX, -26.2 + bounceY, 1.4, 2.4);
    } else {
      ctx.fillStyle = '#1c222e';
      ctx.fillRect(-11.8 + leanX, -25.8 + bounceY, 4.0, 2.8);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(-12.8 + leanX, -25.2 + bounceY, 1.4, 1.6);
    }
  } else {
    // Relaxed arm at side
    ctx.fillStyle = nearArmColor;
    ctx.fillRect(-6.8 + leanX, -25.2 + bounceY, 2.6, 10.0);
    ctx.fillStyle = nearArmHi;
    ctx.fillRect(-6.8 + leanX, -25.0 + bounceY, 1.0, 9.2);
    ctx.fillStyle = spec.garment === 'vest' ? accentHi : topHi;
    ctx.fillRect(-6.8 + leanX, -26.4 + bounceY, 2.8, 4.2);
    ctx.fillStyle = skinMain;
    ctx.fillRect(-6.6 + leanX, -15.4 + bounceY, 2.4, 2.2);
  }

  ctx.restore();
}

/**
 * Draws a crisp 16-bit crouching finish-line press photographer in a hi-vis media vest
 * aimed back (left) toward incoming riders.
 */
function paintPhotographerFigure(
  ctx: CanvasRenderingContext2D,
  spec: PhotographerArchetypeSpec,
  frame: 'idle' | 'cheer',
  rowDarken: number
) {
  const isShooting = frame === 'cheer';
  const vestMain = toneColor(spec.vestColor, rowDarken, 0);
  const vestHi = toneColor(spec.vestColor, rowDarken, 18);
  const vestSh = toneColor(spec.vestColor, rowDarken, -22);
  const jacketMain = toneColor(spec.jacketColor, rowDarken, 0);
  const jacketSh = toneColor(spec.jacketColor, rowDarken, -20);
  const pantsMain = toneColor(spec.pantsColor, rowDarken, 0);
  const pantsHi = toneColor(spec.pantsColor, rowDarken, 14);
  const skinMain = toneColor(spec.skinColor, rowDarken, 0);
  const capMain = toneColor(spec.capColor, rowDarken, 0);
  const capHi = toneColor(spec.capColor, rowDarken, 14);

  const leanX = isShooting ? -0.9 : 0;

  // Compact monopod / tripod stabilizing the telephoto lens
  if (spec.hasTripod) {
    ctx.strokeStyle = '#1f2633';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-11.5 + leanX, 0);
    ctx.lineTo(-8.6 + leanX, -15.2);
    ctx.lineTo(-5.8 + leanX, 0);
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#2b3445';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-8.8 + leanX, 0);
    ctx.lineTo(-8.2 + leanX, -15.0);
    ctx.stroke();
  }

  // Kneeling / crouching legs & boots
  ctx.fillStyle = '#161b26';
  ctx.fillRect(-3.8, -2.8, 4.6, 2.8);
  ctx.fillRect(2.6, -2.6, 4.8, 2.6);

  ctx.fillStyle = pantsMain;
  // Front bent knee
  ctx.beginPath();
  ctx.moveTo(-4.0, -2.6);
  ctx.lineTo(-5.2, -10.5);
  ctx.lineTo(1.2, -11.5);
  ctx.lineTo(0.8, -2.6);
  ctx.closePath();
  ctx.fill();
  // Rear kneeling thigh
  ctx.fillRect(0.6, -10.0, 6.2, 7.6);
  ctx.fillStyle = pantsHi;
  ctx.fillRect(-4.6, -10.2, 2.0, 6.4);

  // Hunched torso & dark jacket sleeves
  ctx.fillStyle = jacketMain;
  ctx.beginPath();
  ctx.moveTo(-4.2 + leanX, -19.2);
  ctx.lineTo(5.6 + leanX, -18.4);
  ctx.lineTo(6.6 + leanX, -9.8);
  ctx.lineTo(-3.2 + leanX, -9.8);
  ctx.closePath();
  ctx.fill();

  // Hi-vis media vest with reflective horizontal silver band
  ctx.fillStyle = vestMain;
  ctx.beginPath();
  ctx.moveTo(-3.6 + leanX, -19.0);
  ctx.lineTo(4.8 + leanX, -18.4);
  ctx.lineTo(5.6 + leanX, -10.4);
  ctx.lineTo(-2.8 + leanX, -10.4);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = vestHi;
  ctx.fillRect(-3.2 + leanX, -18.8, 3.6, 7.8);
  ctx.fillStyle = vestSh;
  ctx.fillRect(2.6 + leanX, -18.2, 2.4, 7.6);
  // Crisp reflective press strip
  ctx.fillStyle = '#d8dee8';
  ctx.fillRect(-2.8 + leanX, -13.6, 7.8, 1.5);

  // Head leaned intently behind viewfinder
  const hx = -2.2 + leanX;
  const hy = -22.2;
  ctx.fillStyle = skinMain;
  ctx.beginPath();
  ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = capMain;
  ctx.beginPath();
  ctx.arc(hx + 0.3, hy - 1.2, 3.3, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = capHi;
  ctx.fillRect(hx - 1.8, hy - 3.8, 2.6, 1.3);
  // Backwards cap brim so it doesn't hit the camera!
  ctx.fillStyle = jacketSh;
  ctx.fillRect(hx + 2.0, hy - 2.0, 2.8, 1.2);

  // Arms cradling big DSLR + telephoto lens aimed left toward incoming riders
  ctx.fillStyle = jacketMain;
  ctx.fillRect(-7.8 + leanX, -17.6, 5.6, 3.0);
  ctx.fillStyle = skinMain;
  ctx.fillRect(-9.2 + leanX, -17.4, 2.4, 2.4);

  // DSLR camera body
  ctx.fillStyle = '#141822';
  ctx.fillRect(-9.2 + leanX, -21.2, 4.6, 4.0);
  // Long telephoto lens barrel pointing left
  ctx.fillStyle = spec.whiteLens ? '#d8dde6' : '#222836';
  ctx.fillRect(-15.8 + leanX, -20.5, 7.0, 2.9);
  ctx.fillStyle = spec.whiteLens ? '#9ca3af' : '#475569';
  ctx.fillRect(-15.8 + leanX, -20.5, 7.0, 1.0);
  // Lens hood & red/gold pro ring
  ctx.fillStyle = '#11151e';
  ctx.fillRect(-17.2 + leanX, -21.0, 1.8, 3.8);
  ctx.fillStyle = spec.whiteLens ? '#c84646' : '#c9a038';
  ctx.fillRect(-14.0 + leanX, -20.5, 0.9, 2.9);
}

/**
 * Draws a rare iconic KOM mountain superfan (polka-dot superhero cape / mountain devil)
 * anchored at feet `(0, 0)` with 16-bit top-left shading.
 */
function paintSuperfanFigure(
  ctx: CanvasRenderingContext2D,
  variantIdx: number,
  frame: 'idle' | 'cheer'
) {
  const isCheering = frame === 'cheer';
  const isDevilVariant = variantIdx % 2 === 1;
  const bounceY = isCheering ? -1.4 : 0;
  const leanX = isCheering ? -0.8 : 0;

  const capeBase = isDevilVariant ? '#c9363b' : '#f1f3f6';
  const capeHi = shadeColor(capeBase, 14);
  const capeSh = shadeColor(capeBase, -20);
  const dotColor = isDevilVariant ? '#f3f4f6' : '#cc3339';

  // --- 1. Billowing Polka-Dot / Crimson Cape behind the fan ---
  ctx.save();
  ctx.beginPath();
  if (isCheering) {
    // Wide billowing superhero cape fluttering dramatically behind raised arms
    ctx.moveTo(-4.6 + leanX, -27.4 + bounceY);
    ctx.lineTo(5.2 + leanX, -27.2 + bounceY);
    ctx.lineTo(16.8 + leanX, -15.8 + bounceY);
    ctx.lineTo(13.8 + leanX, -5.6 + bounceY);
    ctx.lineTo(-10.8 + leanX, -8.2 + bounceY);
    ctx.lineTo(-13.4 + leanX, -19.2 + bounceY);
  } else {
    // Draped cape hanging over shoulders
    ctx.moveTo(-4.8, -27.2);
    ctx.lineTo(5.0, -27.2);
    ctx.lineTo(9.8, -7.2);
    ctx.lineTo(-7.6, -7.2);
  }
  ctx.closePath();
  ctx.fillStyle = capeBase;
  ctx.fill();

  // Clip polka-dot pattern + 2-tone sunlight shading inside cape
  ctx.clip();
  ctx.fillStyle = capeHi;
  ctx.fillRect(-14, -28, 12, 24);
  ctx.fillStyle = capeSh;
  ctx.fillRect(5, -26, 14, 24);

  ctx.fillStyle = dotColor;
  const capeDots: Array<[number, number]> = isCheering
    ? [
        [-9.2, -17.5],
        [-5.6, -12.0],
        [7.2, -21.2],
        [11.4, -15.5],
        [8.6, -10.5],
        [13.4, -9.2],
      ]
    : [
        [-5.2, -18.5],
        [-4.0, -11.2],
        [5.6, -19.8],
        [6.8, -12.6],
      ];
  for (let i = 0; i < capeDots.length; i++) {
    ctx.beginPath();
    ctx.arc(capeDots[i][0] + leanX, capeDots[i][1] + bounceY, 1.55, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // --- 2. Legs, high cycling socks & running shoes ---
  const spread = isCheering ? 1.2 : 0.2;
  const lx = -3.4 - spread;
  const rx = 0.8 + spread;
  ctx.fillStyle = '#242936';
  ctx.fillRect(lx - 0.8, -2.5, 4.2, 2.5);
  ctx.fillRect(rx - 0.4, -2.5, 4.2, 2.5);
  ctx.fillStyle = '#d13d42';
  ctx.fillRect(lx - 0.5, -2.5, 2.5, 1.5);
  ctx.fillRect(rx - 0.1, -2.5, 2.5, 1.5);

  // Bare calves + polka-dot high socks
  ctx.fillStyle = '#e5b996';
  ctx.fillRect(lx + 0.3, -9.2, 2.6, 6.8);
  ctx.fillRect(rx + 0.3, -9.2, 2.6, 6.8);
  ctx.fillStyle = '#eef1f5';
  ctx.fillRect(lx + 0.2, -5.8, 2.8, 3.4);
  ctx.fillRect(rx + 0.2, -5.8, 2.8, 3.4);
  ctx.fillStyle = '#cc3339';
  ctx.fillRect(lx + 1.0, -4.8, 1.1, 1.1);
  ctx.fillRect(rx + 1.1, -4.8, 1.1, 1.1);

  // Bib shorts
  ctx.fillStyle = '#232836';
  ctx.fillRect(lx - 0.1, -15.2, 3.3, 6.6);
  ctx.fillRect(rx - 0.1, -15.2, 3.3, 6.6);
  ctx.fillRect(-3.4, -15.8, 6.8, 2.8);

  // --- 3. Torso (bright polka-dot KOM jersey or crimson devil tunic) ---
  const tx = -4.8 + leanX;
  const ty = -27.8 + bounceY;
  const tw = 9.6;
  const th = 12.6;
  const topColor = isDevilVariant ? '#c9383c' : '#f1f3f6';
  ctx.fillStyle = topColor;
  ctx.fillRect(tx, ty, tw, th);
  ctx.fillStyle = shadeColor(topColor, 14);
  ctx.fillRect(tx, ty, 3.2, th - 0.6);
  ctx.fillStyle = shadeColor(topColor, -20);
  ctx.fillRect(tx + tw - 2.4, ty + 1.0, 2.4, th - 1.0);

  // Polka dots across chest
  ctx.fillStyle = isDevilVariant ? '#f2f4f8' : '#cc3339';
  const chestDots: Array<[number, number]> = [
    [2.2, 2.6],
    [5.6, 2.2],
    [7.8, 4.2],
    [3.6, 5.8],
    [6.6, 6.8],
    [2.4, 9.2],
    [5.8, 9.8],
  ];
  for (let i = 0; i < chestDots.length; i++) {
    ctx.beginPath();
    ctx.arc(tx + chestDots[i][0], ty + chestDots[i][1], 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cape collar clasp
  ctx.fillStyle = '#d9b13b';
  ctx.fillRect(tx + 3.4, ty + 0.2, 2.8, 1.8);

  // --- 4. Head, Face & Iconic Headgear (Oversized KOM Cap or Playful Red Horns) ---
  const headX = leanX;
  const headY = -32.4 + bounceY;
  ctx.fillStyle = '#e5b996';
  ctx.beginPath();
  ctx.arc(headX, headY, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2cfb0';
  ctx.beginPath();
  ctx.arc(headX - 0.9, headY - 0.8, 1.7, 0, Math.PI * 2);
  ctx.fill();

  if (isDevilVariant) {
    // Crimson hood/band + playful curved mountain-devil horns
    ctx.fillStyle = '#b82c32';
    ctx.beginPath();
    ctx.arc(headX, headY - 1.4, 3.6, Math.PI, Math.PI * 2);
    ctx.fill();
    // Left & right horns
    ctx.fillStyle = '#dc3c42';
    ctx.beginPath();
    ctx.moveTo(headX - 3.2, headY - 3.2);
    ctx.lineTo(headX - 5.6, headY - 7.4);
    ctx.lineTo(headX - 1.4, headY - 4.4);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(headX + 3.2, headY - 3.2);
    ctx.lineTo(headX + 5.6, headY - 7.4);
    ctx.lineTo(headX + 1.4, headY - 4.4);
    ctx.closePath();
    ctx.fill();
  } else {
    // Oversized white & red polka-dot KOM cap
    ctx.fillStyle = '#f1f3f6';
    ctx.beginPath();
    ctx.arc(headX, headY - 1.6, 3.8, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#cc3339';
    ctx.fillRect(headX - 2.3, headY - 4.2, 1.5, 1.5);
    ctx.fillRect(headX + 0.8, headY - 3.9, 1.5, 1.5);
    ctx.fillStyle = '#b82e34';
    ctx.fillRect(headX - 5.2, headY - 2.3, 3.4, 1.3);
  }
  // Cycling sunglasses
  ctx.fillStyle = '#181c28';
  ctx.fillRect(headX - 2.8, headY - 0.8, 4.8, 1.5);

  // --- 5. Arms (furious waving in cheer frame + optional mountain trident/polka scarf) ---
  if (isCheering) {
    // Both arms thrust high overhead
    ctx.fillStyle = shadeColor(topColor, -14);
    ctx.beginPath();
    ctx.moveTo(4.0 + leanX, -26.0 + bounceY);
    ctx.lineTo(8.8 + leanX, -36.8 + bounceY);
    ctx.lineTo(11.2 + leanX, -35.6 + bounceY);
    ctx.lineTo(6.2 + leanX, -24.0 + bounceY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e5b996';
    ctx.fillRect(8.8 + leanX, -38.4 + bounceY, 2.6, 2.6);

    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo(-4.2 + leanX, -26.0 + bounceY);
    ctx.lineTo(-9.4 + leanX, -37.2 + bounceY);
    ctx.lineTo(-11.8 + leanX, -36.0 + bounceY);
    ctx.lineTo(-6.4 + leanX, -24.0 + bounceY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e5b996';
    ctx.fillRect(-11.8 + leanX, -38.8 + bounceY, 2.6, 2.6);

    if (isDevilVariant) {
      // Iconic miniature pro-cycling mountain trident held aloft!
      ctx.strokeStyle = '#d9b13b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-10.5 + leanX, -30.5 + bounceY);
      ctx.lineTo(-10.5 + leanX, -48.5 + bounceY);
      ctx.moveTo(-13.8 + leanX, -45.0 + bounceY);
      ctx.lineTo(-13.8 + leanX, -49.2 + bounceY);
      ctx.moveTo(-7.2 + leanX, -45.0 + bounceY);
      ctx.lineTo(-7.2 + leanX, -49.2 + bounceY);
      ctx.moveTo(-13.8 + leanX, -45.0 + bounceY);
      ctx.lineTo(-7.2 + leanX, -45.0 + bounceY);
      ctx.stroke();
    } else {
      // Bright polka-dot fan scarf waved aloft between raised hands
      ctx.fillStyle = '#f1f3f6';
      ctx.fillRect(-11.4 + leanX, -42.4 + bounceY, 22.0, 3.6);
      ctx.fillStyle = '#cc3339';
      ctx.fillRect(-9.2 + leanX, -41.6 + bounceY, 2.0, 2.0);
      ctx.fillRect(-3.6 + leanX, -41.4 + bounceY, 2.0, 2.0);
      ctx.fillRect(2.0 + leanX, -41.6 + bounceY, 2.0, 2.0);
      ctx.fillRect(7.4 + leanX, -41.4 + bounceY, 2.0, 2.0);
    }
  } else {
    // Confident idle stance with arms ready
    ctx.fillStyle = shadeColor(topColor, -14);
    ctx.fillRect(4.5, -25.8, 2.6, 10.2);
    ctx.fillStyle = '#e5b996';
    ctx.fillRect(4.6, -15.8, 2.4, 2.2);

    ctx.fillStyle = topColor;
    ctx.fillRect(-7.0, -25.8, 2.6, 10.2);
    ctx.fillStyle = '#e5b996';
    ctx.fillRect(-6.9, -15.8, 2.4, 2.2);
  }
}

/**
 * Draws a parked retro European cycling-fan camper van anchored at ground contact `(0, 0)`,
 * proportioned to sit naturally behind 38px tall spectators on major mountain climbs.
 */
function paintCamperVan(ctx: CanvasRenderingContext2D, variantIdx: number) {
  const isOchrePopTop = variantIdx % 2 === 1;
  const upperBody = '#e3dfd2';
  const upperHi = shadeColor(upperBody, 12);
  const upperSh = shadeColor(upperBody, -18);
  const lowerBody = isOchrePopTop ? '#be7c42' : '#4a767f';
  const lowerHi = shadeColor(lowerBody, 14);
  const lowerSh = shadeColor(lowerBody, -22);

  // Subtle spare bicycle silhouette strapped onto rear/roof rack
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(28.5, -14.5, 3.6, 0, Math.PI * 2);
  ctx.arc(34.5, -14.5, 3.6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#b94444';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(28.5, -14.5);
  ctx.lineTo(31.5, -19.2);
  ctx.lineTo(34.5, -14.5);
  ctx.stroke();

  // Optional raised pop-top canvas roof (variant 1) or roof rack luggage (variant 0)
  if (isOchrePopTop) {
    ctx.fillStyle = '#cfc4ab';
    ctx.beginPath();
    ctx.moveTo(-18, -31.5);
    ctx.lineTo(24, -37.2);
    ctx.lineTo(25.5, -30.5);
    ctx.lineTo(-18, -30.5);
    ctx.closePath();
    ctx.fill();
    // Top roof lid with warm highlight
    ctx.fillStyle = upperHi;
    ctx.beginPath();
    ctx.moveTo(-19.5, -31.8);
    ctx.lineTo(24.5, -38.0);
    ctx.lineTo(25.0, -36.2);
    ctx.lineTo(-19.0, -30.4);
    ctx.closePath();
    ctx.fill();
    // Small pop-top vent mesh
    ctx.fillStyle = '#475569';
    ctx.fillRect(8.5, -34.0, 9.0, 2.4);
  } else {
    // Classic metal roof rack + rolled canvas pack
    ctx.fillStyle = '#475569';
    ctx.fillRect(-14, -33.2, 34, 1.5);
    ctx.fillRect(-10, -32.2, 1.6, 2.2);
    ctx.fillRect(16, -32.2, 1.6, 2.2);
    ctx.fillStyle = '#8b6a4e';
    ctx.fillRect(-9, -36.2, 13, 3.2);
    ctx.fillStyle = '#a88464';
    ctx.fillRect(-9, -36.2, 13, 1.2);
  }

  // Main retro rounded camper van body shell (-32..+30 width, -31..-5 height)
  ctx.fillStyle = upperBody;
  ctx.beginPath();
  ctx.moveTo(-27.5, -30.8);
  ctx.lineTo(26.5, -30.8);
  ctx.lineTo(29.5, -26.5);
  ctx.lineTo(30.0, -6.2);
  ctx.lineTo(-32.0, -6.2);
  ctx.lineTo(-32.2, -16.8);
  ctx.lineTo(-29.8, -28.0);
  ctx.closePath();
  ctx.fill();

  // Top-left warm roof highlight
  ctx.fillStyle = upperHi;
  ctx.fillRect(-27.0, -30.8, 52.5, 2.6);

  // Lower colored two-tone body skirt
  ctx.fillStyle = lowerBody;
  ctx.beginPath();
  ctx.moveTo(-32.2, -17.0);
  ctx.lineTo(29.8, -17.0);
  ctx.lineTo(30.0, -6.2);
  ctx.lineTo(-32.0, -6.2);
  ctx.closePath();
  ctx.fill();

  // Top-left highlight strip along colored beltline & cool lower shadow
  ctx.fillStyle = lowerHi;
  ctx.fillRect(-31.8, -17.0, 61.0, 2.0);
  ctx.fillStyle = lowerSh;
  ctx.fillRect(-31.8, -9.0, 61.4, 2.8);

  // Thin crisp chrome trim divider between upper & lower two-tone paint
  ctx.fillStyle = '#d4d8df';
  ctx.fillRect(-32.0, -17.8, 61.8, 1.2);

  // Cab & side touring windows with diagonal sky reflection & cozy curtains
  const drawVanWindow = (wx: number, wy: number, ww: number, wh: number, hasCurtain: boolean) => {
    ctx.fillStyle = '#2c3d52';
    ctx.fillRect(wx, wy, ww, wh);
    // Top-left cool glass glare
    ctx.fillStyle = '#7395b2';
    ctx.fillRect(wx + 1.0, wy + 1.0, ww * 0.42, 2.2);
    ctx.fillRect(wx + 1.0, wy + 3.2, ww * 0.22, wh - 4.4);
    if (hasCurtain) {
      ctx.fillStyle = isOchrePopTop ? '#d9b57e' : '#c9625d';
      ctx.fillRect(wx + ww - 2.6, wy + 0.6, 2.2, wh - 1.2);
    }
    ctx.fillStyle = upperSh;
    ctx.fillRect(wx, wy + wh - 0.8, ww, 0.8);
  };

  // Front cab windshield/side glass (facing left)
  drawVanWindow(-29.2, -27.2, 10.6, 8.2, false);
  // Middle living window
  drawVanWindow(-14.8, -27.2, 15.8, 8.2, true);
  // Rear bunk window
  drawVanWindow(4.8, -27.2, 16.4, 8.2, true);

  // Subtle rolled striped sun-awning mounted above side windows
  const awningX = -15.5;
  const awningY = -29.8;
  const awningW = 37.5;
  for (let s = 0; s < 10; s++) {
    ctx.fillStyle = s % 2 === 0 ? '#bd4642' : '#ece9df';
    ctx.fillRect(awningX + s * (awningW / 10), awningY, awningW / 10 + 0.3, 2.3);
  }

  // Tiny iconic cycling fan polka-dot pennant bunting strung along awning
  const penY = awningY + 2.3;
  for (let p = 0; p < 6; p++) {
    const px = awningX + 3.2 + p * 6.0;
    ctx.fillStyle = p % 2 === 0 ? '#f1f3f6' : '#cc3a3e';
    ctx.beginPath();
    ctx.moveTo(px - 1.8, penY);
    ctx.lineTo(px + 1.8, penY);
    ctx.lineTo(px, penY + 2.5);
    ctx.closePath();
    ctx.fill();
  }

  // Front headlight, grille & chrome bumpers
  ctx.fillStyle = '#f2e6b1';
  ctx.fillRect(-32.6, -14.2, 2.2, 3.0);
  ctx.fillStyle = '#333b4a';
  ctx.fillRect(-32.2, -10.8, 3.6, 2.2);
  ctx.fillStyle = '#cbd2dc';
  ctx.fillRect(-33.4, -7.8, 5.2, 2.1);
  ctx.fillRect(27.2, -7.8, 4.4, 2.1);
  // Taillight
  ctx.fillStyle = '#b9383c';
  ctx.fillRect(28.6, -14.0, 1.8, 3.4);

  // Dark wheel arches & rubber tires planted cleanly at y = 0
  const wheelXs = [-20.0, 17.5];
  for (let w = 0; w < wheelXs.length; w++) {
    const wx = wheelXs[w];
    ctx.fillStyle = '#181c26';
    ctx.beginPath();
    ctx.arc(wx, -6.2, 6.8, Math.PI, Math.PI * 2);
    ctx.fill();
    // Tire
    ctx.fillStyle = '#1c202c';
    ctx.beginPath();
    ctx.arc(wx, -5.6, 5.6, 0, Math.PI * 2);
    ctx.fill();
    // Rim & hubcap
    ctx.fillStyle = '#aeb6c4';
    ctx.beginPath();
    ctx.arc(wx, -5.6, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e2e6ee';
    ctx.beginPath();
    ctx.arc(wx - 0.5, -6.0, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Bakes one DPR-sharp cached sprite canvas with ground contact shadow + soft 1px #1a1826 outline.
 */
function bakeOutlinedSprite(
  boxW: number,
  boxH: number,
  anchorX: number,
  anchorY: number,
  dpr: number,
  outlineAlpha: number,
  shadowRadiusX: number,
  shadowAlpha: number,
  paintFn: (ctx: CanvasRenderingContext2D) => void
): HTMLCanvasElement {
  const texW = Math.round(boxW * dpr);
  const texH = Math.round(boxH * dpr);
  const out = createOffscreenCanvas(texW, texH)!;
  const src = createOffscreenCanvas(texW, texH)!;
  const mask = createOffscreenCanvas(texW, texH)!;

  const outCtx = out.getContext('2d')!;
  const srcCtx = src.getContext('2d')!;
  const maskCtx = mask.getContext('2d')!;

  // 1. Paint crisp figure onto `src`
  srcCtx.save();
  srcCtx.scale(dpr, dpr);
  srcCtx.translate(anchorX, anchorY);
  paintFn(srcCtx);
  srcCtx.restore();

  // 2. Build solid dark charcoal-navy silhouette mask onto `mask`
  maskCtx.drawImage(src, 0, 0);
  maskCtx.globalCompositeOperation = 'source-in';
  maskCtx.fillStyle = OUTLINE_COLOR;
  maskCtx.fillRect(0, 0, texW, texH);
  maskCtx.globalCompositeOperation = 'source-over';

  // 3. Draw un-outlined ground contact shadow right under feet on `out`
  outCtx.save();
  outCtx.scale(dpr, dpr);
  outCtx.fillStyle = `rgba(15, 18, 28, ${shadowAlpha})`;
  outCtx.beginPath();
  outCtx.ellipse(anchorX, anchorY, shadowRadiusX, 2.0, 0, 0, Math.PI * 2);
  outCtx.fill();
  outCtx.restore();

  // 4. Stamp subtle 1 logical-pixel (#1a1826) outline at soft alpha (~0.40)
  const pxOff = dpr; // 1 logical pixel in device pixels
  outCtx.save();
  outCtx.globalAlpha = outlineAlpha;
  outCtx.drawImage(mask, -pxOff, 0);
  outCtx.drawImage(mask, pxOff, 0);
  outCtx.drawImage(mask, 0, -pxOff);
  outCtx.drawImage(mask, 0, pxOff);
  outCtx.restore();

  // 5. Blit crisp shaded figure on top
  outCtx.drawImage(src, 0, 0);
  return out;
}

/**
 * Draws a waving flag & slim pole anchored at hand grip `(0, 0)` onto a cached DPR canvas.
 * Uses slightly muted cycling-authentic colors matching the crowd art direction.
 */
function bakeFlagSprite(
  style: FlagStyleId,
  waveFrame: 0 | 1,
  dpr: number
): HTMLCanvasElement {
  const texW = Math.round(FLAG_BOX_W * dpr);
  const texH = Math.round(FLAG_BOX_H * dpr);
  const out = createOffscreenCanvas(texW, texH)!;
  const ctx = out.getContext('2d')!;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.translate(FLAG_ANCHOR_X, FLAG_ANCHOR_Y);

  // Slight pole angle swaying gently between frames
  const swayX = waveFrame === 0 ? -0.8 : 0.7;
  const topX = -1.6 + swayX;
  const topY = -26.5;

  // Slim metallic/wood flagpole with subtle dark outline
  ctx.strokeStyle = 'rgba(26, 24, 38, 0.45)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(topX, topY);
  ctx.stroke();

  ctx.strokeStyle = '#cbd2dc';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(topX, topY);
  ctx.stroke();

  // Fluttering flag cloth extending left from pole top (13 x 8.5 logical px)
  const fx = topX - 13.5;
  const fy = topY + 0.5;
  const fw = 13.5;
  const fh = 8.4;
  const r0 = waveFrame === 0 ? 0.6 : -0.5;
  const r1 = waveFrame === 0 ? -0.7 : 0.7;

  // Clip to gentle 2-segment fluttering cloth shape
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(topX, fy);
  ctx.lineTo(fx + fw * 0.5, fy + r0);
  ctx.lineTo(fx, fy + r1);
  ctx.lineTo(fx, fy + fh + r1);
  ctx.lineTo(fx + fw * 0.5, fy + fh + r0);
  ctx.lineTo(topX, fy + fh);
  ctx.closePath();
  ctx.clip();

  // Fill slightly muted flag pattern
  if (style === 'belgium') {
    ctx.fillStyle = '#232833';
    ctx.fillRect(fx, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#d9b438';
    ctx.fillRect(fx + fw / 3, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#bd3c3c';
    ctx.fillRect(fx + (2 * fw) / 3, fy - 2, fw / 3 + 1, fh + 4);
  } else if (style === 'flanders') {
    ctx.fillStyle = '#deb83a';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    // Stylized Flemish Lion silhouette
    ctx.fillStyle = '#1e222b';
    ctx.fillRect(fx + 4.4, fy + 1.8, 4.4, 4.8);
    ctx.fillRect(fx + 3.2, fy + 2.4, 1.8, 2.2);
    ctx.fillRect(fx + 8.4, fy + 1.4, 1.4, 1.8);
    ctx.fillStyle = '#bd3c3c';
    ctx.fillRect(fx + 3.6, fy + 1.8, 1.0, 1.0);
  } else if (style === 'france') {
    ctx.fillStyle = '#2d5091';
    ctx.fillRect(fx, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#e8ecf0';
    ctx.fillRect(fx + fw / 3, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#c24040';
    ctx.fillRect(fx + (2 * fw) / 3, fy - 2, fw / 3 + 1, fh + 4);
  } else if (style === 'italy') {
    ctx.fillStyle = '#337a4c';
    ctx.fillRect(fx, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#e8ecf0';
    ctx.fillRect(fx + fw / 3, fy - 2, fw / 3 + 0.5, fh + 4);
    ctx.fillStyle = '#c24040';
    ctx.fillRect(fx + (2 * fw) / 3, fy - 2, fw / 3 + 1, fh + 4);
  } else if (style === 'colombia') {
    ctx.fillStyle = '#deb435';
    ctx.fillRect(fx, fy - 2, fw + 1, fh * 0.5 + 2);
    ctx.fillStyle = '#2e5094';
    ctx.fillRect(fx, fy + fh * 0.5, fw + 1, fh * 0.26);
    ctx.fillStyle = '#bd3c3c';
    ctx.fillRect(fx, fy + fh * 0.74, fw + 1, fh * 0.3 + 2);
  } else if (style === 'kom-polka') {
    ctx.fillStyle = '#eaedf2';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#c43d42';
    const pts: Array<[number, number]> = [
      [2.5, 2.3],
      [6.8, 2.0],
      [10.8, 2.6],
      [4.5, 5.8],
      [8.8, 6.0],
    ];
    for (let i = 0; i < pts.length; i++) {
      ctx.beginPath();
      ctx.arc(fx + pts[i][0], fy + pts[i][1], 1.35, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (style === 'spain') {
    ctx.fillStyle = '#bd3b3b';
    ctx.fillRect(fx, fy - 2, fw + 1, fh * 0.27 + 2);
    ctx.fillStyle = '#deb83c';
    ctx.fillRect(fx, fy + fh * 0.25, fw + 1, fh * 0.5);
    ctx.fillStyle = '#bd3b3b';
    ctx.fillRect(fx, fy + fh * 0.73, fw + 1, fh * 0.3 + 2);
  } else if (style === 'switzerland') {
    ctx.fillStyle = '#bd3c3c';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#edf0f4';
    ctx.fillRect(fx + 5.6, fy + 1.6, 2.2, 5.2);
    ctx.fillRect(fx + 4.1, fy + 3.1, 5.2, 2.2);
  } else if (style === 'usa') {
    ctx.fillStyle = '#e8ecf0';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#b84040';
    ctx.fillRect(fx, fy, fw + 1, 1.5);
    ctx.fillRect(fx, fy + 3.0, fw + 1, 1.5);
    ctx.fillRect(fx, fy + 6.0, fw + 1, 1.6);
    ctx.fillStyle = '#2d4b82';
    ctx.fillRect(fx, fy - 1, 5.8, 4.8);
  } else if (style === 'australia') {
    ctx.fillStyle = '#28457a';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#c44545';
    ctx.fillRect(fx + 1.8, fy, 1.2, 4.0);
    ctx.fillRect(fx, fy + 1.4, 4.8, 1.2);
    ctx.fillStyle = '#e8ecf0';
    ctx.fillRect(fx + 8.6, fy + 2.0, 1.4, 1.4);
    ctx.fillRect(fx + 10.6, fy + 4.2, 1.2, 1.2);
    ctx.fillRect(fx + 7.4, fy + 5.4, 1.4, 1.4);
  } else if (style === 'japan') {
    ctx.fillStyle = '#edf0f4';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#be3a3e';
    ctx.beginPath();
    ctx.arc(fx + fw * 0.5, fy + fh * 0.5, 2.3, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'korea') {
    ctx.fillStyle = '#edf0f4';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#be3e42';
    ctx.fillRect(fx + 5.0, fy + 2.2, 3.6, 2.0);
    ctx.fillStyle = '#2e5294';
    ctx.fillRect(fx + 5.0, fy + 4.2, 3.6, 2.0);
  } else if (style === 'nordic') {
    ctx.fillStyle = '#2f5c96';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#deb93c';
    ctx.fillRect(fx + 4.2, fy - 2, 2.0, fh + 4);
    ctx.fillRect(fx, fy + 3.2, fw + 1, 2.0);
  } else if (style === 'uae') {
    ctx.fillStyle = '#337a4c';
    ctx.fillRect(fx, fy - 2, fw + 1, fh * 0.35 + 2);
    ctx.fillStyle = '#e8ecf0';
    ctx.fillRect(fx, fy + fh * 0.33, fw + 1, fh * 0.34);
    ctx.fillStyle = '#232833';
    ctx.fillRect(fx, fy + fh * 0.66, fw + 1, fh * 0.36 + 2);
    ctx.fillStyle = '#bd3c3c';
    ctx.fillRect(fx + fw - 3.4, fy - 2, 3.8, fh + 4);
  } else if (style === 'checkered') {
    const cell = 2.7;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 6; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#232834' : '#e6eaf0';
        ctx.fillRect(fx + c * cell, fy - 1 + r * cell, cell, cell);
      }
    }
  } else {
    // Classic cycling race-yellow banner flag
    ctx.fillStyle = '#dcb538';
    ctx.fillRect(fx, fy - 2, fw + 1, fh + 4);
    ctx.fillStyle = '#262b38';
    ctx.fillRect(fx, fy + 3.2, fw + 1, 1.8);
  }

  // Subtle fabric fold shading for 16-bit depth
  ctx.fillStyle = 'rgba(255, 250, 232, 0.14)';
  ctx.fillRect(fx, fy - 1, fw, 2.0);
  ctx.fillStyle = 'rgba(18, 22, 36, 0.18)';
  ctx.fillRect(fx + fw * 0.45, fy - 1, 2.6, fh + 2);
  ctx.restore();

  // Crisp soft dark outline around flag cloth
  ctx.strokeStyle = 'rgba(26, 24, 38, 0.42)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(topX, fy);
  ctx.lineTo(fx + fw * 0.5, fy + r0);
  ctx.lineTo(fx, fy + r1);
  ctx.lineTo(fx, fy + fh + r1);
  ctx.lineTo(fx + fw * 0.5, fy + fh + r0);
  ctx.lineTo(topX, fy + fh);
  ctx.closePath();
  ctx.stroke();

  ctx.restore();
  return out;
}

/**
 * Lazily builds & caches all DPR-sharp offscreen spectator, photographer, and flag sprites once.
 * Returns null in headless Node environments without DOM canvas.
 */
function ensureSpriteLibrary(): CrowdSpriteLibrary | null {
  if (typeof document === 'undefined') return null;
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  if (cachedSpriteLibrary && cachedSpriteLibrary.dpr === dpr) {
    return cachedSpriteLibrary;
  }

  const fans: CachedSpectatorEntry[] = FAN_ARCHETYPES.map((spec) => ({
    front: {
      idle: bakeOutlinedSprite(
        FAN_BOX_W,
        FAN_BOX_H,
        FAN_ANCHOR_X,
        FAN_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_FRONT,
        6.0,
        0.34,
        (c) => paintSpectatorFigure(c, spec, 'idle', 0)
      ),
      cheer: bakeOutlinedSprite(
        FAN_BOX_W,
        FAN_BOX_H,
        FAN_ANCHOR_X,
        FAN_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_FRONT,
        6.2,
        0.34,
        (c) => paintSpectatorFigure(c, spec, 'cheer', 0)
      ),
    },
    back: {
      idle: bakeOutlinedSprite(
        FAN_BOX_W,
        FAN_BOX_H,
        FAN_ANCHOR_X,
        FAN_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_BACK,
        5.4,
        0.24,
        (c) => paintSpectatorFigure(c, spec, 'idle', BACK_ROW_DARKEN_PERCENT)
      ),
      cheer: bakeOutlinedSprite(
        FAN_BOX_W,
        FAN_BOX_H,
        FAN_ANCHOR_X,
        FAN_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_BACK,
        5.6,
        0.24,
        (c) => paintSpectatorFigure(c, spec, 'cheer', BACK_ROW_DARKEN_PERCENT)
      ),
    },
  }));

  const photographers: CachedSpectatorEntry[] = PHOTOGRAPHER_ARCHETYPES.map((spec) => ({
    front: {
      idle: bakeOutlinedSprite(
        PHOTO_BOX_W,
        PHOTO_BOX_H,
        PHOTO_ANCHOR_X,
        PHOTO_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_FRONT,
        7.5,
        0.36,
        (c) => paintPhotographerFigure(c, spec, 'idle', 0)
      ),
      cheer: bakeOutlinedSprite(
        PHOTO_BOX_W,
        PHOTO_BOX_H,
        PHOTO_ANCHOR_X,
        PHOTO_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_FRONT,
        7.5,
        0.36,
        (c) => paintPhotographerFigure(c, spec, 'cheer', 0)
      ),
    },
    back: {
      idle: bakeOutlinedSprite(
        PHOTO_BOX_W,
        PHOTO_BOX_H,
        PHOTO_ANCHOR_X,
        PHOTO_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_BACK,
        6.8,
        0.26,
        (c) => paintPhotographerFigure(c, spec, 'idle', BACK_ROW_DARKEN_PERCENT)
      ),
      cheer: bakeOutlinedSprite(
        PHOTO_BOX_W,
        PHOTO_BOX_H,
        PHOTO_ANCHOR_X,
        PHOTO_ANCHOR_Y,
        dpr,
        CROWD_OUTLINE_ALPHA_BACK,
        6.8,
        0.26,
        (c) => paintPhotographerFigure(c, spec, 'cheer', BACK_ROW_DARKEN_PERCENT)
      ),
    },
  }));

  const superfans: CachedSpritePair[] = [0, 1].map((variantIdx) => ({
    idle: bakeOutlinedSprite(
      SUPERFAN_BOX_W,
      SUPERFAN_BOX_H,
      SUPERFAN_ANCHOR_X,
      SUPERFAN_ANCHOR_Y,
      dpr,
      CROWD_OUTLINE_ALPHA_FRONT,
      6.8,
      0.35,
      (c) => paintSuperfanFigure(c, variantIdx, 'idle')
    ),
    cheer: bakeOutlinedSprite(
      SUPERFAN_BOX_W,
      SUPERFAN_BOX_H,
      SUPERFAN_ANCHOR_X,
      SUPERFAN_ANCHOR_Y,
      dpr,
      CROWD_OUTLINE_ALPHA_FRONT,
      7.2,
      0.34,
      (c) => paintSuperfanFigure(c, variantIdx, 'cheer')
    ),
  }));

  const camperVans: HTMLCanvasElement[] = [0, 1].map((variantIdx) =>
    bakeOutlinedSprite(
      CAMPER_BOX_W,
      CAMPER_BOX_H,
      CAMPER_ANCHOR_X,
      CAMPER_ANCHOR_Y,
      dpr,
      CROWD_OUTLINE_ALPHA_BACK,
      34.0,
      0.3,
      (c) => paintCamperVan(c, variantIdx)
    )
  );

  const flags = {} as Record<FlagStyleId, CachedFlagEntry>;
  for (let i = 0; i < ALL_FLAG_STYLES.length; i++) {
    const style = ALL_FLAG_STYLES[i];
    flags[style] = {
      frameA: bakeFlagSprite(style, 0, dpr),
      frameB: bakeFlagSprite(style, 1, dpr),
    };
  }

  cachedSpriteLibrary = { dpr, fans, photographers, superfans, camperVans, flags };
  return cachedSpriteLibrary;
}

/**
 * Resolves a region-authentic mix of waving flags from the scenery biome + classic cycling flags.
 */
function resolveRegionalFlagPool(
  presetId: SceneryPresetId,
  zone: CrowdZoneKind
): readonly FlagStyleId[] {
  const classicPool: FlagStyleId[] =
    zone === 'climb'
      ? ['kom-polka', 'kom-polka', 'belgium', 'france', 'italy', 'colombia']
      : ['race-yellow', 'checkered', 'belgium', 'france', 'italy', 'colombia'];

  switch (presetId) {
    case 'northern-classics':
    case 'ardennes':
      return ['flanders', 'flanders', 'belgium', 'belgium', ...classicPool];
    case 'french-countryside':
    case 'alpine-foothills':
      return ['france', 'france', 'kom-polka', ...classicPool];
    case 'alpine':
      return ['france', 'switzerland', 'italy', 'colombia', 'kom-polka', ...classicPool];
    case 'tuscany':
      return ['italy', 'italy', 'italy', ...classicPool];
    case 'mediterranean':
      return ['italy', 'france', 'spain', ...classicPool];
    case 'arid':
    case 'front-range':
      return ['usa', 'australia', 'colombia', ...classicPool];
    case 'desert':
      return ['uae', 'usa', 'spain', ...classicPool];
    case 'east-asia':
      return ['japan', 'korea', ...classicPool];
    case 'nordic':
      return ['nordic', 'nordic', ...classicPool];
    case 'city':
    default:
      return ['race-yellow', 'france', 'belgium', 'italy', ...classicPool];
  }
}

function getKomCategoryConfig(category?: KomCategory): {
  leadInMeters: number;
  taperMeters: number;
  peakIntensity: number;
  allowTwoRows: boolean;
} {
  switch (category) {
    case 'hc':
      return { leadInMeters: 600, taperMeters: 110, peakIntensity: 1.0, allowTwoRows: true };
    case 'cat1':
      return { leadInMeters: 560, taperMeters: 105, peakIntensity: 0.92, allowTwoRows: true };
    case 'cat2':
      return { leadInMeters: 500, taperMeters: 100, peakIntensity: 0.78, allowTwoRows: true };
    case 'cat3':
      return { leadInMeters: 450, taperMeters: 95, peakIntensity: 0.62, allowTwoRows: true };
    case 'cat4':
    default:
      return { leadInMeters: 400, taperMeters: 85, peakIntensity: 0.44, allowTwoRows: false };
  }
}

function computeCourseCacheKey(
  course: CourseRoute | null | undefined,
  isGroupRide: boolean,
  neutralEndMeters: number,
  finishDistanceMeters: number,
  urbanZones?: readonly UrbanZone[]
): string {
  const id = course?.id || 'default-course';
  const len = Math.round(finishDistanceMeters);
  const bannerSig = (course?.banners || [])
    .map((b) => `${b.type}:${Math.round(b.distanceKm * 100)}:${b.category || ''}`)
    .join(',');
  const neutralKey = Math.round(neutralEndMeters);
  const resolvedZones =
    urbanZones && urbanZones.length > 0 ? urbanZones : course?.urbanZones || [];
  const urbanSig = resolvedZones
    .map((z) => `${Math.round(z.startM)}-${Math.round(z.endM)}:${z.density[0]}`)
    .join(',');
  return `${id}|${len}|${isGroupRide ? 'group' : 'race'}|n:${neutralKey}|b:${bannerSig}|u:${urbanSig}`;
}

function getUrbanZoneDensityAtMeters(
  distanceMeters: number,
  zones: readonly UrbanZone[]
): UrbanZoneDensity | null {
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (distanceMeters >= z.startM && distanceMeters <= z.endM) {
      return z.density;
    }
  }
  return null;
}

function normalizeBarrierSpans(raw: BarrierSpan[], totalMeters: number): BarrierSpan[] {
  const clamped = raw
    .map((b) => ({
      ...b,
      startMeters: Math.max(-20, b.startMeters),
      endMeters: Math.min(totalMeters + 90, b.endMeters),
    }))
    .filter((b) => b.endMeters - b.startMeters >= 8);

  clamped.sort((a, b) => a.startMeters - b.startMeters);
  const merged: BarrierSpan[] = [];
  for (let i = 0; i < clamped.length; i++) {
    const cur = clamped[i];
    const prev = merged[merged.length - 1];
    if (prev && cur.startMeters <= prev.endMeters + 4) {
      prev.endMeters = Math.max(prev.endMeters, cur.endMeters);
      if (cur.kind === 'finish') {
        prev.kind = 'finish';
      }
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function isDistanceBehindBarrier(distanceMeters: number, barriers: readonly BarrierSpan[]): boolean {
  for (let i = 0; i < barriers.length; i++) {
    const b = barriers[i];
    if (distanceMeters < b.startMeters) return false;
    if (distanceMeters <= b.endMeters) return true;
  }
  return false;
}

function pickFanArchetype(
  zone: CrowdZoneKind,
  rng: () => number,
  preferKid: boolean = false,
  adultsOnly: boolean = false
): number {
  if (preferKid && KID_FAN_INDICES.length > 0) {
    return KID_FAN_INDICES[Math.floor(rng() * KID_FAN_INDICES.length)];
  }
  if (zone === 'training') {
    return ADULT_TRAINING_INDICES[Math.floor(rng() * ADULT_TRAINING_INDICES.length)];
  }
  if (zone === 'climb' && rng() < 0.16 && KOM_FAN_INDICES.length > 0) {
    return KOM_FAN_INDICES[Math.floor(rng() * KOM_FAN_INDICES.length)];
  }
  if (zone === 'finish' && rng() < 0.05 && KOM_FAN_INDICES.length > 0) {
    return KOM_FAN_INDICES[Math.floor(rng() * KOM_FAN_INDICES.length)];
  }
  const pool = adultsOnly ? ADULT_GENERAL_INDICES : GENERAL_FAN_INDICES;
  return pool[Math.floor(rng() * pool.length)];
}

/**
 * Precomputes a sorted, deterministic array of roadside spectator slots and race barrier spans
 * for the given course and ride mode using an organic cluster-and-gap generator. Never allocates per frame.
 */
export function buildCourseCrowd(
  course: CourseRoute | null | undefined,
  isGroupRide: boolean,
  neutralEndMeters: number = 0,
  finishDistanceOverride?: number,
  urbanZonesOverride?: readonly UrbanZone[]
): CourseCrowdLayout {
  const totalMeters = Math.max(
    400,
    finishDistanceOverride ??
      (course?.totalDistanceKm ? course.totalDistanceKm * 1000 : TRACK_TOTAL_DISTANCE_METERS)
  );
  const safeNeutralEnd =
    !isGroupRide && neutralEndMeters > 100 && neutralEndMeters < totalMeters - 200
      ? neutralEndMeters
      : 0;
  const resolvedScenery = resolveCourseSceneryConfig(course);
  const effectiveUrbanZones: readonly UrbanZone[] =
    urbanZonesOverride && urbanZonesOverride.length > 0
      ? urbanZonesOverride
      : getEffectiveUrbanZones(course, resolvedScenery.presetId);
  const cacheKey = computeCourseCacheKey(
    course,
    isGroupRide,
    safeNeutralEnd,
    totalMeters,
    effectiveUrbanZones
  );
  const rng = createSeededRng(hashString(`crowd-v4|${cacheKey}`));

  const spectators: SpectatorSlot[] = [];
  const camperVans: CamperVanSlot[] = [];

  // 1. Training / Group Rides: ultra-sparse solo passersby or rare pairs only, NO barriers/vans/superfans
  if (isGroupRide) {
    let d = 110 + rng() * 210;
    let seedCounter = 1;
    while (d < totalMeters - 60) {
      const count = rng() < 0.74 ? 1 : 2;
      let cursor = d;
      for (let k = 0; k < count; k++) {
        if (k > 0) {
          cursor += 0.65 + rng() * 0.85;
        }
        if (cursor >= totalMeters - 30) break;
        spectators.push({
          distanceMeters: cursor,
          row: 0,
          depthOffsetPx: 0.6 + rng() * 2.2,
          heightScale: 0.94 + rng() * 0.12,
          role: 'fan',
          zone: 'training',
          seed: (seedCounter++ * 2654435761) >>> 0,
          behindBarrier: false,
          archetypeIdx: pickFanArchetype('training', rng),
          hasFlag: false,
          flagVariantIdx: 0,
        });
      }
      d = cursor + 340 + rng() * 340;
    }

    spectators.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return {
      cacheKey,
      totalDistanceMeters: totalMeters,
      isGroupRide: true,
      spectators,
      camperVans,
      barriers: [],
    };
  }

  // 2. Competitive Race Layout: derive feature zones from course banners, gradients, KM 0 & Finish
  const banners: CourseBanner[] = resolveRouteBanners(course);
  const komBanners = banners.filter((b) => b.type === 'kom');
  const sprintBanners = banners.filter((b) => b.type === 'sprint');

  const rawBarriers: BarrierSpan[] = [];

  // Start line barriers
  rawBarriers.push({
    startMeters: -12,
    endMeters: Math.min(75, totalMeters * 0.15),
    kind: 'start',
  });

  // KM 0 barriers right around flag drop
  if (safeNeutralEnd > 0) {
    rawBarriers.push({
      startMeters: safeNeutralEnd - 48,
      endMeters: safeNeutralEnd + 24,
      kind: 'km0',
    });
  }

  // Intermediate sprint barriers right near the banner line
  for (let i = 0; i < sprintBanners.length; i++) {
    const sm = sprintBanners[i].distanceKm * 1000;
    rawBarriers.push({
      startMeters: sm - 58,
      endMeters: sm + 24,
      kind: 'sprint',
    });
  }

  // Finish line chute barriers starting ~350m before the finish line
  if (totalMeters > 450) {
    rawBarriers.push({
      startMeters: Math.max(0, totalMeters - 350),
      endMeters: totalMeters + 72,
      kind: 'finish',
    });
  }

  const barriers = normalizeBarrierSpans(rawBarriers, totalMeters);

  // Build explicit KOM climb crowd zones (400–600m lead-in before summit, ~100m taper past)
  const climbZones: ClimbZone[] = [];
  for (let i = 0; i < komBanners.length; i++) {
    const b = komBanners[i];
    const peakM = b.distanceKm * 1000;
    const cfg = getKomCategoryConfig(b.category);
    climbZones.push({
      startMeters: Math.max(0, peakM - cfg.leadInMeters),
      peakMeters: peakM,
      endMeters: Math.min(totalMeters, peakM + cfg.taperMeters),
      peakIntensity: cfg.peakIntensity,
      allowTwoRows: cfg.allowTwoRows,
      isMajorKom: b.category === 'hc' || b.category === 'cat1',
    });
  }

  // Pre-sample course gradients every 50m to detect sustained climbs (4%+ grade & steeper 6–8%+ ramps)
  const gradStepM = 50;
  const gradSamplesCount = Math.ceil(totalMeters / gradStepM) + 1;
  const gradSamples = new Float32Array(gradSamplesCount);
  for (let i = 0; i < gradSamplesCount; i++) {
    const d = Math.min(totalMeters, i * gradStepM);
    gradSamples[i] = getGradientAtDistance(d, course || undefined);
  }

  const steepClimbDensity = new Float32Array(gradSamplesCount);
  const steepClimbTwoRow = new Uint8Array(gradSamplesCount);
  for (let i = 0; i < gradSamplesCount; i++) {
    const g = gradSamples[i];
    if (g >= 0.04) {
      const prevG = i > 0 ? gradSamples[i - 1] : g;
      const nextG = i + 1 < gradSamplesCount ? gradSamples[i + 1] : g;
      const localAvg = (prevG + g * 2 + nextG) * 0.25;
      const isSustainedClimb = localAvg >= 0.038 || g >= 0.055;
      if (!isSustainedClimb) continue;

      const isSustainedSteep = localAvg >= 0.072 || g >= 0.085;
      const t = clamp01((g - 0.04) / 0.055);
      const rawDensity = 0.22 + t * 0.72;
      steepClimbDensity[i] = Math.max(steepClimbDensity[i], rawDensity);
      if (isSustainedSteep) {
        steepClimbTwoRow[i] = 1;
      }

      if (i + 1 < gradSamplesCount) {
        steepClimbDensity[i + 1] = Math.max(steepClimbDensity[i + 1], rawDensity * 0.5);
      }
      if (i + 2 < gradSamplesCount) {
        steepClimbDensity[i + 2] = Math.max(steepClimbDensity[i + 2], rawDensity * 0.2);
      }
    }
  }

  const sampleSteepGradientCrowd = (d: number): { density: number; twoRow: boolean } => {
    if (d < 0 || d > totalMeters) return { density: 0, twoRow: false };
    const exact = d / gradStepM;
    const i0 = Math.min(gradSamplesCount - 1, Math.max(0, Math.floor(exact)));
    const i1 = Math.min(gradSamplesCount - 1, i0 + 1);
    const frac = exact - i0;
    const density = steepClimbDensity[i0] * (1 - frac) + steepClimbDensity[i1] * frac;
    const twoRow = steepClimbTwoRow[i0] === 1 || steepClimbTwoRow[i1] === 1;
    return { density, twoRow };
  };

  const sampleFeatureDensity = (d: number): FeatureDensitySample => {
    let bestDensity = 0;
    let maxRows: 1 | 2 | 3 = 1;
    let zone: CrowdZoneKind = 'open';
    let regime: CrowdPlacementRegime = 'open';
    let climbIntensity = 0;

    const applyCandidate = (
      candDensity: number,
      candRows: 1 | 2 | 3,
      candZone: CrowdZoneKind,
      candRegime: CrowdPlacementRegime,
      candClimbIntensity: number = 0
    ) => {
      if (candDensity > bestDensity) {
        bestDensity = candDensity;
        zone = candZone;
        regime = candRegime;
      }
      if (candRows > maxRows) {
        maxRows = candRows;
      }
      if (candClimbIntensity > climbIntensity) {
        climbIntensity = candClimbIntensity;
      }
    };

    // Start zone (-16m to +120m)
    if (d >= -16 && d <= 120) {
      const startFalloff = d <= 35 ? 1.0 : 1.0 - smoothstep01((d - 35) / 85);
      const startDens = 0.56 * startFalloff;
      if (startDens > 0.08) {
        applyCandidate(startDens, startDens > 0.38 ? 2 : 1, 'start', 'sprint-start');
      }
    }

    // KM 0 banner (~120m before to ~40m after)
    if (safeNeutralEnd > 0 && d >= safeNeutralEnd - 120 && d <= safeNeutralEnd + 40) {
      const env =
        d <= safeNeutralEnd
          ? smoothstep01((d - (safeNeutralEnd - 120)) / 120)
          : 1.0 - smoothstep01((d - safeNeutralEnd) / 40);
      const km0Dens = 0.52 * env;
      if (km0Dens > 0.08) {
        applyCandidate(km0Dens, km0Dens > 0.36 ? 2 : 1, 'km0', 'sprint-start');
      }
    }

    // Intermediate Sprints (~120m before to ~40m after)
    for (let i = 0; i < sprintBanners.length; i++) {
      const sm = sprintBanners[i].distanceKm * 1000;
      if (d >= sm - 120 && d <= sm + 40) {
        const env =
          d <= sm
            ? 0.22 + 0.78 * smoothstep01((d - (sm - 120)) / 120)
            : 1.0 - smoothstep01((d - sm) / 40);
        const sprintDens = 0.6 * env;
        if (sprintDens > 0.08) {
          applyCandidate(sprintDens, sprintDens > 0.4 ? 2 : 1, 'sprint', 'sprint-start');
        }
      }
    }

    // KOM summit climb zones (600–120m approach pockets -> final ~115m KOM crest wall)
    for (let i = 0; i < climbZones.length; i++) {
      const cz = climbZones[i];
      if (d >= cz.startMeters && d <= cz.endMeters) {
        let env: number;
        if (d <= cz.peakMeters) {
          const span = Math.max(1, cz.peakMeters - cz.startMeters);
          const progress = (d - cz.startMeters) / span;
          env = 0.2 + 0.8 * Math.pow(smoothstep01(progress), 1.1);
        } else {
          const span = Math.max(1, cz.endMeters - cz.peakMeters);
          env = 1.0 - smoothstep01((d - cz.peakMeters) / span);
        }
        const komDens = cz.peakIntensity * env;
        if (komDens > 0.08) {
          const inKomCrest = d >= cz.peakMeters - 115 && d <= cz.peakMeters + 24;
          const candRegime: CrowdPlacementRegime = inKomCrest ? 'kom-crest' : 'climb-approach';
          const rows: 1 | 2 | 3 =
            inKomCrest && cz.isMajorKom && komDens >= 0.78
              ? 3
              : cz.allowTwoRows && komDens >= 0.42
              ? 2
              : 1;
          const intensity = clamp01(cz.peakIntensity * 0.55 + env * 0.45);
          applyCandidate(komDens, rows, 'climb', candRegime, intensity);
        }
      }
    }

    // Sustained climb pitches (4%+ grade approaches & steeper >6.5%–8% ramps)
    const steep = sampleSteepGradientCrowd(d);
    if (steep.density > 0.08) {
      const rows: 1 | 2 = steep.twoRow && steep.density >= 0.55 ? 2 : 1;
      applyCandidate(steep.density, rows, 'climb', 'climb-approach', steep.density);
    }

    // Finish line chute (barriers from -350m, merging into dense 2–3 row walls in final 200m)
    const distToFinish = totalMeters - d;
    if (distToFinish <= 380 && distToFinish >= -62) {
      let finishDens = 0;
      let finishRows: 1 | 2 | 3 = 1;
      if (distToFinish >= 0) {
        if (distToFinish > 200) {
          const t = smoothstep01((380 - distToFinish) / 180);
          finishDens = 0.26 + t * 0.46;
          finishRows = distToFinish < 270 ? 2 : 1;
        } else {
          const t = smoothstep01((200 - distToFinish) / 200);
          finishDens = 0.72 + t * 0.28;
          finishRows = distToFinish <= 145 ? 3 : 2;
        }
      } else {
        const past = -distToFinish;
        finishDens = 0.72 * (1.0 - smoothstep01(past / 62));
        finishRows = past <= 18 ? 2 : 1;
      }
      if (finishDens > 0.08) {
        applyCandidate(finishDens, finishRows, 'finish', 'finish-chute');
      }
    }

    return {
      density: clamp01(bestDensity),
      maxRows,
      zone,
      regime,
      climbIntensity: clamp01(climbIntensity),
    };
  };

  let seedCounter = 1;
  const nextSeed = () => ((seedCounter++ * 2654435761) ^ 0x9e3779b9) >>> 0;

  /**
   * Places an organic, tightly-huddled cluster of spectators starting near `startMeters` with
   * irregular intra-cluster spacing (0.6–1.8m), continuous verge depth jitter (0–2.5px front edge,
   * 3–8px deeper pocket members), optional kid sprites at the front edge, and clustered flags.
   * Returns the rightmost course distance of the cluster's front edge.
   */
  const spawnCluster = (opts: {
    startMeters: number;
    size: number;
    zone: CrowdZoneKind;
    allowTwoDeep: boolean;
    allowThreeDeep?: boolean;
    flagTargetCount: number;
    includeKidsChance: number;
    minSpacing?: number;
    maxSpacing?: number;
    maxDistance?: number;
  }): number => {
    const {
      startMeters,
      size,
      zone,
      allowTwoDeep,
      allowThreeDeep = false,
      flagTargetCount,
      includeKidsChance,
      minSpacing = 0.6,
      maxSpacing = 1.8,
      maxDistance = totalMeters + 68,
    } = opts;

    const clampedSize = Math.max(1, Math.round(size));
    let frontCount = clampedSize;
    let midCount = 0;
    let backCount = 0;

    if (allowThreeDeep && clampedSize >= 7) {
      frontCount = Math.max(3, Math.round(clampedSize * (0.42 + rng() * 0.08)));
      midCount = Math.max(2, Math.round((clampedSize - frontCount) * (0.56 + rng() * 0.12)));
      backCount = Math.max(0, clampedSize - frontCount - midCount);
    } else if (allowTwoDeep && clampedSize >= 4) {
      frontCount = Math.max(2, Math.round(clampedSize * (0.56 + rng() * 0.12)));
      midCount = Math.max(0, clampedSize - frontCount);
    }

    // Decide how many kids appear in this group (placed along the front edge so they stay visible)
    let kidsRemaining = 0;
    if (
      clampedSize >= 3 &&
      KID_FAN_INDICES.length > 0 &&
      rng() < includeKidsChance
    ) {
      kidsRemaining = clampedSize >= 5 && rng() < 0.35 ? 2 : 1;
    }

    const clusterSlots: SpectatorSlot[] = [];
    const adultSlotIndices: number[] = [];

    // Tier 0: Front-edge fans walking forward with irregular tight spacing (0.6–1.8m)
    let cursor = startMeters;
    const frontStart = cursor;
    for (let k = 0; k < frontCount; k++) {
      if (k > 0) {
        cursor += minSpacing + rng() * (maxSpacing - minSpacing);
      }
      if (cursor > maxDistance) break;

      const behindBarrier = isDistanceBehindBarrier(cursor, barriers);
      const spawnKidHere =
        kidsRemaining > 0 &&
        (k === frontCount - 1 || rng() < kidsRemaining / Math.max(1, frontCount - k));
      if (spawnKidHere) {
        kidsRemaining--;
      }

      const arch = pickFanArchetype(zone, rng, spawnKidHere, !spawnKidHere);
      // Continuous organic depth jitter: 0–2.5px from road lip (or tucked right behind barrier rail)
      const depthOffsetPx = behindBarrier
        ? (spawnKidHere ? 3.7 + rng() * 1.0 : 3.8 + rng() * 1.7)
        : (spawnKidHere ? 0.15 + rng() * 1.5 : rng() * 2.5);

      const slot: SpectatorSlot = {
        distanceMeters: cursor,
        row: 0,
        depthOffsetPx,
        heightScale: 0.94 + rng() * 0.12,
        role: 'fan',
        zone,
        seed: nextSeed(),
        behindBarrier,
        archetypeIdx: arch,
        hasFlag: false,
        flagVariantIdx: Math.floor(rng() * 1000),
      };
      if (!FAN_ARCHETYPES[arch]?.isKid) {
        adultSlotIndices.push(clusterSlots.length);
      }
      clusterSlots.push(slot);
    }

    const frontEnd = cursor;
    const span = Math.max(1.1, frontEnd - frontStart);

    // Tier 1: Mid-depth pocket members staggered irregularly 3–8px up the verge (~9% darker sprite)
    if (midCount > 0) {
      const step = span / Math.max(1, midCount);
      for (let m = 0; m < midCount; m++) {
        const basePos = frontStart + (m + 0.15 + rng() * 0.7) * step;
        const pos = Math.min(maxDistance, basePos + (rng() - 0.5) * 0.55);
        const behindBarrier = isDistanceBehindBarrier(pos, barriers);
        const arch = pickFanArchetype(zone, rng, false, true);
        const depthOffsetPx = behindBarrier
          ? 5.8 + rng() * 3.4
          : 3.0 + rng() * 5.0; // Continuous 3–8px up the grass verge

        const slot: SpectatorSlot = {
          distanceMeters: pos,
          row: 1,
          depthOffsetPx,
          heightScale: 0.92 + rng() * 0.12,
          role: 'fan',
          zone,
          seed: nextSeed(),
          behindBarrier,
          archetypeIdx: arch,
          hasFlag: false,
          flagVariantIdx: Math.floor(rng() * 1000),
        };
        adultSlotIndices.push(clusterSlots.length);
        clusterSlots.push(slot);
      }
    }

    // Tier 2: Deepest wall members in dense KOM crests / finish chutes (~9% darker sprite)
    if (backCount > 0) {
      const step = span / Math.max(1, backCount);
      for (let b = 0; b < backCount; b++) {
        const basePos = frontStart + (b + 0.15 + rng() * 0.7) * step;
        const pos = Math.min(maxDistance, basePos + (rng() - 0.5) * 0.65);
        const behindBarrier = isDistanceBehindBarrier(pos, barriers);
        const arch = pickFanArchetype(zone, rng, false, true);
        const depthOffsetPx = behindBarrier
          ? 9.2 + rng() * 3.3
          : 7.0 + rng() * 3.2;

        const slot: SpectatorSlot = {
          distanceMeters: pos,
          row: 2,
          depthOffsetPx,
          heightScale: 0.9 + rng() * 0.11,
          role: 'fan',
          zone,
          seed: nextSeed(),
          behindBarrier,
          archetypeIdx: arch,
          hasFlag: false,
          flagVariantIdx: Math.floor(rng() * 1000),
        };
        adultSlotIndices.push(clusterSlots.length);
        clusterSlots.push(slot);
      }
    }

    // Assign clustered waving flags to distinct adult members inside the pocket
    if (flagTargetCount > 0 && adultSlotIndices.length > 0 && (zone === 'climb' || zone === 'finish')) {
      const flagsToPlace = Math.min(flagTargetCount, adultSlotIndices.length);
      // Partial deterministic Fisher-Yates pick so flags land naturally across the pocket
      for (let f = 0; f < flagsToPlace; f++) {
        const pickIdx = f + Math.floor(rng() * (adultSlotIndices.length - f));
        const chosenSlotIdx = adultSlotIndices[pickIdx];
        adultSlotIndices[pickIdx] = adultSlotIndices[f];
        clusterSlots[chosenSlotIdx].hasFlag = true;
      }
    }

    for (let i = 0; i < clusterSlots.length; i++) {
      spectators.push(clusterSlots[i]);
    }
    return frontEnd;
  };

  // 3. Detect Feature-Zone Intervals (Start, KM 0, Sprints, 4%+ Climbs, KOMs, Finish Chute)
  const activeIntervals: Array<{ start: number; end: number }> = [];
  let inInterval = false;
  let intervalStart = 0;
  for (let probe = -20; probe <= totalMeters + 65; probe += 15) {
    const s = sampleFeatureDensity(probe);
    if (s.regime !== 'open') {
      if (!inInterval) {
        inInterval = true;
        intervalStart = Math.max(-16, probe - 12);
      }
    } else if (inInterval) {
      inInterval = false;
      activeIntervals.push({ start: intervalStart, end: Math.min(totalMeters + 65, probe + 12) });
    }
  }
  if (inInterval) {
    activeIntervals.push({ start: intervalStart, end: totalMeters + 65 });
  }

  // 3a. Walk each feature interval using the organic cluster-and-gap generator
  for (let idx = 0; idx < activeIntervals.length; idx++) {
    const interval = activeIntervals[idx];
    let d = interval.start + rng() * 3.5;

    while (d <= interval.end) {
      const sample = sampleFeatureDensity(d);
      if (sample.regime === 'open') {
        d += 8.0;
        continue;
      }

      if (sample.regime === 'finish-chute') {
        const distToFinish = totalMeters - d;
        const isDenseWall = distToFinish <= 215 && distToFinish >= -12;
        const clusterSize = isDenseWall
          ? 8 + Math.floor(rng() * 7) // 8–14 fans merging into a dense finish wall
          : 5 + Math.floor(rng() * 6); // 5–10 fans along chute lead-in & post-finish taper
        const flags = rng() < 0.78 ? (rng() < 0.48 ? 2 : 1) : 0;
        const clusterEnd = spawnCluster({
          startMeters: d,
          size: clusterSize,
          zone: 'finish',
          allowTwoDeep: sample.maxRows >= 2,
          allowThreeDeep: sample.maxRows >= 3,
          flagTargetCount: flags,
          includeKidsChance: 0.24,
          minSpacing: 0.6,
          maxSpacing: isDenseWall ? 1.35 : 1.6,
          maxDistance: interval.end,
        });
        // Smooth overlapping/tight 0–5m gaps so finish chute forms an organic continuous wall
        const gap = isDenseWall ? -0.5 + rng() * 2.6 : 1.0 + rng() * 4.0;
        d = Math.max(d + 1.2, clusterEnd + gap);
      } else if (sample.regime === 'kom-crest') {
        // Final ~100–120m before KOM banner: dense 2–3 row overlapping pockets (0–5m gaps)
        const clusterSize = 7 + Math.floor(rng() * 7); // 7–13 fans
        const flags = rng() < 0.85 ? (rng() < 0.55 ? 2 : 1) : 0;
        const clusterEnd = spawnCluster({
          startMeters: d,
          size: clusterSize,
          zone: 'climb',
          allowTwoDeep: true,
          allowThreeDeep: sample.maxRows >= 3,
          flagTargetCount: flags,
          includeKidsChance: 0.26,
          minSpacing: 0.6,
          maxSpacing: 1.4,
          maxDistance: interval.end,
        });
        const maxCrestGap = 5.0 - sample.density * 3.4; // 0–1.6m on HC/Cat 1 crests, up to 5m on Cat 4
        const gap = (sample.density > 0.75 ? -0.5 : 0.2) + rng() * Math.max(1.2, maxCrestGap);
        d = Math.max(d + 1.2, clusterEnd + gap);
      } else if (sample.regime === 'climb-approach') {
        // Climb approaches & sustained 4%+ climbs:
        // ~20% pairs (2), ~45% small groups (3–6 w/ occasional kids), ~35% lively pockets (7–12, 2-deep, 1–2 flags)
        const roll = rng();
        let clusterSize: number;
        let allowTwoDeep = false;
        let flags = 0;
        let kidsChance = 0;
        let maxSp = 1.75;

        if (roll < 0.2) {
          clusterSize = 2;
          maxSp = 1.35;
        } else if (roll < 0.65) {
          clusterSize = 3 + Math.floor(rng() * 4); // 3–6 fans huddled tightly
          allowTwoDeep = clusterSize >= 5 && rng() < 0.55;
          kidsChance = 0.4;
          flags = rng() < 0.24 ? 1 : 0;
          maxSp = 1.65;
        } else {
          clusterSize = 7 + Math.floor(rng() * 6); // 7–12 lively pocket
          allowTwoDeep = true;
          kidsChance = 0.34;
          flags = rng() < 0.55 ? 2 : 1; // 1–2 flags clustered inside pocket
          maxSp = 1.45;
        }

        const clusterEnd = spawnCluster({
          startMeters: d,
          size: clusterSize,
          zone: 'climb',
          allowTwoDeep,
          flagTargetCount: flags,
          includeKidsChance: kidsChance,
          minSpacing: 0.6,
          maxSpacing: maxSp,
          maxDistance: interval.end,
        });

        // Uneven organic gaps: 10–32m on lower/mid climbs, tightening to 5–16m on steeper/Cat 1-HC climbs
        const intensity = sample.climbIntensity;
        const minGap = 10 - intensity * 5; // 10m -> 5m
        const maxGap = 32 - intensity * 16; // 32m -> 16m
        const gap = minGap + rng() * (maxGap - minGap);
        d = clusterEnd + gap;
      } else {
        // Start / KM 0 / Intermediate Sprints
        const behindBarrier = isDistanceBehindBarrier(d, barriers);
        const clusterSize = behindBarrier
          ? 5 + Math.floor(rng() * 5) // 5–9 fans behind sprint/start barriers
          : 2 + Math.floor(rng() * 5); // 2–6 fans on outer approach/taper
        const clusterEnd = spawnCluster({
          startMeters: d,
          size: clusterSize,
          zone: sample.zone,
          allowTwoDeep: behindBarrier && sample.maxRows >= 2,
          flagTargetCount: 0,
          includeKidsChance: 0.3,
          minSpacing: 0.6,
          maxSpacing: behindBarrier ? 1.45 : 1.75,
          maxDistance: interval.end,
        });
        const gap = behindBarrier ? 0.5 + rng() * 4.5 : 6.0 + rng() * 14.0;
        d = Math.max(d + 1.0, clusterEnd + gap);
      }
    }
  }

  // 4. Populate Open-Road Organic Clusters between feature intervals:
  // 25% solo fan, 45% pair, 30% tight 3–4 person pocket, separated by wide irregular gaps (80–280m)
  const openSpans: Array<{ start: number; end: number }> = [];
  let prevEnd = 125;
  for (let i = 0; i < activeIntervals.length; i++) {
    const iv = activeIntervals[i];
    if (iv.start - 25 > prevEnd) {
      openSpans.push({ start: prevEnd, end: iv.start - 25 });
    }
    prevEnd = Math.max(prevEnd, iv.end + 25);
  }
  if (totalMeters - 390 > prevEnd) {
    openSpans.push({ start: prevEnd, end: totalMeters - 390 });
  }

  for (let s = 0; s < openSpans.length; s++) {
    const span = openSpans[s];
    const startDensity = getUrbanZoneDensityAtMeters(span.start, effectiveUrbanZones);
    const initialJitter =
      startDensity === 'city'
        ? 10 + rng() * 24
        : startDensity === 'town'
        ? 14 + rng() * 36
        : startDensity === 'village'
        ? 20 + rng() * 55
        : rng() * Math.min(130, Math.max(20, (span.end - span.start) * 0.5));
    let openDist = span.start + initialJitter;
    while (openDist < span.end) {
      const urbanDensity = getUrbanZoneDensityAtMeters(openDist, effectiveUrbanZones);
      const roll = rng();

      let clusterSize: number;
      let allowTwoDeep = false;
      let flags = 0;
      let kidsChance = 0;
      let maxSp = 1.7;

      if (urbanDensity === 'city') {
        // Livelier urban sidewalk clusters (2–6 fans watching from sidewalks/storefronts), still clearly below KOM/finish peaks
        clusterSize =
          roll < 0.25 ? 2 : roll < 0.7 ? 3 + Math.floor(rng() * 2) : 5 + Math.floor(rng() * 2);
        allowTwoDeep = clusterSize >= 4 && rng() < 0.5;
        flags = clusterSize >= 4 && rng() < 0.22 ? 1 : 0;
        kidsChance = 0.28;
        maxSp = 1.55;
      } else if (urbanDensity === 'town') {
        // Town locals outside cafés & doorways (1–5 fans)
        clusterSize = roll < 0.18 ? 1 : roll < 0.58 ? 2 : 3 + Math.floor(rng() * 3);
        allowTwoDeep = clusterSize >= 4 && rng() < 0.4;
        flags = clusterSize >= 4 && rng() < 0.14 ? 1 : 0;
        kidsChance = clusterSize >= 3 ? 0.28 : 0;
        maxSp = 1.65;
      } else if (urbanDensity === 'village') {
        // Village locals watching by doorways/garden walls (1–4 fans)
        clusterSize = roll < 0.24 ? 1 : roll < 0.68 ? 2 : 3 + Math.floor(rng() * 2);
        allowTwoDeep = clusterSize >= 4 && rng() < 0.3;
        kidsChance = clusterSize >= 3 ? 0.26 : 0;
      } else {
        // Rural open road: 25% solo, 45% pair, 30% tight 3–4 person pocket
        clusterSize = roll < 0.25 ? 1 : roll < 0.7 ? 2 : rng() < 0.6 ? 3 : 4;
        allowTwoDeep = clusterSize >= 4 && rng() < 0.45;
        kidsChance = clusterSize >= 3 ? 0.32 : 0;
      }

      const clusterEnd = spawnCluster({
        startMeters: openDist,
        size: clusterSize,
        zone: 'open',
        allowTwoDeep,
        flagTargetCount: flags,
        includeKidsChance: kidsChance,
        minSpacing: 0.6,
        maxSpacing: maxSp,
        maxDistance: span.end,
      });

      // Gap scaled by urban density (keeps peak walls strictly reserved for KOMs, sprints, and finish chute)
      if (urbanDensity === 'city') {
        openDist = clusterEnd + 16 + rng() * 30; // 16–46m sidewalk gaps
      } else if (urbanDensity === 'town') {
        openDist = clusterEnd + 26 + rng() * 48; // 26–74m town street gaps
      } else if (urbanDensity === 'village') {
        openDist = clusterEnd + 42 + rng() * 78; // 42–120m village gaps
      } else {
        // Wide, irregular open-road breathing room (80–280m)
        openDist = clusterEnd + 80 + rng() * 200;
      }
    }
  }

  // 5. Post-Finish Press Photographers (3–5 crouching photographers in hi-vis vests aimed back at riders)
  const photoCount = 3 + Math.floor(rng() * 3); // 3, 4, or 5 photographers
  const photoStart = totalMeters + 10;
  const photoSpan = 22;
  for (let p = 0; p < photoCount; p++) {
    const t = photoCount > 1 ? p / (photoCount - 1) : 0.5;
    const pos = photoStart + t * photoSpan + (rng() - 0.5) * 1.2;
    spectators.push({
      distanceMeters: pos,
      row: 0,
      depthOffsetPx: 2.2 + (p % 2) * 1.6,
      heightScale: 0.96 + rng() * 0.08,
      role: 'photographer',
      zone: 'finish',
      seed: nextSeed(),
      behindBarrier: false,
      archetypeIdx: p % PHOTOGRAPHER_ARCHETYPES.length,
      hasFlag: false,
      flagVariantIdx: 0,
    });
  }

  // 6. Rare Mountain Superfans & Retro Camper Vans (Cat 1 / HC KOMs or sustained >7% climbs only)
  // Kept deliberately sparse & far apart so they feel like memorable cycling discoveries, never clutter.
  const placedSpecialDists: number[] = [];
  const MAX_COURSE_SPECIALS = 6;
  const isSpecialFarEnough = (dist: number, minGap: number): boolean => {
    for (let k = 0; k < placedSpecialDists.length; k++) {
      if (Math.abs(placedSpecialDists[k] - dist) < minGap) return false;
    }
    return true;
  };

  const spawnCamperVanWithTailgate = (vanDist: number) => {
    camperVans.push({
      distanceMeters: vanDist,
      depthOffsetPx: 14.5 + rng() * 3.0,
      scale: 0.94 + rng() * 0.1,
      variantIdx: Math.floor(rng() * 2),
      seed: nextSeed(),
    });
    // Anchor a lively 4–8 person tailgate spectator cluster right beside/in front of the parked camper van
    const tailgateSize = 4 + Math.floor(rng() * 5); // 4–8 fans
    spawnCluster({
      startMeters: vanDist - (2.2 + rng() * 1.1),
      size: tailgateSize,
      zone: 'climb',
      allowTwoDeep: true,
      flagTargetCount: rng() < 0.48 ? 2 : 1,
      includeKidsChance: 0.4,
      minSpacing: 0.6,
      maxSpacing: 1.45,
    });
  };

  // 6a. Major Cat 1 / HC KOM climbs: up to 1 parked retro camper van (+ tailgate camp) + 1 polka-dot cape superfan near crest
  for (let i = 0; i < climbZones.length && placedSpecialDists.length < MAX_COURSE_SPECIALS; i++) {
    const cz = climbZones[i];
    if (!cz.isMajorKom) continue;

    // Retro camper van tucked behind spectators on mid-upper climb (~150–310m before KOM crest)
    const vanDist = cz.peakMeters - (155 + rng() * 145);
    if (
      vanDist > 120 &&
      vanDist < totalMeters - 420 &&
      !isDistanceBehindBarrier(vanDist, barriers) &&
      isSpecialFarEnough(vanDist, 260)
    ) {
      spawnCamperVanWithTailgate(vanDist);
      placedSpecialDists.push(vanDist);
    }

    // Lively polka-dot cape / devil superfan near KOM crest (~18–62m before summit)
    if (placedSpecialDists.length < MAX_COURSE_SPECIALS) {
      const fanDist = cz.peakMeters - (18 + rng() * 44);
      if (
        fanDist > 120 &&
        fanDist < totalMeters - 260 &&
        isSpecialFarEnough(fanDist, 130)
      ) {
        spectators.push({
          distanceMeters: fanDist,
          row: 0,
          depthOffsetPx: 0.8 + rng() * 1.4,
          heightScale: 1.02 + rng() * 0.06,
          role: 'superfan',
          zone: 'climb',
          seed: nextSeed(),
          behindBarrier: isDistanceBehindBarrier(fanDist, barriers),
          archetypeIdx: Math.floor(rng() * 2),
          hasFlag: false,
          flagVariantIdx: 0,
        });
        placedSpecialDists.push(fanDist);
      }
    }
  }

  // 6b. Steep uncategorized / Cat 2-3 ramps (>7% grade) far from existing specials: max 1 rare detail per ramp
  let steepSegStart = -1;
  let steepSegPeakDist = 0;
  let steepSegPeakGrad = 0;
  for (let i = 0; i <= gradSamplesCount && placedSpecialDists.length < MAX_COURSE_SPECIALS; i++) {
    const g = i < gradSamplesCount ? gradSamples[i] : 0;
    const d = i * gradStepM;
    if (g > 0.07 && d > 160 && d < totalMeters - 430) {
      if (steepSegStart < 0) {
        steepSegStart = d;
        steepSegPeakDist = d;
        steepSegPeakGrad = g;
      } else if (g >= steepSegPeakGrad) {
        steepSegPeakGrad = g;
        steepSegPeakDist = d;
      }
    } else if (steepSegStart >= 0) {
      const segLen = d - steepSegStart;
      // Only spawn on genuine steep pitches (>= 100m long or >= 8.5% kick) well spaced from other specials
      if ((segLen >= 100 || steepSegPeakGrad >= 0.085) && isSpecialFarEnough(steepSegPeakDist, 480)) {
        const placeVan = rng() < 0.48 && !isDistanceBehindBarrier(steepSegPeakDist, barriers);
        if (placeVan) {
          spawnCamperVanWithTailgate(steepSegPeakDist);
        } else {
          spectators.push({
            distanceMeters: steepSegPeakDist + (rng() - 0.5) * 18,
            row: 0,
            depthOffsetPx: 0.8 + rng() * 1.4,
            heightScale: 1.02 + rng() * 0.06,
            role: 'superfan',
            zone: 'climb',
            seed: nextSeed(),
            behindBarrier: isDistanceBehindBarrier(steepSegPeakDist, barriers),
            archetypeIdx: Math.floor(rng() * 2),
            hasFlag: false,
            flagVariantIdx: 0,
          });
        }
        placedSpecialDists.push(steepSegPeakDist);
      }
      steepSegStart = -1;
      steepSegPeakGrad = 0;
    }
  }

  // Strictly sort ascending by distanceMeters for O(log N) viewport binary search
  spectators.sort((a, b) => a.distanceMeters - b.distanceMeters);
  camperVans.sort((a, b) => a.distanceMeters - b.distanceMeters);

  return {
    cacheKey,
    totalDistanceMeters: totalMeters,
    isGroupRide: false,
    spectators,
    camperVans,
    barriers,
  };
}

/**
 * Returns the cached course crowd layout, rebuilding only when the course, finish distance,
 * KM 0 distance, or ride mode changes.
 */
export function getOrBuildCourseCrowd(
  course: CourseRoute | null | undefined,
  isGroupRide: boolean,
  neutralEndMeters: number = 0,
  finishDistanceOverride?: number,
  urbanZonesOverride?: readonly UrbanZone[]
): CourseCrowdLayout {
  const totalMeters = Math.max(
    400,
    finishDistanceOverride ??
      (course?.totalDistanceKm ? course.totalDistanceKm * 1000 : TRACK_TOTAL_DISTANCE_METERS)
  );
  const safeNeutralEnd =
    !isGroupRide && neutralEndMeters > 100 && neutralEndMeters < totalMeters - 200
      ? neutralEndMeters
      : 0;
  const resolvedScenery = resolveCourseSceneryConfig(course);
  const effectiveUrbanZones: readonly UrbanZone[] =
    urbanZonesOverride && urbanZonesOverride.length > 0
      ? urbanZonesOverride
      : getEffectiveUrbanZones(course, resolvedScenery.presetId);
  const key = computeCourseCacheKey(
    course,
    isGroupRide,
    safeNeutralEnd,
    totalMeters,
    effectiveUrbanZones
  );
  if (cachedLayout && cachedLayout.cacheKey === key) {
    return cachedLayout;
  }
  cachedLayout = buildCourseCrowd(
    course,
    isGroupRide,
    safeNeutralEnd,
    totalMeters,
    effectiveUrbanZones
  );
  return cachedLayout;
}

function lowerBoundByDist<T extends { distanceMeters: number }>(
  arr: readonly T[],
  target: number
): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].distanceMeters < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function upperBoundByDist<T extends { distanceMeters: number }>(
  arr: readonly T[],
  target: number
): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].distanceMeters <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function lowerBoundNumber(arr: readonly number[], len: number, target: number): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Computes traveling cheering-wave intensity in [0, 1] for a spectator using O(log R) nearest-rider
 * lookup against the sorted active rider distances buffer.
 * - Far riders (>90m away): returns 0 (spectators stay calm/idle).
 * - Approaching within ~60m ahead down to ~25m behind (with small deterministic phase/distance jitter):
 *   ramps smoothly to 1.0 as riders surge past.
 */
function computeCheeringWaveIntensity(
  specVisualDist: number,
  slotSeed: number,
  riderDists: readonly number[],
  riderCount: number
): number {
  if (riderCount <= 0) return 0;

  const idx = lowerBoundNumber(riderDists, riderCount, specVisualDist);
  // Nearest rider approaching from behind (riderDist < specVisualDist -> spectator is ahead)
  const aheadDist = idx > 0 ? specVisualDist - riderDists[idx - 1] : Infinity;
  // Nearest rider already past (riderDist >= specVisualDist -> spectator is behind)
  const behindDist = idx < riderCount ? riderDists[idx] - specVisualDist : Infinity;

  const nearestAbs = aheadDist < behindDist ? aheadDist : behindDist;
  if (nearestAbs > 90) return 0;

  // Deterministic per-spectator timing offset (~±6.5m) so the wave rolls organically down the verge
  const jitter = (((slotSeed >>> 8) & 0x1f) - 15.5) * 0.42;
  const aheadLimit = 60 + jitter;
  const behindLimit = 25 - jitter * 0.35;

  let intensity = 0;
  if (aheadDist <= aheadLimit) {
    intensity = Math.max(intensity, smoothstep01((aheadLimit - aheadDist) / 34));
  }
  if (behindDist <= behindLimit) {
    intensity = Math.max(intensity, smoothstep01((behindLimit - behindDist) / 15));
  }
  return intensity;
}

/**
 * Returns true if any sorted rider distance falls within [minD, maxD] in O(log R).
 */
function hasRiderInRange(
  riderDists: readonly number[],
  riderCount: number,
  minD: number,
  maxD: number
): boolean {
  if (riderCount <= 0) return false;
  const idx = lowerBoundNumber(riderDists, riderCount, minD);
  return idx < riderCount && riderDists[idx] <= maxD;
}

/**
 * Draws a brief, crisp 16-bit white pixel star/glint camera or smartphone flash.
 */
function drawPixelFlashGlint(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  alpha: number
) {
  if (alpha <= 0.02) return;
  const arm = radius * (0.75 + 0.35 * alpha);
  const thick = Math.max(1.0, radius * 0.22);

  ctx.save();
  // Subtle crisp white halo
  ctx.fillStyle = `rgba(255, 255, 255, ${(0.28 * alpha).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, arm * 0.72, 0, Math.PI * 2);
  ctx.fill();

  // Sharp 4-point white pixel star cross
  ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * alpha).toFixed(3)})`;
  ctx.fillRect(x - arm, y - thick * 0.5, arm * 2, thick);
  ctx.fillRect(x - thick * 0.5, y - arm, thick, arm * 2);

  // Tiny diagonal sparkle pixels
  const diag = arm * 0.45;
  const dp = Math.max(1.0, thick * 0.8);
  ctx.fillStyle = `rgba(254, 249, 215, ${(0.82 * alpha).toFixed(3)})`;
  ctx.fillRect(x - diag, y - diag, dp, dp);
  ctx.fillRect(x + diag - dp, y - diag, dp, dp);
  ctx.fillRect(x - diag, y + diag - dp, dp, dp);
  ctx.fillRect(x + diag - dp, y + diag - dp, dp, dp);

  // Bright core
  ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
  ctx.fillRect(x - thick * 0.9, y - thick * 0.9, thick * 1.8, thick * 1.8);
  ctx.restore();
}

/**
 * Draws crisp metallic crowd-control barriers (`#6b7280` tubular rails with dark posts and
 * subtle colored race-banner panels matching the stage/biome accent) in front of spectators.
 */
function drawVisibleBarriers(
  ctx: CanvasRenderingContext2D,
  barriers: readonly BarrierSpan[],
  minVisibleDist: number,
  maxVisibleDist: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  spriteScale: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  effectiveScroll: number,
  biomeAccentHex: string
) {
  if (barriers.length === 0) return;

  const panelStepMeters = Math.max(1.2, 2.4 / effectiveScroll);
  const railHeight = 14.5 * spriteScale;
  const lowerRailHeight = 3.2 * spriteScale;
  const bannerTop = 12.2 * spriteScale;
  const bannerHeight = 8.4 * spriteScale;
  const postW = Math.max(1.4, 2.0 * spriteScale);
  const railThick = Math.max(1.4, 2.0 * spriteScale);

  // Subtle muted biome accent for race banner panels so riders always stand out clearly
  const biomeBannerMuted = shadeColor(biomeAccentHex, -18);
  const biomeBannerLight = shadeColor(biomeAccentHex, 6);

  for (let i = 0; i < barriers.length; i++) {
    const span = barriers[i];
    if (span.endMeters < minVisibleDist || span.startMeters > maxVisibleDist) continue;

    const visStart = Math.max(span.startMeters, minVisibleDist - panelStepMeters);
    const visEnd = Math.min(span.endMeters, maxVisibleDist + panelStepMeters);
    const firstStepIdx = Math.max(0, Math.floor((visStart - span.startMeters) / panelStepMeters));

    const panelPrimary =
      span.kind === 'finish'
        ? '#a63838'
        : span.kind === 'sprint'
        ? '#2a6f5b'
        : '#3c4657';
    const panelSecondary =
      span.kind === 'finish'
        ? '#c48f32'
        : span.kind === 'sprint'
        ? biomeBannerMuted
        : biomeBannerMuted;
    const stripeColor =
      span.kind === 'finish'
        ? '#e5d4a1'
        : span.kind === 'sprint'
        ? '#a7d8c9'
        : biomeBannerLight;

    let prevX = 0;
    let prevTopY = 0;
    let hasPrev = false;

    for (
      let stepIdx = firstStepIdx;
      span.startMeters + stepIdx * panelStepMeters <= visEnd + panelStepMeters;
      stepIdx++
    ) {
      const d = Math.min(span.endMeters, span.startMeters + stepIdx * panelStepMeters);
      const sx = cameraX + (d - cameraDistance) * pixelsPerMeter * effectiveScroll;
      const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
      const roadTopY = getRoadCenterY(realD) - roadThickness / 2;

      if (hasPrev && sx > prevX + 0.5) {
        const panelColor = stepIdx % 2 === 0 ? panelPrimary : panelSecondary;

        // 1. Subtle ground contact shadow beneath barrier panel
        ctx.strokeStyle = 'rgba(15, 18, 28, 0.36)';
        ctx.lineWidth = Math.max(1.4, 2.2 * spriteScale);
        ctx.beginPath();
        ctx.moveTo(prevX, prevTopY + 0.4);
        ctx.lineTo(sx, roadTopY + 0.4);
        ctx.stroke();

        // 2. Race-banner panel hung inside metallic barrier frame
        ctx.fillStyle = panelColor;
        ctx.beginPath();
        ctx.moveTo(prevX + 0.6, prevTopY - bannerTop);
        ctx.lineTo(sx - 0.6, roadTopY - bannerTop);
        ctx.lineTo(sx - 0.6, roadTopY - bannerTop + bannerHeight);
        ctx.lineTo(prevX + 0.6, prevTopY - bannerTop + bannerHeight);
        ctx.closePath();
        ctx.fill();

        // Subtle horizontal sponsor/stage accent stripe across banner board
        ctx.strokeStyle = stripeColor;
        ctx.lineWidth = Math.max(1.0, 1.5 * spriteScale);
        ctx.beginPath();
        ctx.moveTo(prevX + 2.0, prevTopY - bannerTop + bannerHeight * 0.45);
        ctx.lineTo(sx - 2.0, roadTopY - bannerTop + bannerHeight * 0.45);
        ctx.stroke();

        // Banner underside shadow
        ctx.strokeStyle = 'rgba(26, 24, 38, 0.45)';
        ctx.lineWidth = Math.max(1.0, 1.2 * spriteScale);
        ctx.beginPath();
        ctx.moveTo(prevX + 0.5, prevTopY - bannerTop + bannerHeight);
        ctx.lineTo(sx - 0.5, roadTopY - bannerTop + bannerHeight);
        ctx.stroke();

        // 3. Lower metallic crossbar (#6b7280)
        ctx.strokeStyle = '#6b7280';
        ctx.lineWidth = Math.max(1.0, 1.3 * spriteScale);
        ctx.beginPath();
        ctx.moveTo(prevX, prevTopY - lowerRailHeight);
        ctx.lineTo(sx, roadTopY - lowerRailHeight);
        ctx.stroke();

        // 4. Crisp metallic top rail (#6b7280 body + top-left sunlight highlight + dark underside)
        ctx.strokeStyle = '#374151';
        ctx.lineWidth = railThick + 0.9;
        ctx.beginPath();
        ctx.moveTo(prevX, prevTopY - railHeight);
        ctx.lineTo(sx, roadTopY - railHeight);
        ctx.stroke();

        ctx.strokeStyle = '#6b7280';
        ctx.lineWidth = railThick;
        ctx.beginPath();
        ctx.moveTo(prevX, prevTopY - railHeight - 0.2);
        ctx.lineTo(sx, roadTopY - railHeight - 0.2);
        ctx.stroke();

        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = Math.max(0.7, 0.85 * spriteScale);
        ctx.beginPath();
        ctx.moveTo(prevX, prevTopY - railHeight - railThick * 0.35);
        ctx.lineTo(sx, roadTopY - railHeight - railThick * 0.35);
        ctx.stroke();
      }

      // 5. Dark metallic vertical stanchion post & angled foot base planted cleanly at roadTopY
      ctx.fillStyle = '#374151';
      ctx.fillRect(sx - postW * 0.5, roadTopY - railHeight - 0.5, postW, railHeight + 0.8);
      ctx.fillStyle = '#6b7280';
      ctx.fillRect(sx - postW * 0.5, roadTopY - railHeight - 0.5, postW * 0.45, railHeight);
      // Dark ground foot plate
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(sx - postW * 1.15, roadTopY - 1.5 * spriteScale, postW * 2.3, 1.8 * spriteScale);

      prevX = sx;
      prevTopY = roadTopY;
      hasPrev = true;

      if (d >= span.endMeters) break;
    }
  }
}

/**
 * Renders visible roadside spectators (from DPR-sharp offscreen sprite cache), waving regional/
 * cycling flags, post-finish press photographers, and metallic barrier rails along the far verge.
 */
export function drawRoadsideCrowds(params: DrawRoadsideCrowdsParams) {
  const {
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    getRoadCenterY,
    course,
    isGroupRide,
    neutralEndMeters = 0,
    finishDistanceMeters,
    sceneryScrollMultiplier = 2.0,
    riders,
    raceTime,
    urbanZones,
    getDropOffSuppression,
  } = params;

  const layout = getOrBuildCourseCrowd(
    course,
    isGroupRide,
    neutralEndMeters,
    finishDistanceMeters,
    urbanZones
  );

  const effectiveScroll = Math.max(0.25, sceneryScrollMultiplier);
  const padPx = 96;
  const minVisibleDist = cameraDistance - (cameraX + padPx) / (pixelsPerMeter * effectiveScroll);
  const maxVisibleDist =
    cameraDistance + (width - cameraX + padPx) / (pixelsPerMeter * effectiveScroll);

  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));
  const spectators = layout.spectators;
  const camperVans = layout.camperVans;

  const firstIdx = lowerBoundByDist(spectators, minVisibleDist);
  const lastIdx = upperBoundByDist(spectators, maxVisibleDist);

  // Build sorted reusable active-rider distance buffer once per frame (zero heap allocations)
  activeRiderDistancesBuf.length = 0;
  if (riders && riders.length > 0) {
    for (let r = 0; r < riders.length; r++) {
      const dist = riders[r].distance;
      if (Number.isFinite(dist)) {
        activeRiderDistancesBuf.push(dist);
      }
    }
    if (activeRiderDistancesBuf.length > 1) {
      activeRiderDistancesBuf.sort((a, b) => a - b);
    }
  } else {
    activeRiderDistancesBuf.push(cameraDistance);
  }
  const riderCount = activeRiderDistancesBuf.length;

  // Detect riders crossing the final 25m and finish line for press & front-row phone flashes
  const finishDist = layout.totalDistanceMeters;
  const visualFinishDist = cameraDistance + (finishDist - cameraDistance) * effectiveScroll;
  const finishFlashActive =
    !layout.isGroupRide &&
    (hasRiderInRange(activeRiderDistancesBuf, riderCount, finishDist - 25, finishDist + 14) ||
      hasRiderInRange(
        activeRiderDistancesBuf,
        riderCount,
        visualFinishDist - 25,
        visualFinishDist + 14
      ));

  // Infer active biome & stage accent once per frame from scenerySelector.ts
  const activeSector = course ? getSectorAtDistance(cameraDistance, course) : undefined;
  const resolvedScenery = resolveCourseSceneryConfig(course, activeSector?.theme);
  const climbFlagPool = resolveRegionalFlagPool(resolvedScenery.presetId, 'climb');
  const finishFlagPool = resolveRegionalFlagPool(resolvedScenery.presetId, 'finish');

  // 0. Draw paved urban sidewalk/curb edge & regional Town Entry/Exit limit signs along the far verge
  // (strictly over the raw grass verge and behind parked camper vans, spectators, and barriers)
  const clampedZoomForVerge = Math.max(0.45, Math.min(2.2, zoom));
  const upperVergeHeight = Math.round(30 * Math.max(0.82, Math.min(1.14, clampedZoomForVerge)));
  drawUrbanSidewalkAndSigns({
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    upperVergeHeight,
    getRoadCenterY,
    course,
    activeTheme: activeSector?.theme || resolvedScenery.presetId,
    sceneryScrollMultiplier: effectiveScroll,
    finishDistanceMeters: finishDist,
    urbanZones,
  });

  const library = ensureSpriteLibrary();
  const animTime =
    typeof raceTime === 'number' && Number.isFinite(raceTime)
      ? raceTime
      : typeof performance !== 'undefined'
      ? performance.now() * 0.001
      : 0;

  ctx.save();
  const prevSmoothing = ctx.imageSmoothingEnabled;
  if (library) {
    ctx.imageSmoothingEnabled = library.dpr > 1;
  }

  const deltaD = 0.5;
  const twoDeltaPx = 2 * deltaD * pixelsPerMeter;

  // 1. Draw rare parked retro camper vans tucked behind the spectators on major mountain climbs
  if (library && camperVans.length > 0) {
    const vanFirst = lowerBoundByDist(camperVans, minVisibleDist - 4);
    const vanLast = upperBoundByDist(camperVans, maxVisibleDist + 4);
    for (let v = vanFirst; v < vanLast; v++) {
      const van = camperVans[v];
      const screenX =
        cameraX + (van.distanceMeters - cameraDistance) * pixelsPerMeter * effectiveScroll;
      if (screenX < -padPx - 50 || screenX > width + padPx + 50) continue;
      if (getDropOffSuppression && getDropOffSuppression(screenX) > 0.1) continue;

      const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
      const yCenter = getRoadCenterY(realD);
      const yAhead = getRoadCenterY(realD + deltaD);
      const yBehind = getRoadCenterY(realD - deltaD);
      const tilt = Math.atan2(yAhead - yBehind, twoDeltaPx);
      const vanScale = spriteScale * van.scale;
      const vanImg = library.camperVans[van.variantIdx % library.camperVans.length];

      ctx.save();
      ctx.translate(screenX, yCenter);
      ctx.rotate(tilt);
      ctx.translate(0, -roadThickness / 2 - van.depthOffsetPx * spriteScale);
      ctx.drawImage(
        vanImg,
        -CAMPER_ANCHOR_X * vanScale,
        -CAMPER_ANCHOR_Y * vanScale,
        CAMPER_BOX_W * vanScale,
        CAMPER_BOX_H * vanScale
      );
      ctx.restore();
    }
  }

  // 2. Collect visible spectators and sort back-to-front by continuous verge depth (descending)
  // so fans standing closer to the road cleanly overlap fans behind them (zero per-frame heap alloc).
  visibleSpectatorsBuf.length = 0;
  for (let i = firstIdx; i < lastIdx; i++) {
    const slot = spectators[i];
    const screenX =
      cameraX + (slot.distanceMeters - cameraDistance) * pixelsPerMeter * effectiveScroll;
    if (screenX < -padPx || screenX > width + padPx) continue;
    if (
      getDropOffSuppression &&
      getDropOffSuppression(screenX) > 0.15 &&
      (slot.row > 0 || slot.depthOffsetPx > 3.2)
    ) {
      continue;
    }
    visibleSpectatorsBuf.push(slot);
  }
  if (visibleSpectatorsBuf.length > 1) {
    visibleSpectatorsBuf.sort((a, b) => {
      const depthDiff = b.depthOffsetPx - a.depthOffsetPx;
      return depthDiff !== 0 ? depthDiff : a.distanceMeters - b.distanceMeters;
    });
  }

  for (let i = 0; i < visibleSpectatorsBuf.length; i++) {
    const slot = visibleSpectatorsBuf[i];
    const screenX =
      cameraX + (slot.distanceMeters - cameraDistance) * pixelsPerMeter * effectiveScroll;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const yAhead = getRoadCenterY(realD + deltaD);
    const yBehind = getRoadCenterY(realD - deltaD);
    const tilt = Math.atan2(yAhead - yBehind, twoDeltaPx);

    // Visual course distance matching the rider coordinate frame on screen
    const specVisualDist = cameraDistance + (slot.distanceMeters - cameraDistance) * effectiveScroll;
    const waveIntensity =
      slot.zone === 'training'
        ? 0
        : computeCheeringWaveIntensity(
            specVisualDist,
            slot.seed,
            activeRiderDistancesBuf,
            riderCount
          );

    const phaseOffset = ((slot.seed & 0xff) / 255) * Math.PI * 2;
    const beatWave = Math.sin(animTime * (5.2 + ((slot.seed >>> 13) & 7) * 0.28) + phaseOffset);

    // Determine reactive idle vs cheer frame driven by the traveling cheering wave
    let isCheering = false;
    if (slot.role === 'photographer') {
      isCheering = finishFlashActive || waveIntensity > 0.25;
    } else if (slot.role === 'superfan') {
      // Rare KOM superfans react early and wave furiously as riders approach & climb past
      isCheering = waveIntensity > 0.08;
    } else if (slot.zone !== 'training') {
      if (waveIntensity >= 0.55) {
        // Core of the cheering wave: nearly continuous excited cheering with brief natural arm-pump rhythm
        isCheering = beatWave > -0.68;
      } else if (waveIntensity > 0.12) {
        // Leading/trailing edge of the wave: organic staggered transition into/out of cheer frame
        const slotThreshold = ((slot.seed >>> 16) & 0x3f) / 63;
        isCheering = waveIntensity * 1.45 > slotThreshold && beatWave > -0.35;
      }
    }

    // Continuous subtle perspective scale and ~9% darkened back-verge sprite selection from verge depth
    const depthRatio = clamp01(slot.depthOffsetPx / 13.5);
    const depthScaleFactor = 1.0 - depthRatio * 0.065;
    const isBackDepth = slot.row > 0 || slot.depthOffsetPx >= (slot.behindBarrier ? 5.8 : 3.0);
    const finalScale = spriteScale * slot.heightScale * depthScaleFactor;

    // Subtle 1–2px rhythmic cheering jump/bob synced to animTime (extra lively for rare KOM superfans)
    let jumpPx = 0;
    if (isCheering && slot.role !== 'photographer') {
      const jumpFreq =
        slot.role === 'superfan'
          ? 8.4 + ((slot.seed >>> 11) & 3) * 0.4
          : 5.6 + ((slot.seed >>> 13) & 7) * 0.26;
      const hopSin = Math.max(0, Math.sin(animTime * jumpFreq + phaseOffset));
      const maxHop =
        slot.role === 'superfan' ? 3.1 : 1.05 + ((slot.seed >>> 18) & 3) * 0.32;
      jumpPx = maxHop * hopSin * hopSin * Math.max(0.45, waveIntensity);
    }

    const effectiveDepthOffsetPx =
      getDropOffSuppression && getDropOffSuppression(screenX) > 0.15
        ? Math.min(slot.depthOffsetPx, 1.8)
        : slot.depthOffsetPx;

    ctx.save();
    ctx.translate(screenX, yCenter);
    ctx.rotate(tilt);
    // Pin feet cleanly to the far edge of the road/verge (-roadThickness / 2 - depthOffset)
    ctx.translate(0, -roadThickness / 2 - effectiveDepthOffsetPx * spriteScale - jumpPx * finalScale);

    if (library) {
      if (slot.role === 'photographer') {
        const entry = library.photographers[slot.archetypeIdx % library.photographers.length];
        const pair = !isBackDepth ? entry.front : entry.back;
        const img = isCheering ? pair.cheer : pair.idle;
        const destW = PHOTO_BOX_W * finalScale;
        const destH = PHOTO_BOX_H * finalScale;
        ctx.drawImage(
          img,
          -PHOTO_ANCHOR_X * finalScale,
          -PHOTO_ANCHOR_Y * finalScale,
          destW,
          destH
        );

        // Crisp staggered white camera-flash star/glint as riders surge across the final 25m & finish line
        if (finishFlashActive) {
          const period = 0.52 + ((slot.seed & 15) / 15) * 0.46;
          const cyclePos = (animTime + ((slot.seed >>> 4) & 63) * 0.13) % period;
          const flashDuration = 0.09;
          if (cyclePos < flashDuration) {
            const flashAlpha = 1.0 - cyclePos / flashDuration;
            const lensX = (isCheering ? -18.5 : -17.6) * finalScale;
            const lensY = -19.1 * finalScale;
            drawPixelFlashGlint(ctx, lensX, lensY, 6.4 * finalScale, flashAlpha);
          }
        }
      } else if (slot.role === 'superfan') {
        const pair = library.superfans[slot.archetypeIdx % library.superfans.length];
        const img = isCheering ? pair.cheer : pair.idle;
        const swayAngle = isCheering
          ? Math.sin(animTime * 9.0 + phaseOffset) * 0.065 * Math.max(0.5, waveIntensity)
          : 0;
        if (swayAngle !== 0) {
          ctx.rotate(swayAngle);
        }
        ctx.drawImage(
          img,
          -SUPERFAN_ANCHOR_X * finalScale,
          -SUPERFAN_ANCHOR_Y * finalScale,
          SUPERFAN_BOX_W * finalScale,
          SUPERFAN_BOX_H * finalScale
        );
      } else {
        const fanSpec = FAN_ARCHETYPES[slot.archetypeIdx % FAN_ARCHETYPES.length];
        const gripScale = (fanSpec.heightPx / 37) * finalScale;

        // Optional waving flag held in fan's raised hand (waves noticeably brisker inside the cheering wave)
        if (slot.hasFlag) {
          const pool = slot.zone === 'climb' ? climbFlagPool : finishFlagPool;
          const flagId = pool[slot.flagVariantIdx % pool.length];
          const flagEntry = library.flags[flagId];
          const flagFreq = waveIntensity > 0.1 ? 6.4 + waveIntensity * 4.2 : 2.3;
          const waveBit = (Math.floor(animTime * flagFreq + (slot.seed % 13) * 0.41) & 1) as
            | 0
            | 1;
          const flagImg = waveBit === 0 ? flagEntry.frameA : flagEntry.frameB;
          const gripX = (isCheering ? -9.5 : -6.6) * gripScale;
          const gripY = (isCheering ? -33.6 : -23.0) * gripScale;
          const poleSway =
            waveIntensity > 0.1
              ? Math.sin(animTime * 7.8 + phaseOffset) * 0.15 * waveIntensity
              : Math.sin(animTime * 2.1 + phaseOffset) * 0.025;

          ctx.save();
          ctx.translate(gripX, gripY);
          ctx.rotate(poleSway);
          ctx.drawImage(
            flagImg,
            -FLAG_ANCHOR_X * finalScale,
            -FLAG_ANCHOR_Y * finalScale,
            FLAG_BOX_W * finalScale,
            FLAG_BOX_H * finalScale
          );
          ctx.restore();
        }

        const entry = library.fans[slot.archetypeIdx % library.fans.length];
        const pair = !isBackDepth ? entry.front : entry.back;
        const img = isCheering ? pair.cheer : pair.idle;
        const destW = FAN_BOX_W * finalScale;
        const destH = FAN_BOX_H * finalScale;
        ctx.drawImage(
          img,
          -FAN_ANCHOR_X * finalScale,
          -FAN_ANCHOR_Y * finalScale,
          destW,
          destH
        );

        // Occasional subtle phone/camera flashes from front-row finish fans near the final 25m
        if (
          finishFlashActive &&
          !isBackDepth &&
          slot.zone === 'finish' &&
          (fanSpec.accessory === 'phone' || fanSpec.accessory === 'camera') &&
          slot.distanceMeters >= finishDist - 32 &&
          slot.distanceMeters <= finishDist + 16
        ) {
          const period = 1.15 + ((slot.seed & 31) / 31) * 1.45;
          const cyclePos = (animTime + ((slot.seed >>> 6) & 63) * 0.21) % period;
          const flashDuration = 0.075;
          if (cyclePos < flashDuration) {
            const flashAlpha = (1.0 - cyclePos / flashDuration) * 0.85;
            const glintX = (isCheering ? -11.4 : -10.8) * gripScale;
            const glintY = (isCheering ? -37.2 : -25.4) * gripScale;
            drawPixelFlashGlint(ctx, glintX, glintY, 4.2 * finalScale, flashAlpha);
          }
        }
      }
    } else {
      // Minimal headless fallback for non-DOM test environments
      ctx.fillStyle = !isBackDepth ? '#3b455e' : '#2b3347';
      ctx.fillRect(-4 * finalScale, -34 * finalScale, 8 * finalScale, 34 * finalScale);
    }

    ctx.restore();
  }

  ctx.imageSmoothingEnabled = prevSmoothing;

  // 3. Draw crisp metallic crowd-control barriers in front of spectators in finish/sprint/start/KM 0 zones
  drawVisibleBarriers(
    ctx,
    layout.barriers,
    minVisibleDist,
    maxVisibleDist,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    spriteScale,
    roadThickness,
    getRoadCenterY,
    effectiveScroll,
    resolvedScenery.preset.accentHex
  );

  ctx.restore();
}
