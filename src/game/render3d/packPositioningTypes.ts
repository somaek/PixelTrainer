/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, RiderState } from '../types.ts';
import type { PackTuningConfig } from '../packTuningConfig.ts';
import type { CourseSpline3D } from './courseSpline3d.ts';
import {
  PackPositioning3D,
  type PackPositioningDebugStats3D,
  type PackRiderPlacement3D,
  type PackRiderSpatialState,
} from './packPositioning3d.ts';
import { PackPositioningV2 } from './packPositioningV2.ts';

export type PackSolverVersion = 'v1' | 'v2';

export interface IPackPositioning {
  update(
    riders: readonly RiderState[],
    spline: CourseSpline3D,
    dtSeconds: number,
    courseLengthM: number,
    isNeutralized?: boolean,
    bannerDistsM?: readonly number[],
    firstPersonRiderId?: string | null,
    syncedDistancesM?: Float64Array | null,
    sampleUsableHalfWidthM?: ((distM: number) => number) | null,
    crosswindSkew?: number,
    route?: CourseRoute | null
  ): void;
  reset(): void;
  getPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined;
  getPlacementByIndex(index: number): Readonly<PackRiderPlacement3D> | undefined;
  getRiderSpatialState(riderId: string): Readonly<PackRiderSpatialState> | undefined;
  getDebugStats(): Readonly<PackPositioningDebugStats3D>;
  setTuningOverride(override?: Partial<PackTuningConfig> | null): void;
  getTuningOverride(): Readonly<Partial<PackTuningConfig>> | null;
}

export function createPackPositioning(
  solver: PackSolverVersion = 'v1',
  tuningOverride?: Partial<PackTuningConfig> | null
): IPackPositioning {
  return solver === 'v2'
    ? new PackPositioningV2(tuningOverride)
    : new PackPositioning3D(tuningOverride);
}
