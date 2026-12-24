/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildCobblesNormalMap,
  buildCourseRoadMeshes,
  computeBiomeVergeGrassRGB,
} from './roadMeshBuilder.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import type { CourseRoute } from '../types.ts';

function makeCobbleTestCourse(): CourseRoute {
  const pts: CourseRoute['gpxTrackPoints'] = [];
  const totalM = 600;
  for (let i = 0; i <= 20; i++) {
    const dist = (i / 20) * totalM;
    pts.push({
      lat: 50.48 + dist / 111320,
      lon: 3.10,
      ele: 42,
      cumulativeDistanceMeters: dist,
    });
  }
  return {
    id: 'mons-en-pevele-test',
    name: 'Mons-en-Pevele Test',
    description: 'Flat Northern Classics cobble test sector',
    totalDistanceKm: totalM / 1000,
    totalAscentMeters: 5,
    maxGradient: 0.01,
    theme: 'northern-classics',
    sectors: [
      {
        id: 'sec-pave',
        name: 'Mons-en-Pevele',
        description: 'Classic dusty pavé',
        startKm: 0,
        endKm: totalM / 1000,
        roadType: 'cobbles',
        theme: 'northern-classics',
        avgGradient: 0,
        maxGradient: 0.01,
      },
    ],
    gpxTrackPoints: pts,
  };
}

test('buildCobblesNormalMap generates linear unit-length seamless cobble dome normals', () => {
  const tex = buildCobblesNormalMap(128);
  try {
    assert.equal(tex.colorSpace, THREE.NoColorSpace, 'cobble normal map must stay linear');
    assert.equal(tex.wrapS, THREE.RepeatWrapping);
    assert.equal(tex.wrapT, THREE.RepeatWrapping);
    const { width, height, data } = tex.image as {
      width: number;
      height: number;
      data: Uint8Array;
    };
    const count = width * height;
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
      if (len < minLen) minLen = len;
      if (len > maxLen) maxLen = len;
      sumNz += nz;
      sumNx2 += nx * nx;
      sumNy2 += ny * ny;
    }
    const meanNz = sumNz / count;
    const stdNx = Math.sqrt(sumNx2 / count);
    const stdNy = Math.sqrt(sumNy2 / count);
    assert.ok(meanNz > 0.72 && meanNz < 0.96, `expected balanced cobble relief meanNz, got ${meanNz}`);
    assert.ok(stdNx > 0.12 && stdNy > 0.12, `expected clear stone-dome gradients, got (${stdNx}, ${stdNy})`);
    assert.ok(minLen > 0.96 && maxLen < 1.04, 'normals must remain unit length');
  } finally {
    tex.dispose();
  }
});

test('computeBiomeVergeGrassRGB brightens northern-classics to spring green without shifting other biomes', () => {
  const classics = computeBiomeVergeGrassRGB('#4c4030', false, false, 'northern-classics');
  assert.ok(classics.lg >= 140, `northern-classics green channel should be bright spring green, got ${classics.lg}`);
  assert.ok(classics.lg > classics.lr && classics.lg > classics.lb, 'green must dominate northern-classics verge');

  const alpine = computeBiomeVergeGrassRGB('#5a9447', false, false, 'alpine');
  const alpineDefault = computeBiomeVergeGrassRGB('#5a9447', false, false);
  assert.deepEqual(alpine, alpineDefault, 'non-classics biomes must remain unchanged');

  const arid = computeBiomeVergeGrassRGB('#d6b274', true, false, 'northern-classics');
  const aridDefault = computeBiomeVergeGrassRGB('#d6b274', true, false);
  assert.deepEqual(arid, aridDefault, 'arid shoulders must remain unchanged');
});

test('original-world cobbles material binds linear cobble normalMap on MeshLambertMaterial', () => {
  const course = makeCobbleTestCourse();
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, 'northern-classics');
  try {
    const roadGroup = built.root.getObjectByName('road-ribbon');
    assert.ok(roadGroup, 'expected road-ribbon group');
    let cobblesMat: THREE.MeshLambertMaterial | null = null;
    roadGroup.traverse((obj) => {
      if (cobblesMat || !(obj instanceof THREE.Mesh)) return;
      if (Array.isArray(obj.material) && obj.material[1] instanceof THREE.MeshLambertMaterial) {
        cobblesMat = obj.material[1];
      }
    });
    assert.ok(cobblesMat, 'expected cobbles material at slot 1 of road-ribbon');
    assert.ok((cobblesMat as THREE.MeshLambertMaterial).normalMap instanceof THREE.DataTexture);
    assert.equal(
      ((cobblesMat as THREE.MeshLambertMaterial).normalMap as THREE.DataTexture).colorSpace,
      THREE.NoColorSpace
    );
    assert.ok((cobblesMat as THREE.MeshLambertMaterial).normalScale.x > 0);
  } finally {
    built.dispose();
  }
});

test('wildflower geometry stays compact and grass-level instead of oversized mushroom umbrellas', () => {
  const clutter = new RoadsideClutter3D();
  try {
    const flowerMesh = clutter.root.getObjectByName('clutter-wildflowers') as THREE.InstancedMesh;
    assert.ok(flowerMesh, 'expected clutter-wildflowers mesh');
    flowerMesh.geometry.computeBoundingBox();
    const bb = flowerMesh.geometry.boundingBox!;
    const height = bb.max.y - bb.min.y;
    const widthX = bb.max.x - bb.min.x;
    const widthZ = bb.max.z - bb.min.z;
    assert.ok(height <= 0.45, `wildflower height should stay grass-level <= 0.45m, got ${height}`);
    assert.ok(widthX <= 0.40 && widthZ <= 0.40, `wildflower width should stay compact <= 0.40m, got (${widthX}, ${widthZ})`);
  } finally {
    clutter.dispose();
  }
});
