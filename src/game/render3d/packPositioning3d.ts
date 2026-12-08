/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { RiderState } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';

export const ROAD_USABLE_HALF_WIDTH_M = 3.15;
export const MIN_LONG_M = 2.10;
export const MIN_LAT_M = 0.90;
export const MIN_LAT_SPRINT_M = 1.06;
export const MAX_VISUAL_DIST_OFFSET_M = 0.45;
export const FINISH_OFFSET_FADE_M = 150;
export const MAX_LANE_VEL_MPS = 1.35;
export const MAX_LANE_VEL_SPRINT_OR_EVADE_MPS = 1.80;

const TELEPORT_SNAP_THRESHOLD_M = 8.0;
const DIST_SMOOTH_RATE = 14.0;
const SEPARATION_PASSES = 3;

export interface PackRiderPlacement3D {
  laneM: number;
  visualDistM: number;
  laneVelMps: number;
  steerYawRad: number;
}

export interface PackRiderSpatialState {
  riderKey: string;
  seed: number;
  personalBiasM: number;
  slotFrac: number;
  weavePhase: number;
  weaveFreq: number;

  laneM: number;
  laneVelMps: number;
  steerYawRad: number;

  smoothBaseDistM: number;
  visualDistOffsetM: number;
  visualDistM: number;

  passTargetId: string | null;
  passSide: -1 | 0 | 1;
  draftLeaderId: string | null;
  draftStickTimerSec: number;

  lastSeenFrame: number;
  activeIdx: number;
  rawDistM: number;
  speedMps: number;
  grade: number;
  teamKey: string;
  followTargetId: string | null;

  isPulling: boolean;
  isRotatingOff: boolean;
  isAttacking: boolean;
  isSprinting: boolean;
  isNeutralized: boolean;

  apexLineM: number;
  targetLaneM: number;
  prevLaneM: number;
  maxOffsetM: number;

  placement: PackRiderPlacement3D;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashStringFNV1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Zero-GC 3D peloton spatial solver:
 *  - Force A: Look-ahead outside -> inside apex -> outside corner racing line
 *  - Force B: Speed/grade-driven pack width & active wheel-seeking draft lines
 *  - Force C: Clean overtaking channels with one-sided pass hysteresis
 *  - Force D: 3-pass solid elliptical bike-to-bike occupancy solver with road-edge spillover & elastic bumper cushion
 */
export class PackPositioning3D {
  private readonly stateMap = new Map<string, PackRiderSpatialState>();
  private capacity = 256;
  private activeCount = 0;
  private activeStates: (PackRiderSpatialState | null)[] = new Array(256).fill(null);
  private sortedIndices = new Int32Array(256);
  private rankOfIndex = new Int32Array(256);

  private clockSec = 0;
  private frameCounter = 0;

  private readonly tmpFrameNear: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameFar: RoadFrame3D = createRoadFrame3D();

  public reset(): void {
    this.stateMap.clear();
    for (let i = 0; i < this.activeCount; i++) {
      this.activeStates[i] = null;
    }
    this.activeCount = 0;
    this.clockSec = 0;
    this.frameCounter = 0;
  }

  public getPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined {
    return this.stateMap.get(riderId)?.placement;
  }

  public getPlacementByIndex(index: number): Readonly<PackRiderPlacement3D> | undefined {
    if (index < 0 || index >= this.activeCount) return undefined;
    return this.activeStates[index]?.placement;
  }

  public getRiderSpatialState(riderId: string): Readonly<PackRiderSpatialState> | undefined {
    return this.stateMap.get(riderId);
  }

