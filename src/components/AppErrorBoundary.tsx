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
    console.error('Chasse Patate unhandled render error:', error, info);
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
      <div className="min-h-screen w-screen bg-[#121824] text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-lg w-full pixel-box-navy overflow-hidden shadow-2xl">
          <div className="racing-stripe-bar" />
          <div className="p-6 space-y-4">
            <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-widest">
              ★ RECOVERY MODE ★
            </div>
            <h1 className="font-pixel text-2xl text-[#FFD700]">
              CHASSE PATATE ENCOUNTERED AN ERROR
            </h1>
            <p className="font-mono text-sm text-slate-300 leading-relaxed">
              A startup or rendering error prevented the screen from loading—most often caused by stale saved course or session data in browser storage.
            </p>
            <div className="p-3 bg-[#121824] text-[#FFD700] font-mono text-xs border-2 border-[#2C3B59] overflow-x-auto">
              {this.state.error.message || 'Unknown application error'}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="pixel-btn text-xs font-pixel py-2 px-3 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer"
              >
                RETRY RENDER
              </button>
              <button
                type="button"
                onClick={this.handleClearActiveCacheAndReload}
                className="pixel-btn text-xs font-pixel py-2 px-3 bg-[#00E5FF] hover:bg-[#5CEFFF] text-[#121824] font-bold cursor-pointer"
              >
                CLEAR COURSE CACHE &amp; RELOAD
              </button>
              <button
                type="button"
                onClick={this.handleResetAllSavedDataAndReload}
                className="pixel-btn text-xs font-pixel py-2 px-3 bg-[#E52521] hover:bg-[#F43F3B] text-white font-bold cursor-pointer"
              >
                RESET ALL SAVED DATA
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
