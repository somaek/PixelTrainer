/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';

export type DistanceFadeMode = 'grow' | 'dither';

export interface DistanceFadeUniforms {
  /** Distance (m) where fade begins (1.0 -> fading). */
  uFadeStart: { value: number };
  /** Distance (m) where fade reaches 0.0 (fully hidden/discarded). */
  uFadeEnd: { value: number };
  /** Symmetric per-instance radial jitter amplitude in meters (`[-uJitterM, +uJitterM]`). */
  uJitterM: { value: number };
  /** Extra haze blend toward `fogColor` near the end of the dither zone (`0..0.85`). */
  uHazeSoften: { value: number };
}

export interface ApplyDistanceFadeOptions {
  mode: DistanceFadeMode;
  /** Shared live uniform bundle updated instantaneously when switching graphics presets. */
  uniforms: DistanceFadeUniforms;
  /** Optional unique identifier folded into `material.customProgramCacheKey()`. */
  cacheKey?: string;
  /**
   * For `dither` mode, softens dark silhouettes toward `fogColor` as `vFadeFactor` drops
   * from `1 -> 0` (defaults to `true` for `dither`, ignored for `grow`).
   */
  softenIntoFog?: boolean;
  /**
   * When `true` (default), fades out as distance increases (`1` near -> `0` far).
   * When `false`, fades in as distance increases (`0` near -> `1` far) for distant LOD handoff.
   */
  fadeOut?: boolean;
  /**
   * When `true`, uses a strictly linear `[0..1]` ramp instead of `smoothstep` so paired
   * complementary Bayer cross-fade layers satisfy `detailedShare + silhouetteShare === 1.0`.
   */
  linear?: boolean;
  /**
   * When `true`, collapses `transformed = vec3(0.0)` in the vertex shader once `vFadeFactor <= 0.0`
   * so out-of-band instances inside straddling sub-chunks cost zero fragment rasterization.
   */
  collapseWhenZero?: boolean;
}

export interface TreeLodCrossFadeUniforms {
  /** `1.0` when Scenery Pass 2 complementary 40m cross-fade is active; `0.0` for legacy swap. */
  uTreeLodV2Enabled: { value: number };
  /** Start distance of the 40m cross-fade overlap band (e.g. `338m` on High). */
  uTreeLodFullM: { value: number };
  /** Width of the cross-fade overlap band in metres (`40m`). */
  uTreeLodCrossM: { value: number };
}

export function createTreeLodCrossFadeUniforms(
  fullM: number,
  crossM: number,
  enabled = true
): TreeLodCrossFadeUniforms {
  return {
    uTreeLodV2Enabled: { value: enabled ? 1 : 0 },
    uTreeLodFullM: { value: fullM },
    uTreeLodCrossM: { value: crossM },
  };
}

/** Recommended safety margin beyond `uFadeEnd + uJitterM` before hiding a chunk/segment. */
export const CHUNK_CULL_MARGIN_M = 35;

/**
 * Returns the minimum chunk/segment visibility cutoff so instances always remain
 * active before crossing `fadeEndM + jitterM` and the shader fade executes cleanly.
 */
export function getChunkCullDistance(
  fadeEndM: number,
  jitterM: number,
  marginM = CHUNK_CULL_MARGIN_M
): number {
  return fadeEndM + jitterM + marginM;
}

/**
 * Allocates a reusable live uniform bundle for `applyDistanceFade()`.
 * Share one bundle across all materials in the same distance tier so preset
 * changes update every material instantaneously with zero shader recompiles.
 */
export function createDistanceFadeUniforms(
  fadeStartM: number,
  fadeEndM: number,
  jitterM: number,
  hazeSoften = 0.55
): DistanceFadeUniforms {
  return {
    uFadeStart: { value: fadeStartM },
    uFadeEnd: { value: fadeEndM },
    uJitterM: { value: jitterM },
    uHazeSoften: { value: hazeSoften },
  };
}

/**
 * Portable 4x4 Bayer screen-door threshold function using `mod(floor(gl_FragCoord.xy), 4.0)`
 * with zero dynamic array indexing for full WebGL2, Metal, ANGLE, and older-GPU compatibility.
 */
export const PORTABLE_BAYER4_GLSL = /* glsl */ `
#ifndef DF_BAYER4X4_DEFINED
#define DF_BAYER4X4_DEFINED
float dfBayer4x4(vec2 fragXY) {
  vec2 p = mod(floor(fragXY), 4.0);
  float x = p.x;
  float y = p.y;
  float a = mod(x, 2.0) * 2.0 + mod(y, 2.0);
  float b = floor(x * 0.5) * 2.0 + floor(y * 0.5);
  float idx = 0.0;
  if (a < 0.5) idx = 0.0;
  else if (a < 1.5) idx = 8.0;
  else if (a < 2.5) idx = 12.0;
  else idx = 4.0;
  float sub = 0.0;
  if (b < 0.5) sub = 0.0;
  else if (b < 1.5) sub = 2.0;
  else if (b < 2.5) sub = 3.0;
  else sub = 1.0;
  return (idx + sub + 0.5) * (1.0 / 16.0);
}
#endif
`;

