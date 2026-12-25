/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  CONIFER_STYLE_TUNING,
  buildConiferTreeGeometry,
  buildStylizedConiferVariantGeometry,
  createOpaqueConiferMaterial,
  sampleConiferFoliageColor,
  type ConiferVariantIndex,
} from './treeGeometry3d.ts';
import { createDistanceFadeUniforms } from './distanceFadeShader.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import type { CourseRoute } from '../types.ts';

function makeAlpineTestCourse(): CourseRoute {
  const elevProfile: Array<[number, number]> = [];
  const gpsTrack: Array<[number, number]> = [];
  const totalKm = 2.6;
  const steps = 52;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const km = t * totalKm;
    const elev = 1280 + t * 240;
    elevProfile.push([km, elev]);
    gpsTrack.push([45.085 + t * 0.022, 6.062 + Math.sin(t * Math.PI * 2) * 0.004]);
  }
  return {
    id: 'test-alpine-conifers',
    name: 'Test Alpine Switchbacks',
    region: 'French Alps',
    distanceKm: totalKm,
    elevGainM: 240,
    theme: 'alpine',
    description: 'High-alpine pine forest switchbacks',
    difficulty: 'Hard',
    surface: 'Asphalt',
    elevProfile,
    gpsTrack,
    sectors: [],
  } as unknown as CourseRoute;
}

function countBraces(src: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '{') open++;
    else if (src[i] === '}') close++;
  }
  return { open, close };
}

test('CONIFER_STYLE_TUNING exposes expected stylized alpine conifer parameters', () => {
  assert.equal(CONIFER_STYLE_TUNING.variantCount, 3);
  for (const tiers of CONIFER_STYLE_TUNING.tierCounts) {
    assert.ok(tiers >= 4 && tiers <= 6, `tier count should be 4..6, got ${tiers}`);
  }
  for (const lobes of CONIFER_STYLE_TUNING.scallopLobes) {
    assert.ok(lobes >= 7 && lobes <= 10, `scallop lobes should be 7..10, got ${lobes}`);
  }
  assert.ok(CONIFER_STYLE_TUNING.tierOverlap >= 0.35 && CONIFER_STYLE_TUNING.tierOverlap <= 0.42);
  assert.equal(CONIFER_STYLE_TUNING.conicalNormalBlend, 0.7);
  assert.equal(CONIFER_STYLE_TUNING.wrapLightingFactor, 0.35);
  assert.equal(CONIFER_STYLE_TUNING.swayCutoffDistM, 50);
  assert.ok(
    CONIFER_STYLE_TUNING.popInFadeSpanM >= 35 && CONIFER_STYLE_TUNING.popInFadeSpanM <= 50,
    `popInFadeSpanM (${CONIFER_STYLE_TUNING.popInFadeSpanM}) should be 35..50m`
  );
  assert.deepEqual([...CONIFER_STYLE_TUNING.foliagePaletteHexes], [
    '#23422b',
    '#25453d',
    '#2f502c',
    '#385230',
  ]);
});