  public update(
    riders: readonly RiderState[],
    spline: CourseSpline3D,
    dtSeconds: number,
    courseLengthM: number,
    isNeutralized?: boolean
  ): void {
    const dt = clamp(Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60, 0.001, 0.1);
    this.clockSec += dt;
    this.frameCounter++;

    const count = riders.length;
    this.ensureCapacity(count);
    this.activeCount = count;
    if (count === 0) return;

    const totalDistM = Number.isFinite(courseLengthM) && courseLengthM > 0
      ? courseLengthM
      : spline.totalDistanceM;
    const neutralEndM = Math.min(2500, totalDistM * 0.05);
    const alphaDist = 1 - Math.exp(-DIST_SMOOTH_RATE * dt);
    const offsetDecay = Math.exp(-3.5 * dt);

    // -------------------------------------------------------------------------
    // Pass 0: Sync persistent per-rider state, smooth distance, flags & Force A (Apex Line)
    // -------------------------------------------------------------------------
    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `r-${i}`;
      const rawDistM = Number.isFinite(rider.distance) ? rider.distance : 0;
      const st = this.getOrInitState(riderKey, rawDistM, rider.laneOffset || 0);

      st.lastSeenFrame = this.frameCounter;
      st.activeIdx = i;
      st.rawDistM = rawDistM;
      this.activeStates[i] = st;
      this.sortedIndices[i] = i;

      const distDelta = rawDistM - st.smoothBaseDistM;
      if (Math.abs(distDelta) > TELEPORT_SNAP_THRESHOLD_M) {
        st.smoothBaseDistM = rawDistM;
        st.visualDistOffsetM = 0;
        st.laneVelMps = 0;
        st.steerYawRad = 0;
        st.passTargetId = null;
        st.passSide = 0;
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
      } else {
        st.smoothBaseDistM += distDelta * alphaDist;
      }

      const finishEnvelope =
        totalDistM > 0 ? clamp((totalDistM - st.smoothBaseDistM) / FINISH_OFFSET_FADE_M, 0, 1) : 1;
      st.maxOffsetM = MAX_VISUAL_DIST_OFFSET_M * finishEnvelope;
      st.visualDistOffsetM = clamp(
        st.visualDistOffsetM * offsetDecay,
        -st.maxOffsetM,
        st.maxOffsetM
      );
      st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;

      const speedMps = Math.max(0, Number.isFinite(rider.speed) ? rider.speed : 0);
      const cp = Math.max(120, Number.isFinite(rider.criticalPower) ? rider.criticalPower : 300);
      const power = Math.max(0, Number.isFinite(rider.power) ? rider.power : 0);
      const effortRatio = power / cp;

      st.speedMps = speedMps;
      st.teamKey = rider.team || '';
      st.followTargetId = rider.followTargetId || null;

      st.isNeutralized =
        isNeutralized === true ||
        (isNeutralized === undefined &&
          rider.raceMode !== 'group-ride' &&
          neutralEndM > 100 &&
          rawDistM < neutralEndM &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 &&
          rider.targetRole !== 'attack');

      st.isSprinting =
        (rider.sprintElapsedSeconds ?? 0) > 0 ||
        (Boolean(rider.contestingBannerId) && speedMps > 13.0 && effortRatio > 1.25) ||
        effortRatio > 1.65;

      st.isAttacking =
        !st.isSprinting &&
        (rider.targetRole === 'attack' ||
          rider.targetRole === 'bridge' ||
          rider.targetRole === 'follow-attack' ||
          (rider.attackCommitTimer ?? 0) > 0 ||
          (rider.chaseCommitTimer ?? 0) > 0);

      st.isRotatingOff =
        !st.isSprinting &&
        !st.isAttacking &&
        (rider.pacelinePhase === 'rotating-off' || (rider.playerRotateOffTimer ?? 0) > 0);

      st.isPulling =
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isRotatingOff &&
        (rider.pacelinePhase === 'pulling' ||
          rider.targetRole === 'pull' ||
          (rider.groupPosition === 1 && effortRatio >= 0.78 && !st.isNeutralized));

      // Force A: Look-Ahead Corner Apex Racing Line (Outside -> Inside -> Outside)
      // CourseSpline3D curvature > 0 on right bends and +laneM moves along +right (INSIDE_SIGN = +1).
      spline.sampleRoadFrame(st.smoothBaseDistM + 8.0, 0, this.tmpFrameNear);
      spline.sampleRoadFrame(st.smoothBaseDistM + 30.0, 0, this.tmpFrameFar);

      const curvNear = this.tmpFrameNear.curvature;
      const curvFar = this.tmpFrameFar.curvature;
      st.grade = Number.isFinite(rider.currentGradient)
        ? rider.currentGradient
        : this.tmpFrameNear.grade;

      const speedFactor = clamp((speedMps - 4.0) / 14.0, 0.15, 1.0);
      const blendedCurv = 0.72 * curvNear + 0.28 * curvFar;

      // Smooth outer-entry anticipation shortly before sharp corners
      const absFar = Math.abs(curvFar);
      const absNear = Math.abs(curvNear);
      const entryWeight =
        clamp((absFar - absNear * 2.2) / Math.max(0.008, absFar), 0, 1) *
        clamp((absFar - 0.006) / 0.012, 0, 1);
      const outerEntryOffset = clamp(-curvFar * speedFactor * 52.0 * entryWeight, -0.85, 0.85);

      st.apexLineM = clamp(blendedCurv * speedFactor * 65.0 + outerEntryOffset, -2.3, 2.3);
      st.prevLaneM = st.laneM;
    }

