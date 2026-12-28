/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import type { CourseRoute } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  applyDistanceFade,
  applyTreeLodSilhouetteCrossFade,
  createDistanceFadeUniforms,
  createTreeLodCrossFadeUniforms,
} from './distanceFadeShader.ts';
import {
  ENHANCED_SCENERY_V2_STORAGE_KEY,
  loadEnhancedSceneryV2Preference,
  saveEnhancedSceneryV2Preference,
} from './graphicsPresets.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import {
  computeTreeLodShares,
  SceneryInstancer3D,
  TREE_HERO_LOD_DIST_M,
  TREE_LOD_CROSS_M,
  TREE_LOD_END_M,
  TREE_LOD_FULL_M,
} from './sceneryInstancer3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { attachFoliageWindShader, createOpaqueConiferMaterial } from './treeGeometry3d.ts';
import {
  applyMetricFacadeShader,
  BUILDING_SLOPE_EMBED_M,
  buildUrbanArchetypeGeometries,
  computeBuildingSlopeGrounding,
  computeMetricFacadeGrid,
  computeMetricFacadeUv,
  getArchetypeEaveFraction,
  MIN_BUILDING_EAVE_CLEARANCE_M,
  type UrbanArchetypeId,
} from './urbanGeometry3d.ts';
import {
  applySceneryAtmosphericHaze,
  createAtmosphericHazeUniforms,
} from './skySystem3d.ts';

function assertBalancedDelimiters(glsl: string, label: string): void {
  let braces = 0;
  let parens = 0;
  for (let i = 0; i < glsl.length; i++) {
    const ch = glsl[i];
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    assert.ok(braces >= 0, `${label}: unmatched '}' at char ${i}`);
    assert.ok(parens >= 0, `${label}: unmatched ')' at char ${i}`);
  }
  assert.equal(braces, 0, `${label}: unbalanced '{}' (${braces})`);
  assert.equal(parens, 0, `${label}: unbalanced '()' (${parens})`);
}

function compileLambertShader(mat: THREE.Material): {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, THREE.IUniform>;
} {
  const base = THREE.ShaderLib.lambert;
  const shader = {
    uniforms: THREE.UniformsUtils.clone(base.uniforms),
    vertexShader: base.vertexShader,
    fragmentShader: base.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, {} as never);
  return shader;
}

function makeSteepHillsideTownCourse(): CourseRoute {
  const geoPoints: [number, number][] = [];
  for (let i = 0; i <= 36; i++) {
    const t = i / 36;
    geoPoints.push([50.5205 + t * 0.025, 5.238 + t * 0.028]);
  }
  return {
    id: 'classic-steep-hillside-test',
    name: 'Mur Hillside Town Test',
    description: 'Steep 14% climb through hillside town and woods.',
    totalDistanceKm: 3.6,
    totalAscentMeters: 310,
    maxGradient: 0.16,
    theme: 'french-countryside',
    geoPoints,
    sectors: [
      {
        id: 'mur-town-climb',
        name: 'Mur Village Climb',
        startKm: 0,
        endKm: 3.6,
        description: 'Steep cobbled climb flanked by rowhouses and forest.',
        avgGradient: 0.11,
        maxGradient: 0.16,
        terrainStyle: 'undulated',
      },
    ],
  };
}