test('buildStylizedConiferVariantGeometry builds 3 distinct 120-180 tri opaque variants with baked AO, conical normals, and bark/foliage masking', () => {
  const heights: number[] = [];
  const radii: number[] = [];

  for (const variantIdx of [0, 1, 2] as const satisfies readonly ConiferVariantIndex[]) {
    const geo = buildStylizedConiferVariantGeometry(variantIdx, 404 + variantIdx * 37, false);
    assert.equal(geo.index, null, `variant ${variantIdx} must be non-indexed`);

    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const col = geo.getAttribute('color') as THREE.BufferAttribute;
    const mask = geo.getAttribute('aFoliageMask') as THREE.BufferAttribute;

    assert.ok(pos && norm && col && mask, `variant ${variantIdx} must have position, normal, color, and aFoliageMask`);
    const triCount = pos.count / 3;
    assert.ok(
      triCount >= 120 && triCount <= 180,
      `variant ${variantIdx} tri count (${triCount}) should be within 120..180`
    );
    assert.ok(triCount <= 150, `variant ${variantIdx} tri count (${triCount}) should also respect <=150 GPU budget`);

    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    assert.ok(Math.abs(box.min.y - -1.4) < 0.02, `variant ${variantIdx} must include -1.4m hillside root skirt`);
    heights.push(box.max.y);
    radii.push(Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z)));

    let barkVerts = 0;
    let foliageVerts = 0;
    let minFoliageLum = Infinity;
    let maxFoliageLum = -Infinity;
    let outwardRadialSum = 0;

    for (let i = 0; i < pos.count; i++) {
      const m = mask.getX(i);
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      const nLen = Math.hypot(nx, ny, nz);
      assert.ok(Number.isFinite(nLen) && Math.abs(nLen - 1.0) < 1e-3, `normal must be unit length, got ${nLen}`);

      if (m < 0.5) {
        barkVerts++;
        assert.equal(m, 0, 'bark vertex mask must be 0.0');
      } else {
        foliageVerts++;
        assert.equal(m, 1, 'foliage vertex mask must be 1.0');
        const lum = (col.getX(i) + col.getY(i) + col.getZ(i)) / 3;
        if (lum < minFoliageLum) minFoliageLum = lum;
        if (lum > maxFoliageLum) maxFoliageLum = lum;

        const px = pos.getX(i);
        const pz = pos.getZ(i);
        const rLen = Math.hypot(px, pz);
        if (rLen > 0.25) {
          outwardRadialSum += (px / rLen) * nx + (pz / rLen) * nz;
        }
      }
    }

    assert.ok(barkVerts > 0 && foliageVerts > 0, `variant ${variantIdx} must batch both bark and foliage vertices`);
    assert.ok(
      minFoliageLum >= 0.50 && minFoliageLum <= 0.68,
      `variant ${variantIdx} underside/inner AO (${minFoliageLum.toFixed(3)}) should be in 0.50..0.68`
    );
    assert.ok(
      maxFoliageLum >= 1.05 && maxFoliageLum <= 1.16,
      `variant ${variantIdx} outer tips/spire AO (${maxFoliageLum.toFixed(3)}) should be in 1.05..1.16`
    );
    assert.ok(outwardRadialSum > 0, `variant ${variantIdx} conical normals must face predominantly outward`);

    geo.dispose();
  }

  // Tall slender spruce (variant 0) is tallest & narrowest; mountain fir (variant 2) is shortest & widest
  assert.ok(heights[0] > heights[1] && heights[1] > heights[2], `expected distinct silhouette heights, got ${heights}`);
  assert.ok(radii[2] > radii[0], `expected mountain fir radius (${radii[2]}) > slender spruce (${radii[0]})`);

  // Verify trunk contact AO directly beneath lowest bough tier (~0.65)
  const { trunkGeo, foliageGeo } = buildConiferTreeGeometry(404, false);
  const tPos = trunkGeo.getAttribute('position') as THREE.BufferAttribute;
  const tCol = trunkGeo.getAttribute('color') as THREE.BufferAttribute;
  let rootFlareLum = 0;
  let rootFlareCount = 0;
  let underSkirtLum = 0;
  let underSkirtCount = 0;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const lum = (tCol.getX(i) + tCol.getY(i) + tCol.getZ(i)) / 3;
    if (Math.abs(y) < 0.05) {
      rootFlareLum += lum;
      rootFlareCount++;
    } else if (y > 1.3 && y < 2.2) {
      underSkirtLum += lum;
      underSkirtCount++;
    }
  }
  assert.ok(rootFlareCount > 0 && underSkirtCount > 0);
  const ratio = (underSkirtLum / underSkirtCount) / (rootFlareLum / rootFlareCount);
  assert.ok(ratio >= 0.55 && ratio <= 0.72, `expected trunk contact AO under skirt ~0.65 of root flare, got ${ratio.toFixed(3)}`);
  trunkGeo.dispose();
  foliageGeo.dispose();
});

test('createOpaqueConiferMaterial configures opaque wrap-lit GLSL shader with selective tinting, 50m sway cutoff, and vertex scale pop-in fade', () => {
  const timeUniform = { value: 0 };
  const fadeUniforms = createDistanceFadeUniforms(210, 295, 28, 0.55);
  const mat = createOpaqueConiferMaterial(timeUniform, fadeUniforms, 'test-conifer-opaque');

  assert.ok(mat instanceof THREE.MeshLambertMaterial);
  assert.equal(mat.transparent, false);
  assert.equal(mat.alphaTest, 0);
  assert.equal(mat.depthWrite, true);
  assert.equal(mat.side, THREE.FrontSide);
  assert.equal(mat.vertexColors, true);

  const mockShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  mat.onBeforeCompile(mockShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);

  assert.ok(mockShader.vertexShader.includes('attribute float aFoliageMask;'));
  assert.ok(mockShader.vertexShader.includes('mix( vColor.rgb, vColor.rgb * instanceColor.rgb, aFoliageMask )'));
  assert.ok(mockShader.vertexShader.includes('uConiferSwayCutoff'));
  assert.ok(mockShader.vertexShader.includes('uConiferPopInSpan'));
  assert.ok(mockShader.vertexShader.includes('transformed = vec3( 0.0 );'));

  assert.ok(mockShader.fragmentShader.includes('uConiferWrap'));
  assert.ok(mockShader.fragmentShader.includes('( rawDotNL + uConiferWrap ) / ( 1.0 + uConiferWrap )'));
  assert.ok(mockShader.fragmentShader.includes('uConiferShadowFloor'));
  assert.ok(mockShader.fragmentShader.includes('uConiferSunRim'));

  const vBraces = countBraces(mockShader.vertexShader);
  const fBraces = countBraces(mockShader.fragmentShader);
  assert.equal(vBraces.open, vBraces.close, 'vertex shader braces must be balanced');
  assert.equal(fBraces.open, fBraces.close, 'fragment shader braces must be balanced');

  const c1 = new THREE.Color();
  const c2 = new THREE.Color();
  sampleConiferFoliageColor(1234, 7, c1);
  sampleConiferFoliageColor(1234, 7, c2);
  assert.equal(c1.getHex(), c2.getHex(), 'sampleConiferFoliageColor must be deterministic');
  assert.ok(c1.g > c1.r && c1.g >= c1.b * 0.85, 'conifer palette color should stay alpine evergreen');

  mat.dispose();
});

