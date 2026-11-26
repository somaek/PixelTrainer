/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { CourseRoute, RouteTheme } from '../game/types.ts';
import { PRESET_ROUTES } from '../game/track.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
import { formatStartFinishSummary, formatSummitFinishHighlight } from '../game/gpxLocation.ts';
import { buildMultiLapRoute, detectGpxLoop, MAX_GPX_LAPS } from '../game/gpxParser.ts';
import { soundManager } from '../game/audio.ts';

interface RouteSelectStepModalProps {
  isOpen: boolean;
  selectedRoute: CourseRoute;
  savedRoutes: CourseRoute[];
  onSelectRoute: (route: CourseRoute) => void;
  onOpenRouteBuilder: () => void;
  onEditRoute: (route: CourseRoute) => void;
  onDeleteSavedRoute: (routeId: string) => void;
  onBack: () => void;
  onNext: () => void;
  isWizard?: boolean;
  wizardBadgeLabel?: string;
  wizardNextLabel?: string;
  backLabel?: string;
}

type DirectoryFilter = 'all' | 'saved' | 'gpx' | 'classic';

function summarizeSurfaces(route: CourseRoute): string {
  const set = new Set<string>();
  for (const s of route.sectors) {
    if (s.roadType === 'cobbles') set.add('Cobbles');
    else if (s.roadType === 'sterrato') set.add('Sterrato');
    else set.add('Tarmac');
  }
  return Array.from(set).join(', ');
}

function summarizeThemes(route: CourseRoute): string {
  const labels: Record<RouteTheme, string> = {
    classic: 'Classic',
    alpine: 'Alpine',
    ardennes: 'Ardennes',
    roubaix: 'Roubaix',
    strade: 'Strade',
    coastal: 'Coastal',
    kyushu: 'Kyushu Fall',
    gyeongnam: 'Gyeongnam Coast',
    croatia: 'Croatia Adriatic',
    poyang: 'Poyang Lake',
    poland: 'Poland Tatras',
    france: 'France TDFF',
  };
  const set = new Set<string>();
  for (const s of route.sectors) {
    const t = s.theme || route.theme;
    if (t && labels[t]) set.add(labels[t]);
  }
  if (set.size === 0 && route.theme && labels[route.theme]) {
    set.add(labels[route.theme]);
  }
  return Array.from(set).join(', ');
}

