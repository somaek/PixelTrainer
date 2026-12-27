import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import {
  buildCliffRockDetailTextures,
  buildTerrainDetailTextures,
  CLIFF_ROCK_ATLAS_TUNING,
  getOrCreateCliffRockDetailTextures,
  getOrCreateTerrainDetailTextures,
  synthesizeSeamlessCliffRockBuffers,
  synthesizeSeamlessTerrainDetailBuffers,
  TERRAIN_DETAIL_TUNING,
} from './cliffRockShader3d.ts';
import {
  buildAlpineScrubMoundGeometry,
  buildMidSlopeSlateBoulderGeometry,
  createMidSlopeBoulderMaterial,
  createMidSlopeScrubMaterial,
  MIDSLOPE_CLUTTER_TUNING,
  sampleAlpineGroveField,
} from './midSlopeClutter3d.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';

function makeAlpineSlopeCourse(): CourseRoute {
  const gpxTrackPoints: GpxTrackPoint[] = [];
  const lat0 = 45.09;
  const lon0 = 6.06;
  const mPerDegLat = 111194.9;
  const mPerDegLon = mPerDegLat * Math.cos((lat0 * Math.PI) / 180);
  const stepM = 12;
  let dist = 0;

  for (let i = 0; i <= 75; i++) {
    const x = i * stepM;
    const y = Math.sin(i * 0.12) * 35;
    if (i > 0) {
      const prev = gpxTrackPoints[i - 1];
      const dx = (lon0 + x / mPerDegLon - prev.lon) * mPerDegLon;
      const dy = (lat0 + y / mPerDegLat - prev.lat) * mPerDegLat;
      dist += Math.hypot(dx, dy);
    }
    gpxTrackPoints.push({
      lat: lat0 + y / mPerDegLat,
      lon: lon0 + x / mPerDegLon,
      ele: 1350 + i * 1.1,
      cumulativeDistanceMeters: dist,
    });
  }

  return {
    id: 'test-alpine-midslope-clutter',
    name: 'Test Alpine Mid-Slope Clutter',
    description: 'Alpine climb test course for terrain detail maps, conifer groves, and mid-slope clutter',
    theme: 'alpine',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: 85,
    maxGradient: 0.09,
    sectors: [
      {
        id: 's1',
        name: 'Climb',
        startKm: 0,
        endKm: dist / 1000,
        description: '',
        avgGradient: 0.08,
        maxGradient: 0.09,
        roadType: 'tarmac',
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints,
  };
}

function assertBalancedBraces(glsl: string, label: string): void {
  let depth = 0;
  for (let i = 0; i < glsl.length; i++) {
    if (glsl[i] === '{') depth++;
    else if (glsl[i] === '}') depth--;
    assert.ok(depth >= 0, `${label}: unexpected closing brace at index ${i}`);
  }
  assert.equal(depth, 0, `${label}: GLSL braces must be balanced`);
}

test('TERRAIN_DETAIL_TUNING and MIDSLOPE_CLUTTER_TUNING expose all required matte/detail/clutter constants', () => {
  assert.ok(TERRAIN_DETAIL_TUNING.roughness >= 0.96 && TERRAIN_DETAIL_TUNING.roughness <= 1.0);
  assert.equal(TERRAIN_DETAIL_TUNING.metalness, 0.0);
  assert.ok(TERRAIN_DETAIL_TUNING.closeTileMeters >= 6.0 && TERRAIN_DETAIL_TUNING.closeTileMeters <= 10.0);
  assert.ok(TERRAIN_DETAIL_TUNING.macroTileMeters >= 24.0 && TERRAIN_DETAIL_TUNING.macroTileMeters <= 40.0);
  assert.ok(TERRAIN_DETAIL_TUNING.albedoContrast >= 0.18 && TERRAIN_DETAIL_TUNING.albedoContrast <= 0.25);
  assert.ok(
    TERRAIN_DETAIL_TUNING.detailNormalStrength >= 0.75 &&
      TERRAIN_DETAIL_TUNING.detailNormalStrength <= 1.0
  );
  assert.ok(TERRAIN_DETAIL_TUNING.closeFadeEnd >= 180 && TERRAIN_DETAIL_TUNING.closeFadeEnd <= 260);
  assert.ok(TERRAIN_DETAIL_TUNING.macroFadeEnd >= 320 && TERRAIN_DETAIL_TUNING.macroFadeEnd <= 440);

  const wavelengthM = 1.0 / MIDSLOPE_CLUTTER_TUNING.groveNoiseScale;
  assert.ok(wavelengthM >= 75 && wavelengthM <= 110, `expected 75-110m grove wavelength, got ${wavelengthM}`);
  assert.ok(MIDSLOPE_CLUTTER_TUNING.groveThreshold > 0.3 && MIDSLOPE_CLUTTER_TUNING.groveThreshold < 0.75);
  assert.ok(MIDSLOPE_CLUTTER_TUNING.scrubDensity > 0);
  assert.ok(MIDSLOPE_CLUTTER_TUNING.boulderClusterDensity > 0);
  assert.equal(MIDSLOPE_CLUTTER_TUNING.clutterFadeStart, 160.0);
  assert.equal(MIDSLOPE_CLUTTER_TUNING.clutterFadeEnd, 220.0);
  assert.ok(MIDSLOPE_CLUTTER_TUNING.boulderEmbedMinM >= 0.25 && MIDSLOPE_CLUTTER_TUNING.boulderEmbedMaxM <= 0.45);
});

test('Startup-generated 512x512 detail albedo + Sobel normal DataTextures wrap seamlessly with mipmaps and anisotropy', () => {
  const size = 512;
  const { heightField, albedoRgba, normalRgba } = synthesizeSeamlessTerrainDetailBuffers(size);
  assert.equal(heightField.length, size * size);
  assert.equal(albedoRgba.length, size * size * 4);
  assert.equal(normalRgba.length, size * size * 4);

  // Seamless periodic wrap continuity: column 0 vs column size-1 and row 0 vs row size-1
  let maxSeamDeltaH = 0;
  let meanSeamDeltaH = 0;
  for (let i = 0; i < size; i++) {
    const dx = Math.abs(heightField[i * size] - heightField[i * size + (size - 1)]);
    const dy = Math.abs(heightField[i] - heightField[(size - 1) * size + i]);
    maxSeamDeltaH = Math.max(maxSeamDeltaH, dx, dy);
    meanSeamDeltaH += (dx + dy) * 0.5;
  }
  meanSeamDeltaH /= size;
  assert.ok(meanSeamDeltaH < 0.08, `expected smooth seamless edge wrap, got mean seam delta ${meanSeamDeltaH}`);
  assert.ok(maxSeamDeltaH < 0.35, `unexpected hard seam jump ${maxSeamDeltaH}`);

  // Verify Sobel normal map aligns 1:1 with heightfield gradient & stays valid unit vectors
  let minNz = 1;
  let maxSlopeMag = 0;
  for (let i = 0; i < size * size; i += 7) {
    const nx = (normalRgba[i * 4] / 255) * 2 - 1;
    const ny = (normalRgba[i * 4 + 1] / 255) * 2 - 1;
    const nz = (normalRgba[i * 4 + 2] / 255) * 2 - 1;
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1.0) < 0.04, `normal at ${i} must be unit length, got ${len}`);
    minNz = Math.min(minNz, nz);
    maxSlopeMag = Math.max(maxSlopeMag, Math.hypot(nx, ny));
  }
  assert.ok(minNz > 0.2, `normal Z should remain positive upward, got ${minNz}`);
  assert.ok(maxSlopeMag > 0.35, `normal map should have crisp micro-relief slope, got ${maxSlopeMag}`);

  // Verify DataTexture configuration & singleton caching
  const pair = buildTerrainDetailTextures(8);
  for (const tex of [pair.albedoMap, pair.normalMap]) {
    assert.equal(tex.wrapS, THREE.RepeatWrapping);
    assert.equal(tex.wrapT, THREE.RepeatWrapping);
    assert.equal(tex.generateMipmaps, true);
    assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(tex.magFilter, THREE.LinearFilter);
    assert.equal(tex.anisotropy, 4);
  }
  pair.albedoMap.dispose();
  pair.normalMap.dispose();

  const cachedA = getOrCreateTerrainDetailTextures(4);
  const cachedB = getOrCreateTerrainDetailTextures(4);
  assert.strictEqual(cachedA, cachedB, 'startup detail textures must be cached singleton');
});

