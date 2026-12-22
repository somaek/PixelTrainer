/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Main-thread client & smoke-test hook for the World Engine V2 Web Worker pipeline.
 * Lazily spawns the Vite module worker only when `worldEngineV2` is enabled.
 */

import { CourseSpline3D, createRoadFrame3D } from '../game/render3d/courseSpline3d.ts';
import type { CourseRoute } from '../game/types.ts';
import { getCosRefLat } from './geoProjection.ts';
import { extractRoadSegmentsFromSpline } from './roadSegmentExtractor.ts';
import {
  DEFAULT_CHUNK_SEGMENTS_BY_LOD,
  DEFAULT_CHUNK_SIZE_METERS_BY_LOD,
  type ChunkPayload,
  type ChunkRequest,
  type TerrainWorkerCommand,
  type TerrainWorkerMessage,
} from './terrainTypes.ts';

interface PendingRequest {
  resolve: (payload: ChunkPayload) => void;
  reject: (err: Error) => void;
}

export interface SmokeTestSummary {
  courseId: string;
  chunkKey: string;
  roundTripMs: number;
  workerBuildMs: number;
  vertexCount: number;
  triangleCount: number;
  buildingCount: number;
  nonZeroSplatPixels: {
    grass: number;
    forest: number;
    farmland: number;
    urban: number;
  };
  nonZeroRoadPixels: number;
  nonZeroWaterPixels: number;
  waterLevelY: number | null;
  usedFallbackDem: boolean;
  usedFallbackMvt: boolean;
}

export class TerrainWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private disposed = false;

  private ensureWorker(): Worker {
    if (this.disposed) {
      throw new Error('TerrainWorkerClient has been disposed');
    }
    if (this.worker) return this.worker;

    // Vite native ESM module worker syntax (bundles cleanly for dev, production, and Electron)
    const worker = new Worker(new URL('./terrainWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<TerrainWorkerMessage>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'chunk-result') {
        const entry = this.pending.get(msg.payload.requestId);
        if (entry) {
          this.pending.delete(msg.payload.requestId);
          entry.resolve(msg.payload);
        }
      } else if (msg.type === 'chunk-error') {
        const entry = this.pending.get(msg.error.requestId);
        if (entry) {
          this.pending.delete(msg.error.requestId);
          entry.reject(new Error(msg.error.error));
        }
      }
    };

    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Terrain worker runtime error');
      for (const [, entry] of this.pending) {
        entry.reject(err);
      }
      this.pending.clear();
    };

    this.worker = worker;
    return worker;
  }

  public requestChunk(request: Omit<ChunkRequest, 'requestId'>): Promise<ChunkPayload> {
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const fullRequest: ChunkRequest = {
      ...request,
      requestId,
    };

    return new Promise<ChunkPayload>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      const cmd: TerrainWorkerCommand = { type: 'build-chunk', request: fullRequest };
      worker.postMessage(cmd);
    });
  }

  /**
   * Dispatches a single Pass 1 smoke-test LOD 0 chunk centered on the GPX start
   * and logs build duration, vertex count, building count, and non-zero splat/water pixel counts.
   */
  public async runStartChunkSmokeTest(
    spline: CourseSpline3D,
    course: CourseRoute
  ): Promise<SmokeTestSummary | null> {
    if (this.disposed || typeof Worker === 'undefined') return null;

    const frame = createRoadFrame3D();
    spline.sampleRoadFrame(0, 0, frame);

    const lod = 0 as const;
    const sizeM = DEFAULT_CHUNK_SIZE_METERS_BY_LOD[lod];
    const segments = DEFAULT_CHUNK_SEGMENTS_BY_LOD[lod];
    const minX = frame.position.x - sizeM * 0.5;
    const minZ = frame.position.z - sizeM * 0.5;

    const roadSegments = extractRoadSegmentsFromSpline(spline, course, {
      bounds: {
        minX,
        minZ,
        maxX: minX + sizeM,
        maxZ: minZ + sizeM,
        padM: 32,
      },
    });

    const chunkKey = `${course.id}:lod0:start`;
    const t0 = performance.now();

    const payload = await this.requestChunk({
      chunkKey,
      lod,
      minX,
      minZ,
      sizeM,
      segments,
      originLat: spline.originLat,
      originLon: spline.originLon,
      cosRefLat: getCosRefLat(spline.meanLat),
      baseElevationM: spline.baseElevationM,
      fallbackLocalY: frame.position.y,
      roadSegments,
      offlineOnly: !spline.hasRealGeo,
    });

    const roundTripMs = Number((performance.now() - t0).toFixed(2));
    const vertexCount = payload.positions.length / 3;
    const triangleCount = payload.indices.length / 3;

    let grassPixels = 0;
    let forestPixels = 0;
    let farmlandPixels = 0;
    let urbanPixels = 0;
    const splat = payload.splatRgba;
    for (let i = 0; i < splat.length; i += 4) {
      if (splat[i] > 0) grassPixels++;
      if (splat[i + 1] > 0) forestPixels++;
      if (splat[i + 2] > 0) farmlandPixels++;
      if (splat[i + 3] > 0) urbanPixels++;
    }

    let nonZeroRoadPixels = 0;
    let nonZeroWaterPixels = 0;
    const ctrl = payload.controlRgba;
    for (let i = 0; i < ctrl.length; i += 4) {
      if (ctrl[i] > 0) nonZeroRoadPixels++;
      if (ctrl[i + 1] > 0) nonZeroWaterPixels++;
    }

    const summary: SmokeTestSummary = {
      courseId: course.id,
      chunkKey: payload.chunkKey,
      roundTripMs,
      workerBuildMs: payload.stats.buildMs,
      vertexCount,
      triangleCount,
      buildingCount: payload.buildings.length,
      nonZeroSplatPixels: {
        grass: grassPixels,
        forest: forestPixels,
        farmland: farmlandPixels,
        urban: urbanPixels,
      },
      nonZeroRoadPixels,
      nonZeroWaterPixels,
      waterLevelY: payload.waterLevelY,
      usedFallbackDem: payload.stats.usedFallbackDem,
      usedFallbackMvt: payload.stats.usedFallbackMvt,
    };

    console.info(
      `[WorldEngineV2] Smoke test LOD 0 chunk (${summary.chunkKey}): ` +
        `${summary.roundTripMs}ms total (${summary.workerBuildMs}ms worker) | ` +
        `verts=${summary.vertexCount} tris=${summary.triangleCount} | ` +
        `buildings=${summary.buildingCount} | ` +
        `splat(G=${grassPixels}, F=${forestPixels}, Farm=${farmlandPixels}, U=${urbanPixels}) | ` +
        `roadPx=${nonZeroRoadPixels} waterPx=${nonZeroWaterPixels}` +
        (summary.waterLevelY !== null ? ` waterY=${summary.waterLevelY.toFixed(2)}m` : '') +
        (summary.usedFallbackDem || summary.usedFallbackMvt
          ? ` [fallback dem=${summary.usedFallbackDem} mvt=${summary.usedFallbackMvt}]`
          : '')
    );

    return summary;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const [, entry] of this.pending) {
      entry.reject(new Error('TerrainWorkerClient disposed'));
    }
    this.pending.clear();
  }
}