export const RouteSelectStepModal: React.FC<RouteSelectStepModalProps> = ({
  isOpen,
  selectedRoute,
  savedRoutes,
  onSelectRoute,
  onOpenRouteBuilder,
  onEditRoute,
  onDeleteSavedRoute,
  onBack,
  onNext,
  isWizard = true,
  wizardBadgeLabel,
  wizardNextLabel,
  backLabel,
}) => {
  const [filter, setFilter] = useState<DirectoryFilter>('all');

  const activeCustomIncluded = useMemo(() => {
    const list = [...savedRoutes];
    if (
      selectedRoute.isCustom &&
      !list.some((r) => r.id === selectedRoute.id)
    ) {
      list.unshift(selectedRoute);
    }
    return list;
  }, [savedRoutes, selectedRoute]);

  const sections = useMemo(() => {
    const result: Array<{
      id: string;
      title: string;
      routes: CourseRoute[];
      allowEdit: boolean;
      allowDelete: boolean;
    }> = [];

    if ((filter === 'all' || filter === 'saved') && activeCustomIncluded.length > 0) {
      result.push({
        id: 'saved',
        title: `Saved Custom Routes (${activeCustomIncluded.length})`,
        routes: activeCustomIncluded,
        allowEdit: true,
        allowDelete: true,
      });
    }

    if (filter === 'all' || filter === 'gpx') {
      result.push({
        id: 'gpx',
        title: `Official GPX Stages (${DEFAULT_GPX_ROUTES.length})`,
        routes: DEFAULT_GPX_ROUTES,
        allowEdit: true,
        allowDelete: false,
      });
    }

    if (filter === 'all' || filter === 'classic') {
      result.push({
        id: 'classic',
        title: `Arcade Reference Courses (${PRESET_ROUTES.length})`,
        routes: PRESET_ROUTES,
        allowEdit: false,
        allowDelete: false,
      });
    }

    return result;
  }, [filter, activeCustomIncluded]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
      <div className="max-w-5xl w-full pixel-box p-5 sm:p-6 bg-[#fff8e7] relative z-10 shadow-2xl my-auto">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-amber-950/30 mb-4">
          <div>
            <div className="font-pixel text-xs text-amber-800 uppercase tracking-widest">
              {wizardBadgeLabel || (isWizard ? '★ SINGLE RACE · STEP 2: SELECT COURSE ★' : 'STAGE DIRECTORY & GPX STUDIO')}
            </div>
            <h2 className="font-pixel text-[19px] sm:text-[22px] text-amber-950">
              {isWizard ? 'SELECT OR CUSTOMIZE A COURSE' : 'SELECT ACTIVE ROUTE'}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onOpenRouteBuilder();
            }}
            className="pixel-btn text-[13px] py-2 px-3.5 bg-amber-500 hover:bg-amber-400 text-stone-950 font-bold flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap shrink-0"
          >
            <span>🗺️</span>
            <span>GPX ROUTE BUILDER &amp; GITHUB</span>
          </button>
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 mb-4">
          {(
            [
              { id: 'all', label: 'All Courses' },
              { id: 'saved', label: `Saved Custom (${activeCustomIncluded.length})` },
              { id: 'gpx', label: `Official GPX (${DEFAULT_GPX_ROUTES.length})` },
              { id: 'classic', label: `Reference (${PRESET_ROUTES.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 text-[13px] font-mono font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                filter === tab.id
                  ? 'bg-amber-950 text-amber-100 border-amber-950'
                  : 'bg-white text-stone-700 border-stone-400 hover:border-amber-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Grouped Route Cards */}
        <div className="space-y-5 mb-5 max-h-[54vh] overflow-y-auto pr-1">
          {sections.length === 0 ? (
            <div className="bg-white border-2 border-stone-300 p-8 text-center font-mono text-sm text-stone-600 space-y-3">
              <div>No saved custom routes yet.</div>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRouteBuilder();
                }}
                className="pixel-btn text-[13px] py-1.5 px-3 bg-amber-500 hover:bg-amber-400 text-stone-950 font-bold cursor-pointer"
              >
                Import from GitHub or GPX File
              </button>
            </div>
          ) : (
            sections.map((section) => (
              <div key={section.id} className="space-y-2.5">
                <div className="font-pixel text-xs text-amber-900 uppercase tracking-wider border-b border-amber-900/20 pb-1">
                  {section.title}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {section.routes.map((route) => {
                    const isSelected = route.id === selectedRoute.id;
                    const surfaceSummary = summarizeSurfaces(route);
                    const themeSummary = summarizeThemes(route);
                    const startFinish = formatStartFinishSummary(route);
                    const summitHighlight = formatSummitFinishHighlight(route);

                    return (
                      <div
                        key={route.id}
                        onClick={() => {
                          soundManager.playClick();
                          onSelectRoute(route);
                        }}
                        className={`pixel-box-sm p-3.5 text-left transition-all cursor-pointer flex flex-col justify-between ${
                          isSelected
                            ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                            : 'bg-white hover:bg-amber-50 border-2 border-stone-400 hover:border-amber-900 shadow-sm'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <span className="font-pixel text-[15px] text-stone-900 leading-tight">
                              {route.name}
                            </span>
                            {isSelected && (
                              <span className="text-[11px] font-pixel px-1.5 py-0.5 bg-emerald-700 text-white shrink-0">
                                ACTIVE ✓
                              </span>
                            )}
                          </div>

                          {(startFinish || summitHighlight) && (
                            <div className="font-mono text-xs font-bold mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                              {startFinish && (
                                <span className="text-amber-950">{startFinish}</span>
                              )}
                              {summitHighlight && (
                                <span className="text-rose-800">▲ {summitHighlight}</span>
                              )}
                            </div>
                          )}

                          {/* Clean Unboxed Metadata */}
                          <div className="font-mono text-xs text-stone-600 mb-2 tabular-nums">
                            <span>{route.isCustom ? 'Saved GPX' : route.isGpxDefault ? 'Official GPX · 250m' : 'Arcade Course'}</span>
                            {(route.isLoop || detectGpxLoop(route).isLoop) && (
                              <>
                                <span className="mx-1.5 text-stone-400">·</span>
                                <span className="font-bold text-emerald-800">
                                  {route.lapCount && route.lapCount > 1 ? `Loop (${route.lapCount} Laps)` : 'Loop Circuit'}
                                </span>
                              </>
                            )}
                            <span className="mx-1.5 text-stone-400">·</span>
                            <span>{route.sectors.length} segments</span>
                            {surfaceSummary && (
                              <>
                                <span className="mx-1.5 text-stone-400">·</span>
                                <span>{surfaceSummary}</span>
                              </>
                            )}
                            {themeSummary && (
                              <>
                                <span className="mx-1.5 text-stone-400">·</span>
                                <span>{themeSummary}</span>
                              </>
                            )}
                          </div>

                          <p className="font-mono text-[13px] text-stone-600 leading-snug line-clamp-2 mb-3">
                            {route.description}
                          </p>
                        </div>

                        <div className="pt-2 border-t border-amber-900/20 flex items-center justify-between gap-2 font-mono text-[13px]">
                          <div className="flex items-center gap-3 tabular-nums">
                            <span className="font-bold text-amber-950">
                              {route.totalDistanceKm} km
                            </span>
                            <span className="text-emerald-800 font-semibold">
                              +{route.totalAscentMeters}m D+
                            </span>
                            <span className="text-stone-500">
                              Max {(route.maxGradient * 100).toFixed(0)}%
                            </span>
                          </div>

                          {(section.allowEdit || section.allowDelete) && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              {section.allowEdit && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    soundManager.playClick();
                                    onEditRoute(route);
                                  }}
                                  className="px-2 py-1 text-xs font-bold bg-amber-100 hover:bg-amber-300 text-amber-950 border border-amber-800/50 whitespace-nowrap cursor-pointer"
                                >
                                  {route.isCustom ? 'Edit Segments' : 'Customize Copy'}
                                </button>
                              )}
                              {section.allowDelete && savedRoutes.some((r) => r.id === route.id) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    soundManager.playClick();
                                    onDeleteSavedRoute(route.id);
                                  }}
                                  className="px-2 py-1 text-xs font-bold bg-red-50 hover:bg-red-100 text-red-800 border border-red-300 whitespace-nowrap cursor-pointer"
                                  title="Delete saved route"
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Selected Route Highlights Strip */}
        <div className="pixel-box-sm p-3 bg-amber-100/90 border-2 border-amber-900/30 flex flex-col sm:flex-row items-center justify-between gap-2 text-[13px] font-mono mb-4 tabular-nums">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-pixel text-xs text-amber-900">SELECTED STAGE:</span>
            <span className="font-bold text-stone-900">{selectedRoute.name}</span>
            {formatStartFinishSummary(selectedRoute) && (
              <span className="text-amber-950 font-semibold">
                · {formatStartFinishSummary(selectedRoute)}
              </span>
            )}
            {formatSummitFinishHighlight(selectedRoute) && (
              <span className="text-rose-800 font-bold">
                · ▲ {formatSummitFinishHighlight(selectedRoute)}
              </span>
            )}
            <span className="text-stone-600">
              ({selectedRoute.totalDistanceKm} km · +{selectedRoute.totalAscentMeters}m · {selectedRoute.sectors.length} segments)
            </span>
          </div>

          {detectGpxLoop(selectedRoute).isLoop || selectedRoute.isLoop ? (
            <div
              data-testid="route-select-loop-laps"
              className="flex items-center gap-1.5 shrink-0 bg-white/80 border border-amber-900/40 px-2 py-1"
            >
              <span className="font-pixel text-[10px] text-emerald-900 uppercase">LOOP LAPS</span>
              <button
                type="button"
                data-testid="route-select-laps-dec"
                onClick={() => {
                  soundManager.playClick();
                  onSelectRoute(buildMultiLapRoute(selectedRoute, Math.max(1, (selectedRoute.lapCount || 1) - 1)));
                }}
                disabled={(selectedRoute.lapCount || 1) <= 1}
                className="w-6 h-6 bg-amber-200 hover:bg-amber-300 disabled:opacity-40 text-amber-950 font-bold border border-amber-900/50 cursor-pointer"
              >
                −
              </button>
              <span
                data-testid="route-select-laps-value"
                className="min-w-[1.8rem] text-center font-bold text-amber-950"
              >
                {selectedRoute.lapCount || 1}
              </span>
              <button
                type="button"
                data-testid="route-select-laps-inc"
                onClick={() => {
                  soundManager.playClick();
                  onSelectRoute(buildMultiLapRoute(selectedRoute, Math.min(MAX_GPX_LAPS, (selectedRoute.lapCount || 1) + 1)));
                }}
                disabled={(selectedRoute.lapCount || 1) >= MAX_GPX_LAPS}
                className="w-6 h-6 bg-amber-200 hover:bg-amber-300 disabled:opacity-40 text-amber-950 font-bold border border-amber-900/50 cursor-pointer"
              >
                +
              </button>
            </div>
          ) : (
            <span className="text-[13px] text-emerald-800 font-semibold whitespace-nowrap">
              {selectedRoute.isCustom ? 'Saved Custom Route' : 'Official Preset Course'}
            </span>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between pt-3 border-t-2 border-amber-950/30">
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onBack();
            }}
            className="pixel-btn text-sm py-2 px-4 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <span>←</span>
            <span>{backLabel || (isWizard ? 'BACK TO RIDER' : 'CLOSE')}</span>
          </button>

          {isWizard && (
            <button
              type="button"
              data-testid="route-select-next-btn"
              onClick={() => {
                soundManager.playClick();
                onNext();
              }}
              className="pixel-btn text-sm py-2 px-5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 cursor-pointer shadow-md whitespace-nowrap"
            >
              <span>{wizardNextLabel || 'CONTINUE TO RACE TYPE'}</span>
              <span>→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