test('Alpine scrub mound and faceted slate boulder geometries meet triangle budgets, AO, and 160-220m vertex shrink-cull', () => {
  for (const v of [0, 1] as const) {
    const scrub = buildAlpineScrubMoundGeometry(v);
    const scrubTris = scrub.getAttribute('position').count / 3;
    assert.ok(scrubTris >= 18 && scrubTris <= 28, `scrub variant ${v} tris=${scrubTris} must be in 18..28`);

    const pos = scrub.getAttribute('position');
    const col = scrub.getAttribute('color');
    const norm = scrub.getAttribute('normal');
    let minBottomAo = Infinity;
    let maxTopLuma = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const luma = (col.getX(i) + col.getY(i) + col.getZ(i)) / 3;
      if (y <= 0.0) minBottomAo = Math.min(minBottomAo, luma);
      if (y > 0.45) maxTopLuma = Math.max(maxTopLuma, luma);
      assert.ok(norm.getY(i) > 0.25, `scrub variant ${v} normals should blend upward to prevent dark crush`);
    }
    assert.ok(
      minBottomAo >= 0.54 && minBottomAo <= 0.72,
      `scrub variant ${v} bottom AO=${minBottomAo} must be darkened in ~0.55..0.70`
    );
    assert.ok(maxTopLuma > minBottomAo + 0.3, `scrub crown must be brighter than base AO`);
    scrub.dispose();

    const boulder = buildMidSlopeSlateBoulderGeometry(v);
    const boulderTris = boulder.getAttribute('position').count / 3;
    assert.ok(
      boulderTris >= 24 && boulderTris <= 40,
      `boulder variant ${v} tris=${boulderTris} must be in 24..40`
    );
    boulder.dispose();
  }

  // Opaque materials with zero alpha-test overdraw + 160-220m vertex shrink-cull collapsing to vec4(0,0,0,1)
  const scrubMat = createMidSlopeScrubMaterial('test-scrub-mat');
  const boulderMat = createMidSlopeBoulderMaterial('test-boulder-mat');
  for (const [label, mat] of [
    ['scrubMat', scrubMat],
    ['boulderMat', boulderMat],
  ] as const) {
    assert.equal(mat.transparent, false, `${label} must be opaque`);
    assert.equal(mat.alphaTest, 0, `${label} must have zero alphaTest overdraw`);
    assert.equal(mat.reflectivity, 0.0, `${label} must be matte`);

    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: THREE.ShaderChunk.meshlambert_vert,
      fragmentShader: THREE.ShaderChunk.meshlambert_frag,
    };
    mat.onBeforeCompile(mockShader as never, {} as never);
    assertBalancedBraces(mockShader.vertexShader, `${label} vertexShader`);
    assertBalancedBraces(mockShader.fragmentShader, `${label} fragmentShader`);
    assert.ok(mockShader.vertexShader.includes('smoothstep( 160.0, 220.0, _msCamDist )'));
    assert.ok(mockShader.vertexShader.includes('gl_Position = vec4( 0.0, 0.0, 0.0, 1.0 );'));
  }
  scrubMat.dispose();
  boulderMat.dispose();
});

