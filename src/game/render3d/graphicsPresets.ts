/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type GraphicsPresetTier = 'low' | 'medium' | 'high' | 'ultra';

export type SkyCloudQuality3D = 'full' | 'simplified' | 'flat';

export const GRAPHICS_PRESET_STORAGE_KEY = 'velopixel_graphics_preset_v1';
const LEGACY_GRAPHICS_QUALITY_STORAGE_KEY = 'velopixel_graphics_quality_v1';

export interface GraphicsPresetConfig {
  readonly tier: GraphicsPresetTier;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  /** Device pixel ratio cap (`min(dpr, maxPixelRatio)`). */
  readonly maxPixelRatio: number;
  readonly sceneryDrawDistanceM: number;
  /** Relative visibility / chunk draw-distance scale (`1.0` on High). */
  readonly drawDistanceScale: number;
  /** Exponential fog density multiplier (`> 1` pulls fog closer to mask pop-in). */
  readonly fogDensityScale: number;
  /** Instanced trees/buildings/props retention (`0..1`). */
  readonly sceneryDensityScale: number;
  /** Near/midground roadside clutter retention (`0..1`). */
  readonly clutterDensityScale: number;
  /** Roadside grass smooth height/size fade start distance (meters). */
  readonly grassFadeStartM: number;
  /** Roadside grass smooth height/size fade end cutoff distance (meters). */
  readonly grassFadeEndM: number;
  /** Per-instance radial jitter amplitude (±m) for roadside grass grow fade. */
  readonly grassFadeJitterM: number;
  /** Trees & midground props Bayer 4x4 dither start distance (meters). */
  readonly treeFadeStartM: number;
  /** Trees & midground props Bayer 4x4 dither end cutoff distance (meters). */
  readonly treeFadeEndM: number;
  /** Per-instance radial jitter amplitude (±m) for tree/prop dither fade. */
  readonly treeFadeJitterM: number;
  /** Distance threshold where midground forest chunks switch from hero trees to 18-tri LOD silhouettes. */
  readonly treeHeroLodDistM: number;
  /** Distance (m) where gentle preset-matched atmospheric haze softens midground silhouettes. */
  readonly fogMidgroundStartM: number;
  /** Extra 480m near-satellite/terrain chunks to pre-bake ahead of the High lookahead window. */
  readonly extraSatLookaheadChunks: number;
  readonly cloudQuality: SkyCloudQuality3D;
  readonly terrainSatMaxResNear: number;
  readonly terrainSatMaxResFar: number;
  readonly terrainNearDetailEnabled: boolean;
  readonly terrainMaxAnisotropy: number;
  /** When true, skips continuous wheel spin / spoke blur updates on distant riders. */
  readonly skipDistantWheelSpin: boolean;
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowFrustumHalfExtentM: number;
  readonly maxVisibleNameTags: number;
  readonly antialias: boolean;
  /** Full-motion rider animation detail-2 distance threshold in meters (0 disables level 2). */
  readonly riderFullAnimDistM: number;
  /** Medium rider animation detail-1 distance threshold in meters. */
  readonly riderMidAnimDistM: number;
  /** Frame stride for nearby/full-detail rider 2-bone IK updates (1 = 60 Hz every frame). */
  readonly riderIkUpdateStride: number;
  /** Frame stride for distant (detailLevel 0) rider 2-bone IK updates (1 = 60 Hz every frame). */
  readonly riderDistantIkStride: number;
}

