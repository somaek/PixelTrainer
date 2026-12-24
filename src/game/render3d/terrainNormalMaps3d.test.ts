/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildTerrainNormalMapPair,
  buildVergeNormalMap,
  resolveTerrainNormalBiomeFamily,
  type TerrainNormalBiomeFamily,
} from './terrainNormalMaps3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { buildCourseRoadMeshes, computeBiomeVergeGrassRGB } from './roadMeshBuilder.ts';
import type { CourseRoute } from '../types.ts';

function computeNormalStats(tex: THREE.DataTexture): {
  meanNz: number;
  stdNx: number;
  stdNy: number;
  minLen: number;
  maxLen: number;
  edgeDiffAvg: number;
} {
  const { width, height, data } = tex.image as {
    width: number;
    height: number;
    data: Uint8Array;
  };
  const count = width * height;
  let sumNx = 0;
  let sumNy = 0;
  let sumNz = 0;
  let sumNx2 = 0;
  let sumNy2 = 0;
  let minLen = Infinity;
  let maxLen = 0;

  for (let i = 0; i < count; i++) {
    const idx = i * 4;
    const nx = (data[idx] / 255) * 2 - 1;
    const ny = (data[idx + 1] / 255) * 2 - 1;
    const nz = (data[idx + 2] / 255) * 2 - 1;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    assert.ok(Number.isFinite(len), 'decoded normal must be finite');
    assert.equal(data[idx + 3], 255, 'alpha channel must be opaque 255');
    if (len < minLen) minLen = len;
    if (len > maxLen) maxLen = len;
    sumNx += nx;
    sumNy += ny;
    sumNz += nz;
    sumNx2 += nx * nx;
    sumNy2 += ny * ny;
  }

  const meanNx = sumNx / count;
  const meanNy = sumNy / count;
  const meanNz = sumNz / count;
  const stdNx = Math.sqrt(Math.max(0, sumNx2 / count - meanNx * meanNx));
  const stdNy = Math.sqrt(Math.max(0, sumNy2 / count - meanNy * meanNy));

  // Measure horizontal wrap seam continuity (col 0 vs col width-1)
  let edgeDiff = 0;
  for (let y = 0; y < height; y++) {
    const left = (y * width) * 4;
    const right = (y * width + (width - 1)) * 4;
    edgeDiff +=
      Math.abs(data[left] - data[right]) +
      Math.abs(data[left + 1] - data[right + 1]) +
      Math.abs(data[left + 2] - data[right + 2]);
  }
  const edgeDiffAvg = edgeDiff / (height * 3);

  return { meanNz, stdNx, stdNy, minLen, maxLen, edgeDiffAvg };
}

function makeSimpleCourse(id: string, theme: CourseRoute['theme']): CourseRoute {
  const pts: CourseRoute['gpxTrackPoints'] = [];
  const totalM = 1200;
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const dist = (i / steps) * totalM;
    pts.push({
      lat: 44.1 + dist / 111320,
      lon: 6.9,
      ele: 1000 + Math.sin(i * 0.25) * 45,
      cumulativeDistanceMeters: dist,
    });
  }
  return {
    id,
    name: `Test ${id}`,
    description: `Synthetic test route for ${id}`,
    totalDistanceKm: totalM / 1000,
    totalAscentMeters: 120,
    maxGradient: 0.06,
    theme,
    sectors: [
      {
        id: 'sec-1',
        name: 'Opening',
        description: 'Opening sector',
        startKm: 0,
        endKm: totalM / 1000,
        roadType: 'tarmac',
        theme,
        avgGradient: 0.02,
        maxGradient: 0.06,
        terrainStyle: 'undulated',
      },
    ],
    gpxTrackPoints: pts,
  };
}