const FADE_ORIGIN_GLSL = /* glsl */ `
  vec4 _dfOriginLocal = vec4(0.0, 0.0, 0.0, 1.0);
  #ifdef USE_INSTANCING
    _dfOriginLocal = instanceMatrix * _dfOriginLocal;
  #endif
  vec3 _dfOriginWorld = (modelMatrix * _dfOriginLocal).xyz;
  float _dfHash = fract(sin(dot(_dfOriginWorld.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float _dfJitter = (_dfHash * 2.0 - 1.0) * uJitterM;
  float _dfDist = length(_dfOriginWorld - cameraPosition);
`;

const MATERIAL_PATCHED_FLAG = Symbol('distanceFadePatched');

/**
 * Patches a `MeshLambertMaterial` (or any standard lit Three.js material) with a zero-CPU,
 * opaque distance fade shader driven by shared live uniforms and built-in `cameraPosition`.
 *
 * - Always keeps `material.transparent = false` (preserves Early-Z and avoids alpha sorting).
 * - Safely chains any pre-existing `onBeforeCompile` and `customProgramCacheKey` hooks.
 * - `grow` mode scales Y to 0 and XZ toward 0.35 so ground-anchored foliage emerges from `y = 0`.
 * - `dither` mode discards early in `#include <clipping_planes_fragment>` with a portable 4x4
 *   Bayer pattern before map/lighting work, and optionally softens silhouettes into `fogColor`.
 */
