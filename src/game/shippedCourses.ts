/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute, StageRaceDefinition, TourDivision } from './types.ts';
import {
  parseCourseRouteFromJson,
  parseStageRaceFromJson,
} from './courseJsonPortable.ts';
import { getTourBadgeEmoji } from './tourBadges.ts';
import { resolveUciRaceCategory } from './uciCategories.ts';
import { isExternalEditorJson } from './externalRouteImporter.ts';

export interface ShippedStageRacePresetEntry {
  id: string;
  shortLabel: string;
  badgeEmoji: string;
  description: string;
  recommendedDivision: TourDivision;
  preset: StageRaceDefinition;
  coverImage?: string;
}

function inferRecommendedDivisionForTour(tour: StageRaceDefinition): TourDivision {
  const hay = `${tour.id} ${tour.name} ${tour.description}`.toLowerCase();
  if (/\bfemmes\b|\bwomen|\bladies\b|\btdff\b/i.test(hay)) {
    return 'womens';
  }
  return 'mens';
}

function loadRawCourseJsonPayloads(): Array<{ sourcePath: string; data: unknown }> {
  const payloads: Array<{ sourcePath: string; data: unknown }> = [];

  // 1. Vite build / dev environment: static import.meta.glob discovery
  // IMPORTANT: Must be written literally as `import.meta.glob(...)` so Vite's compile-time AST transform replaces it.
  try {
    const modules = import.meta.glob(
      [
        '../courses/**/*.json',
        '../../public/courses/**/*.json',
        '../../public/assets/aistudio/*.json',
      ],
      { eager: true }
    ) as Record<string, any>;

    if (modules && typeof modules === 'object') {
      for (const [sourcePath, mod] of Object.entries(modules)) {
        const data = mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
        if (data && typeof data === 'object') {
          payloads.push({ sourcePath, data });
        }
      }
      return payloads;
    }
  } catch {
    // Running outside Vite (e.g. Node.js unit tests via tsx) — fall through to node:fs below
  }

  // 2. Node.js unit test fallback (when running under node --test without Vite bundler)
  const getBuiltin = (globalThis as any).process?.getBuiltinModule;
  if (typeof getBuiltin === 'function') {
    try {
      const fs = getBuiltin('node:fs');
      const path = getBuiltin('node:path');
      const cwd = (globalThis as any).process.cwd();
      const candidateDirs = [
        path.join(cwd, 'src', 'courses'),
        path.join(cwd, 'public', 'courses'),
        path.join(cwd, 'public', 'assets', 'aistudio'),
      ];

      for (const dir of candidateDirs) {
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
          const fullPath = path.join(dir, entry.name);
          try {
            const rawText = fs.readFileSync(fullPath, 'utf8');
            const parsed = JSON.parse(rawText);
            if (parsed && typeof parsed === 'object') {
              payloads.push({ sourcePath: fullPath, data: parsed });
            }
          } catch {
            // Skip malformed JSON files
          }
        }
      }
    } catch {
      // Ignore filesystem errors in restricted environments
    }
  }

  return payloads;
}

export function parseShippedJsonPayloads(
  payloads: Array<{ sourcePath: string; data: unknown }>
): {
  courseRoutes: CourseRoute[];
  stageRaces: StageRaceDefinition[];
  stageRacePresets: ShippedStageRacePresetEntry[];
} {
  const courseRoutes: CourseRoute[] = [];
  const stageRaces: StageRaceDefinition[] = [];
  const seenRouteIds = new Set<string>();
  const seenTourIds = new Set<string>();

  const sortedPayloads = [...payloads].sort((a, b) =>
    a.sourcePath.localeCompare(b.sourcePath)
  );

  for (const { sourcePath, data } of sortedPayloads) {
    if (!data || typeof data !== 'object') continue;
    const obj = data as Record<string, any>;

    const isStageRace =
      obj.kind === 'velopixel-stage-race' ||
      Array.isArray(obj.stages) ||
      (obj.tour && typeof obj.tour === 'object' && Array.isArray(obj.tour.stages));

    const isCourseRoute =
      isExternalEditorJson(obj) ||
      obj.kind === 'velopixel-course-route' ||
      (obj.route && typeof obj.route === 'object' && Array.isArray(obj.route.sectors)) ||
      (typeof obj.totalDistanceKm === 'number' && Array.isArray(obj.sectors));

    if (isStageRace) {
      try {
        const tour = parseStageRaceFromJson(JSON.stringify(obj));
        if (seenTourIds.has(tour.id)) continue;
        seenTourIds.add(tour.id);

        const normalizedTourCat = resolveUciRaceCategory({
          uciCategory: tour.uciCategory,
          id: tour.id,
          name: tour.name,
          stageCount: tour.stages.length,
        });
        const normalizedTour: StageRaceDefinition = {
          ...tour,
          uciCategory: normalizedTourCat,
          badgeEmoji: getTourBadgeEmoji(tour),
          stages: tour.stages.map((st, idx) => ({
            ...st,
            stageNumber: idx + 1,
            route: st.route
              ? {
                  ...st.route,
                  uciCategory: normalizedTourCat,
                  isCustom: false,
                  isGpxDefault: true,
                  sourceOrigin: 'preset',
                }
              : null,
          })),
        };
        stageRaces.push(normalizedTour);
      } catch (err) {
        console.warn(`Failed to parse shipped stage race JSON (${sourcePath}):`, err);
      }
    } else if (isCourseRoute) {
      try {
        const baseName = sourcePath
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.(route\.|gpx\.)?json$/i, '')
          .replace(/_[0-9a-f]{8}$/i, '');
        const fallbackName = baseName
          ? baseName.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim()
          : undefined;
        const parsedRoute = parseCourseRouteFromJson(JSON.stringify(obj), { fallbackName });
        const cleanId =
          parsedRoute.id &&
          !parsedRoute.id.startsWith('custom-gpx-') &&
          !parsedRoute.id.startsWith('ext-route-')
            ? parsedRoute.id
            : baseName
            ? `shipped-${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
            : parsedRoute.id;

        if (seenRouteIds.has(cleanId)) continue;
        seenRouteIds.add(cleanId);

        const shippedRoute: CourseRoute = {
          ...parsedRoute,
          id: cleanId,
          uciCategory: resolveUciRaceCategory({
            uciCategory: parsedRoute.uciCategory,
            id: cleanId,
            name: parsedRoute.name,
          }),
          isCustom: false,
          isGpxDefault: true,
          sourceOrigin: 'preset',
        };
        courseRoutes.push(shippedRoute);
      } catch (err) {
        console.warn(`Failed to parse shipped course route JSON (${sourcePath}):`, err);
      }
    }
  }

  const stageRacePresets: ShippedStageRacePresetEntry[] = stageRaces.map((tour) => ({
    id: tour.id,
    shortLabel: `${tour.name} (${tour.stages.length} ${tour.stages.length === 1 ? 'Stage' : 'Stages'})`,
    badgeEmoji: getTourBadgeEmoji(tour),
    description: tour.description || `${tour.stages.length}-stage tour`,
    recommendedDivision: inferRecommendedDivisionForTour(tour),
    preset: tour,
  }));

  return {
    courseRoutes,
    stageRaces,
    stageRacePresets,
  };
}

const discovered = parseShippedJsonPayloads(loadRawCourseJsonPayloads());

export const SHIPPED_COURSE_ROUTES: CourseRoute[] = discovered.courseRoutes;
export const SHIPPED_STAGE_RACE_PRESETS: ShippedStageRacePresetEntry[] =
  discovered.stageRacePresets;