test('resolveTerrainNormalBiomeFamily maps all 10 biomes into 4 distinct families', () => {
  assert.equal(resolveTerrainNormalBiomeFamily('alpine'), 'alpine');
  assert.equal(resolveTerrainNormalBiomeFamily('nordic'), 'alpine');
  assert.equal(resolveTerrainNormalBiomeFamily('arid'), 'arid');
  assert.equal(resolveTerrainNormalBiomeFamily('desert'), 'arid');
  assert.equal(resolveTerrainNormalBiomeFamily('mediterranean'), 'mediterranean');
  assert.equal(resolveTerrainNormalBiomeFamily('tuscany'), 'mediterranean');
  assert.equal(resolveTerrainNormalBiomeFamily('french-countryside'), 'temperate');
  assert.equal(resolveTerrainNormalBiomeFamily('northern-classics'), 'temperate');
  assert.equal(resolveTerrainNormalBiomeFamily('east-asia'), 'temperate');
  assert.equal(resolveTerrainNormalBiomeFamily('city'), 'temperate');
  assert.equal(resolveTerrainNormalBiomeFamily(undefined), 'temperate');
});

test('all biome terrain normal map pairs are linear unit normals with distinct character and seamless tiling', () => {
  const families: TerrainNormalBiomeFamily[] = ['alpine', 'temperate', 'arid', 'mediterranean'];
  const groundSamples: number[] = [];

  for (const family of families) {
    const pair = buildTerrainNormalMapPair(family, 64);
    assert.equal(pair.family, family);

    for (const [label, tex] of [
      ['ground', pair.groundNormalMap],
      ['rock', pair.rockNormalMap],
    ] as const) {
      assert.equal(tex.colorSpace, THREE.NoColorSpace, `${family} ${label} normalMap must be linear`);
      assert.equal(tex.wrapS, THREE.RepeatWrapping);
      assert.equal(tex.wrapT, THREE.RepeatWrapping);
      assert.equal(tex.generateMipmaps, true);
      assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
      assert.equal(tex.magFilter, THREE.LinearFilter);

      const stats = computeNormalStats(tex);
      assert.ok(stats.meanNz > 0.72, `${family} ${label} mean nz should face upward, got ${stats.meanNz}`);
      assert.ok(stats.stdNx > 0.03, `${family} ${label} should have X relief, got ${stats.stdNx}`);
      assert.ok(stats.stdNy > 0.03, `${family} ${label} should have Y relief, got ${stats.stdNy}`);
      assert.ok(stats.minLen > 0.96 && stats.maxLen < 1.04, `${family} ${label} normals must stay unit-length`);
      assert.ok(stats.edgeDiffAvg < 35, `${family} ${label} wrap seam too harsh: ${stats.edgeDiffAvg}`);
    }

    const d = (pair.groundNormalMap.image as { data: Uint8Array }).data;
    groundSamples.push(d[(17 * 64 + 29) * 4] * 256 + d[(17 * 64 + 29) * 4 + 1]);

    pair.groundNormalMap.dispose();
    pair.rockNormalMap.dispose();
  }

  assert.equal(new Set(groundSamples).size, 4, 'each biome family must generate distinct ground normal relief');
});

test('verge normal maps stay linear, clamped on U, repeated on V, and differentiate paved vs unpaved shoulders', () => {
  const paved = buildVergeNormalMap({ isAridShoulder: false, isAustralia: false, omitGravelLip: false }, 64);
  const unpaved = buildVergeNormalMap({ isAridShoulder: false, isAustralia: false, omitGravelLip: true }, 64);
  const arid = buildVergeNormalMap({ isAridShoulder: true, isAustralia: false, omitGravelLip: false }, 64);

  for (const tex of [paved, unpaved, arid]) {
    assert.equal(tex.colorSpace, THREE.NoColorSpace);
    assert.equal(tex.wrapS, THREE.ClampToEdgeWrapping);
    assert.equal(tex.wrapT, THREE.RepeatWrapping);
    const stats = computeNormalStats(tex);
    assert.ok(stats.meanNz > 0.78);
    assert.ok(stats.stdNx > 0.025 && stats.stdNy > 0.025);
  }

  const pData = (paved.image as { data: Uint8Array }).data;
  const uData = (unpaved.image as { data: Uint8Array }).data;
  let lipDiff = 0;
  for (let y = 0; y < 64; y++) {
    const idx = (y * 64 + 3) * 4;
    lipDiff += Math.abs(pData[idx] - uData[idx]) + Math.abs(pData[idx + 1] - uData[idx + 1]);
  }
  assert.ok(lipDiff > 100, 'paved gravel-lip shoulder normal map must differ from unpaved grass shoulder');

  paved.dispose();
  unpaved.dispose();
  arid.dispose();
});

