/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type GraphicsQualityTier3D = 'full' | 'medium' | 'low';

export type SkyCloudQuality3D = 'full' | 'simplified' | 'flat';

export const GRAPHICS_QUALITY_STORAGE_KEY = 'velopixel_graphics_quality_v1';

export interface GraphicsQualityPresetConfig3D {
  readonly tier: GraphicsQualityTier3D;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  /** Standard pixel-ratio cap (`min(dpr, maxPixelRatio)`). */
  readonly maxPixelRatio: number;
  /** Stricter pixel-ratio cap used on HiDPI (`dpr >= 2`) displays. */
  readonly hiDpiPixelRatioCap: number;
  readonly antialias: boolean;
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowFrustumHalfExtentM: number;
  /** Relative visibility / chunk draw-distance scale (`1.0` on Full). */
  readonly drawDistanceScale: number;
  /** Exponential fog density multiplier (`> 1` pulls fog closer to mask pop-in). */
  readonly fogDensityScale: number;
  /** Instanced trees/buildings/props retention (`0..1`). */
  readonly sceneryDensityScale: number;
  /** Near/midground roadside clutter retention (`0..1`). */
  readonly clutterDensityScale: number;
  readonly cloudQuality: SkyCloudQuality3D;
  readonly terrainSatMaxResNear: number;
  readonly terrainSatMaxResFar: number;
  readonly terrainNearDetailEnabled: boolean;
  readonly terrainMaxAnisotropy: number;
  /** When true, skips continuous wheel spin / spoke blur updates on distant riders. */
  readonly skipDistantWheelSpin: boolean;
}

export const GRAPHICS_QUALITY_PRESETS_3D: Record<
  GraphicsQualityTier3D,
  GraphicsQualityPresetConfig3D
> = {
  full: {
    tier: 'full',
    label: 'Full',
    shortLabel: 'FULL',
    description: '2048px shadows, full scenery, atmospheric clouds & 2x DPR cap',
    maxPixelRatio: 2.0,
    hiDpiPixelRatioCap: 2.0,
    antialias: true,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    shadowFrustumHalfExtentM: 34,
    drawDistanceScale: 1.0,
    fogDensityScale: 1.0,
    sceneryDensityScale: 1.0,
    clutterDensityScale: 1.0,
    cloudQuality: 'full',
    terrainSatMaxResNear: 512,
    terrainSatMaxResFar: 768,
    terrainNearDetailEnabled: true,
    terrainMaxAnisotropy: 4,
    skipDistantWheelSpin: false,
  },
  medium: {
    tier: 'medium',
    label: 'Medium',
    shortLabel: 'MED',
    description: '1024px shadows, ~55% scenery, simplified clouds & 1.25x DPR cap',
    maxPixelRatio: 1.25,
    hiDpiPixelRatioCap: 1.0,
    antialias: true,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    shadowFrustumHalfExtentM: 26,
    drawDistanceScale: 0.7,
    fogDensityScale: 1.38,
    sceneryDensityScale: 0.55,
    clutterDensityScale: 0.55,
    cloudQuality: 'simplified',
    terrainSatMaxResNear: 256,
    terrainSatMaxResFar: 512,
    terrainNearDetailEnabled: true,
    terrainMaxAnisotropy: 2,
    skipDistantWheelSpin: false,
  },
  low: {
    tier: 'low',
    label: 'Low',
    shortLabel: 'LOW',
    description: 'No AA/shadow maps (contact shadows kept), ~22% scenery & 1.0x DPR',
    maxPixelRatio: 1.0,
    hiDpiPixelRatioCap: 1.0,
    antialias: false,
    shadowsEnabled: false,
    shadowMapSize: 0,
    shadowFrustumHalfExtentM: 0,
    drawDistanceScale: 0.48,
    fogDensityScale: 1.95,
    sceneryDensityScale: 0.22,
    clutterDensityScale: 0.22,
    cloudQuality: 'flat',
    terrainSatMaxResNear: 256,
    terrainSatMaxResFar: 256,
    terrainNearDetailEnabled: false,
    terrainMaxAnisotropy: 1,
    skipDistantWheelSpin: true,
  },
};

export const GRAPHICS_QUALITY_TIERS_ORDERED: readonly GraphicsQualityTier3D[] = [
  'full',
  'medium',
  'low',
];

export function isValidGraphicsQualityTier(value: unknown): value is GraphicsQualityTier3D {
  return value === 'full' || value === 'medium' || value === 'low';
}

export function getGraphicsQualityPresetConfig(
  tier: GraphicsQualityTier3D
): GraphicsQualityPresetConfig3D {
  return GRAPHICS_QUALITY_PRESETS_3D[tier] ?? GRAPHICS_QUALITY_PRESETS_3D.full;
}

export function computeEffectivePixelRatio3D(
  tier: GraphicsQualityTier3D,
  devicePixelRatio: number,
  isN64Style = false
): number {
  const safeDpr =
    typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  if (isN64Style) {
    return 1.0;
  }
  const cfg = getGraphicsQualityPresetConfig(tier);
  const cap = safeDpr >= 1.95 ? cfg.hiDpiPixelRatioCap : cfg.maxPixelRatio;
  return Math.max(0.75, Math.min(safeDpr, cap));
}

export function resolveDefaultGraphicsQualityTier(options?: {
  storage?: Pick<Storage, 'getItem'> | null;
  hardwareConcurrency?: number | null;
}): GraphicsQualityTier3D {
  const storage =
    options?.storage !== undefined
      ? options.storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;

  if (storage) {
    try {
      const saved = storage.getItem(GRAPHICS_QUALITY_STORAGE_KEY);
      if (isValidGraphicsQualityTier(saved)) {
        return saved;
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }

  const hwConcurrency =
    options?.hardwareConcurrency !== undefined
      ? options.hardwareConcurrency
      : typeof navigator !== 'undefined'
        ? navigator.hardwareConcurrency
        : undefined;

  if (typeof hwConcurrency === 'number' && Number.isFinite(hwConcurrency) && hwConcurrency > 0 && hwConcurrency <= 4) {
    return 'medium';
  }

  return 'full';
}

export function saveGraphicsQualityPreference(
  tier: GraphicsQualityTier3D,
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
    target.setItem(GRAPHICS_QUALITY_STORAGE_KEY, tier);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}