test('computeBuildingSlopeGrounding anchors at minY - 0.25m, subdivides >12m edges, and guarantees >=3.0m eave clearance on 10-18% slopes', () => {
  const archetypes: readonly UrbanArchetypeId[] = [
    'gable',
    'block',
    'townhouse',
    'haussmann',
    'commercial',
    'tower',
    'towerBroad',
  ];

  // 1. Flat terrain: plinthHeightM === 0.25m embed, 4 corners + center = 5 samples for <=12m box
  const flat = computeBuildingSlopeGrounding({
    x: 10,
    z: 20,
    widthM: 8,
    depthM: 10,
    nominalHeightM: 7.5,
    yawRad: 0,
    archKind: 'townhouse',
    sampleGroundHeight: () => 120.0,
  });
  assert.ok(flat);
  assert.equal(flat.sampleCount, 5);
  assert.ok(Math.abs(flat.baseY - (120.0 - BUILDING_SLOPE_EMBED_M)) < 1e-6);
  assert.ok(Math.abs(flat.plinthHeightM - BUILDING_SLOPE_EMBED_M) < 1e-6);
  assert.ok(flat.eaveClearanceAboveMaxYM >= MIN_BUILDING_EAVE_CLEARANCE_M);

  // 2. Steep 10% and 18% hillside planes across rotated & elongated (>12m) footprints
  for (const grade of [0.1, 0.18]) {
    for (const archKind of archetypes) {
      const sampleSlope = (wx: number, wz: number) => 200 + wx * grade + wz * (grade * 0.45);
      const res = computeBuildingSlopeGrounding({
        x: 40,
        z: -25,
        widthM: 26, // >12m -> intermediate ~10m perimeter samples
        depthM: 18, // >12m -> intermediate ~10m perimeter samples
        nominalHeightM: 5.2, // low nominal cottage height on a steep 18% slope
        yawRad: 0.62,
        archKind,
        sampleGroundHeight: sampleSlope,
      });
      assert.ok(res, `expected grounding result for ${archKind} at ${grade * 100}%`);
      assert.ok(
        res.sampleCount > 5,
        `expected >5 perimeter samples for 26x18m footprint, got ${res.sampleCount}`
      );
      assert.ok(
        Math.abs(res.baseY - (res.minY - BUILDING_SLOPE_EMBED_M)) < 1e-6,
        `${archKind} baseY should sit 0.25m below minY`
      );
      assert.ok(
        Math.abs(res.plinthHeightM - Math.max(0, res.maxY - res.baseY)) < 1e-6,
        `${archKind} plinthHeightM should span baseY..maxY`
      );
      assert.ok(
        res.eaveWorldY - res.maxY >= MIN_BUILDING_EAVE_CLEARANCE_M - 1e-6,
        `${archKind} eave must clear maxY by >= 3.0m on ${grade * 100}% slope, got ${res.eaveWorldY - res.maxY}`
      );
      const eaveFrac = getArchetypeEaveFraction(archKind);
      assert.ok(
        Math.abs(res.baseY + res.totalScaleY * eaveFrac - res.eaveWorldY) < 1e-5,
        `${archKind} scaled eave world Y must match eaveWorldY`
      );
    }
  }

  // 3. Grounded urban wall geometries start cleanly at y = 0.0 when groundedBase is true, vs -0.06 skirt when false
  for (const kind of ['haussmann', 'townhouse', 'commercial', 'tower', 'towerBroad'] as const) {
    const legacy = buildUrbanArchetypeGeometries(kind, { groundedBase: false });
    const grounded = buildUrbanArchetypeGeometries(kind, { groundedBase: true });
    legacy.wall.computeBoundingBox();
    grounded.wall.computeBoundingBox();
    assert.ok(legacy.wall.boundingBox!.min.y < -0.01, `${kind} legacy wall keeps negative skirt`);
    assert.ok(
      Math.abs(grounded.wall.boundingBox!.min.y) < 1e-5,
      `${kind} groundedBase wall starts at y=0`
    );
    legacy.wall.dispose();
    legacy.roof.dispose();
    grounded.wall.dispose();
    grounded.roof.dispose();
  }
});

