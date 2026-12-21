/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { CourseRoute, RouteTheme } from '../game/types.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
import { formatStartFinishSummary, formatSummitFinishHighlight } from '../game/gpxLocation.ts';
import { buildMultiLapRoute, detectGpxLoop, MAX_GPX_LAPS } from '../game/gpxParser.ts';
import { soundManager } from '../game/audio.ts';
import { getUciCategoryMeta, resolveUciRaceCategory } from '../game/uciCategories.ts';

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

type DirectoryFilter = 'all' | 'saved' | 'gpx';

function summarizeSurfaces(route: CourseRoute): string {
  const set = new Set<string>();
  for (const s of route.sectors) {
    if (s.roadType === 'cobbles') set.add('Cobbles');
    else if (s.roadType === 'ribinou') set.add('Ribinou');
    else if (s.roadType === 'sterrato') set.add('Sterrato');
    else set.add('Tarmac');
  }
  return Array.from(set).join(', ');
}

function summarizeThemes(route: CourseRoute): string {
  const labels: Record<RouteTheme, string> = {
    alpine: 'Alpine',
    'northern-classics': 'Northern Classics',
    'french-countryside': 'French Countryside',
    tuscany: 'Tuscany',
    mediterranean: 'Mediterranean',
    arid: 'Arid Scrubland',
    desert: 'Desert',
    'east-asia': 'East Asia',
    nordic: 'Nordic',
    city: 'City Circuit',
    'alpine-foothills': 'Alpine Foothills',
    'front-range': 'Front Range',
    ardennes: 'Ardennes',
    classic: 'Classic',
    roubaix: 'Roubaix',
    strade: 'Strade',
    coastal: 'Coastal',
    kyushu: 'Kyushu Fall',
    gyeongnam: 'Gyeongnam Coast',
    croatia: 'Croatia Adriatic',
    poyang: 'Poyang Lake',
    poland: 'Poland Tatras',
    france: 'France TDFF',
    middleeast: 'Desert',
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

    if ((filter === 'all' || filter === 'gpx') && DEFAULT_GPX_ROUTES.length > 0) {
      result.push({
        id: 'gpx',
        title: `Base Game Courses (${DEFAULT_GPX_ROUTES.length})`,
        routes: DEFAULT_GPX_ROUTES,
        allowEdit: true,
        allowDelete: false,
      });
    }

    return result;
  }, [filter, activeCustomIncluded]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="max-w-5xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto text-slate-100">
        <div className="racing-stripe-bar" />
        <div className="p-5 sm:p-6">
          {/* Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-[#2C3B59] mb-4">
            <div>
              <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-widest">
                {wizardBadgeLabel || (isWizard ? '★ SINGLE RACE · STEP 2: SELECT COURSE ★' : 'STAGE DIRECTORY & GPX STUDIO')}
              </div>
              <h2 className="font-pixel text-[19px] sm:text-[22px] text-[#FFD700]">
                {isWizard ? 'SELECT OR CUSTOMIZE A COURSE' : 'SELECT ACTIVE ROUTE'}
              </h2>
            </div>

            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onOpenRouteBuilder();
              }}
              className="pixel-btn text-[13px] py-2 px-3.5 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap shrink-0"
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
                { id: 'gpx', label: `Base Courses (${DEFAULT_GPX_ROUTES.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-[13px] font-mono font-bold border-2 whitespace-nowrap cursor-pointer transition-colors ${
                  filter === tab.id
                    ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                    : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Grouped Route Cards */}
          <div className="space-y-5 mb-5 max-h-[54vh] overflow-y-auto pr-1">
            {sections.length === 0 ? (
              <div className="bg-[#121824] border-2 border-[#2C3B59] p-8 text-center font-mono text-sm text-slate-300 space-y-3">
                <div>No saved custom routes yet.</div>
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRouteBuilder();
                  }}
                  className="pixel-btn text-[13px] py-1.5 px-3 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer"
                >
                  Import from GitHub or GPX File
                </button>
              </div>
            ) : (
              sections.map((section) => (
                <div key={section.id} className="space-y-2.5">
                  <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-wider border-b border-[#2C3B59] pb-1">
                    {section.title}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {section.routes.map((route) => {
                      const isSelected = route.id === selectedRoute.id;
                      const surfaceSummary = summarizeSurfaces(route);
                      const themeSummary = summarizeThemes(route);
                      const startFinish = formatStartFinishSummary(route);
                      const summitHighlight = formatSummitFinishHighlight(route);
                      const uciMeta = getUciCategoryMeta(
                        resolveUciRaceCategory({
                          uciCategory: route.uciCategory,
                          id: route.id,
                          name: route.name,
                        }),
                        { isStageRace: false }
                      );

                      return (
                        <div
                          key={route.id}
                          onClick={() => {
                            soundManager.playClick();
                            onSelectRoute(route);
                          }}
                          className={`p-3.5 text-left transition-all cursor-pointer flex flex-col justify-between ${
                            isSelected
                              ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                              : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/80 shadow-[2px_2px_0px_#070B14]'
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2 mb-1">
                              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className={`font-pixel text-[14px] leading-tight ${isSelected ? 'text-[#FFD700]' : 'text-white'}`}>
                                  {route.name}
                                </span>
                                <span
                                  className={`text-[10px] font-mono font-bold px-1.5 py-0.5 border shrink-0 whitespace-nowrap ${uciMeta.badgeClass}`}
                                >
                                  {uciMeta.uciCode}
                                </span>
                              </div>
                              {isSelected && (
                                <span className="text-[11px] font-pixel px-1.5 py-0.5 bg-[#FFD700] text-[#121824] font-bold shrink-0">
                                  ACTIVE ✓
                                </span>
                              )}
                            </div>

                            {(startFinish || summitHighlight) && (
                              <div className="font-mono text-xs font-bold mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                                {startFinish && (
                                  <span className="text-[#00E5FF]">{startFinish}</span>
                                )}
                                {summitHighlight && (
                                  <span className="text-[#FF8C00]">▲ {summitHighlight}</span>
                                )}
                              </div>
                            )}

                            {/* Clean Unboxed Metadata */}
                            <div className="font-mono text-xs text-slate-400 mb-2 tabular-nums">
                              <span>{route.isCustom ? 'Saved GPX' : route.isGpxDefault ? 'Official GPX · 250m' : 'Arcade Course'}</span>
                              {(route.isLoop || detectGpxLoop(route).isLoop) && (
                                <>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                  <span className="font-bold text-emerald-400">
                                    {route.lapCount && route.lapCount > 1 ? `Loop (${route.lapCount} Laps)` : 'Loop Circuit'}
                                  </span>
                                </>
                              )}
                              <span className="mx-1.5 text-slate-600">·</span>
                              <span>{route.sectors.length} segments</span>
                              {surfaceSummary && (
                                <>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                  <span>{surfaceSummary}</span>
                                </>
                              )}
                              {themeSummary && (
                                <>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                  <span>{themeSummary}</span>
                                </>
                              )}
                            </div>

                            <p className="font-mono text-[13px] text-slate-300 leading-snug line-clamp-2 mb-3">
                              {route.description}
                            </p>
                          </div>

                          <div className="pt-2 border-t border-[#2C3B59] flex items-center justify-between gap-2 font-mono text-[13px]">
                            <div className="flex items-center gap-3 tabular-nums">
                              <span className="font-bold text-[#00E5FF]">
                                {route.totalDistanceKm} km
                              </span>
                              <span className="text-emerald-400 font-semibold">
                                +{route.totalAscentMeters}m D+
                              </span>
                              <span className="text-slate-400">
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
                                    className="px-2 py-1 text-xs font-bold bg-[#1A2234] hover:bg-[#2F3E5E] text-[#FFD700] border border-[#3A4D73] whitespace-nowrap cursor-pointer"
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
                                    className="px-2 py-1 text-xs font-bold bg-[#E52521]/20 hover:bg-[#E52521]/40 text-red-300 border border-[#E52521]/60 whitespace-nowrap cursor-pointer"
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
          <div className="p-3 bg-[#121824] border-2 border-[#2C3B59] shadow-[2px_2px_0px_#070B14] flex flex-col sm:flex-row items-center justify-between gap-2 text-[13px] font-mono mb-4 tabular-nums">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-pixel text-xs text-[#FFD700]">SELECTED STAGE:</span>
              <span className="font-bold text-white">{selectedRoute.name}</span>
              {formatStartFinishSummary(selectedRoute) && (
                <span className="text-[#00E5FF] font-semibold">
                  · {formatStartFinishSummary(selectedRoute)}
                </span>
              )}
              {formatSummitFinishHighlight(selectedRoute) && (
                <span className="text-[#FF8C00] font-bold">
                  · ▲ {formatSummitFinishHighlight(selectedRoute)}
                </span>
              )}
              <span className="text-slate-400">
                ({selectedRoute.totalDistanceKm} km · +{selectedRoute.totalAscentMeters}m · {selectedRoute.sectors.length} segments)
              </span>
            </div>

            {detectGpxLoop(selectedRoute).isLoop || selectedRoute.isLoop ? (
              <div
                data-testid="route-select-loop-laps"
                className="flex items-center gap-1.5 shrink-0 bg-[#1A2234] border border-[#2C3B59] px-2 py-1"
              >
                <span className="font-pixel text-[10px] text-[#00E5FF] uppercase">LOOP LAPS</span>
                <button
                  type="button"
                  data-testid="route-select-laps-dec"
                  onClick={() => {
                    soundManager.playClick();
                    onSelectRoute(buildMultiLapRoute(selectedRoute, Math.max(1, (selectedRoute.lapCount || 1) - 1)));
                  }}
                  disabled={(selectedRoute.lapCount || 1) <= 1}
                  className="w-6 h-6 bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-40 text-[#FFD700] font-bold border border-[#3A4D73] cursor-pointer"
                >
                  −
                </button>
                <span
                  data-testid="route-select-laps-value"
                  className="min-w-[1.8rem] text-center font-bold text-white"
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
                  className="w-6 h-6 bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-40 text-[#FFD700] font-bold border border-[#3A4D73] cursor-pointer"
                >
                  +
                </button>
              </div>
            ) : (
              <span className="text-[13px] text-emerald-400 font-semibold whitespace-nowrap">
                {selectedRoute.isCustom ? 'Saved Custom Route' : 'Official Preset Course'}
              </span>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-between pt-3 border-t-2 border-[#2C3B59]">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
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
                className="pixel-btn text-sm py-2 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold flex items-center gap-1.5 cursor-pointer shadow-md whitespace-nowrap"
              >
                <span>{wizardNextLabel || 'CONTINUE TO RACE TYPE'}</span>
                <span>→</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
