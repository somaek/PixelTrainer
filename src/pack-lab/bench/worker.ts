/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { parentPort, workerData } from 'node:worker_threads';
import type { PackTuningConfig } from '../../game/packTuningConfig.ts';
import type { PackSolverVersion } from '../../game/render3d/packPositioningTypes.ts';
import { runBenchEpisode } from './metrics.ts';
import type { EpisodeRecord, EpisodeSpec } from './types.ts';

interface WorkerInitData {
  configOverride?: Partial<PackTuningConfig>;
  solver?: PackSolverVersion;
}

interface WorkerRequest {
  type: 'run';
  taskId: number;
  spec: EpisodeSpec;
}

interface WorkerResponse {
  type: 'result' | 'error';
  taskId: number;
  record?: EpisodeRecord;
  error?: string;
}

if (parentPort) {
  const init = (workerData ?? {}) as WorkerInitData;
  const configOverride = init.configOverride;
  const solver: PackSolverVersion = init.solver === 'v2' ? 'v2' : 'v1';

  parentPort.on('message', (msg: WorkerRequest) => {
    if (!msg || msg.type !== 'run') return;
    try {
      const record = runBenchEpisode(msg.spec, configOverride, solver);
      const res: WorkerResponse = { type: 'result', taskId: msg.taskId, record };
      parentPort!.postMessage(res);
    } catch (err) {
      const res: WorkerResponse = {
        type: 'error',
        taskId: msg.taskId,
        error: err instanceof Error ? err.stack ?? err.message : String(err),
      };
      parentPort!.postMessage(res);
    }
  });
}