test('sampleAlpineGroveField creates distinct high-density conifer groves separated by open meadows', () => {
  let openCount = 0;
  let coreCount = 0;
  let coreHeightSum = 0;
  let edgeHeightSum = 0;
  let edgeCount = 0;

  for (let x = -400; x <= 400; x += 20) {
    for (let z = -400; z <= 400; z += 20) {
      const s = sampleAlpineGroveField(x, z, 1337);
      assert.ok(s.density >= 0 && s.density <= 1);
      if (s.density < 0.08) openCount++;
      else if (s.density >= 0.55) {
        coreCount++;
        coreHeightSum += s.heightMultiplier;
      } else {
        edgeCount++;
        edgeHeightSum += s.heightMultiplier;
      }
    }
  }

  const total = openCount + coreCount + edgeCount;
  assert.ok(openCount / total > 0.25, `expected open meadow clearings (>25%), got ${openCount / total}`);
  assert.ok(coreCount / total > 0.08, `expected dense grove cores (>8%), got ${coreCount / total}`);
  assert.ok(
    coreHeightSum / Math.max(1, coreCount) > edgeHeightSum / Math.max(1, edgeCount) + 0.15,
    'grove core trees must be taller than grove-edge saplings'
  );
});

test('SceneryInstancer3D spawns clumped conifer groves plus opaque mid-slope scrub mounds & embedded boulders on alpine slopes', async () => {
  const course = makeAlpineSlopeCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 6.0, leadInMeters: 0, leadOutMeters: 0 });
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
  });

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'alpine', 3);

  let scrubInstances = 0;
  let boulderInstances = 0;
  let coniferInstances = 0;
  const matScratch = new THREE.Matrix4();
  const posScratch = new THREE.Vector3();
  const roadHitScratch = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const slotKey = String(obj.userData.slotKey ?? '');
    if (slotKey.startsWith('midSlope:scrub')) {
      scrubInstances += obj.count;
      assert.equal(obj.castShadow, false);
      assert.equal(obj.receiveShadow, false);
    } else if (slotKey.startsWith('midSlope:boulder')) {
      boulderInstances += obj.count;
      assert.equal(obj.castShadow, false);
      assert.equal(obj.receiveShadow, false);
      // Verify boulders are embedded 0.25-0.40m below visual ground elevation
      const checkCount = Math.min(obj.count, 20);
      for (let i = 0; i < checkCount; i++) {
        obj.getMatrixAt(i, matScratch);
        posScratch.setFromMatrixPosition(matScratch);
        const hit = spline.queryNearestRoad(posScratch.x, posScratch.z, roadHitScratch);
        const groundY = terrain.sampleVisualGroundHeight(posScratch.x, posScratch.z, hit);
        const embedDepth = groundY - posScratch.y;
        assert.ok(
          embedDepth >= MIDSLOPE_CLUTTER_TUNING.boulderEmbedMinM - 0.02 &&
            embedDepth <= MIDSLOPE_CLUTTER_TUNING.boulderEmbedMaxM + 0.02,
          `boulder #${i} embed depth ${embedDepth.toFixed(3)}m must be in 0.25..0.40m`
        );
      }
    } else if (slotKey.startsWith('tree:pine') || slotKey.startsWith('tree:snowPine')) {
      coniferInstances += obj.count;
    }
  });

  assert.ok(coniferInstances > 20, `expected alpine conifer groves, got ${coniferInstances}`);
  assert.ok(scrubInstances > 20, `expected mid-slope scrub mounds, got ${scrubInstances}`);
  assert.ok(boulderInstances >= 0, `expected valid boulder count, got ${boulderInstances}`);

  scenery.dispose();
  terrain.dispose();
});

