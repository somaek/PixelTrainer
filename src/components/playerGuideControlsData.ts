/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface QuickControlRow {
  /** Keycap tokens rendered side by side (joined visually with '+' or '/'). */
  keys: readonly string[];
  /** Optional separator between key tokens (defaults to ' + '). */
  joiner?: ' + ' | ' / ';
  /** Short action label. */
  action: string;
  /** Brief detail or condition note. */
  note?: string;
}

export interface QuickControlGroup {
  id: string;
  title: string;
  contextHint?: string;
  accent: 'gold' | 'cyan' | 'emerald' | 'purple' | 'slate';
  rows: readonly QuickControlRow[];
}

export const QUICK_CONTROL_GROUPS: readonly QuickControlGroup[] = [
  {
    id: 'playback-ui',
    title: 'Playback & UI',
    accent: 'gold',
    rows: [
      { keys: ['Space'], action: 'Start / Pause & Resume', note: 'Starts from Title Screen' },
      { keys: ['P', 'Esc'], joiner: ' / ', action: 'Pause Menu / Close Modal' },
      { keys: ['H'], action: 'Toggle HUD Overlays', note: 'Clean broadcast view' },
      { keys: ['G'], action: 'Toggle Mini-Map' },
      { keys: ['L'], action: 'Standings & Classifications', note: 'Non-Group Ride' },
    ],
  },
  {
    id: 'riding-braking',
    title: 'Riding, Lane & Braking',
    accent: 'emerald',
    rows: [
      { keys: ['←', '→'], joiner: ' / ', action: 'Step Left / Right Lane', note: '45s hold; opposite centers' },
      { keys: ['Hold B'], action: 'Feathered Brakes', note: 'Ramps smoothly firmer' },
      { keys: ['O'], action: 'Rotate Off the Front', note: 'Press again to merge early' },
      { keys: ['Y'], action: 'Yell to Share Pulls' },
      { keys: ['↑'], action: '+25W Manual Target', note: 'Sim mode only' },
    ],
  },
  {
    id: 'race-orders',
    title: 'Race Team Orders',
    contextHint: 'Active in team races',
    accent: 'gold',
    rows: [
      { keys: ['1'], action: 'Sit In', note: 'Conserve W′ in the wheels' },
      { keys: ['2'], action: 'Pace', note: 'Steady threshold pulls' },
      { keys: ['3'], action: 'Lead Out', note: 'High-tempo train / bridge' },
      { keys: ['4'], action: 'Break', note: 'Send teammate up the road' },
      {
        keys: ['5'],
        action: 'Form Sprint Train',
        note: 'Or toggle Domestique Pilot',
      },
      { keys: ['6'], action: 'Full-Gas Sprint Train', note: 'Non-solo races' },
    ],
  },
  {
    id: 'group-chaingang',
    title: 'Chaingang & Group Ride',
    contextHint: 'Overrides 1–6 in workouts',
    accent: 'cyan',
    rows: [
      { keys: ['1'], action: 'Chaingang: Endurance (Z2)', note: 'Group Ride: Warmup' },
      { keys: ['2'], action: 'Chaingang: Tempo (Z3/SS)', note: 'Group Ride: Easy Z2 (75%)' },
      { keys: ['3'], action: 'Chaingang: Smashfest (Z4)', note: 'Group Ride: Tempo (90%)' },
      { keys: ['4'], action: 'Group Ride: Threshold (100%)' },
      { keys: ['5'], action: 'Chaingang: Regroup', note: 'Group Ride: TTT (115%)' },
      { keys: ['6'], action: 'Chaingang: Roll', note: 'Resume rotation' },
    ],
  },
  {
    id: 'training-erg',
    title: 'Career Training & ERG',
    contextHint: 'Structured & ERG sessions',
    accent: 'purple',
    rows: [
      { keys: ['E'], action: 'Cycle Training Control Mode', note: 'Career training (non-recon)' },
      { keys: [',', '.'], joiner: ' / ', action: '−5W / +5W Target Watts', note: 'Workout, ERG, Bot-ERG, Team Bus & manual sim' },
      { keys: ['[', ']'], joiner: ' / ', action: 'Previous / Next Interval', note: 'Structured workouts' },
    ],
  },
  {
    id: 'cameras-world',
    title: 'Cameras & World',
    accent: 'cyan',
    rows: [
      { keys: ['C', 'Shift + C'], joiner: ' / ', action: 'Cycle 5 Cameras', note: 'Chase, FP, Rear, Side (2.5D), Heli' },
      { keys: ['Hold ↓'], action: 'Look Back' },
      { keys: ['T', 'M'], joiner: ' / ', action: 'Cycle Terrain Colors', note: 'Satellite / Blended / Vertex' },
      { keys: ['W'], action: 'Cycle Sky & Weather', note: 'Live + 6 presets' },
      { keys: ['N'], action: 'Toggle 3D Name Tags' },
    ],
  },
  {
    id: 'elevation-trainer',
    title: 'Elevation & Smart Trainer',
    accent: 'emerald',
    rows: [
      { keys: ['+', '=', 'Z'], joiner: ' / ', action: 'Zoom Elevation In' },
      { keys: ['-', '_', 'X'], joiner: ' / ', action: 'Zoom Elevation Out' },
      { keys: ['0'], action: 'Reset Elevation Zoom', note: 'Full course view' },
      { keys: ['K'], action: 'Mark Manual .FIT Lap', note: 'Trainer connected' },
    ],
  },
  {
    id: 'overlays-diagnostics',
    title: 'Overlays & Diagnostics',
    contextHint: 'Visual telemetry & debug',
    accent: 'slate',
    rows: [
      { keys: ['V'], action: 'Toggle 3D Draft Cone' },
      { keys: ['D'], action: 'Toggle Paceline Debug', note: 'Working lanes & states' },
      { keys: ['F'], action: 'Toggle FPS Counter' },
      { keys: ['Shift + V'], action: 'Toggle Pack Solver', note: 'V1 / V2' },
      { keys: ['Shift + D'], action: 'Cycle Racing Line Debug', note: 'Off / Tracking / Corridor' },
      { keys: ['Shift + F'], action: 'Toggle Perf Profiler' },
    ],
  },
];
