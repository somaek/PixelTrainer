/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

const RECOVERABLE_STORAGE_KEYS = [
  'velopixel_custom_route',
  'velopixel_fit_backup_v1',
  'velopixel_split_race_v2',
  'velopixel_stage_race_mens_v1',
  'velopixel_stage_race_womens_v1',
  'velopixel_saved_rides_v1',
  'velopixel_saved_routes_v1',
  'velopixel_stage_team_v1',
  'velopixel_womens_stage_team_v1',
  'velopixel_group_ride_v1',
  'velopixel_womens_group_ride_v1',
  'velopixel_player_rider',
  'velopixel_womens_player_rider',
  'velopixel_tour_division_v1',
];

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  public state: AppErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  public componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('VeloPixel unhandled render error:', error, info);
  }

  private handleRetry = () => {
    this.setState({ error: null });
  };

  private handleClearActiveCacheAndReload = () => {
    try {
      localStorage.removeItem('velopixel_custom_route');
      localStorage.removeItem('velopixel_fit_backup_v1');
      localStorage.removeItem('velopixel_split_race_v2');
    } catch {}
    window.location.reload();
  };

  private handleResetAllSavedDataAndReload = () => {
    try {
      for (const key of RECOVERABLE_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    } catch {}
    window.location.reload();
  };

  public render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen w-screen bg-[#2b1810] text-stone-900 flex items-center justify-center p-4">
        <div className="max-w-lg w-full pixel-box p-6 bg-[#fff8e7] shadow-2xl space-y-4">
          <div className="font-pixel text-xs text-rose-800 uppercase tracking-widest">
            ★ RECOVERY MODE ★
          </div>
          <h1 className="font-pixel text-2xl text-amber-950">
            VELOPIXEL ENCOUNTERED AN ERROR
          </h1>
          <p className="font-mono text-sm text-stone-700 leading-relaxed">
            A startup or rendering error prevented the screen from loading—most often caused by stale saved course or session data in browser storage.
          </p>
          <div className="p-3 bg-stone-900 text-amber-200 font-mono text-xs border-2 border-amber-950 overflow-x-auto">
            {this.state.error.message || 'Unknown application error'}
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="pixel-btn text-xs font-pixel py-2 px-3 bg-amber-400 hover:bg-amber-300 text-stone-950 font-bold cursor-pointer"
            >
              RETRY RENDER
            </button>
            <button
              type="button"
              onClick={this.handleClearActiveCacheAndReload}
              className="pixel-btn text-xs font-pixel py-2 px-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
            >
              CLEAR COURSE CACHE &amp; RELOAD
            </button>
            <button
              type="button"
              onClick={this.handleResetAllSavedDataAndReload}
              className="pixel-btn text-xs font-pixel py-2 px-3 bg-rose-700 hover:bg-rose-600 text-white font-bold cursor-pointer"
            >
              RESET ALL SAVED DATA
            </button>
          </div>
        </div>
      </div>
    );
  }
}
