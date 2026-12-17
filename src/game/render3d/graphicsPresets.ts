/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { GraphicsQualityTier3D } from './graphicsQuality3d.ts';

export type GraphicsPresetTier = 'high' | 'medium' | 'low';

export const GRAPHICS_PRESET_STORAGE_KEY = 'velopixel_graphics_preset_v1';

export interface GraphicsPresetConfig {
  readonly tier: GraphicsPresetTier;
  readonly legacyQualityTier: GraphicsQualityTier3D;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly maxPixelRatio: number;
  readonly sceneryDrawDistanceM: number;
  readonly drawDistanceScale: number;
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowFrustumHalfExtentM: number;
  readonly maxVisibleNameTags: number;
  readonly antialias: boolean;
}

export const GRAPHICS_PRESETS: Record<GraphicsPresetTier, GraphicsPresetConfig> = {
  high: {
    tier: 'high',
    legacyQualityTier: 'full',
    label: 'High',
    shortLabel: 'High',
    description: '1.5x DPR cap, 1024px shadows, full scenery & 24 name tags',
    maxPixelRatio: 1.5,
    sceneryDrawDistanceM: 5200,
    drawDistanceScale: 1.0,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    shadowFrustumHalfExtentM: 30,
    maxVisibleNameTags: 24,
    antialias: true,
  },
  medium: {
    tier: 'medium',
    legacyQualityTier: 'medium',
    label: 'Med',
    shortLabel: 'Med',
    description: '1.25x DPR cap, 512px shadows, 70% scenery & 14 name tags',
    maxPixelRatio: 1.25,
    sceneryDrawDistanceM: 3640,
    drawDistanceScale: 0.7,
    shadowsEnabled: true,
    shadowMapSize: 512,
    shadowFrustumHalfExtentM: 24,
    maxVisibleNameTags: 14,
    antialias: true,
  },
  low: {
    tier: 'low',
    legacyQualityTier: 'low',
    label: 'Low',
    shortLabel: 'Low',
    description: '1.0x DPR cap, shadows off, 45% scenery & 8 name tags',
    maxPixelRatio: 1.0,
    sceneryDrawDistanceM: 2340,
    drawDistanceScale: 0.45,
    shadowsEnabled: false,
    shadowMapSize: 0,
    shadowFrustumHalfExtentM: 0,
    maxVisibleNameTags: 8,
    antialias: false,
  },
};

export const GRAPHICS_PRESET_TIERS_ORDERED: readonly GraphicsPresetTier[] = [
  'high',
  'medium',
  'low',
];

export function isValidGraphicsPresetTier(value: unknown): value is GraphicsPresetTier {
  return value === 'high' || value === 'medium' || value === 'low';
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
