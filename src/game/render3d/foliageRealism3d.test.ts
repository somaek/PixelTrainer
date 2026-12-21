/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute } from '../types.ts';
import {
  createFoliageAtlasTexture,
  createGrassTuftTexture,
  FOLIAGE_ATLAS_SIZE,
  GRASS_TUFT_TEX_SIZE,
  type FoliageTextureFamily,
} from './foliageTextures3d.ts';
import {
  buildEucalyptusTreeGeometry,
  buildMidgroundTreeSilhouetteGeo,
  getFoliageTextureFamilyForTree,
  isAustraliaRegion,
  type MidgroundTreeSilhouetteStyle,
} from './treeGeometry3d.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { buildCourseRoadMeshes } from './roadMeshBuilder.ts';

function makeAdelaideHillsCourse(): CourseRoute {
  // Real-world Adelaide Hills coordinates near Cudlee Creek -> Uraidla (South Australia)
  const geoPoints: [number, number][] = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    geoPoints.push([
      -34.845 - t * 0.036,
      138.822 - t * 0.045,
    ]);
  }
  return {
    id: 'tdu-stage-2-cudlee-creek-uraidla',
    name: 'Cudlee Creek to Uraidla',
    description: 'Adelaide Hills Stage 2 through Fox Creek Rd and eucalyptus valleys.',
    totalDistanceKm: 5.0,
    totalAscentMeters: 165,
    maxGradient: 0.08,
    theme: 'arid',
    geoPoints,
    sectors: [
      {
        id: 'fox-creek',
        name: 'Fox Creek Rd',
        startKm: 0,
        endKm: 5.0,
        description: 'Sunlit Australian hills lined with golden grass and gum trees.',
        avgGradient: 0.025,
        maxGradient: 0.08,
        terrainStyle: 'undulated',
      },
    ],
  };
}

test('Botanical foliage atlases and grass tuft textures bake valid RGBA DataTextures without dark mip fringes', () => {
  const families: FoliageTextureFamily[] = [
    'eucalyptus',
    'broadleaf',
    'conifer',
    'mediterranean',
    'shrub',
  ];

  for (const family of families) {
    const tex = createFoliageAtlasTexture(family, 4);
    assert.equal(tex.colorSpace, THREE.SRGBColorSpace);
    assert.equal(tex.image.width, FOLIAGE_ATLAS_SIZE);
    assert.equal(tex.image.height, FOLIAGE_ATLAS_SIZE);
    const data = tex.image.data as Uint8Array;
    assert.equal(data.length, FOLIAGE_ATLAS_SIZE * FOLIAGE_ATLAS_SIZE * 4);

    let opaqueCount = 0;
    let transparentWithZeroRgb = 0;
    let transparentTotal = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a >= 110) {
        opaqueCount++;
      } else {
        transparentTotal++;
        if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) {
          transparentWithZeroRgb++;
        }
      }
    }
    const coverage = opaqueCount / (FOLIAGE_ATLAS_SIZE * FOLIAGE_ATLAS_SIZE);
    assert.ok(
      coverage >= 0.2 && coverage <= 0.85,
      `expected ${family} atlas coverage in [0.20..0.85], got ${coverage.toFixed(3)}`
    );
    assert.ok(
      transparentTotal > 0,
      `expected ${family} atlas to have alpha-cutout negative space`
    );
    assert.ok(
      transparentWithZeroRgb / transparentTotal < 0.75,
      `expected RGB dilation into transparent fringe pixels for ${family}`
    );
    tex.dispose();
  }

  const grassTex = createGrassTuftTexture(4);
  assert.equal(grassTex.colorSpace, THREE.SRGBColorSpace);
  assert.equal(grassTex.image.width, GRASS_TUFT_TEX_SIZE);
  assert.equal(grassTex.image.height, GRASS_TUFT_TEX_SIZE);
  const gData = grassTex.image.data as Uint8Array;
  let grassOpaque = 0;
  for (let i = 0; i < gData.length; i += 4) {
    if (gData[i + 3] >= 92) grassOpaque++;
  }
  const grassCov = grassOpaque / (GRASS_TUFT_TEX_SIZE * GRASS_TUFT_TEX_SIZE);
  assert.ok(
    grassCov >= 0.12 && grassCov <= 0.72,
    `expected grass tuft alpha coverage in [0.12..0.72], got ${grassCov.toFixed(3)}`
  );
  grassTex.dispose();
});