test('SceneryInstancer3D and RoadsideClutter3D batch conifers as 1 opaque draw call per variant with zero separate conifer trunk draw calls', async () => {
  const course = makeAlpineTestCourse();
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
  });
  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'alpine', 3);

  const coniferMeshes: THREE.InstancedMesh[] = [];
  let coniferTrunkMeshCount = 0;
  let deciduousAlphaMeshCount = 0;

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes(':pine') || obj.name.includes(':snowPine')) {
      if (obj.name.endsWith(':trunk')) {
        coniferTrunkMeshCount++;
      } else if (obj.name.endsWith(':foliage')) {
        coniferMeshes.push(obj);
      }
    } else if (obj.name.includes(':deciduous:foliage')) {
      deciduousAlphaMeshCount++;
      const mat = obj.material as THREE.MeshLambertMaterial;
      assert.ok(mat.alphaTest > 0.4, 'broadleaf/deciduous trees must remain untouched');
    }
  });

  assert.equal(coniferTrunkMeshCount, 0, 'conifers must not spawn separate :trunk InstancedMesh draw calls');
  assert.ok(coniferMeshes.length >= 3, `expected multiple opaque conifer variant meshes, got ${coniferMeshes.length}`);
  for (const mesh of coniferMeshes) {
    const mat = mesh.material as THREE.MeshLambertMaterial;
    assert.equal(mat.transparent, false, `${mesh.name} must be opaque`);
    assert.equal(mat.alphaTest, 0, `${mesh.name} must have alphaTest: 0 (no alpha cutout overdraw)`);
    assert.equal(mat.depthWrite, true, `${mesh.name} must write depth`);
    assert.ok(mesh.geometry.getAttribute('aFoliageMask'), `${mesh.name} must carry aFoliageMask attribute`);
  }

  // Verify RoadsideClutter3D uses opaque single-draw-call conifers for alpine roadside trees
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'alpine');
  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(400, 0, camFrame);
  const camPos = new THREE.Vector3(camFrame.position.x, camFrame.position.y + 4, camFrame.position.z);
  clutter.update(400, 0.5, 1100, camPos);

  const clutterTreeA = clutter.root.getObjectByName('clutter-trees-a') as THREE.InstancedMesh;
  const clutterTreeATrunk = clutter.root.getObjectByName('clutter-trees-a-trunk') as THREE.InstancedMesh;
  const clutterSpruce = clutter.root.getObjectByName('clutter-conifer-spruce') as THREE.InstancedMesh;
  const clutterFir = clutter.root.getObjectByName('clutter-conifer-fir') as THREE.InstancedMesh;

  for (const m of [clutterTreeA, clutterSpruce, clutterFir]) {
    assert.ok(m, 'expected opaque clutter conifer variant mesh');
    const mat = m.material as THREE.MeshLambertMaterial;
    assert.equal(mat.transparent, false);
    assert.equal(mat.alphaTest, 0);
    assert.equal(mat.depthWrite, true);
    assert.ok(m.geometry.getAttribute('aFoliageMask'));
  }
  assert.equal(clutterTreeATrunk.visible, false, 'conifer primary layer must not emit separate trunk draw calls');
  const stats = clutter.getActiveStats();
  assert.ok(stats.trees > 20, `expected active roadside conifer trees on alpine course, got ${stats.trees}`);
  assert.ok(deciduousAlphaMeshCount >= 0);

  scenery.dispose();
  clutter.dispose();
  terrain.dispose();
});