test('Terrain3D Tier 1 injects biome-aware world-space normal perturbation over satellite imagery without touching Tier 2', async () => {
  const terrain = new Terrain3D();
  const alpineCourse = makeSimpleCourse('mercantour-normal-test', 'alpine');
  const alpineSpline = new CourseSpline3D(alpineCourse);
  await terrain.buildForCourse(alpineSpline, alpineCourse, 'alpine');

  assert.equal(terrain.getActiveNormalMapPair().family, 'alpine');

  let checkedTier1 = false;
  let checkedTier2 = false;
  terrain.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const isTier1 = obj.name.startsWith('terrain-near-');
    const isTier2 = obj.name.startsWith('terrain-far-');
    if (!isTier1 && !isTier2) return;
    if ((isTier1 && checkedTier1) || (isTier2 && checkedTier2)) return;

    const mat = obj.material as THREE.MeshLambertMaterial;
    assert.ok(mat instanceof THREE.MeshLambertMaterial);
    const mockShader = {
      uniforms: {},
      vertexShader: THREE.ShaderChunk.meshlambert_vert,
      fragmentShader: THREE.ShaderChunk.meshlambert_frag,
    } as unknown as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(mockShader, null as unknown as THREE.WebGLRenderer);

    assert.equal(mockShader.uniforms.uTerrainColorMode?.value, 1);
    assert.equal(mockShader.fragmentShader.split('float camDist =').length - 1, 1);

    if (isTier1) {
      assert.ok(mockShader.uniforms.uGroundNormalMap?.value instanceof THREE.DataTexture);
      assert.ok(mockShader.uniforms.uRockNormalMap?.value instanceof THREE.DataTexture);
      assert.equal(
        (mockShader.uniforms.uGroundNormalMap.value as THREE.DataTexture).colorSpace,
        THREE.NoColorSpace
      );
      assert.ok(mockShader.fragmentShader.includes('uGroundNormalMap'));
      assert.ok(mockShader.fragmentShader.includes('uRockNormalMap'));
      assert.ok(mockShader.fragmentShader.includes('perturbedWorldN'));
      assert.ok(mockShader.fragmentShader.includes('triW'));
      assert.ok(!mockShader.fragmentShader.includes('sideAxis'));
      assert.ok(mockShader.fragmentShader.includes('viewMatrix'));
      assert.ok(mockShader.fragmentShader.includes('satMicroSurface'));
      assert.ok(!mockShader.fragmentShader.includes('#include <normal_fragment_maps>\n\t#include <emissivemap_fragment>'));
      checkedTier1 = true;
    } else {
      assert.equal(mockShader.uniforms.uGroundNormalMap, undefined);
      assert.equal(mockShader.uniforms.uRockNormalMap, undefined);
      assert.ok(!mockShader.fragmentShader.includes('perturbedWorldN'));
      checkedTier2 = true;
    }
  });
  assert.equal(checkedTier1, true);
  assert.equal(checkedTier2, true);

  // Rebuilding for desert swaps the active normal-map family cleanly
  const desertCourse = makeSimpleCourse('desert-normal-test', 'desert');
  const desertSpline = new CourseSpline3D(desertCourse);
  await terrain.buildForCourse(desertSpline, desertCourse, 'desert');
  assert.equal(terrain.getActiveNormalMapPair().family, 'arid');

  terrain.dispose();
});