test('computeMetricFacadeGrid and computeMetricFacadeUv avoid NaN on degenerate sizes and hold ~3m bay density across wall widths', () => {
  for (const bad of [0, -5, 0.02, Number.NaN]) {
    const g = computeMetricFacadeGrid(bad, bad, bad, bad);
    assert.ok(Number.isFinite(g.bayCount) && g.bayCount >= 1);
    assert.ok(Number.isFinite(g.storeyCount) && g.storeyCount >= 1);
    assert.ok(Number.isFinite(g.bayWidthM) && g.bayWidthM > 0);
    assert.ok(Number.isFinite(g.storeyHeightM) && g.storeyHeightM > 0);

    const uv = computeMetricFacadeUv({
      uFrac: bad,
      heightAboveBaseM: bad,
      wallLengthM: bad,
      eaveHeightM: bad,
      plinthHeightM: bad,
      bayWidthTargetM: bad,
      storeyHeightTargetM: bad,
    });
    assert.ok(Number.isFinite(uv.bayUvX) && Number.isFinite(uv.storeyUvY));
    assert.ok(Number.isFinite(uv.bayWidthM) && Number.isFinite(uv.storeyHeightM));
  }

  const narrow = computeMetricFacadeGrid(6.0, 6.2, 3.0, 3.1);
  const medium = computeMetricFacadeGrid(12.0, 9.3, 3.0, 3.1);
  const wide = computeMetricFacadeGrid(30.0, 15.5, 3.0, 3.1);

  assert.equal(narrow.bayCount, 2);
  assert.equal(medium.bayCount, 4);
  assert.equal(wide.bayCount, 10);
  assert.equal(narrow.storeyCount, 2);
  assert.equal(medium.storeyCount, 3);
  assert.equal(wide.storeyCount, 5);

  for (const g of [narrow, medium, wide]) {
    assert.ok(g.bayWidthM >= 2.7 && g.bayWidthM <= 3.3, `consistent bay width: ${g.bayWidthM}`);
    assert.ok(
      g.storeyHeightM >= 2.8 && g.storeyHeightM <= 3.4,
      `consistent storey height: ${g.storeyHeightM}`
    );
  }

  const plinthSample = computeMetricFacadeUv({
    uFrac: 0.5,
    heightAboveBaseM: 1.4,
    wallLengthM: 12.0,
    eaveHeightM: 11.5,
    plinthHeightM: 2.2,
    bayWidthTargetM: 3.0,
    storeyHeightTargetM: 3.1,
  });
  assert.equal(plinthSample.inPlinth, true);

  const firstFloorSample = computeMetricFacadeUv({
    uFrac: 0.5,
    heightAboveBaseM: 2.6,
    wallLengthM: 12.0,
    eaveHeightM: 11.5,
    plinthHeightM: 2.2,
    bayWidthTargetM: 3.0,
    storeyHeightTargetM: 3.1,
  });
  assert.equal(firstFloorSample.inPlinth, false);
  assert.equal(firstFloorSample.storeyIndex, 0);
  assert.equal(firstFloorSample.bayIndex, 2);
});

test('computeTreeLodShares satisfies exact boundary clamps and detailedShare + silhouetteShare === 1 across [338m, 378m]', () => {
  assert.equal(TREE_HERO_LOD_DIST_M, 358);
  assert.equal(TREE_LOD_CROSS_M, 40);
  assert.equal(TREE_LOD_FULL_M, 338);
  assert.equal(TREE_LOD_END_M, 378);

  assert.deepEqual(computeTreeLodShares(0), { detailedShare: 1, silhouetteShare: 0 });
  assert.deepEqual(computeTreeLodShares(338), { detailedShare: 1, silhouetteShare: 0 });
  assert.deepEqual(computeTreeLodShares(358), { detailedShare: 0.5, silhouetteShare: 0.5 });
  assert.deepEqual(computeTreeLodShares(378), { detailedShare: 0, silhouetteShare: 1 });
  assert.deepEqual(computeTreeLodShares(620), { detailedShare: 0, silhouetteShare: 1 });

  let prevDetailed = 1;
  for (let i = 0; i <= 240; i++) {
    const distM = (i / 240) * 600;
    const { detailedShare, silhouetteShare } = computeTreeLodShares(distM);
    assert.ok(detailedShare >= 0 && detailedShare <= 1);
    assert.ok(silhouetteShare >= 0 && silhouetteShare <= 1);
    assert.ok(
      Math.abs(detailedShare + silhouetteShare - 1) < 1e-12,
      `shares must sum to 1 at ${distM}m`
    );
    assert.ok(detailedShare <= prevDetailed + 1e-12, 'detailedShare must decrease monotonically');
    prevDetailed = detailedShare;
  }
});