export function applyDistanceFade<T extends THREE.Material>(
  material: T,
  options: ApplyDistanceFadeOptions
): T {
  const {
    mode,
    uniforms,
    cacheKey = 'v1',
    softenIntoFog = mode === 'dither',
    fadeOut = true,
    linear = false,
    collapseWhenZero = false,
  } = options;

  // Preserve Early-Z and avoid transparent sorting artifacts on all foliage and props.
  material.transparent = false;

  const flagged = material as T & { [MATERIAL_PATCHED_FLAG]?: string };
  if (flagged[MATERIAL_PATCHED_FLAG]) {
    return material;
  }
  flagged[MATERIAL_PATCHED_FLAG] = `${mode}-${cacheKey}`;

  const prevOnBeforeCompile =
    material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? material.onBeforeCompile
      : null;
  const prevCacheKey =
    typeof material.customProgramCacheKey === 'function'
      ? material.customProgramCacheKey.bind(material)
      : null;

  const rampExpr = linear
    ? 'clamp((_dfDist - (uFadeStart + _dfJitter)) / max(0.5, (uFadeEnd + _dfJitter) - (uFadeStart + _dfJitter)), 0.0, 1.0)'
    : 'smoothstep(uFadeStart + _dfJitter, max(uFadeStart + _dfJitter + 0.5, uFadeEnd + _dfJitter), _dfDist)';
  const fadeExpr = fadeOut ? `1.0 - ${rampExpr}` : rampExpr;

  material.onBeforeCompile = (shader, renderer) => {
    // Chain any pre-existing hook first (e.g. wind sway, wildflower bloom tint, trunk UV bypass).
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    shader.uniforms.uFadeStart = uniforms.uFadeStart;
    shader.uniforms.uFadeEnd = uniforms.uFadeEnd;
    shader.uniforms.uJitterM = uniforms.uJitterM;
    if (mode === 'dither' && softenIntoFog) {
      shader.uniforms.uHazeSoften = uniforms.uHazeSoften;
    }

    const vertDecls =
      mode === 'dither'
        ? `uniform float uFadeStart;\nuniform float uFadeEnd;\nuniform float uJitterM;\nvarying float vFadeFactor;\n`
        : `uniform float uFadeStart;\nuniform float uFadeEnd;\nuniform float uJitterM;\n`;

    let nextVert = vertDecls + shader.vertexShader;

    if (mode === 'grow') {
      const growSnippet = `
        ${FADE_ORIGIN_GLSL}
        float _dfGrow = ${fadeExpr};
        transformed.y *= _dfGrow;
        transformed.xz *= mix(0.35, 1.0, _dfGrow);
      `;
      // Prefer #include <project_vertex> so wind sway from chained hooks scales down cleanly to 0 too.
      if (nextVert.includes('#include <project_vertex>')) {
        nextVert = nextVert.replace(
          '#include <project_vertex>',
          `${growSnippet}\n#include <project_vertex>`
        );
      } else {
        nextVert = nextVert.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\n${growSnippet}`
        );
      }
    } else {
      const collapseSnippet = collapseWhenZero
        ? `\n        if (vFadeFactor <= 0.0) { transformed = vec3(0.0); }`
        : '';
      const ditherVertSnippet = `
        ${FADE_ORIGIN_GLSL}
        vFadeFactor = ${fadeExpr};${collapseSnippet}
      `;
      nextVert = nextVert.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n${ditherVertSnippet}`
      );
    }

    shader.vertexShader = nextVert;

    if (mode === 'dither') {
      const fragUniformDecl = softenIntoFog
        ? `uniform float uHazeSoften;\nvarying float vFadeFactor;\n`
        : `varying float vFadeFactor;\n`;

      let nextFrag = fragUniformDecl + PORTABLE_BAYER4_GLSL + shader.fragmentShader;

      // Early discard before lighting and texture map sampling.
      const discardSnippet = `
        if (vFadeFactor <= 0.001) discard;
        if (vFadeFactor < 0.999 && dfBayer4x4(gl_FragCoord.xy) >= vFadeFactor) discard;
      `;
      if (nextFrag.includes('#include <clipping_planes_fragment>')) {
        nextFrag = nextFrag.replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>\n${discardSnippet}`
        );
      } else {
        nextFrag = nextFrag.replace(
          '#include <alphatest_fragment>',
          `#include <alphatest_fragment>\n${discardSnippet}`
        );
      }

      if (softenIntoFog && nextFrag.includes('#include <fog_fragment>')) {
        nextFrag = nextFrag.replace(
          '#include <fog_fragment>',
          `#ifdef USE_FOG
            float _dfHaze = (1.0 - vFadeFactor) * uHazeSoften;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(_dfHaze, 0.0, 0.85));
          #endif
          #include <fog_fragment>`
        );
      }

      shader.fragmentShader = nextFrag;
    }
  };

  const suffix = `df-${mode}-${fadeOut ? 'out' : 'in'}-${linear ? 'lin' : 'sm'}-${softenIntoFog ? 'haze' : 'raw'}-${cacheKey}`;
  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|${suffix}` : suffix;
  };

  return material;
}

/**
 * Patches a 18-tri far tree LOD silhouette material with the strictly complementary near Bayer
 * screen-door mask (`discard` when `dfBayer4x4(gl_FragCoord.xy) < detailedShare`, keeping
 * `ditherVal >= detailedShare`) so detailed trees and silhouettes partition screen pixels 1:1
 * across the 40m overlap band with zero double-punched holes and zero rasterization below `uTreeLodFullM`.
 */
export function applyTreeLodSilhouetteCrossFade<T extends THREE.Material>(
  material: T,
  uniforms: TreeLodCrossFadeUniforms,
  cacheKey = 'tree-lod-cross-v2'
): T {
  material.transparent = false;

  const prevOnBeforeCompile =
    material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? material.onBeforeCompile
      : null;
  const prevCacheKey =
    typeof material.customProgramCacheKey === 'function'
      ? material.customProgramCacheKey.bind(material)
      : null;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    shader.uniforms.uTreeLodV2Enabled = uniforms.uTreeLodV2Enabled;
    shader.uniforms.uTreeLodFullM = uniforms.uTreeLodFullM;
    shader.uniforms.uTreeLodCrossM = uniforms.uTreeLodCrossM;

    shader.vertexShader =
      `uniform float uTreeLodV2Enabled;\n` +
      `uniform float uTreeLodFullM;\n` +
      `uniform float uTreeLodCrossM;\n` +
      `varying float vLodDetailedShare;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 _tlOriginLocal = vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          _tlOriginLocal = instanceMatrix * _tlOriginLocal;
        #endif
        vec3 _tlOriginWorld = (modelMatrix * _tlOriginLocal).xyz;
        float _tlDist = length(_tlOriginWorld - cameraPosition);
        vLodDetailedShare = 1.0 - clamp((_tlDist - uTreeLodFullM) / max(0.001, uTreeLodCrossM), 0.0, 1.0);
        if (uTreeLodV2Enabled >= 0.5 && vLodDetailedShare >= 1.0) {
          transformed = vec3(0.0);
        }`
      );

    const complementDiscard = `
      if (uTreeLodV2Enabled >= 0.5) {
        if (vLodDetailedShare >= 0.999) discard;
        if (vLodDetailedShare > 0.001 && dfBayer4x4(gl_FragCoord.xy) < vLodDetailedShare) discard;
      }
    `;

    let nextFrag =
      `uniform float uTreeLodV2Enabled;\nvarying float vLodDetailedShare;\n` +
      PORTABLE_BAYER4_GLSL +
      shader.fragmentShader;

    if (nextFrag.includes('#include <clipping_planes_fragment>')) {
      nextFrag = nextFrag.replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\n${complementDiscard}`
      );
    } else {
      nextFrag = nextFrag.replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>\n${complementDiscard}`
      );
    }
    shader.fragmentShader = nextFrag;
  };

  const suffix = `tlcf-${cacheKey}`;
  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|${suffix}` : suffix;
  };

  return material;
}