test('original-world road verge materials bind linear tangent-space normal maps on MeshLambertMaterial', () => {
  const course = makeSimpleCourse('verge-normal-test', 'alpine');
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, 'alpine');

  try {
    const vergeGroup = built.root.getObjectByName('road-verge-apron');
    assert.ok(vergeGroup, 'expected road-verge-apron group');
    let vergeMesh: THREE.Mesh | null = null;
    vergeGroup.traverse((obj) => {
      if (!vergeMesh && obj instanceof THREE.Mesh) vergeMesh = obj;
    });
    assert.ok(vergeMesh, 'expected at least one verge mesh inside road-verge-apron');
    const mats = (vergeMesh as THREE.Mesh).material;
    assert.ok(Array.isArray(mats) && mats.length === 3, 'expected [vergeMat, sidewalkMat, unpavedVergeMat]');

    const vergeMat = mats[0] as THREE.MeshLambertMaterial;
    const sidewalkMat = mats[1] as THREE.MeshLambertMaterial;
    const unpavedVergeMat = mats[2] as THREE.MeshLambertMaterial;

    for (const [label, mat] of [
      ['vergeMat', vergeMat],
      ['unpavedVergeMat', unpavedVergeMat],
    ] as const) {
      assert.ok(mat instanceof THREE.MeshLambertMaterial, `${label} must be MeshLambertMaterial`);
      assert.ok(mat.normalMap instanceof THREE.DataTexture, `${label} must bind DataTexture normalMap`);
      assert.equal(mat.normalMap.colorSpace, THREE.NoColorSpace, `${label} normalMap must be linear`);
      assert.equal(mat.normalMap.wrapS, THREE.ClampToEdgeWrapping);
      assert.equal(mat.normalMap.wrapT, THREE.RepeatWrapping);
      assert.ok(mat.normalScale.x > 0 && mat.normalScale.y > 0);
    }
    assert.ok(sidewalkMat instanceof THREE.MeshLambertMaterial);
    assert.equal(sidewalkMat.normalMap, null, 'urban sidewalk material should remain untouched');
  } finally {
    built.dispose();
  }
});