    // Sort active indices ascending by smoothBaseDistM (O(N) adaptive insertion sort)
    this.sortIndicesByBaseDist(count);
    for (let r = 0; r < count; r++) {
      this.rankOfIndex[this.sortedIndices[r]] = r;
    }

    // -------------------------------------------------------------------------
    // Pass 1: Force B (Pack Width + Wheel-Seeking) & Force C (Overtake Channels)
    // -------------------------------------------------------------------------
    for (let rank = 0; rank < count; rank++) {
      const idx = this.sortedIndices[rank];
      const st = this.activeStates[idx]!;
      const weave = Math.sin(this.clockSec * st.weaveFreq + st.weavePhase) * 0.08;

      let localPackCount = 0;
      let localSumLane = 0;
      for (let r = rank - 1; r >= 0; r--) {
        const peer = this.activeStates[this.sortedIndices[r]]!;
        if (st.smoothBaseDistM - peer.smoothBaseDistM > 8.0) break;
        localPackCount++;
        localSumLane += peer.laneM;
      }
      for (let r = rank + 1; r < count; r++) {
        const peer = this.activeStates[this.sortedIndices[r]]!;
        if (peer.smoothBaseDistM - st.smoothBaseDistM > 8.0) break;
        localPackCount++;
        localSumLane += peer.laneM;
      }
      const localCentroidLane = localPackCount > 0 ? localSumLane / localPackCount : st.apexLineM;

      let packHalfWidth = 1.65;
      if (st.speedMps > 13.5 || st.isPulling || st.isAttacking || st.isSprinting || st.grade > 0.06) {
        packHalfWidth = st.speedMps > 15.5 || st.grade > 0.08 ? 0.55 : 0.95;
      } else if (st.isNeutralized || (st.speedMps < 8.0 && Math.abs(st.grade) < 0.04)) {
        packHalfWidth = 2.40;
      }

      const freeLane = clamp(
        st.apexLineM + st.slotFrac * packHalfWidth * 0.70 + st.personalBiasM + weave,
        -ROAD_USABLE_HALF_WIDTH_M,
        ROAD_USABLE_HALF_WIDTH_M
      );

      // Check if any rider sits within 4.5m ahead
      let hasRiderAhead45 = false;
      for (let r = rank + 1; r < count; r++) {
        const other = this.activeStates[this.sortedIndices[r]]!;
        const dLong = other.smoothBaseDistM - st.smoothBaseDistM;
        if (dLong > 4.5) break;
        if (dLong >= 0.25) {
          hasRiderAhead45 = true;
          break;
        }
      }

      let desiredLane = freeLane;

      if (st.isRotatingOff) {
        // Step out cleanly away from the apex side when rotating off a pull
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const stepOutDir = st.apexLineM >= 0 ? -1 : 1;
        desiredLane = clamp(
          st.apexLineM + stepOutDir * 1.40 + st.personalBiasM * 0.4,
          -2.85,
          2.85
        );
      } else if (st.isPulling || !hasRiderAhead45) {
        // Front / leading riders hold the clean apex line (plus slight echelon offset when doubled up)
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        let frontEchelon = 0;
        for (let r = rank - 1; r >= 0; r--) {
          const peer = this.activeStates[this.sortedIndices[r]]!;
          if (st.smoothBaseDistM - peer.smoothBaseDistM > 2.2) break;
          if (Math.abs(peer.laneM - st.laneM) < 1.25) {
            const sideSign =
              Math.abs(st.laneM - peer.laneM) > 0.08
                ? st.laneM >= peer.laneM
                  ? 1
                  : -1
                : st.seed & 1
                ? 1
                : -1;
            frontEchelon = sideSign * 0.58;
            break;
          }
        }
        if (frontEchelon === 0) {
          for (let r = rank + 1; r < count; r++) {
            const peer = this.activeStates[this.sortedIndices[r]]!;
            if (peer.smoothBaseDistM - st.smoothBaseDistM > 2.2) break;
            if (Math.abs(peer.laneM - st.laneM) < 1.25) {
              const sideSign =
                Math.abs(st.laneM - peer.laneM) > 0.08
                  ? st.laneM >= peer.laneM
                    ? 1
                    : -1
                  : st.seed & 1
                  ? 1
                  : -1;
              frontEchelon = sideSign * 0.58;
              break;
            }
          }
        }
        desiredLane = clamp(
          st.apexLineM + frontEchelon + st.personalBiasM * 0.5 + weave * 0.4,
          -ROAD_USABLE_HALF_WIDTH_M,
          ROAD_USABLE_HALF_WIDTH_M
        );
      } else if (!st.isAttacking && !st.isSprinting) {
        // Tight Wheel-Seeking within [1.8m, 4.5m] ahead (0.8s stickiness, interior preference in packs)
        st.draftStickTimerSec = Math.max(0, st.draftStickTimerSec - dt);

        let currentLeader: PackRiderSpatialState | null = null;
        if (st.draftLeaderId !== null) {
          const cand = this.stateMap.get(st.draftLeaderId);
          if (cand && cand.lastSeenFrame === this.frameCounter) {
            const dLong = cand.smoothBaseDistM - st.smoothBaseDistM;
            const vDiff = Math.abs(cand.speedMps - st.speedMps);
            if (dLong >= 1.6 && dLong <= 4.7 && vDiff < 1.5) {
              currentLeader = cand;
            } else {
              st.draftLeaderId = null;
              st.draftStickTimerSec = 0;
            }
          } else {
            st.draftLeaderId = null;
            st.draftStickTimerSec = 0;
          }
        }

        let bestLeader: PackRiderSpatialState | null = null;
        let bestScore = Infinity;
        let currentLeaderScore = Infinity;

        for (let r = rank + 1; r < count; r++) {
          const other = this.activeStates[this.sortedIndices[r]]!;
          const dLong = other.smoothBaseDistM - st.smoothBaseDistM;
          if (dLong < 1.8) continue;
          if (dLong > 4.5) break;

          const vDiff = Math.abs(other.speedMps - st.speedMps);
          if (vDiff >= 1.2) continue;

          let score =
            Math.abs(other.laneM - st.laneM) * 1.4 +
            Math.abs(dLong - 2.3) * 0.25 +
            vDiff * 0.4;
          if (localPackCount >= 5 && !st.isNeutralized) {
            score += Math.abs(other.laneM - localCentroidLane) * 0.45;
          }
          if (other === currentLeader && st.draftStickTimerSec > 0) {
            score -= 0.55;
            currentLeaderScore = score;
          }
          if (st.teamKey && other.teamKey === st.teamKey) {
            score -= 0.20;
          }
          if (st.followTargetId && other.riderKey === st.followTargetId) {
            score -= 0.45;
          }

          if (score < bestScore) {
            bestScore = score;
            bestLeader = other;
          }
        }

        let chosenLeader: PackRiderSpatialState | null = bestLeader;
        if (currentLeader) {
          if (!bestLeader) {
            chosenLeader = currentLeader;
          } else if (
            bestLeader !== currentLeader &&
            st.draftStickTimerSec > 0 &&
            bestScore >= currentLeaderScore - 0.75
          ) {
            chosenLeader = currentLeader;
          }
        }

        if (chosenLeader) {
          if (chosenLeader.riderKey !== st.draftLeaderId) {
            st.draftLeaderId = chosenLeader.riderKey;
            st.draftStickTimerSec = 0.8;
          }
          if (st.isNeutralized) {
            const cornerShift = clamp(st.apexLineM - chosenLeader.laneM, -0.25, 0.25) * 0.35;
            const draftLane = clamp(
              chosenLeader.laneM + st.personalBiasM * 0.55 + weave * 0.40 + cornerShift,
              -ROAD_USABLE_HALF_WIDTH_M,
              ROAD_USABLE_HALF_WIDTH_M
            );
            const wheelAmbientLane = clamp(
              st.apexLineM + st.slotFrac * 2.15 + st.personalBiasM * 0.6 + weave * 0.5,
              -ROAD_USABLE_HALF_WIDTH_M,
              ROAD_USABLE_HALF_WIDTH_M
            );
            desiredLane = wheelAmbientLane * 0.65 + draftLane * 0.35;
          } else {
            // Conserving riders lock onto the exact rear-wheel centerline (±0.08m gentle weave)
            const tightOffset = clamp(st.personalBiasM * 0.25 + weave * 0.55, -0.08, 0.08);
            const leadAnticipation = clamp(chosenLeader.laneVelMps * 0.35, -0.30, 0.30);
            const draftLane = clamp(
              chosenLeader.laneM + leadAnticipation + tightOffset,
              -ROAD_USABLE_HALF_WIDTH_M,
              ROAD_USABLE_HALF_WIDTH_M
            );
            const isLinedOutPack =
              localPackCount >= 6 && (st.speedMps > 13.5 || st.grade > 0.06);
            const ambientWeight = isLinedOutPack ? 0.10 : 0.03;
            const wheelAmbientLane = clamp(
              st.apexLineM + st.slotFrac * 0.16 + st.personalBiasM * 0.20 + weave * 0.25,
              -ROAD_USABLE_HALF_WIDTH_M,
              ROAD_USABLE_HALF_WIDTH_M
            );
            desiredLane = wheelAmbientLane * ambientWeight + draftLane * (1 - ambientWeight);
          }
        } else {
          st.draftLeaderId = null;
        }
      } else {
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
      }

      // Force C: Clean Overtaking Channels & Deliberate Step-Out Into the Wind (Pull/Attack/Sprint)
      const isSteppingIntoWind = st.isPulling || st.isAttacking || st.isSprinting;
      const maxRetainBehindM = isSteppingIntoWind ? 6.0 : 4.5;
      let passTarget: PackRiderSpatialState | null = null;
      if (st.passTargetId !== null) {
        const existing = this.stateMap.get(st.passTargetId);
        if (
          existing &&
          existing.lastSeenFrame === this.frameCounter &&
          st.smoothBaseDistM <= existing.smoothBaseDistM + 1.8 &&
          st.smoothBaseDistM >= existing.smoothBaseDistM - maxRetainBehindM
        ) {
          passTarget = existing;
        } else {
          st.passTargetId = null;
          st.passSide = 0;
        }
      }

      if (passTarget === null && !st.isRotatingOff) {
        const scanMaxDist = isSteppingIntoWind ? 5.5 : 4.0;
        const triggerLat = isSteppingIntoWind ? 1.05 : 0.95;
        for (let r = rank + 1; r < count; r++) {
          const other = this.activeStates[this.sortedIndices[r]]!;
          const dLong = other.smoothBaseDistM - st.smoothBaseDistM;
          if (dLong > scanMaxDist) break;
          if (dLong < 0.4) continue;

          const closing = st.speedMps > other.speedMps + 0.35 || isSteppingIntoWind;
          if (closing && Math.abs(other.laneM - st.laneM) < triggerLat) {
            passTarget = other;
            break;
          }
        }

        if (passTarget !== null) {
          st.passTargetId = passTarget.riderKey;
          st.passSide = this.choosePassSideOnce(rank, count, st, passTarget);
        }
      }

      if (passTarget !== null && st.passSide !== 0) {
        const clearance = st.isSprinting || passTarget.isSprinting ? 1.18 : 1.08;
        const passLane = clamp(
          passTarget.laneM + st.passSide * clearance,
          -ROAD_USABLE_HALF_WIDTH_M,
          ROAD_USABLE_HALF_WIDTH_M
        );
        const relDist = st.smoothBaseDistM - passTarget.smoothBaseDistM;
        if (relDist <= 1.0) {
          desiredLane = passLane;
        } else {
          const clearT = clamp((relDist - 1.0) / 0.8, 0, 1);
          desiredLane = passLane + (desiredLane - passLane) * clearT;
        }
      }

      st.targetLaneM = clamp(desiredLane, -ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M);
    }

