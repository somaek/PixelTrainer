import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { CourseRoute, GpxTrackPoint, SceneryBiomeId } from '../types.ts';
import {
  buildFacetedSkirtNormalGlsl,
  buildRockShaderUniforms,
  buildTerrainRockNormalPerturbGlsl,
  buildTerrainSlopeEdgeGlsl,
  REGIONAL_ROCK_PALETTES,
  resolveRegionalRockPalette,
  ROCK_SHADER_UNIFORMS_AND_HELPERS_GLSL,
  sampleRockLedgeDisplacementM,
  STYLIZED_ROCK_TUNING,
} from './cliffRockShader3d.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { buildCourseRoadMeshes } from './roadMeshBuilder.ts';

const ALL_BIOMES: SceneryBiomeId[] = [
  'nordic',
  'alpine',
  'northern-classics',
  'french-countryside',
  'city',
  'tuscany',
  'mediterranean',
  'east-asia',
  'arid',
  'desert',
];

function makeCliffSwitchbackCourse(): CourseRoute {
  const gpxTrackPoints: GpxTrackPoint[] = [];
  const lat0 = 45.8;
  const lon0 = 7.1;
  const mPerDegLat = 111194.9;
  const mPerDegLon = mPerDegLat * Math.cos((lat0 * Math.PI) / 180);
  const stepM = 6;
  let dist = 0;

  const push = (x: number, y: number, ele: number) => {
    gpxTrackPoints.push({
      lat: lat0 + y / mPerDegLat,
      lon: lon0 + x / mPerDegLon,
      ele,
      cumulativeDistanceMeters: dist,
    });
  };

  for (let x = 0; x <= 240; x += stepM) {
    if (x > 0) dist += stepM;
    push(x, 0, 1200 + x * 0.04);
  }
  const r = 14;
  const arcSteps = 12;
  for (let i = 1; i <= arcSteps; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / arcSteps;
    const x = 240 + Math.cos(a) * r;
    const y = r + Math.sin(a) * r;
    dist += (Math.PI * r) / arcSteps;
    push(x, y, 1209.6 + i * 0.45);
  }
  for (let x = 240; x >= 0; x -= stepM) {
    dist += stepM;
    push(x, 2 * r, 1215 + (240 - x) * 0.04);
  }

  return {
    id: 'test-alpine-cliff-rock',
    name: 'Test Alpine Cliff Rock',
    description: 'Stacked switchback test course for stylized rock strata shader',
    theme: 'alpine',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: 30,
    maxGradient: 0.08,
    sectors: [
      {
        id: 's1',
        name: 'Switchback',
        startKm: 0,
        endKm: dist / 1000,
        description: '',
        avgGradient: 0.05,
        maxGradient: 0.08,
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

test('REGIONAL_ROCK_PALETTES and STYLIZED_ROCK_TUNING expose valid regional colors and thresholds', () => {
  const seenBaseHex = new Set<string>();
  for (const biome of ALL_BIOMES) {
    const pal = resolveRegionalRockPalette(biome);
    assert.match(pal.baseHex, /^#[0-9a-f]{6}$/i, `${biome} baseHex`);
    assert.match(pal.darkHex, /^#[0-9a-f]{6}$/i, `${biome} darkHex`);
    assert.match(pal.lightHex, /^#[0-9a-f]{6}$/i, `${biome} lightHex`);
    assert.match(pal.mossHex, /^#[0-9a-f]{6}$/i, `${biome} mossHex`);
    assert.match(pal.earthHex, /^#[0-9a-f]{6}$/i, `${biome} earthHex`);
    assert.ok(pal.strataFreq > 0.15 && pal.strataFreq < 1.0, `${biome} strataFreq`);
    assert.ok(pal.mossStrength >= 0 && pal.mossStrength <= 1, `${biome} mossStrength`);
    seenBaseHex.add(pal.baseHex.toLowerCase());

    const uniforms = buildRockShaderUniforms(biome, '#599442');
    assert.ok(uniforms.uRockBase.value instanceof THREE.Color);
    assert.ok(uniforms.uRockGrass.value instanceof THREE.Color);
    assert.ok(uniforms.uRockParams.value instanceof THREE.Vector4);
  }
  assert.equal(seenBaseHex.size, Object.keys(REGIONAL_ROCK_PALETTES).length);
  assert.equal(STYLIZED_ROCK_TUNING.skirtVerticalRows, 5);
  assert.ok(STYLIZED_ROCK_TUNING.turfCutoffWidth <= 0.08);
  assert.equal(STYLIZED_ROCK_TUNING.geomNormalWeight, 0.0);
  assert.equal(STYLIZED_ROCK_TUNING.rockThreshold, 0.58);
  assert.equal(STYLIZED_ROCK_TUNING.grassEdgeWidth, 0.04);
  assert.equal(STYLIZED_ROCK_TUNING.defaultMidStrataHex, '#5a626b');
  assert.equal(STYLIZED_ROCK_TUNING.defaultShadowStrataHex, '#464e57');
  assert.equal(STYLIZED_ROCK_TUNING.defaultLitStrataHex, '#6d7378');
  assert.equal(STYLIZED_ROCK_TUNING.defaultCrackHex, '#2f363e');
  assert.equal(STYLIZED_ROCK_TUNING.defaultWeatherHex, '#6c6a5c');
  assert.equal(STYLIZED_ROCK_TUNING.cragScale, 0.08);
  assert.ok(STYLIZED_ROCK_TUNING.verticalRibStretch > 0 && STYLIZED_ROCK_TUNING.verticalRibStretch < 1);
  assert.ok(STYLIZED_ROCK_TUNING.rockBumpStrength >= 0.65 && STYLIZED_ROCK_TUNING.rockBumpStrength <= 0.85);
  assert.equal(STYLIZED_ROCK_TUNING.creviceAoStrength, 0.28);
  assert.ok(STYLIZED_ROCK_TUNING.ledgeMossStrength > 0 && STYLIZED_ROCK_TUNING.ledgeMossStrength < 1);
  assert.equal(STYLIZED_ROCK_TUNING.skirtTopAO, 0.65);
  assert.equal(STYLIZED_ROCK_TUNING.skirtBottomAO, 0.75);
});

test('Shared GLSL helpers stay balanced; 3D ridged crags replace horizontal masonry and terrain has ZERO dFdx/dFdy seams', () => {
  const edgeMask = buildTerrainSlopeEdgeGlsl('vPos', 'vNorm');
  const terrainCombined = `${ROCK_SHADER_UNIFORMS_AND_HELPERS_GLSL}\n${edgeMask}\n${buildTerrainRockNormalPerturbGlsl('vPos', 'vNorm', 'rkW', 'tnRockPerturbedW')}`;
  assertBalancedBraces(terrainCombined, 'terrain GLSL');
  assert.ok(!/\bdFdx\b|\bdFdy\b/.test(terrainCombined), '20m terrain shader must NOT use dFdx/dFdy');
  assert.ok(!terrainCombined.includes('strataY'), 'horizontal strataY courses must be removed');
  assert.ok(terrainCombined.includes('float rockHeight(vec3 p)'));
  assert.ok(terrainCombined.includes('rkVoronoiRidge'));
  assert.ok(terrainCombined.includes('perturbedWorldNormal'));
  assert.ok(terrainCombined.includes('evalStylizedTriplanarRock'));
  assert.ok(terrainCombined.includes('applyGrassSlopeBreakup'));
  assert.ok(terrainCombined.includes('tnLipShadowMul'));
  assert.ok(terrainCombined.includes('RK_ROCK_THRESH'));
  assert.ok(terrainCombined.includes('viewMatrix'));

  const skirtFacet = buildFacetedSkirtNormalGlsl('vPos', 'vNorm', 'rkStr');
  assertBalancedBraces(skirtFacet, 'skirt faceted GLSL');
  assert.ok(skirtFacet.includes('dFdx(') && skirtFacet.includes('dFdy('));
  assert.ok(skirtFacet.includes('cross('));
});

test('sampleRockLedgeDisplacementM pins top and bottom seams, bakes contact AO, and skips low curbs', () => {
  const top = sampleRockLedgeDisplacementM(12.5, 10.0, 8.0, 1, 0.0);
  const bot = sampleRockLedgeDisplacementM(12.5, 2.0, 8.0, 1, 1.0);
  assert.equal(top.outwardOffsetM, 0);
  assert.equal(top.aoFactor, 0.65);
  assert.equal(bot.outwardOffsetM, 0);
  assert.equal(bot.aoFactor, 0.75);

  const lowMid = sampleRockLedgeDisplacementM(12.5, 1.0, 0.9, -1, 0.5);
  assert.equal(lowMid.outwardOffsetM, 0);

  let maxMag = 0;
  for (let s = 0; s < 100; s += 2.5) {
    for (let r = 1; r <= 3; r++) {
      const d = sampleRockLedgeDisplacementM(s, 10 - r * 2, 8.0, 1, r / 4);
      assert.ok(d.aoFactor >= 0.75 && d.aoFactor <= 1.0);
      maxMag = Math.max(maxMag, Math.abs(d.outwardOffsetM));
    }
  }
  assert.ok(maxMag > 0.15 && maxMag <= STYLIZED_ROCK_TUNING.skirtDisplaceMaxM);
});

test('buildCourseRoadMeshes builds 5-row subdivided rock faces with contact AO and faceted shader hooks while keeping low masonry curbs', () => {
  const course = makeCliffSwitchbackCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const groundBelow = (x: number, z: number) => -10 + x * 0.01 + z * 0.01;
  const built = buildCourseRoadMeshes(spline, course, undefined, groundBelow, groundBelow);

  const wallsGroup = built.root.getObjectByName('road-retaining-walls');
  assert.ok(wallsGroup, 'expected road-retaining-walls group');
  let masonryVerts = 0;
  let tallRockVerts = 0;
  let wallMatFound = false;
  let patchedWallMat: THREE.MeshStandardMaterial | null = null;

  wallsGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry;
    const tallAttr = geom.getAttribute('aWallTallFactor');
    const dropAttr = geom.getAttribute('aWallDropM');
    const heightAttr = geom.getAttribute('aWallHeightM');
    assert.ok(tallAttr && dropAttr && heightAttr, 'wall chunk must expose rock shader attributes');
    assert.equal(tallAttr.count, geom.getAttribute('position').count);
    for (let i = 0; i < tallAttr.count; i++) {
      const t = tallAttr.getX(i);
      const d = dropAttr.getX(i);
      assert.ok(Number.isFinite(t) && Number.isFinite(d));
      if (t === 0) masonryVerts++;
      if (t > 0.5 && d > 1.2) tallRockVerts++;
    }
    const mat = obj.material as THREE.MeshStandardMaterial;
    if (mat && mat.customProgramCacheKey) {
      wallMatFound = true;
      patchedWallMat = mat;
      assert.equal(mat.customProgramCacheKey(), 'chasse-regional-cliff-wall-v2');
      assert.ok(mat.isMeshStandardMaterial);
    }
  });

  assert.ok(wallMatFound, 'expected upgraded stylized rock wallMat');
  assert.ok(masonryVerts > 0, `expected masonry parapet curb vertices, got ${masonryVerts}`);
  assert.ok(tallRockVerts > 0, `expected tall cliff rock vertices, got ${tallRockVerts}`);

  const dummyShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader:
      '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n}',
  };
  (patchedWallMat as unknown as THREE.MeshStandardMaterial).onBeforeCompile(dummyShader as never, {} as never);
  assert.ok(dummyShader.uniforms.uRockBase);
  assert.ok(dummyShader.fragmentShader.includes('evalStylizedTriplanarRock'));
  assert.ok(dummyShader.fragmentShader.includes('dFdx('));
  assert.ok(dummyShader.vertexShader.includes('vWallWorldNormal'));

  built.dispose();
});
