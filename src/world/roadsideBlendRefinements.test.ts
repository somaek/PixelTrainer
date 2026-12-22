/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTerrainChunkPayload } from './terrainChunkBuilder.ts';
import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import {
  CONTROL_TEXTURE_SIZE,
  SPLAT_TEXTURE_SIZE,
  type ChunkBuildStats,
  type ChunkRequest,
  type RoadSegment2D,
} from './terrainTypes.ts';
import {
  V2_EARTH_TAPER_DROP_M,
  V2_EARTH_TAPER_MID_DROP_M,
  V2_EARTH_TAPER_MID_OUT_M,
  V2_EARTH_TAPER_OUT_M,
  V2_GRAVEL_LIP_DROP_M,
  V2_GRAVEL_LIP_WIDTH_M,
  V2_SAFETY_TUCK_DROP_M,
  V2_SAFETY_TUCK_OUT_M,
} from '../game/render3d/roadMeshBuilder.ts';

function makeEmptyStats(): ChunkBuildStats {
  return {
    demTilesFetched: 0,
    demTilesCached: 0,
    mvtTilesFetched: 0,
    mvtTilesCached: 0,
    usedFallbackDem: false,
    usedFallbackMvt: false,
    buildMs: 0,
  };
}

function makeFlatChunkInput(baseDemY: number, roadY: number) {
  const segments = 64;
  const sizeM = 128; // 2m cells for crisp verification of shelf & 18m taper
  const roadSegments: RoadSegment2D[] = [
    {
      x0: 0,
      z0: -64,
      y0: roadY,
      x1: 0,
      z1: 64,
      y1: roadY,
      halfWidth: 4.0,
      isBridgeOrTunnel: false,
      hasLeftRetainingWall: false,
      hasRightRetainingWall: false,
    },
  ];
  const req: ChunkRequest = {
    requestId: 1,
    chunkKey: '0:0:0',
    lod: 0,
    minX: -64,
    minZ: -64,
    sizeM,
    segments,
    originLat: 37.78,
    originLon: -3.78,
    baseElevationM: 200,
    roadSegments,
  };
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splatRgba[i * 4] = 255;
  }
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  return {
    request: req,
    elevationSampler: { sampleLocalY: () => baseDemY },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  };
}

function sampleBuiltHeight(
  positions: Float32Array,
  segments: number,
  minX: number,
  minZ: number,
  sizeM: number,
  wx: number,
  wz: number
): number {
  const dim = segments + 1;
  const gx = Math.max(0, Math.min(segments, Math.round(((wx - minX) / sizeM) * segments)));
  const gz = Math.max(0, Math.min(segments, Math.round(((wz - minZ) / sizeM) * segments)));
  return positions[(gz * dim + gx) * 3 + 1];
}

test('gentle fill-blending raises rolling fills (<4.5m) smoothly over 18m without touching >=4.5m ravines', () => {
  // Case 1: Rolling fill where roadY (10m) is 2.0m above rawDEM (8m)
  const fillInput = makeFlatChunkInput(8.0, 10.0);
  const resFill = buildTerrainChunkPayload(fillInput);
  const segments = fillInput.request.segments ?? 64;
  const minX = fillInput.request.minX;
  const minZ = fillInput.request.minZ;
  const sizeM = fillInput.request.sizeM;
  const yCenter = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 0, 0);
  const yShelf = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 5.0, 0); // halfW(4) + 1.0 <= 5.4
  const yMidTaper = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 14.0, 0); // 8.6m into 18m taper
  const yOutside = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 28.0, 0); // past 4 + 1.4 + 18 = 23.4

  // Strict final ceiling clamp on flat road (clearance = 0.10m -> roadY - 0.10 = 9.90m)
  assert.ok(Math.abs(yCenter - 9.90) < 0.05, `center should sit at roadY - 0.10 (9.90), got ${yCenter.toFixed(3)}`);
  assert.ok(Math.abs(yShelf - 9.90) < 0.05, `fill shelf (+1.0m outside edge) should sit at 9.90, got ${yShelf.toFixed(3)}`);
  assert.ok(
    yMidTaper > 8.4 && yMidTaper < 9.75,
    `mid-taper at x=14m should blend smoothly between 8.0 and 9.90, got ${yMidTaper.toFixed(3)}`
  );
  assert.ok(Math.abs(yOutside - 8.0) < 0.05, `outside taper at x=28m should return to rawDEM 8.0, got ${yOutside.toFixed(3)}`);

  // Verify no steep vertical wall on the rolling fill: max per-2m step across the shoulder is <= 0.40m (~11 deg)
  let maxDropPerStep = 0;
  let prevY = yShelf;
  for (let x = 6; x <= 26; x += 2) {
    const curY = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, x, 0);
    maxDropPerStep = Math.max(maxDropPerStep, Math.abs(prevY - curY));
    prevY = curY;
  }
  assert.ok(
    maxDropPerStep < 0.40,
    `rolling fill taper must stay gentle (<0.40m per 2m step), got ${maxDropPerStep.toFixed(3)}`
  );

  // Case 2: Steep ravine where roadY (10m) is 6.0m above rawDEM (4m) -> >= 4.5m leaves downhill drop untouched
  const ravineInput = makeFlatChunkInput(4.0, 10.0);
  const resRavine = buildTerrainChunkPayload(ravineInput);
  const yRavineOut = sampleBuiltHeight(resRavine.positions, segments, minX, minZ, sizeM, 8.0, 0);
  assert.ok(
    Math.abs(yRavineOut - 4.0) < 0.05,
    `steep ravine (>=4.5m drop) must leave downhill terrain untouched outside roadbed, got ${yRavineOut.toFixed(3)}`
  );
});

