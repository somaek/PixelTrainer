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
  buildCourseRoadMeshes,
  buildV2EmbankmentSkirtChunkGeometry,
  V2_EARTH_TAPER_DROP_M,
  V2_EARTH_TAPER_MID_DROP_M,
  V2_EARTH_TAPER_MID_OUT_M,
  V2_EARTH_TAPER_OUT_M,
  V2_GRAVEL_LIP_DROP_M,
  V2_GRAVEL_LIP_WIDTH_M,
  V2_MAX_SKIRT_DEPTH_M,
  V2_SAFETY_TUCK_DROP_M,
  V2_SAFETY_TUCK_OUT_M,
  V2_URBAN_CURB_HEIGHT_M,
  V2_URBAN_SIDEWALK_WIDTH_M,
} from '../game/render3d/roadMeshBuilder.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import type { CourseRoute } from '../game/types.ts';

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

test('angle-of-repose fill-blending raises rolling fills and deeper drops smoothly across clamp(gap*2.1+10, 12, 48)', () => {
  // Case 1: Rolling fill where roadY (10m) is 2.0m above rawDEM (8m) -> fillWidth = 2*2.1+10 = 14.2m
  const fillInput = makeFlatChunkInput(8.0, 10.0);
  const resFill = buildTerrainChunkPayload(fillInput);
  const segments = fillInput.request.segments ?? 64;
  const minX = fillInput.request.minX;
  const minZ = fillInput.request.minZ;
  const sizeM = fillInput.request.sizeM;
  const yCenter = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 0, 0);
  const yShelf = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 5.0, 0); // halfW(4) + 1.0 <= 5.4
  const yMidTaper = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 12.0, 0); // ~6.6m into 14.2m taper
  const yOutside = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, 24.0, 0); // past 4 + 1.4 + 14.2 = 19.6

  // Strict final ceiling clamp on flat road (clearance = 0.10m -> roadY - 0.10 = 9.90m)
  assert.ok(Math.abs(yCenter - 9.90) < 0.05, `center should sit at roadY - 0.10 (9.90), got ${yCenter.toFixed(3)}`);
  assert.ok(Math.abs(yShelf - 9.90) < 0.05, `fill shelf (+1.0m outside edge) should sit at 9.90, got ${yShelf.toFixed(3)}`);
  assert.ok(
    yMidTaper > 8.4 && yMidTaper < 9.75,
    `mid-taper at x=12m should blend smoothly between 8.0 and 9.90, got ${yMidTaper.toFixed(3)}`
  );
  assert.ok(Math.abs(yOutside - 8.0) < 0.05, `outside taper at x=24m should return to rawDEM 8.0, got ${yOutside.toFixed(3)}`);

  // Verify no steep vertical wall on the rolling fill: max per-2m step across the shoulder stays gentle (<= 0.55m)
  let maxDropPerStep = 0;
  let prevY = yShelf;
  for (let x = 6; x <= 22; x += 2) {
    const curY = sampleBuiltHeight(resFill.positions, segments, minX, minZ, sizeM, x, 0);
    maxDropPerStep = Math.max(maxDropPerStep, Math.abs(prevY - curY));
    prevY = curY;
  }
  assert.ok(
    maxDropPerStep < 0.55,
    `rolling fill taper must stay gentle (<0.55m per 2m step), got ${maxDropPerStep.toFixed(3)}`
  );

  // Case 2: Steep 6.0m drop (no 4.5m cutoff) raises embankment smoothly across fillWidth = 6*2.1+10 = 22.6m
  const deepFillInput = makeFlatChunkInput(4.0, 10.0);
  const resDeep = buildTerrainChunkPayload(deepFillInput);
  const yDeepCenter = sampleBuiltHeight(resDeep.positions, segments, minX, minZ, sizeM, 0, 0);
  const yDeepSlope = sampleBuiltHeight(resDeep.positions, segments, minX, minZ, sizeM, 14.0, 0);
  const yDeepOutside = sampleBuiltHeight(resDeep.positions, segments, minX, minZ, sizeM, 32.0, 0);
  assert.ok(Math.abs(yDeepCenter - 9.90) < 0.05, `6m fill center should raise to 9.90, got ${yDeepCenter.toFixed(3)}`);
  assert.ok(yDeepSlope > 4.5 && yDeepSlope < 9.75, `6m fill slope should taper smoothly at x=14m, got ${yDeepSlope.toFixed(3)}`);
  assert.ok(Math.abs(yDeepOutside - 4.0) < 0.05, `outside 28m fill reach should match rawDEM 4.0, got ${yDeepOutside.toFixed(3)}`);
});

