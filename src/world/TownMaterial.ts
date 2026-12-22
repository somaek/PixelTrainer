/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Non-stretching procedural facade & roof atlas PBR material for World Engine V2 towns.
 *
 * Extends `THREE.MeshStandardMaterial` (`vertexColors: true`, `roughness: 0.85`) via
 * `onBeforeCompile` so all town chunks share ONE compiled GPU shader program while
 * retaining full Three.js PBR shadows, sky PMREM reflections, and `AgXToneMapping`:
 *  - Passes world-meter `vTileUv` and per-building `vAtlasCell` (`vec2 aAtlasCell`) from
 *    vertex to fragment shader.
 *  - Samples the 4x4 regional facade/roof atlas with explicit mipmap derivatives:
 *    `textureGrad(map, vAtlasCell + (fract(vTileUv) * 0.244 + 0.003), dFdx(vTileUv) * 0.244, dFdy(vTileUv) * 0.244)`
 *    preventing both window stretching on wide facades and mipmap seam bleeding across cells.
 *  - Applies Earth curvature drop matching `TerrainMaterial.ts` and height-aware exponential
 *    aerial perspective haze so distant towns dissolve naturally into the horizon.
 */

import * as THREE from 'three';
import type { BiomePalette } from './BiomeAtlas.ts';

export interface TownSharedUniforms {
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
}

export const TOWN_MATERIAL_CACHE_KEY = 'v2-town-atlas-pbr-v1';

export function createTownSharedUniforms(palette: BiomePalette): TownSharedUniforms {
  return {
    uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
    uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.6).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
    uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
  };
}

export function applyPaletteToTownUniforms(
  uniforms: TownSharedUniforms,
  palette: BiomePalette
): void {
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = palette.aridity;
}

const TOWN_VERT_PARS = /* glsl */ `
#include <common>
attribute vec2 aAtlasCell;
varying vec2 vTileUv;
varying vec2 vAtlasCell;
varying vec3 vTownWorldPos;
`;

const TOWN_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
{
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  // Subtle Earth curvature drop matching TerrainMaterial.ts so distant towns stay grounded
  vec2 camDeltaXZ = wp.xz - cameraPosition.xz;
  float curvDrop = dot(camDeltaXZ, camDeltaXZ) / 14880000.0;
  transformed.y -= curvDrop;
  vTownWorldPos = vec3(wp.x, wp.y - curvDrop, wp.z);
  vTileUv = uv;
  vAtlasCell = aAtlasCell;
}
`;

const TOWN_FRAG_PARS = /* glsl */ `
#include <common>
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;

varying vec2 vTileUv;
varying vec2 vAtlasCell;
varying vec3 vTownWorldPos;
`;

const TOWN_FRAG_MAP = /* glsl */ `
#ifdef USE_MAP
  vec2 cellUv = vAtlasCell + (fract(vTileUv) * 0.244 + 0.003);
  vec4 sampledDiffuseColor = textureGrad(map, cellUv, dFdx(vTileUv) * 0.244, dFdy(vTileUv) * 0.244);
  diffuseColor *= sampledDiffuseColor;
#endif
`;

const TOWN_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vTownWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  float avgHeight = max(0.0, 0.5 * (vTownWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterTint, hazeFactor);
}
`;

/**
 * Creates the single shared `MeshStandardMaterial` used by all V2 merged town chunk meshes.
 */
export function createTownAtlasMaterial(
  facadeAtlas: THREE.Texture,
  sharedUniforms: TownSharedUniforms
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: facadeAtlas,
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.04,
    fog: false,
  });

  mat.customProgramCacheKey = () => TOWN_MATERIAL_CACHE_KEY;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHazeColor = sharedUniforms.uHazeColor;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uHazeAndBiome = sharedUniforms.uHazeAndBiome;
    shader.uniforms.uAtmoStyle = sharedUniforms.uAtmoStyle;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', TOWN_VERT_PARS)
      .replace('#include <begin_vertex>', TOWN_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', TOWN_FRAG_PARS)
      .replace('#include <map_fragment>', TOWN_FRAG_MAP)
      .replace('#include <opaque_fragment>', TOWN_FRAG_HAZE);
  };

  return mat;
}