test('Pass 2 facade and complementary tree LOD shaders compile with balanced GLSL, single Bayer guard, and complementary discard masks', () => {
  const facadeEnabled = { value: 1 };
  const farFade = createDistanceFadeUniforms(4900, 5020, 45, 0.65);
  const facadeMat = new THREE.MeshLambertMaterial({ color: 0xffffff, fog: true });
  applyMetricFacadeShader(facadeMat, {
    archKind: 'haussmann',
    enabledUniform: facadeEnabled,
    cacheKey: 'test-haussmann',
  });
  applyDistanceFade(facadeMat, {
    mode: 'dither',
    uniforms: farFade,
    cacheKey: 'test-haussmann-fade',
  });

  const compiledFacade = compileLambertShader(facadeMat);
  assertBalancedDelimiters(compiledFacade.vertexShader, 'facade vertexShader');
  assertBalancedDelimiters(compiledFacade.fragmentShader, 'facade fragmentShader');
  assert.ok(compiledFacade.vertexShader.includes('attribute vec4 aBuildingMetrics;'));
  assert.ok(compiledFacade.vertexShader.includes('attribute float aBuildingSeed;'));
  assert.ok(compiledFacade.fragmentShader.includes('evaluateMetricFacade('));
  assert.ok('uFacadeV2Enabled' in compiledFacade.uniforms);
  assert.ok('uFacadeBayTargetM' in compiledFacade.uniforms);

  // Complementary tree LOD materials: broadleaf foliage, conifer opaque, and 18-tri silhouette
  const timeUniform = { value: 1.5 };
  const forestHeroFade = createDistanceFadeUniforms(TREE_LOD_FULL_M, TREE_LOD_END_M, 0, 0.35);
  const lodCross = createTreeLodCrossFadeUniforms(TREE_LOD_FULL_M, TREE_LOD_CROSS_M, true);

  const heroFoliageMat = new THREE.MeshLambertMaterial({ alphaTest: 0.45, fog: true });
  attachFoliageWindShader(heroFoliageMat, timeUniform, 'test-hero-foliage');
  applyDistanceFade(heroFoliageMat, {
    mode: 'dither',
    uniforms: forestHeroFade,
    linear: true,
    collapseWhenZero: true,
    softenIntoFog: false,
    cacheKey: 'test-hero-foliage-fade',
  });
  const compiledHero = compileLambertShader(heroFoliageMat);
  assertBalancedDelimiters(compiledHero.vertexShader, 'hero foliage vertexShader');
  assertBalancedDelimiters(compiledHero.fragmentShader, 'hero foliage fragmentShader');
  assert.ok(compiledHero.fragmentShader.includes('dfBayer4x4(gl_FragCoord.xy) >= vFadeFactor'));

  const coniferMat = createOpaqueConiferMaterial(
    timeUniform,
    createDistanceFadeUniforms(210, 295, 28, 0.55),
    'test-conifer-cf',
    lodCross
  );
  const compiledConifer = compileLambertShader(coniferMat);
  assertBalancedDelimiters(compiledConifer.vertexShader, 'conifer vertexShader');
  assertBalancedDelimiters(compiledConifer.fragmentShader, 'conifer fragmentShader');
  assert.ok(
    compiledConifer.fragmentShader.includes('dfBayer4x4( gl_FragCoord.xy ) >= vConiferDetailedShare')
  );

  const lodSilhouetteMat = new THREE.MeshLambertMaterial({ alphaTest: 0.44, fog: true });
  attachFoliageWindShader(lodSilhouetteMat, timeUniform, 'test-lod-sil', {
    trunkUvBypass: true,
    swayStartY: 2.2,
  });
  applyTreeLodSilhouetteCrossFade(lodSilhouetteMat, lodCross, 'test-lod-sil-cf');
  applyDistanceFade(lodSilhouetteMat, {
    mode: 'dither',
    uniforms: farFade,
    cacheKey: 'test-lod-sil-far',
  });
  const compiledSil = compileLambertShader(lodSilhouetteMat);
  assertBalancedDelimiters(compiledSil.vertexShader, 'silhouette vertexShader');
  assertBalancedDelimiters(compiledSil.fragmentShader, 'silhouette fragmentShader');
  // Complementary mask: silhouette discards `< detailedShare` while hero/conifer discard `>= detailedShare`
  assert.ok(
    compiledSil.fragmentShader.includes('dfBayer4x4(gl_FragCoord.xy) < vLodDetailedShare')
  );
  // Preprocessor guard prevents duplicate dfBayer4x4 function compile errors when chaining cross-fade + horizon fade
  const bayerDefines = compiledSil.fragmentShader.match(/#ifndef DF_BAYER4X4_DEFINED/g) ?? [];
  assert.equal(bayerDefines.length, 2, 'both chained hooks must guard DF_BAYER4X4_DEFINED');

  facadeMat.dispose();
  heroFoliageMat.dispose();
  coniferMat.dispose();
  lodSilhouetteMat.dispose();
});

test('SceneryInstancer3D attaches aBuildingMetrics/aBuildingSeed, enforces 40m LOD overlap culling, and A/B toggles enhancedSceneryV2 cleanly', async () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  assert.equal(loadEnhancedSceneryV2Preference(mockStorage), true);
  saveEnhancedSceneryV2Preference(false, mockStorage);
  assert.equal(store.get(ENHANCED_SCENERY_V2_STORAGE_KEY), '0');
  assert.equal(loadEnhancedSceneryV2Preference(mockStorage), false);
  saveEnhancedSceneryV2Preference(true, mockStorage);
  assert.equal(loadEnhancedSceneryV2Preference(mockStorage), true);

  const course = makeSteepHillsideTownCourse();
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'countryside', undefined, {
    satelliteOverlayEnabled: false,
  });
  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);

  const scenery = new SceneryInstancer3D();
  assert.equal(scenery.getEnhancedSceneryV2(), true);
  scenery.buildForCourse(spline, terrain, osm, course, 'countryside', 4);

  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(300, 0, camFrame);
  const camPos = new THREE.Vector3(
    camFrame.position.x,
    camFrame.position.y + 4,
    camFrame.position.z
  );
  scenery.update(
    camPos,
    1.0,
    0.016,
    300,
    4500,
    300,
    camFrame.tangent.x,
    camFrame.tangent.z
  );

  let wallMeshesChecked = 0;
  let positivePlinthInstances = 0;
  let nearOnlyHeroVerified = 0;
  let farOnlySilVerified = 0;

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const slotKey = obj.userData?.slotKey as string | undefined;
    if (slotKey && slotKey.endsWith(':wall') && obj.count > 0) {
      wallMeshesChecked++;
      assert.equal(obj.userData.ownsGeometry, true);
      const metricsAttr = obj.geometry.getAttribute('aBuildingMetrics');
      const seedAttr = obj.geometry.getAttribute('aBuildingSeed');
      assert.ok(metricsAttr instanceof THREE.InstancedBufferAttribute);
      assert.ok(seedAttr instanceof THREE.InstancedBufferAttribute);
      assert.equal(metricsAttr.itemSize, 4);
      assert.equal(seedAttr.itemSize, 1);
      for (let i = 0; i < metricsAttr.count; i++) {
        const w = metricsAttr.getX(i);
        const d = metricsAttr.getY(i);
        const h = metricsAttr.getZ(i);
        const plinth = metricsAttr.getW(i);
        assert.ok(w > 0 && d > 0 && h >= MIN_BUILDING_EAVE_CLEARANCE_M);
        assert.ok(Number.isFinite(plinth) && plinth >= 0);
        if (plinth > 0.2) positivePlinthInstances++;
      }
    }

    const lodBand = obj.userData?.lodBand as 'hero' | 'far' | undefined;
    if (lodBand === 'hero' || lodBand === 'far') {
      const cx = obj.userData.chunkCenterX as number;
      const cz = obj.userData.chunkCenterZ as number;
      const cr = obj.userData.chunkRadius as number;
      const centerDist = Math.hypot(cx - camPos.x, cz - camPos.z);
      if (lodBand === 'far' && centerDist + cr <= TREE_LOD_FULL_M) {
        assert.equal(obj.visible, false, 'far silhouette chunk inside 338m must not double-draw');
        nearOnlyHeroVerified++;
      }
      if (lodBand === 'hero' && centerDist - cr >= TREE_LOD_END_M) {
        assert.equal(obj.visible, false, 'hero tree chunk beyond 378m must be culled');
        farOnlySilVerified++;
      }
    }
  });

  assert.ok(wallMeshesChecked > 0, 'expected instanced building wall meshes with aBuildingMetrics');
  assert.ok(
    positivePlinthInstances > 0,
    'expected sloped hillside buildings to record positive plinthHeightM'
  );
  assert.ok(nearOnlyHeroVerified + farOnlySilVerified > 0, 'expected LOD band culling checks');

  // Runtime A/B toggle off -> on rebuilds cleanly without leaking or crashing
  scenery.setEnhancedSceneryV2(false);
  assert.equal(scenery.getEnhancedSceneryV2(), false);
  scenery.update(camPos, 1.5, 0.016, 300, 4500, 300, camFrame.tangent.x, camFrame.tangent.z);

  let legacyZeroPlinthCount = 0;
  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const slotKey = obj.userData?.slotKey as string | undefined;
    if (slotKey && slotKey.endsWith(':wall') && obj.count > 0) {
      const metricsAttr = obj.geometry.getAttribute('aBuildingMetrics');
      assert.ok(metricsAttr);
      for (let i = 0; i < metricsAttr.count; i++) {
        if (metricsAttr.getW(i) === 0) legacyZeroPlinthCount++;
      }
    }
  });
  assert.ok(legacyZeroPlinthCount > 0, 'V2 off resets plinthHeightM to 0');

  scenery.setEnhancedSceneryV2(true);
  assert.equal(scenery.getEnhancedSceneryV2(), true);

  scenery.dispose();
  terrain.dispose();
});