export const GRAPHICS_PRESETS: Record<GraphicsPresetTier, GraphicsPresetConfig> = {
  low: {
    tier: 'low',
    label: 'Low',
    shortLabel: 'Low',
    description: '1.0x DPR cap, shadows off, 45% scenery & 8 name tags',
    maxPixelRatio: 1.0,
    sceneryDrawDistanceM: 2340,
    drawDistanceScale: 0.45,
    fogDensityScale: 1.95,
    sceneryDensityScale: 0.22,
    clutterDensityScale: 0.22,
    grassFadeStartM: 35,
    grassFadeEndM: 55,
    grassFadeJitterM: 6,
    treeFadeStartM: 110,
    treeFadeEndM: 155,
    treeFadeJitterM: 15,
    treeHeroLodDistM: 205,
    fogMidgroundStartM: 95,
    extraSatLookaheadChunks: 0,
    cloudQuality: 'flat',
    terrainSatMaxResNear: 0,
    terrainSatMaxResFar: 256,
    terrainNearDetailEnabled: false,
    terrainMaxAnisotropy: 1,
    skipDistantWheelSpin: true,
    shadowsEnabled: false,
    shadowMapSize: 0,
    shadowFrustumHalfExtentM: 0,
    maxVisibleNameTags: 8,
    antialias: false,
    riderFullAnimDistM: 0,
    riderMidAnimDistM: 15,
    riderIkUpdateStride: 2,
    riderDistantIkStride: 3,
  },
  medium: {
    tier: 'medium',
    label: 'Med',
    shortLabel: 'Med',
    description: '1.25x DPR cap, 512px shadows, 70% scenery & 14 name tags',
    maxPixelRatio: 1.25,
    sceneryDrawDistanceM: 3640,
    drawDistanceScale: 0.7,
    fogDensityScale: 1.38,
    sceneryDensityScale: 0.55,
    clutterDensityScale: 0.55,
    grassFadeStartM: 50,
    grassFadeEndM: 80,
    grassFadeJitterM: 8,
    treeFadeStartM: 155,
    treeFadeEndM: 220,
    treeFadeJitterM: 20,
    treeHeroLodDistM: 275,
    fogMidgroundStartM: 135,
    extraSatLookaheadChunks: 0,
    cloudQuality: 'simplified',
    terrainSatMaxResNear: 256,
    terrainSatMaxResFar: 512,
    terrainNearDetailEnabled: true,
    terrainMaxAnisotropy: 2,
    skipDistantWheelSpin: false,
    shadowsEnabled: true,
    shadowMapSize: 512,
    shadowFrustumHalfExtentM: 24,
    maxVisibleNameTags: 14,
    antialias: true,
    riderFullAnimDistM: 0,
    riderMidAnimDistM: 50,
    riderIkUpdateStride: 1,
    riderDistantIkStride: 3,
  },
  high: {
    tier: 'high',
    label: 'High',
    shortLabel: 'High',
    description: '1.5x DPR cap, 1024px shadows, full scenery & 24 name tags',
    maxPixelRatio: 1.5,
    sceneryDrawDistanceM: 5200,
    drawDistanceScale: 1.0,
    fogDensityScale: 1.0,
    sceneryDensityScale: 1.0,
    clutterDensityScale: 1.0,
    grassFadeStartM: 65,
    grassFadeEndM: 105,
    grassFadeJitterM: 10,
    treeFadeStartM: 210,
    treeFadeEndM: 295,
    treeFadeJitterM: 28,
    treeHeroLodDistM: 358,
    fogMidgroundStartM: 180,
    extraSatLookaheadChunks: 0,
    cloudQuality: 'full',
    terrainSatMaxResNear: 512,
    terrainSatMaxResFar: 768,
    terrainNearDetailEnabled: true,
    terrainMaxAnisotropy: 4,
    skipDistantWheelSpin: false,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    shadowFrustumHalfExtentM: 30,
    maxVisibleNameTags: 24,
    antialias: true,
    riderFullAnimDistM: 32,
    riderMidAnimDistM: 70,
    riderIkUpdateStride: 1,
    riderDistantIkStride: 3,
  },
  ultra: {
    tier: 'ultra',
    label: 'Ultra',
    shortLabel: 'Ultra',
    description: '1.5x DPR cap, 2048px shadows, 9km draw distance, 430m hero trees & 32 name tags',
    maxPixelRatio: 1.5,
    sceneryDrawDistanceM: 9000,
    drawDistanceScale: 1.73,
    fogDensityScale: 0.58,
    sceneryDensityScale: 1.0,
    clutterDensityScale: 1.0,
    grassFadeStartM: 100,
    grassFadeEndM: 145,
    grassFadeJitterM: 12,
    treeFadeStartM: 310,
    treeFadeEndM: 430,
    treeFadeJitterM: 35,
    treeHeroLodDistM: 500,
    fogMidgroundStartM: 265,
    extraSatLookaheadChunks: 3,
    cloudQuality: 'full',
    terrainSatMaxResNear: 512,
    terrainSatMaxResFar: 1024,
    terrainNearDetailEnabled: true,
    terrainMaxAnisotropy: 8,
    skipDistantWheelSpin: false,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    shadowFrustumHalfExtentM: 42,
    maxVisibleNameTags: 32,
    antialias: true,
    riderFullAnimDistM: 60,
    riderMidAnimDistM: 110,
    riderIkUpdateStride: 1,
    riderDistantIkStride: 1,
  },
};

export const GRAPHICS_PRESET_TIERS_ORDERED: readonly GraphicsPresetTier[] = [
  'low',
  'medium',
  'high',
  'ultra',
];

export function isValidGraphicsPresetTier(value: unknown): value is GraphicsPresetTier {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'ultra';
}

export function normalizeGraphicsPresetTier(value: unknown): GraphicsPresetTier {
  if (isValidGraphicsPresetTier(value)) return value;
  if (value === 'full') return 'high';
  return 'high';
}

export function getGraphicsPresetConfig(tier: GraphicsPresetTier): GraphicsPresetConfig {
  return GRAPHICS_PRESETS[tier] ?? GRAPHICS_PRESETS.high;
}

export function computePresetPixelRatio(
  tier: GraphicsPresetTier,
  devicePixelRatio: number
): number {
  const safeDpr =
    typeof devicePixelRatio === 'number' &&
    Number.isFinite(devicePixelRatio) &&
    devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  const cfg = getGraphicsPresetConfig(tier);
  return Math.min(safeDpr, cfg.maxPixelRatio);
}