test('compact opaque ground-plunging V2 shoulder defines 0.55m lip, 1.25m tuck, and 1.8m..28m terrain-rooted retaining wall', () => {
  assert.equal(V2_GRAVEL_LIP_WIDTH_M, 0.55);
  assert.equal(V2_GRAVEL_LIP_DROP_M, 0.05);
  assert.equal(V2_EARTH_TAPER_MID_OUT_M, 0.90);
  assert.equal(V2_EARTH_TAPER_MID_DROP_M, 0.18);
  assert.equal(V2_EARTH_TAPER_OUT_M, 1.25);
  assert.equal(V2_EARTH_TAPER_DROP_M, 0.45);
  assert.equal(V2_SAFETY_TUCK_OUT_M, 1.45);
  assert.equal(V2_SAFETY_TUCK_DROP_M, 1.80);
  assert.equal(V2_MAX_SKIRT_DEPTH_M, 28.0);

  // Verify the tuck enters the tightly seated -0.10m terrain cleanly around 0.65-0.80m outside the white line
  const enterTerrainM =
    V2_GRAVEL_LIP_WIDTH_M +
    ((0.10 - V2_GRAVEL_LIP_DROP_M) / (V2_EARTH_TAPER_MID_DROP_M - V2_GRAVEL_LIP_DROP_M)) *
      (V2_EARTH_TAPER_MID_OUT_M - V2_GRAVEL_LIP_WIDTH_M);
  assert.ok(
    enterTerrainM >= 0.65 && enterTerrainM <= 0.80,
    `shoulder tuck should enter -0.10m terrain at 0.65-0.80m, got ${enterTerrainM.toFixed(3)}m`
  );

  // Verify battered retaining wall geometry roots to steep terrain below road without extra draw calls
  const course: CourseRoute = {
    id: 'v2-battered-wall-test',
    name: 'Cliff Retaining Wall Test',
    description: 'Steep alpine drop-off test',
    totalDistanceKm: 0.4,
    totalAscentMeters: 30,
    maxGradient: 9,
    sectors: [
      {
        id: 's1',
        name: 'Climb',
        description: 'Climb',
        startKm: 0,
        endKm: 0.4,
        avgGradient: 7.5,
        maxGradient: 9,
        roadType: 'tarmac',
      },
    ],
  };
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, undefined, undefined, undefined, {
    qualityTier: 'high',
  });
  built.setV2AsphaltMode(true);

  const countV2SkirtMeshes = () => {
    const grp = built.root.getObjectByName('road-v2-embankment-skirts');
    return grp ? grp.children.length : 0;
  };
  const initialMeshCount = countV2SkirtMeshes();
  assert.ok(initialMeshCount >= 1);

  // cliff drop where terrain outside right edge is 14m below road and left edge is 40m below (clamped to 28m)
  const frameScratch = {
    position: { x: 0, y: 0, z: 0 },
    tangent: { x: 0, y: 0, z: 1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    grade: 0,
    curvature: 0,
    overlapType: 'none' as const,
    isCanonicalPass: true,
    twoWayBlend: 0,
  };
  const maxDepth = built.rebuildV2EmbankmentSkirts((x, z) => {
    const n = spline.queryNearestRoad(x, z);
    if (!n) return null;
    spline.sampleRoadFrame(n.distAlongCourseM, 0, frameScratch);
    const signedLat =
      (x - frameScratch.position.x) * frameScratch.right.x +
      (z - frameScratch.position.z) * frameScratch.right.z;
    return signedLat < 0 ? n.roadY - 40.0 : n.roadY - 14.0;
  });
  assert.ok(
    Math.abs(maxDepth - 28.0) < 0.05,
    `expected max skirt depth clamped cleanly to 28.0m on 40m cliff, got ${maxDepth.toFixed(2)}m`
  );
  assert.equal(
    countV2SkirtMeshes(),
    initialMeshCount,
    'rebuilding terrain-rooted V2 skirts must reuse chunk meshes with 0 extra draw calls'
  );

  // Inspect direct geometry attributes from buildV2EmbankmentSkirtChunkGeometry
  const stations = spline.buildAdaptiveStations({ qualityTier: 'high' });
  const statsOut = { maxSkirtDepthM: 0 };
  const cliffGeom = buildV2EmbankmentSkirtChunkGeometry(
    spline,
    course,
    stations,
    0,
    Math.min(10, stations.count - 1),
    undefined,
    (x, z) => {
      const n = spline.queryNearestRoad(x, z);
      return n ? n.roadY - 10.0 : null;
    },
    statsOut
  );
  assert.ok(cliffGeom !== null);
  const dropAttr = cliffGeom.getAttribute('aWallDropM');
  const uvAttr = cliffGeom.getAttribute('uv');
  assert.ok(dropAttr !== undefined && uvAttr !== undefined);
  // Base vertex (idx 4) should have ~12.2m drop and outward run >= 1.25 + 12.2 * 0.22 = 3.93m
  const dropBase = dropAttr.getX(4);
  const outBase = uvAttr.getX(4);
  assert.ok(dropBase >= 12.0 && dropBase <= 12.5, `expected ~12.2m drop, got ${dropBase.toFixed(2)}m`);
  assert.ok(outBase >= 3.8 && outBase <= 4.1, `expected battered outward run ~3.9m, got ${outBase.toFixed(2)}m`);
  assert.ok(uvAttr.getY(14) > uvAttr.getY(4), 'uv.y must increase monotonically in world arc-length meters');

  cliffGeom.dispose();
  built.dispose();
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

test('V2 road embankment skirt morphs smoothly into +12cm raised granite curb and 1.25m concrete sidewalk inside towns', () => {
  const course: CourseRoute = {
    id: 'v2-urban-curb-test',
    name: 'Village Curb Test',
    description: 'Flat town avenue test',
    totalDistanceKm: 0.3,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Rue de Plumaugat',
        description: 'Village street',
        startKm: 0,
        endKm: 0.3,
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
      },
    ],
  };
  const spline = new CourseSpline3D(course);
  const stations = spline.buildAdaptiveStations({ qualityTier: 'high' });

  const ruralGeom = buildV2EmbankmentSkirtChunkGeometry(
    spline,
    course,
    stations,
    0,
    Math.min(8, stations.count - 1),
    undefined,
    () => -0.1,
    undefined,
    () => 0.0
  );
  const urbanGeom = buildV2EmbankmentSkirtChunkGeometry(
    spline,
    course,
    stations,
    0,
    Math.min(8, stations.count - 1),
    undefined,
    () => -0.1,
    undefined,
    () => 0.92
  );
  assert.ok(ruralGeom && urbanGeom);

  const ruralPos = ruralGeom.getAttribute('position');
  const ruralUrbanAttr = ruralGeom.getAttribute('aUrbanMix');
  const urbanPos = urbanGeom.getAttribute('position');
  const urbanMixAttr = urbanGeom.getAttribute('aUrbanMix');
  const urbanUv = urbanGeom.getAttribute('uv');
  assert.ok(ruralUrbanAttr && urbanMixAttr);

  // Rural row 0 left side: aUrbanMix === 0 and lip drops -0.05m below v0
  assert.equal(ruralUrbanAttr.getX(0), 0);
  assert.ok(ruralPos.getY(1) < ruralPos.getY(0), 'rural lip must slope downward below road edge');

  // Urban row 0 left side: aUrbanMix === 1, v1/v2 rise +0.12m curb above road topY, v3 sits at 1.25m sidewalk width
  assert.equal(urbanMixAttr.getX(1), 1);
  assert.ok(
    urbanPos.getY(1) - urbanPos.getY(0) >= V2_URBAN_CURB_HEIGHT_M,
    `urban granite curb must rise >= ${V2_URBAN_CURB_HEIGHT_M}m above gutter, got ${(urbanPos.getY(1) - urbanPos.getY(0)).toFixed(3)}m`
  );
  assert.ok(
    Math.abs(urbanPos.getY(2) - urbanPos.getY(1)) < 0.005,
    'curb top must stay level between front and back of curbstone'
  );
  assert.ok(
    Math.abs(urbanUv.getX(3) - V2_URBAN_SIDEWALK_WIDTH_M) < 0.01,
    `sidewalk outer width should be ${V2_URBAN_SIDEWALK_WIDTH_M}m, got ${urbanUv.getX(3).toFixed(3)}m`
  );

  ruralGeom.dispose();
  urbanGeom.dispose();
});