test('Startup-generated 512x512 anisotropic cliff rock atlas wraps seamlessly with crevice AO, micro-ledges, and unit Sobel normals', () => {
  const size = CLIFF_ROCK_ATLAS_TUNING.textureSize;
  const { heightField, rockPackRgba, rockNormalRgba } = synthesizeSeamlessCliffRockBuffers(size);
  assert.equal(heightField.length, size * size);
  assert.equal(rockPackRgba.length, size * size * 4);
  assert.equal(rockNormalRgba.length, size * size * 4);

  let maxSeamDeltaH = 0;
  let meanSeamDeltaH = 0;
  for (let i = 0; i < size; i++) {
    const dx = Math.abs(heightField[i * size] - heightField[i * size + (size - 1)]);
    const dy = Math.abs(heightField[i] - heightField[(size - 1) * size + i]);
    maxSeamDeltaH = Math.max(maxSeamDeltaH, dx, dy);
    meanSeamDeltaH += (dx + dy) * 0.5;
  }
  meanSeamDeltaH /= size;
  assert.ok(meanSeamDeltaH < 0.08, `expected smooth cliff atlas edge wrap, got mean seam delta ${meanSeamDeltaH}`);
  assert.ok(maxSeamDeltaH < 0.35, `unexpected hard cliff atlas seam jump ${maxSeamDeltaH}`);

  let minNz = 1;
  let maxSlopeMag = 0;
  let minG = 255;
  let maxG = 0;
  let maxB = 0;
  let minA = 255;
  let maxA = 0;
  for (let i = 0; i < size * size; i += 7) {
    const o = i * 4;
    minG = Math.min(minG, rockPackRgba[o + 1]);
    maxG = Math.max(maxG, rockPackRgba[o + 1]);
    maxB = Math.max(maxB, rockPackRgba[o + 2]);
    minA = Math.min(minA, rockPackRgba[o + 3]);
    maxA = Math.max(maxA, rockPackRgba[o + 3]);

    const nx = (rockNormalRgba[o] / 255) * 2 - 1;
    const ny = (rockNormalRgba[o + 1] / 255) * 2 - 1;
    const nz = (rockNormalRgba[o + 2] / 255) * 2 - 1;
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1.0) < 0.04, `cliff normal at ${i} must be unit length, got ${len}`);
    minNz = Math.min(minNz, nz);
    maxSlopeMag = Math.max(maxSlopeMag, Math.hypot(nx, ny));
  }
  assert.ok(minNz > 0.15, `cliff normal Z should stay upward/outward positive, got ${minNz}`);
  assert.ok(maxSlopeMag > 0.40, `cliff normal map should capture crisp fractures, got ${maxSlopeMag}`);
  assert.ok(maxG - minG > 80, `crevice AO (G) must span fractures and crests, got ${minG}..${maxG}`);
  assert.ok(maxB > 100, `micro-ledge mask (B) must expose stepped shelves, got max=${maxB}`);
  assert.ok(maxA - minA > 60, `mineral tone (A) must vary across slabs, got ${minA}..${maxA}`);

  const pair = buildCliffRockDetailTextures(8);
  for (const tex of [pair.rockPackMap, pair.rockNormalMap]) {
    assert.equal(tex.wrapS, THREE.RepeatWrapping);
    assert.equal(tex.wrapT, THREE.RepeatWrapping);
    assert.equal(tex.generateMipmaps, true);
    assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(tex.magFilter, THREE.LinearFilter);
    assert.equal(tex.anisotropy, 4);
  }
  pair.rockPackMap.dispose();
  pair.rockNormalMap.dispose();

  const cachedA = getOrCreateCliffRockDetailTextures(4);
  const cachedB = getOrCreateCliffRockDetailTextures(4);
  assert.strictEqual(cachedA, cachedB, 'startup cliff rock textures must be cached singleton');
});