test('applySceneryAtmosphericHaze chains cleanly onto weathered facades and LOD silhouettes while keeping fog_fragment', async () => {
  const hazeUniforms = createAtmosphericHazeUniforms();
  const farFade = createDistanceFadeUniforms(4900, 5020, 45, 0.65);
  const lodCross = createTreeLodCrossFadeUniforms(TREE_LOD_FULL_M, TREE_LOD_CROSS_M, true);
  const timeUniform = { value: 2.0 };
  const facadeEnabled = { value: 1 };

  // 1. Weathered metric facade + distance fade + atmospheric haze
  const facadeMat = new THREE.MeshLambertMaterial({ color: 0xffffff, fog: true });
  applyMetricFacadeShader(facadeMat, {
    archKind: 'townhouse',
    enabledUniform: facadeEnabled,
    cacheKey: 'test-weathered-townhouse',
  });
  applyDistanceFade(facadeMat, {
    mode: 'dither',
    uniforms: farFade,
    cacheKey: 'test-weathered-fade',
  });
  applySceneryAtmosphericHaze(facadeMat, hazeUniforms, 'test-weathered-haze');
  // Calling twice should be a no-op (double-patch guard)
  applySceneryAtmosphericHaze(facadeMat, hazeUniforms, 'test-weathered-haze-dup');

  const compiledFacade = compileLambertShader(facadeMat);
  assertBalancedDelimiters(compiledFacade.vertexShader, 'weathered facade + haze vertexShader');
  assertBalancedDelimiters(compiledFacade.fragmentShader, 'weathered facade + haze fragmentShader');
  assert.ok(compiledFacade.fragmentShader.includes('mfFbm2('), 'expected procedural fBm weathering');
  assert.ok(compiledFacade.fragmentShader.includes('mfNoise2('), 'expected procedural stucco/brick noise');
  assert.ok(compiledFacade.vertexShader.includes('vSceneryHazeWorldPos'));
  assert.ok(compiledFacade.vertexShader.includes('#ifdef USE_INSTANCING'));
  assert.ok(compiledFacade.fragmentShader.includes('#include <fog_fragment>'));
  assert.equal(compiledFacade.uniforms.uHazeMidColor, hazeUniforms.uHazeMidColor);
  assert.equal(compiledFacade.uniforms.uHazeParams, hazeUniforms.uHazeParams);
  assert.equal(compiledFacade.uniforms.uHazeStyle, hazeUniforms.uHazeStyle);

  // 2. Wind sway + LOD silhouette cross-fade + horizon fade + atmospheric haze
  const lodMat = new THREE.MeshLambertMaterial({ alphaTest: 0.44, fog: true });
  attachFoliageWindShader(lodMat, timeUniform, 'test-lod-haze-wind', {
    trunkUvBypass: true,
    swayStartY: 2.2,
  });
  applyTreeLodSilhouetteCrossFade(lodMat, lodCross, 'test-lod-haze-cf');
  applyDistanceFade(lodMat, {
    mode: 'dither',
    uniforms: farFade,
    cacheKey: 'test-lod-haze-far',
  });
  applySceneryAtmosphericHaze(lodMat, hazeUniforms, 'test-lod-haze');

  const compiledLod = compileLambertShader(lodMat);
  assertBalancedDelimiters(compiledLod.vertexShader, 'lod silhouette + haze vertexShader');
  assertBalancedDelimiters(compiledLod.fragmentShader, 'lod silhouette + haze fragmentShader');
  assert.ok(compiledLod.vertexShader.includes('vSceneryHazeWorldPos'));
  assert.ok(compiledLod.vertexShader.includes('#ifdef USE_INSTANCING'));
  assert.ok(compiledLod.fragmentShader.includes('#include <fog_fragment>'));
  assert.equal(compiledLod.uniforms.uHazeMidColor, hazeUniforms.uHazeMidColor);
  assert.equal(compiledLod.uniforms.uHazeParams, hazeUniforms.uHazeParams);
  assert.equal(compiledLod.uniforms.uHazeStyle, hazeUniforms.uHazeStyle);

  // 3. SceneryInstancer3D constructed with shared hazeUniforms attaches them to distant tree/building materials
  const course = makeSteepHillsideTownCourse();
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'french-countryside', undefined, {
    satelliteOverlayEnabled: false,
  });
  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D(hazeUniforms);
  scenery.buildForCourse(spline, terrain, osm, course, 'french-countryside', 4);

  let verifiedBuildingsWithHaze = 0;
  let verifiedTreesWithHaze = 0;
  const checkedMats = new Set<THREE.Material>();
  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const mat = obj.material as THREE.Material;
    if (checkedMats.has(mat)) return;
    checkedMats.add(mat);
    const slotKey = (obj.userData?.slotKey as string | undefined) ?? '';
    if (
      slotKey.endsWith(':wall') ||
      slotKey.endsWith(':roof') ||
      slotKey.startsWith('tree:') ||
      slotKey.startsWith('treeLod:')
    ) {
      const compiled = compileLambertShader(mat);
      assertBalancedDelimiters(compiled.vertexShader, `${slotKey} vertexShader`);
      assertBalancedDelimiters(compiled.fragmentShader, `${slotKey} fragmentShader`);
      assert.equal(
        compiled.uniforms.uHazeMidColor,
        hazeUniforms.uHazeMidColor,
        `${slotKey} must share live uHazeMidColor`
      );
      assert.equal(
        compiled.uniforms.uHazeStyle,
        hazeUniforms.uHazeStyle,
        `${slotKey} must share live uHazeStyle`
      );
      if (slotKey.endsWith(':wall') || slotKey.endsWith(':roof')) {
        verifiedBuildingsWithHaze++;
      } else {
        verifiedTreesWithHaze++;
      }
    }
  });
  assert.ok(verifiedBuildingsWithHaze > 0, 'expected building wall/roof materials with haze');
  assert.ok(verifiedTreesWithHaze > 0, 'expected tree/LOD materials with haze');

  facadeMat.dispose();
  lodMat.dispose();
  scenery.dispose();
  terrain.dispose();
});