    // -------------------------------------------------------------------------
    // Pass 2: Critically Damped Lateral Integration
    // -------------------------------------------------------------------------
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const isUrgent = st.isSprinting || st.passTargetId !== null;
      const maxVel = isUrgent ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS : MAX_LANE_VEL_MPS;
      const steerGain = st.isSprinting ? 3.8 : st.passTargetId !== null ? 3.4 : 2.5;
      const maxAccel = isUrgent ? 4.6 : 2.8;

      const err = st.targetLaneM - st.laneM;
      const desiredVel = clamp(err * steerGain, -maxVel, maxVel);
      const dv = clamp(desiredVel - st.laneVelMps, -maxAccel * dt, maxAccel * dt);
      st.laneVelMps = clamp(st.laneVelMps + dv, -maxVel, maxVel);

      let nextLane = st.laneM + st.laneVelMps * dt;
      if ((err > 0 && nextLane > st.targetLaneM) || (err < 0 && nextLane < st.targetLaneM)) {
        nextLane = st.targetLaneM;
      }
      st.laneM = clamp(nextLane, -ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M);
      st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
    }

    // -------------------------------------------------------------------------
    // Pass 3: 3-Iteration Solid Elliptical Pairwise Separation Solver
    // -------------------------------------------------------------------------
    for (let iter = 0; iter < SEPARATION_PASSES; iter++) {
      this.sortIndicesByVisualDist(count);
      const isLastIter = iter === SEPARATION_PASSES - 1;

      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;

        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const dDist = b.visualDistM - a.visualDistM;
          if (dDist >= MIN_LONG_M) break;

          const reqLat = a.isSprinting || b.isSprinting ? MIN_LAT_SPRINT_M : MIN_LAT_M;
          const u = clamp(dDist / MIN_LONG_M, 0, 1);
          let longWeight = 1.0;
          if (u > 0.72) {
            const t = (u - 0.72) / 0.28;
            longWeight = 1.0 - t * t * (3.0 - 2.0 * t);
          }

          const effLat = reqLat * (0.62 + 0.38 * longWeight);
          const tipStrength = 0.35 + 0.65 * longWeight;

          const dLane = b.laneM - a.laneM;
          const absLat = Math.abs(dLane);
          const pen = effLat - absLat;

          if (pen > 0.0005) {
            let dir: 1 | -1;
            if (absLat > 0.02) {
              dir = dLane >= 0 ? 1 : -1;
            } else if (a.passTargetId === b.riderKey && a.passSide !== 0) {
              dir = a.passSide === 1 ? -1 : 1; // a is passing b on a.passSide, so push b opposite
            } else if (b.passTargetId === a.riderKey && b.passSide !== 0) {
              dir = b.passSide;
            } else if (Math.abs(a.laneM) > 2.0) {
              dir = a.laneM >= 0 ? -1 : 1; // push away from nearest curb
            } else {
              dir = (a.seed ^ b.seed) & 1 ? 1 : -1;
            }

            // Side-by-side: 50/50 split; rear vs front: 75% trailing / 25% leading
            let wA = 0.5;
            let wB = 0.5;
            if (dDist > 0.5) {
              const rearFrac = clamp((dDist - 0.5) / 0.5, 0, 1);
              wA = 0.5 + 0.25 * rearFrac;
              wB = 0.5 - 0.25 * rearFrac;
            }

            const push = pen * 0.85 * tipStrength;
            const deltaA = -dir * push * wA;
            const deltaB = dir * push * wB;

            const prevA = a.laneM;
            const nextA = clamp(prevA + deltaA, -ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M);
            const unappliedA = deltaA - (nextA - prevA);

            const prevB = b.laneM;
            const adjDeltaB = deltaB - unappliedA;
            const nextB = clamp(prevB + adjDeltaB, -ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M);
            const unappliedB = adjDeltaB - (nextB - prevB);

            b.laneM = nextB;
            a.laneM = clamp(
              nextA - unappliedB,
              -ROAD_USABLE_HALF_WIDTH_M,
              ROAD_USABLE_HALF_WIDTH_M
            );
          }

          // Final pass elastic bumper cushion ONLY when full-width pack crowding prevents lateral clearance
          if (isLastIter) {
            const absLatAfter = Math.abs(b.laneM - a.laneM);
            if (absLatAfter < effLat - 0.06 && (a.maxOffsetM > 0 || b.maxOffsetM > 0)) {
              const neededPush = Math.min(0.18, (MIN_LONG_M - dDist) * 0.5);
              if (a.maxOffsetM > 0) {
                a.visualDistOffsetM = clamp(
                  a.visualDistOffsetM - neededPush,
                  -a.maxOffsetM,
                  a.maxOffsetM
                );
                a.visualDistM = a.smoothBaseDistM + a.visualDistOffsetM;
              }
              if (dDist < 1.5 && b.maxOffsetM > 0) {
                b.visualDistOffsetM = clamp(
                  b.visualDistOffsetM + Math.min(0.08, (1.5 - dDist) * 0.25),
                  -b.maxOffsetM,
                  b.maxOffsetM
                );
                b.visualDistM = b.smoothBaseDistM + b.visualDistOffsetM;
              }
            }
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // Pass 4: Finalize Realized Velocity, Smooth Steer Yaw & Placement Outputs
    // -------------------------------------------------------------------------
    const velAlpha = 1 - Math.exp(-10.0 * dt);
    const yawAlpha = 1 - Math.exp(-8.0 * dt);

    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const maxVel =
        st.isSprinting || st.passTargetId !== null
          ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS
          : MAX_LANE_VEL_MPS;

      const realizedVel =
        this.frameCounter <= 1 ? 0 : clamp((st.laneM - st.prevLaneM) / dt, -maxVel, maxVel);
      st.laneVelMps = clamp(
        st.laneVelMps + (realizedVel - st.laneVelMps) * velAlpha,
        -maxVel,
        maxVel
      );

      const speedBlend = clamp(st.speedMps / 2.0, 0, 1);
      const targetSteerYaw = clamp(
        (st.laneVelMps / Math.max(4.5, st.speedMps)) * speedBlend,
        -0.15,
        0.15
      );
      st.steerYawRad += (targetSteerYaw - st.steerYawRad) * yawAlpha;

      st.placement.laneM = st.laneM;
      st.placement.visualDistM = st.visualDistM;
      st.placement.laneVelMps = st.laneVelMps;
      st.placement.steerYawRad = st.steerYawRad;

      // Sync exact physical lateral coordinate for 3D aerodynamic drafting
      riders[i].lane3dM = st.laneM;
    }
  }