export function loadGraphicsPresetPreference(
  storage?: Pick<Storage, 'getItem'> | null
): GraphicsPresetTier {
  const target =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!target) return 'high';
  try {
    const saved = target.getItem(GRAPHICS_PRESET_STORAGE_KEY);
    if (isValidGraphicsPresetTier(saved)) {
      return saved;
    }
    if (saved === 'full') {
      return 'high';
    }
    // Transparent migration from legacy storage key
    const legacySaved = target.getItem(LEGACY_GRAPHICS_QUALITY_STORAGE_KEY);
    if (isValidGraphicsPresetTier(legacySaved)) {
      return legacySaved;
    }
    if (legacySaved === 'full') {
      return 'high';
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'high';
}

export function saveGraphicsPresetPreference(
  tier: GraphicsPresetTier,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!target) return;
  try {
    target.setItem(GRAPHICS_PRESET_STORAGE_KEY, tier);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export const WORLD_ENGINE_V2_STORAGE_KEY = 'velopixel_world_engine_v2_v1';

export interface GraphicsSettingsState {
  preset: GraphicsPresetTier;
  worldEngineV2: boolean;
}

/**
 * Parses URL query override for World Engine V2 (`?v2=1` forces `true`, `?v2=0` forces `false`).
 * Returns `null` when no override parameter is present.
 */
export function parseWorldEngineV2QueryOverride(search?: string): boolean | null {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined' && typeof window.location?.search === 'string'
        ? window.location.search
        : '';
  if (!rawSearch) return null;
  try {
    const params = new URLSearchParams(rawSearch);
    const val = params.get('v2');
    if (val === '1' || val === 'true') return true;
    if (val === '0' || val === 'false') return false;
  } catch {
    // Ignore malformed query strings
  }
  return null;
}

/**
 * Resolves the active `worldEngineV2` flag (defaults to `false`).
 * URL query overrides (`?v2=1` / `?v2=0`) always take precedence over persisted preferences.
 */
export function loadWorldEngineV2Preference(
  storage?: Pick<Storage, 'getItem'> | null,
  search?: string
): boolean {
  const queryOverride = parseWorldEngineV2QueryOverride(search);
  if (queryOverride !== null) {
    return queryOverride;
  }
  const target =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!target) return false;
  try {
    const saved = target.getItem(WORLD_ENGINE_V2_STORAGE_KEY);
    if (saved === '1' || saved === 'true') return true;
    if (saved === '0' || saved === 'false') return false;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return false;
}

export function saveWorldEngineV2Preference(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!target) return;
  try {
    target.setItem(WORLD_ENGINE_V2_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

/**
 * Unified World Engine V2 subsystem preset specification:
 *  - Low:          DPR cap 1.0, shadow 1024, Ring 0+1 (3 km), 4,000 grass, foliage 0.55, buildings LOD 0 only
 *  - Medium:       DPR cap 1.5, shadow 1024, Ring 0+1+2 (9 km), 9,000 grass, foliage 0.80, buildings LOD 0+1
 *  - High / Ultra: DPR cap 1.5, shadow 2048, Ring 0+1+2 (15 km), 16,000 grass, foliage 1.00, buildings LOD 0+1
 */
export interface WorldEngineV2PresetConfig {
  readonly tier: GraphicsPresetTier;
  readonly maxPixelRatio: number;
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly vistaKm: number;
  readonly ring2Enabled: boolean;
  readonly grassTuftCount: number;
  readonly foliageDensityScale: number;
  readonly buildingsMaxLod: 0 | 1;
}

export const WORLD_ENGINE_V2_PRESETS: Readonly<Record<GraphicsPresetTier, WorldEngineV2PresetConfig>> = {
  low: {
    tier: 'low',
    maxPixelRatio: 1.0,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    vistaKm: 3,
    ring2Enabled: false,
    grassTuftCount: 4000,
    foliageDensityScale: 0.55,
    buildingsMaxLod: 0,
  },
  medium: {
    tier: 'medium',
    maxPixelRatio: 1.5,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    vistaKm: 9,
    ring2Enabled: true,
    grassTuftCount: 9000,
    foliageDensityScale: 0.8,
    buildingsMaxLod: 1,
  },
  high: {
    tier: 'high',
    maxPixelRatio: 1.5,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    vistaKm: 15,
    ring2Enabled: true,
    grassTuftCount: 16000,
    foliageDensityScale: 1.0,
    buildingsMaxLod: 1,
  },
  ultra: {
    tier: 'ultra',
    maxPixelRatio: 1.5,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    vistaKm: 15,
    ring2Enabled: true,
    grassTuftCount: 16000,
    foliageDensityScale: 1.0,
    buildingsMaxLod: 1,
  },
};

export function getWorldEngineV2PresetConfig(
  tier: GraphicsPresetTier
): WorldEngineV2PresetConfig {
  return WORLD_ENGINE_V2_PRESETS[tier] ?? WORLD_ENGINE_V2_PRESETS.high;
}

export function computeV2PresetPixelRatio(
  tier: GraphicsPresetTier,
  devicePixelRatio: number
): number {
  const safeDpr =
    typeof devicePixelRatio === 'number' &&
    Number.isFinite(devicePixelRatio) &&
    devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return Math.min(safeDpr, getWorldEngineV2PresetConfig(tier).maxPixelRatio);
}