test('original-world verge materials seamlessly blend satellite ground colors with feathered noise and preserve urban sidewalks', () => {
  const course = makeSimpleCourse('verge-sat-blend-test', 'northern-classics');
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, 'northern-classics');

  try {
    const vergeGroup = built.root.getObjectByName('road-verge-apron');
    assert.ok(vergeGroup, 'expected road-verge-apron group');
    const vergeMeshes: THREE.Mesh[] = [];
    vergeGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) vergeMeshes.push(obj);
    });
    assert.ok(vergeMeshes.length > 0, 'expected verge chunk meshes');

    const mats = vergeMeshes[0].material as THREE.MeshLambertMaterial[];
    const [vergeMat, sidewalkMat, unpavedVergeMat] = mats;

    let sharedEnabledUniform: { value: number } | null = null;
    for (const [label, mat] of [
      ['vergeMat', vergeMat],
      ['unpavedVergeMat', unpavedVergeMat],
    ] as const) {
      assert.equal(mat.fog, true, `${label} must keep fog enabled`);
      const mockShader = {
        uniforms: {},
        vertexShader: THREE.ShaderChunk.meshlambert_vert,
        fragmentShader: THREE.ShaderChunk.meshlambert_frag,
      } as unknown as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(mockShader, null as unknown as THREE.WebGLRenderer);

      assert.ok(mockShader.uniforms.uVergeSatEnabled, `${label} must bind uVergeSatEnabled`);
      assert.equal(mockShader.uniforms.uVergeSatEnabled.value, 1.0);
      sharedEnabledUniform = mockShader.uniforms.uVergeSatEnabled as { value: number };
      assert.ok(mockShader.vertexShader.includes('attribute vec3 aSatColor;'));
      assert.ok(mockShader.vertexShader.includes('attribute float aSatBlend;'));
      assert.ok(mockShader.fragmentShader.includes('vergeNoise2'));
      assert.ok(mockShader.fragmentShader.includes('uVergeSatEnabled'));
      assert.ok(mockShader.fragmentShader.includes('edgeGrain'));
      assert.ok(mockShader.uniforms.uGutterEarthColor?.value instanceof THREE.Color);
      assert.ok(mockShader.vertexShader.includes('attribute float aGutterDirt;'));
      assert.ok(mockShader.fragmentShader.includes('troughAO'));
      assert.ok(mockShader.fragmentShader.includes('bankLipShadow'));
    }

    const swShader = {
      uniforms: {},
      vertexShader: THREE.ShaderChunk.meshlambert_vert,
      fragmentShader: THREE.ShaderChunk.meshlambert_frag,
    } as unknown as THREE.WebGLProgramParametersWithUniforms;
    sidewalkMat.onBeforeCompile(swShader, null as unknown as THREE.WebGLRenderer);
    assert.equal(swShader.uniforms.uVergeSatEnabled, undefined, 'sidewalkMat must not receive satellite blend');
    assert.equal(swShader.uniforms.uGutterEarthColor, undefined, 'sidewalkMat must not receive dirt gutter shader');

    // Every verge & wall skirt mesh exposes matching aSatColor / aSatBlend / aGutterDirt buffer attributes
    const checkAttrs = (groupName: string) => {
      const grp = built.root.getObjectByName(groupName);
      if (!grp) return;
      grp.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const cAttr = obj.geometry.getAttribute('aSatColor');
        const bAttr = obj.geometry.getAttribute('aSatBlend');
        const gAttr = obj.geometry.getAttribute('aGutterDirt');
        assert.ok(cAttr && cAttr.itemSize === 3, `${groupName}/${obj.name} missing vec3 aSatColor`);
        assert.ok(bAttr && bAttr.itemSize === 1, `${groupName}/${obj.name} missing float aSatBlend`);
        assert.ok(gAttr && gAttr.itemSize === 1, `${groupName}/${obj.name} missing float aGutterDirt`);
      });
    };
    checkAttrs('road-verge-apron');
    checkAttrs('road-wall-skirts');

    const ruralGutterAttr = vergeMeshes[0].geometry.getAttribute('aGutterDirt') as THREE.BufferAttribute;
    assert.ok(
      Math.abs(ruralGutterAttr.getX(0) - 0.68) < 0.05,
      `rural tarmac verge should have subtle ~0.68 dirt gutter weight, got ${ruralGutterAttr.getX(0)}`
    );

    // Sample sRGB color and verify linear conversion + blend mask activation
    const srgbR = 120;
    const srgbG = 140;
    const srgbB = 80;
    const expectedLinear = new THREE.Color().setRGB(
      srgbR / 255,
      srgbG / 255,
      srgbB / 255,
      THREE.SRGBColorSpace
    );
    const updatedCount = built.updateVergeSatelliteColors((_x, _z, out) => {
      out.r = srgbR;
      out.g = srgbG;
      out.b = srgbB;
      return true;
    });
    assert.ok(updatedCount > 0, 'expected rural verge vertices to be populated with satellite colors');

    const cAttr = vergeMeshes[0].geometry.getAttribute('aSatColor') as THREE.BufferAttribute;
    const bAttr = vergeMeshes[0].geometry.getAttribute('aSatBlend') as THREE.BufferAttribute;
    assert.ok(Math.abs(cAttr.getX(0) - expectedLinear.r) < 1e-4);
    assert.ok(Math.abs(cAttr.getY(0) - expectedLinear.g) < 1e-4);
    assert.ok(Math.abs(cAttr.getZ(0) - expectedLinear.b) < 1e-4);
    assert.equal(bAttr.getX(0), 1.0);

    // Toggle blend uniform off/on cleanly
    built.setVergeSatelliteBlendEnabled(false);
    assert.equal(sharedEnabledUniform?.value, 0.0);
    built.setVergeSatelliteBlendEnabled(true);
    assert.equal(sharedEnabledUniform?.value, 1.0);

    // Rebuilding shoulders preserves the active satellite sampler
    built.rebuildRetainingWalls(
      () => 0,
      () => 0,
      () => 0,
      () => 0
    );
    const rebuiltVergeGroup = built.root.getObjectByName('road-verge-apron');
    assert.ok(rebuiltVergeGroup);
    let rebuiltMesh: THREE.Mesh | null = null;
    rebuiltVergeGroup.traverse((obj) => {
      if (!rebuiltMesh && obj instanceof THREE.Mesh) rebuiltMesh = obj;
    });
    assert.ok(rebuiltMesh);
    const rebuiltBAttr = (rebuiltMesh as THREE.Mesh).geometry.getAttribute('aSatBlend') as THREE.BufferAttribute;
    assert.equal(rebuiltBAttr.getX(0), 1.0, 'rebuild must re-apply active satellite colors');

    // Urban stretches stay ineligible (aSatBlend === 0 && aGutterDirt === 0)
    built.rebuildRetainingWalls(
      () => 0,
      () => 0,
      () => 1,
      () => 1
    );
    const urbanVergeGroup = built.root.getObjectByName('road-verge-apron');
    let urbanMesh: THREE.Mesh | null = null;
    urbanVergeGroup?.traverse((obj) => {
      if (!urbanMesh && obj instanceof THREE.Mesh) urbanMesh = obj;
    });
    const urbanBAttr = (urbanMesh as THREE.Mesh | null)?.geometry.getAttribute('aSatBlend') as THREE.BufferAttribute | undefined;
    const urbanGAttr = (urbanMesh as THREE.Mesh | null)?.geometry.getAttribute('aGutterDirt') as THREE.BufferAttribute | undefined;
    if (urbanBAttr && urbanGAttr) {
      for (let i = 0; i < urbanBAttr.count; i++) {
        assert.equal(urbanBAttr.getX(i), 0.0, 'urban sidewalk vertices must never blend satellite colors');
        assert.equal(urbanGAttr.getX(i), 0.0, 'urban sidewalk vertices must never render dirt gutter');
      }
    }

    // Passing null clears blend weights back to 0
    built.rebuildRetainingWalls(
      () => 0,
      () => 0,
      () => 0,
      () => 0
    );
    built.updateVergeSatelliteColors(null);
    const clearedGroup = built.root.getObjectByName('road-verge-apron');
    clearedGroup?.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const clearedB = obj.geometry.getAttribute('aSatBlend') as THREE.BufferAttribute;
      for (let i = 0; i < clearedB.count; i++) {
        assert.equal(clearedB.getX(i), 0.0);
      }
    });
  } finally {
    built.dispose();
  }

  // Cobble sectors receive full (1.0) dirt gutter weight along unpaved verges
  const cobbleCourse = makeSimpleCourse('cobble-gutter-test', 'northern-classics');
  cobbleCourse.sectors[0].roadType = 'cobbles';
  const cobbleSpline = new CourseSpline3D(cobbleCourse);
  const cobbleBuilt = buildCourseRoadMeshes(cobbleSpline, cobbleCourse, 'northern-classics');
  try {
    const vergeGroup = cobbleBuilt.root.getObjectByName('road-verge-apron');
    let cobbleVergeMesh: THREE.Mesh | null = null;
    vergeGroup?.traverse((obj) => {
      if (!cobbleVergeMesh && obj instanceof THREE.Mesh) cobbleVergeMesh = obj;
    });
    assert.ok(cobbleVergeMesh);
    const gAttr = (cobbleVergeMesh as THREE.Mesh).geometry.getAttribute('aGutterDirt') as THREE.BufferAttribute;
    const midVert = Math.floor(gAttr.count / 2);
    assert.ok(
      Math.abs(gAttr.getX(midVert) - 1.0) < 1e-4,
      `cobble sector interior verge must have full 1.0 dirt gutter weight, got ${gAttr.getX(midVert)}`
    );
  } finally {
    cobbleBuilt.dispose();
  }

  // Mediterranean fallback grass stays warm coastal olive rather than ocean-blue teal
  const medGrass = computeBiomeVergeGrassRGB('#0369a1', false, false, 'mediterranean');
  assert.ok(
    medGrass.lr >= 115 && medGrass.lg >= 120 && medGrass.lb < medGrass.lg * 0.72,
    `mediterranean fallback verge grass must avoid teal cast, got (${medGrass.lr}, ${medGrass.lg}, ${medGrass.lb})`
  );
});