  private choosePassSideOnce(
    rank: number,
    count: number,
    st: PackRiderSpatialState,
    target: PackRiderSpatialState
  ): 1 | -1 {
    const clearance = st.isSprinting || target.isSprinting ? 1.18 : 1.08;
    const candLeft = target.laneM - clearance;
    const candRight = target.laneM + clearance;

    let leftScore =
      candLeft < -ROAD_USABLE_HALF_WIDTH_M
        ? -100
        : Math.min(candLeft + ROAD_USABLE_HALF_WIDTH_M, 2.0) * 0.45;
    let rightScore =
      candRight > ROAD_USABLE_HALF_WIDTH_M
        ? -100
        : Math.min(ROAD_USABLE_HALF_WIDTH_M - candRight, 2.0) * 0.45;

    // Scan local sorted window (±6m) for blockers & local pack centroid
    let sumLane = 0;
    let centroidCount = 0;

    for (let r = rank - 1; r >= 0; r--) {
      const other = this.activeStates[this.sortedIndices[r]]!;
      const dLong = other.smoothBaseDistM - st.smoothBaseDistM;
      if (dLong < -6.0) break;
      if (other !== st && other !== target) {
        sumLane += other.laneM;
        centroidCount++;
        if (dLong >= -2.2) {
          if (Math.abs(other.laneM - candLeft) < 1.05) leftScore -= 1.5;
          if (Math.abs(other.laneM - candRight) < 1.05) rightScore -= 1.5;
        }
      }
    }

    for (let r = rank + 1; r < count; r++) {
      const other = this.activeStates[this.sortedIndices[r]]!;
      const dLong = other.smoothBaseDistM - st.smoothBaseDistM;
      if (dLong > 6.0) break;
      if (other !== st && other !== target) {
        sumLane += other.laneM;
        centroidCount++;
        if (dLong <= 5.0) {
          const penalty = dLong > 0.3 ? 3.0 : 1.5;
          if (Math.abs(other.laneM - candLeft) < 1.05) leftScore -= penalty;
          if (Math.abs(other.laneM - candRight) < 1.05) rightScore -= penalty;
        }
      }
    }

    if ((st.isAttacking || st.isSprinting) && centroidCount > 0) {
      const centroidLane = sumLane / centroidCount;
      leftScore += Math.abs(candLeft - centroidLane) * 0.55;
      rightScore += Math.abs(candRight - centroidLane) * 0.55;
    }

    // Gentle tie-breaker for the side the overtaking rider already favors
    const latOffset = st.laneM - target.laneM;
    if (latOffset < -0.05) leftScore += 0.35;
    else if (latOffset > 0.05) rightScore += 0.35;

    return rightScore >= leftScore ? 1 : -1;
  }

