/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PackTuningConfig } from '../game/packTuningConfig.ts';

export interface TuningSliderDef {
  key: keyof PackTuningConfig;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  decimals: number;
}

export interface TuningGroupDef {
  id: 'cornering' | 'spacing' | 'drafting';
  title: string;
  items: readonly TuningSliderDef[];
}

export const PACK_TUNING_GROUPS: readonly TuningGroupDef[] = [
  {
    id: 'cornering',
    title: 'Cornering',
    items: [
      { key: 'cornerGripDryTarmac', label: 'Dry tarmac grip μ', min: 0.45, max: 1.15, step: 0.01, unit: '', decimals: 2 },
      { key: 'cornerTrafficCautionPenalty', label: 'Slower in company', min: 0.0, max: 0.25, step: 0.005, unit: '', decimals: 3 },
      { key: 'cornerTrafficScanDistM', label: 'Company within', min: 1.5, max: 9.0, step: 0.25, unit: 'm', decimals: 2 },
      { key: 'cornerComfortDecelMps2', label: 'Comfort decel', min: 1.0, max: 5.0, step: 0.1, unit: 'm/s²', decimals: 1 },
      { key: 'cornerFollowDecelMps2', label: 'Follow-gap decel', min: 1.5, max: 6.0, step: 0.1, unit: 'm/s²', decimals: 1 },
      { key: 'cornerMaxBrakeDryMps2', label: 'Max dry brake', min: 2.5, max: 9.0, step: 0.1, unit: 'm/s²', decimals: 1 },
      { key: 'cornerCorridorLateralM', label: 'Brake corridor width', min: 0.3, max: 1.4, step: 0.05, unit: 'm', decimals: 2 },
      { key: 'cornerApexLeadBaseSec', label: 'Apex lookahead', min: 0.15, max: 1.6, step: 0.05, unit: 's', decimals: 2 },
      { key: 'cornerLookaheadMidM', label: 'Bend seen ahead', min: 15, max: 80, step: 1, unit: 'm', decimals: 0 },
      { key: 'bendCompressionStrength', label: 'Bend file compression', min: 0.0, max: 0.95, step: 0.05, unit: '', decimals: 2 },
      { key: 'racingLineAdherence', label: 'Racing line pull', min: 0.1, max: 1.2, step: 0.04, unit: '', decimals: 2 },
      { key: 'cornerExitSepLatM', label: 'Exit lateral buffer', min: 0.45, max: 1.5, step: 0.05, unit: 'm', decimals: 2 },
    ],
  },
  {
    id: 'spacing',
    title: 'Spacing & Passing',
    items: [
      { key: 'minLongM', label: 'Min long spacing', min: 1.5, max: 3.2, step: 0.05, unit: 'm', decimals: 2 },
      { key: 'hardCoreLatM', label: 'Hard core lateral', min: 0.3, max: 0.85, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'softBufferLatM', label: 'Soft buffer lateral', min: 0.45, max: 1.25, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'passingClearanceLatM', label: 'Passing clearance', min: 0.55, max: 1.5, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'wheelClaimContentionPenalty', label: 'Wheel-claim spacing', min: 0.0, max: 1.0, step: 0.04, unit: '', decimals: 2 },
      { key: 'roadEdgeMarginM', label: 'Kept off the edge', min: 0.25, max: 1.4, step: 0.05, unit: 'm', decimals: 2 },
      { key: 'maxLaneVelMps', label: 'Max lateral speed', min: 0.5, max: 2.8, step: 0.05, unit: 'm/s', decimals: 2 },
      { key: 'maxLatAccelMps2', label: 'Max lateral accel', min: 0.8, max: 4.5, step: 0.1, unit: 'm/s²', decimals: 1 },
      { key: 'calmLaneVelMps', label: 'Calm lane speed', min: 0.1, max: 1.0, step: 0.02, unit: 'm/s', decimals: 2 },
      { key: 'calmSteerGain', label: 'Calm steer gain', min: 0.3, max: 2.2, step: 0.05, unit: '', decimals: 2 },
      { key: 'blockedConeAheadM', label: 'Blocked cone ahead', min: 0.9, max: 3.5, step: 0.05, unit: 'm', decimals: 2 },
      { key: 'surgeSlipMaxBiasM', label: 'Surge-to-Slip bias', min: 0.3, max: 2.2, step: 0.05, unit: 'm', decimals: 2 },
    ],
  },
  {
    id: 'drafting',
    title: 'Drafting & Files',
    items: [
      { key: 'wakePeak', label: 'Single wake peak', min: 0.2, max: 0.65, step: 0.01, unit: '', decimals: 3 },
      { key: 'maxDraft', label: 'Max stacked draft', min: 0.45, max: 0.9, step: 0.01, unit: '', decimals: 2 },
      { key: 'wakeBaseHalfWidthM', label: 'Wake base half-width', min: 0.2, max: 0.75, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'wakeSpreadPerM', label: 'Wake spread / m', min: 0.01, max: 0.09, step: 0.002, unit: '', decimals: 3 },
      { key: 'wakeStackWeight', label: 'Wake stack weight', min: 0.2, max: 0.95, step: 0.02, unit: '', decimals: 2 },
      { key: 'wheelLockLateralM', label: 'Wheel-lock lateral', min: 0.25, max: 0.95, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'wheelLockHoldGapM', label: 'Wheel-lock hold gap', min: 0.15, max: 0.85, step: 0.02, unit: 'm', decimals: 2 },
      { key: 'elongationRampStartMps', label: 'Strings out from', min: 8.5, max: 14.5, step: 0.2, unit: 'm/s', decimals: 1 },
      { key: 'elongationRampFullMps', label: 'One file by', min: 10.5, max: 18.0, step: 0.2, unit: 'm/s', decimals: 1 },
      { key: 'earlyEnvelopeRatio', label: 'Pack envelope ratio', min: 0.3, max: 0.9, step: 0.02, unit: '', decimals: 2 },
    ],
  },
];