test('compact opaque ground-plunging V2 shoulder defines 0.55m lip, 1.25m tuck, and buried 1.45m curtain', () => {
  assert.equal(V2_GRAVEL_LIP_WIDTH_M, 0.55);
  assert.equal(V2_GRAVEL_LIP_DROP_M, 0.05);
  assert.equal(V2_EARTH_TAPER_MID_OUT_M, 0.90);
  assert.equal(V2_EARTH_TAPER_MID_DROP_M, 0.18);
  assert.equal(V2_EARTH_TAPER_OUT_M, 1.25);
  assert.equal(V2_EARTH_TAPER_DROP_M, 0.45);
  assert.equal(V2_SAFETY_TUCK_OUT_M, 1.45);
  assert.equal(V2_SAFETY_TUCK_DROP_M, 1.80);

  // Verify the tuck enters the tightly seated -0.10m terrain cleanly around 0.65-0.80m outside the white line
  const enterTerrainM =
    V2_GRAVEL_LIP_WIDTH_M +
    ((0.10 - V2_GRAVEL_LIP_DROP_M) / (V2_EARTH_TAPER_MID_DROP_M - V2_GRAVEL_LIP_DROP_M)) *
      (V2_EARTH_TAPER_MID_OUT_M - V2_GRAVEL_LIP_WIDTH_M);
  assert.ok(
    enterTerrainM >= 0.65 && enterTerrainM <= 0.80,
    `shoulder tuck should enter -0.10m terrain at 0.65-0.80m, got ${enterTerrainM.toFixed(3)}m`
  );
});

test('compact ditch scrub bushes spawn in 1.6-4.0m unguarded band and stay suppressed behind guardrails', () => {
  const segments = 32;
  const padDim = segments + 3;
  const sizeM = 128;
  const minX = -64;
  const minZ = -64;
  const padHeights = new Float32Array(padDim * padDim);
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splatRgba[i * 4] = 255; // pure grass
  }

  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  const halfWidth = 4.0;
  for (let pz = 0; pz < CONTROL_TEXTURE_SIZE; pz++) {
    for (let px = 0; px < CONTROL_TEXTURE_SIZE; px++) {
      const wx = minX + (px / (CONTROL_TEXTURE_SIZE - 1)) * sizeM;
      const d = Math.abs(wx);
      const t = Math.max(0, Math.min(1, (d - halfWidth) / 12.0));
      const smooth = t * t * (3 - 2 * t);
      const roadMask = d <= halfWidth ? 1.0 : 1.0 - smooth;
      controlRgba[(pz * CONTROL_TEXTURE_SIZE + px) * 4] = Math.round(roadMask * 255);
    }
  }

  const countInBand = (buffers: ReturnType<typeof scatterChunkFoliage>, sideSign: number) => {
    let count = 0;
    let compactCount = 0;
    for (let i = 0; i < buffers.shrub.length; i += 6) {
      const x = buffers.shrub[i];
      const scale = buffers.shrub[i + 3];
      const clearance = Math.abs(x) - halfWidth;
      if (Math.sign(x) === sideSign && clearance >= 1.6 && clearance <= 4.0) {
        count++;
        if (scale >= 0.54 && scale <= 1.19) compactCount++;
      }
    }
    return { count, compactCount };
  };

  // Heading South (+Z): right = -X (retaining wall/guardrail), left = +X (unguarded)
  const res = scatterChunkFoliage({
    lod: 0,
    minX,
    minZ,
    sizeM,
    segments,
    padHeights,
    baseElevationM: 200,
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    biomeAridity: 0.6,
    densityScale: 1.0,
    roadSegments: [
      {
        x0: 0,
        z0: -64,
        y0: 0,
        x1: 0,
        z1: 64,
        y1: 0,
        halfWidth,
        isBridgeOrTunnel: false,
        hasLeftRetainingWall: false,
        hasRightRetainingWall: true,
      },
    ],
  });

  const leftUnguarded = countInBand(res, 1);
  const rightGuarded = countInBand(res, -1);
  assert.ok(
    leftUnguarded.compactCount > 0,
    `expected compact ditch scrub bushes (0.6-1.3m) on unguarded left side (+X), got ${JSON.stringify(leftUnguarded)}`
  );
  assert.equal(
    rightGuarded.compactCount,
    0,
    `expected zero ditch scrub bushes behind guardrail on right side (-X), got ${JSON.stringify(rightGuarded)}`
  );
});