  private getOrInitState(
    riderKey: string,
    initialDistM: number,
    rawLaneOffset: number
  ): PackRiderSpatialState {
    let st = this.stateMap.get(riderKey);
    if (!st) {
      const seed = hashStringFNV1a(riderKey);
      // Uniform [-0.14, +0.14]m personal lane offset
      const personalBiasM = (((seed % 281) / 280) * 2 - 1) * 0.14;
      // Uniform [-1, +1] preferred horizontal pack slot
      const slotFrac = (((seed >>> 9) % 1024) / 1023) * 2 - 1;
      const weavePhase = (((seed >>> 19) % 628) * 0.01);
      const weaveFreq = 0.22 + ((seed >>> 5) % 19) * 0.01;
      const initialLane = clamp(
        clamp(rawLaneOffset, -1.0, 1.0) * 2.2 + personalBiasM,
        -2.8,
        2.8
      );

      st = {
        riderKey,
        seed,
        personalBiasM,
        slotFrac,
        weavePhase,
        weaveFreq,

        laneM: initialLane,
        laneVelMps: 0,
        steerYawRad: 0,

        smoothBaseDistM: initialDistM,
        visualDistOffsetM: 0,
        visualDistM: initialDistM,

        passTargetId: null,
        passSide: 0,
        draftLeaderId: null,
        draftStickTimerSec: 0,

        lastSeenFrame: 0,
        activeIdx: 0,
        rawDistM: initialDistM,
        speedMps: 0,
        grade: 0,
        teamKey: '',
        followTargetId: null,

        isPulling: false,
        isRotatingOff: false,
        isAttacking: false,
        isSprinting: false,
        isNeutralized: false,

        apexLineM: 0,
        targetLaneM: initialLane,
        prevLaneM: initialLane,
        maxOffsetM: MAX_VISUAL_DIST_OFFSET_M,

        placement: {
          laneM: initialLane,
          visualDistM: initialDistM,
          laneVelMps: 0,
          steerYawRad: 0,
        },
      };
      this.stateMap.set(riderKey, st);
    }
    return st;
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < needed) nextCap *= 2;
    const nextActive = new Array<PackRiderSpatialState | null>(nextCap).fill(null);
    for (let i = 0; i < this.activeCount; i++) {
      nextActive[i] = this.activeStates[i];
    }
    this.activeStates = nextActive;
    this.sortedIndices = new Int32Array(nextCap);
    this.rankOfIndex = new Int32Array(nextCap);
    this.capacity = nextCap;
  }

  private sortIndicesByBaseDist(count: number): void {
    const indices = this.sortedIndices;
    const states = this.activeStates;
    for (let i = 1; i < count; i++) {
      const keyIdx = indices[i];
      const keyDist = states[keyIdx]!.smoothBaseDistM;
      let j = i - 1;
      while (j >= 0 && states[indices[j]]!.smoothBaseDistM > keyDist) {
        indices[j + 1] = indices[j];
        j--;
      }
      indices[j + 1] = keyIdx;
    }
  }

  private sortIndicesByVisualDist(count: number): void {
    const indices = this.sortedIndices;
    const states = this.activeStates;
    for (let i = 1; i < count; i++) {
      const keyIdx = indices[i];
      const keyDist = states[keyIdx]!.visualDistM;
      let j = i - 1;
      while (j >= 0 && states[indices[j]]!.visualDistM > keyDist) {
        indices[j + 1] = indices[j];
        j--;
      }
      indices[j + 1] = keyIdx;
    }
  }
}