test('isAustraliaRegion, Eucalyptus tree geometry, and biome midground silhouettes meet 3D contracts', () => {
  assert.equal(isAustraliaRegion(-34.85, 138.80, 'Cudlee Creek to Uraidla'), true);
  assert.equal(isAustraliaRegion(-35.28, 149.13, 'Canberra Hills'), true);
  assert.equal(isAustraliaRegion(undefined, undefined, 'Tour Down Under Stage 2'), true);
  assert.equal(isAustraliaRegion(45.09, 6.07, 'Alpe d Huez'), false);
  assert.equal(isAustraliaRegion(40.01, -105.27, 'Boulder Front Range'), false);

  assert.equal(getFoliageTextureFamilyForTree('eucalyptus'), 'eucalyptus');
  assert.equal(getFoliageTextureFamilyForTree('pine'), 'conifer');
  assert.equal(getFoliageTextureFamilyForTree('cypress'), 'mediterranean');

  const euc = buildEucalyptusTreeGeometry(657);
  assert.equal(euc.trunkGeo.index, null);
  assert.equal(euc.foliageGeo.index, null);
  assert.ok(euc.foliageGeo.getAttribute('uv') !== undefined);
  assert.ok(euc.foliageGeo.getAttribute('color') !== undefined);
  euc.trunkGeo.computeBoundingBox();
  euc.foliageGeo.computeBoundingBox();
  assert.ok(
    euc.trunkGeo.boundingBox!.min.y <= -1.35,
    `expected eucalyptus root skirt <= -1.35m, got ${euc.trunkGeo.boundingBox!.min.y}`
  );
  assert.ok(
    euc.foliageGeo.boundingBox!.max.y >= 7.5,
    `expected tall open eucalyptus canopy >= 7.5m, got ${euc.foliageGeo.boundingBox!.max.y}`
  );
  euc.trunkGeo.dispose();
  euc.foliageGeo.dispose();

  const styles: MidgroundTreeSilhouetteStyle[] = ['conifer', 'eucalyptus', 'broadleaf'];
  for (const style of styles) {
    const geo = buildMidgroundTreeSilhouetteGeo(707, style);
    const triCount = geo.getAttribute('position').count / 3;
    assert.equal(triCount, 18, `expected 18 triangles for ${style} midground silhouette, got ${triCount}`);
    geo.computeBoundingBox();
    assert.ok(geo.boundingBox!.min.y <= -1.15);
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
    assert.ok(uvAttr !== undefined);
    let hasTrunkBypassUv = false;
    let hasCrownCardUv = false;
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      if (u < -0.5) hasTrunkBypassUv = true;
      if (u >= 0 && u <= 1) hasCrownCardUv = true;
    }
    assert.equal(hasTrunkBypassUv, true, `${style} midground trunk must encode u < -0.5 bypass`);
    assert.equal(hasCrownCardUv, true, `${style} midground crown must encode [0..1] card UVs`);
    geo.dispose();
  }
});

test('Adelaide Hills course builds sunlit arid terrain detail, weathered road, Eucalyptus scenery, and roadside clutter cleanly', async () => {
  const course = makeAdelaideHillsCourse();
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'arid', undefined, {
    satelliteOverlayEnabled: false,
  });

  // Verify sunlit golden arid ground detail texture is warmer & brighter than temperate meadow detail
  const { groundDetailTex, aridGroundDetailTex } = terrain.getTier1DetailTextures();
  const tempData = groundDetailTex.image.data as Uint8Array;
  const aridData = aridGroundDetailTex.image.data as Uint8Array;
  let tempR = 0;
  let aridR = 0;
  for (let i = 0; i < tempData.length; i += 4) {
    tempR += tempData[i];
    aridR += aridData[i];
  }
  const pxCount = tempData.length / 4;
  assert.ok(
    aridR / pxCount > tempR / pxCount + 40,
    `expected arid golden-straw detail red channel (${(aridR / pxCount).toFixed(1)}) > temperate (${(tempR / pxCount).toFixed(1)}) + 40`
  );

  const road = buildCourseRoadMeshes(spline, course, 'arid');
  assert.ok(road.roadChunkCount >= 2);

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'arid', 2);

  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'arid');
  clutter.update(1200, 0.25);

  const countActiveInstances = (mesh: THREE.InstancedMesh | undefined): number => {
    if (!mesh || !mesh.visible) return 0;
    const mat = new THREE.Matrix4();
    let active = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, mat);
      const e = mat.elements;
      if (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] > 1e-6) {
        active++;
      }
    }
    return active;
  };

  const grassMesh = clutter.root.getObjectByName('clutter-grass') as THREE.InstancedMesh;
  const treeMesh = clutter.root.getObjectByName('clutter-trees-a') as THREE.InstancedMesh;
  const postMesh = clutter.root.getObjectByName('clutter-posts') as THREE.InstancedMesh;
  assert.ok(countActiveInstances(grassMesh) > 0, 'expected roadside grass tufts on Adelaide Hills course');
  assert.ok(countActiveInstances(treeMesh) > 0, 'expected roadside eucalyptus trees on Adelaide Hills course');
  assert.ok(countActiveInstances(postMesh) > 0, 'expected Australian roadside guide posts');

  road.dispose();
  scenery.dispose();
  clutter.dispose();
  terrain.dispose();
});
