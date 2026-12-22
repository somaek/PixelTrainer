/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Planar Fresnel water layer for World Engine V2 terrain chunks.
 *
 * Only attached to chunks where `waterLevelY !== null` (zero draw calls on dry chunks).
 * Extends `THREE.MeshStandardMaterial` via `onBeforeCompile` so it automatically receives:
 *  - Sky-driven PMREM environment reflections (`scene.environment`)
 *  - `AgXToneMapping` and physical sun specular glints
 *  - Dual-scrolling animated procedural normal ripples
 *  - Control-mask clipping (`controlMap.g > 0.05`) with soft shoreline alpha feathering
 *  - Matching refracted Earth curvature drop and height-aware aerial perspective haze
 */

import * as THREE from 'three';

export const WATER_LAYER_CACHE_KEY = 'world-engine-v2-water-fresnel-v1';

export interface WaterSharedUniforms {
  uTime: { value: number };
  uDeepColor: { value: THREE.Color };
  uShallowColor: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, maxHazeOpacity] */
  uHazeParams: { value: THREE.Vector4 };
}

export function createWaterSharedUniforms(): WaterSharedUniforms {
  return {
    uTime: { value: 0 },
    uDeepColor: { value: new THREE.Color('#0a3c5e') },
    uShallowColor: { value: new THREE.Color('#1c7c8c') },
    uHazeColor: { value: new THREE.Color('#b8d4ea') },
    uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.60).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeParams: { value: new THREE.Vector4(0.000032, -20.0, 260.0, 0.94) },
  };
}

/**
 * Builds a single shared unit-square horizontal grid (`[0..1] x [0..1]` in XZ with `y = 0`,
 * upward normal `(0, 1, 0)`, and matching UV `(x, z)`). Subdivided 8x8 so Earth curvature
 * bends smoothly across 512m–2048m water chunks without extra per-chunk geometry allocations.
 */
export function createSharedWaterPlaneGeometry(segments = 8): THREE.BufferGeometry {
  const seg = Math.max(2, Math.floor(segments));
  const vertsPerEdge = seg + 1;
  const vertCount = vertsPerEdge * vertsPerEdge;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint16Array(seg * seg * 6);

  for (let iz = 0; iz <= seg; iz++) {
    const v = iz / seg;
    for (let ix = 0; ix <= seg; ix++) {
      const u = ix / seg;
      const vi = iz * vertsPerEdge + ix;
      positions[vi * 3] = u;
      positions[vi * 3 + 1] = 0;
      positions[vi * 3 + 2] = v;

      normals[vi * 3] = 0;
      normals[vi * 3 + 1] = 1;
      normals[vi * 3 + 2] = 0;

      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  let ptr = 0;
  for (let iz = 0; iz < seg; iz++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iz * vertsPerEdge + ix;
      const b = a + 1;
      const c = a + vertsPerEdge;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  return geom;
}

const WATER_VERT_PARS = /* glsl */ `
#include <common>
varying vec3 vWaterWorldPos;
varying vec2 vWaterChunkUv;
`;

const WATER_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vec4 wPosRaw = modelMatrix * vec4(transformed, 1.0);
vec2 wCamDeltaXZ = wPosRaw.xz - cameraPosition.xz;
float wCurvDrop = dot(wCamDeltaXZ, wCamDeltaXZ) / 14880000.0;
transformed.y -= wCurvDrop;
vWaterWorldPos = vec3(wPosRaw.x, wPosRaw.y - wCurvDrop, wPosRaw.z);
vWaterChunkUv = uv;
`;

const WATER_FRAG_PARS = /* glsl */ `
#include <common>
uniform sampler2D uControlMap;
uniform float uTime;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeParams;

varying vec3 vWaterWorldPos;
varying vec2 vWaterChunkUv;

// Dual-scrolling procedural multi-octave wave slope (returns dH/dx, dH/dz)
vec2 waterRippleGradient(vec2 worldXZ, float t) {
  vec2 p1 = worldXZ * 0.24 + vec2(t * 0.42, t * 0.27);
  vec2 p2 = mat2(0.76, -0.65, 0.65, 0.76) * (worldXZ * 0.41) + vec2(-t * 0.35, t * 0.49);
  vec2 p3 = worldXZ * 0.88 + vec2(t * 0.64, -t * 0.51);

  float gx =
    cos(p1.x + sin(p1.y * 0.9)) * 0.45 +
    cos(p2.x * 1.1 - sin(p2.y)) * 0.35 +
    cos(p3.x + p3.y * 0.6) * 0.20;
  float gz =
    cos(p1.y - cos(p1.x * 0.85)) * 0.45 +
    cos(p2.y * 1.15 + cos(p2.x)) * 0.35 +
    sin(p3.y - p3.x * 0.7) * 0.20;

  return vec2(gx, gz) * 0.055;
}
`;

const WATER_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
float vWaterMask = texture2D(uControlMap, vWaterChunkUv).g;
if (vWaterMask <= 0.05) {
  discard;
}
float vWaterShoreAlpha = smoothstep(0.05, 0.28, vWaterMask);
float vWaterDepthMix = smoothstep(0.14, 0.78, vWaterMask);
vec3 vWaterViewVec = cameraPosition - vWaterWorldPos;
float vWaterDist = length(vWaterViewVec);
vec3 vWaterViewDir = vWaterViewVec / max(vWaterDist, 0.0001);
vec2 vWaterGrad = waterRippleGradient(vWaterWorldPos.xz, uTime) * (1.0 - smoothstep(140.0, 900.0, vWaterDist) * 0.65);
vec3 vWaterWorldN = normalize(vec3(-vWaterGrad.x, 1.0, -vWaterGrad.y));
float vWaterFresnel = 0.04 + 0.96 * pow(1.0 - max(dot(vWaterWorldN, vWaterViewDir), 0.0), 5.0);

vec3 vWaterBase = mix(uShallowColor, uDeepColor, vWaterDepthMix);
diffuseColor.rgb = mix(vWaterBase, vWaterBase * 0.62, vWaterFresnel * 0.55);
diffuseColor.a = clamp(vWaterShoreAlpha * mix(0.74, 0.96, vWaterFresnel), 0.0, 0.98);
`;

const WATER_FRAG_NORMAL = /* glsl */ `
#include <normal_fragment_maps>
{
  vec3 perturbedViewN = normalize((viewMatrix * vec4(vWaterWorldN, 0.0)).xyz);
  normal = normalize(mix(normal, perturbedViewN, 0.92));
}
`;

const WATER_FRAG_ROUGHNESS = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix(0.11, 0.035, vWaterFresnel);
`;

const WATER_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vWaterWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  // Subtle sun sparkle enhancement on ripples
  vec3 halfVec = normalize(uSunDir - viewDir);
  float specGlint = pow(max(dot(vWaterWorldN, halfVec), 0.0), 180.0) * 1.15 * (1.0 - smoothstep(250.0, 2400.0, dist));
  gl_FragColor.rgb += uSunColor * specGlint;

  // Height-aware exponential aerial perspective haze matching TerrainMaterial
  float hazeDensity = uHazeParams.x;
  float baseY = uHazeParams.y;
  float heightFalloff = max(45.0, uHazeParams.z);
  float avgHeight = max(0.0, 0.5 * (vWaterWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 140.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uHazeParams.w);

  gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, hazeFactor);
}
`;

export interface ChunkWaterHandle {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
}

/**
 * Creates a lightweight planar Fresnel water mesh for a single chunk (`waterLevelY !== null`).
 * Uses a shared geometry so disposal only releases the chunk's material instance.
 */
export function createChunkWaterMesh(
  sharedGeometry: THREE.BufferGeometry,
  sharedUniforms: WaterSharedUniforms,
  controlMap: THREE.DataTexture,
  minX: number,
  minZ: number,
  sizeM: number,
  waterLevelY: number
): ChunkWaterHandle {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.07,
    metalness: 0.08,
    envMapIntensity: 1.65,
    transparent: true,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  material.customProgramCacheKey = () => WATER_LAYER_CACHE_KEY;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uControlMap = { value: controlMap };
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uDeepColor = sharedUniforms.uDeepColor;
    shader.uniforms.uShallowColor = sharedUniforms.uShallowColor;
    shader.uniforms.uHazeColor = sharedUniforms.uHazeColor;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uHazeParams = sharedUniforms.uHazeParams;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WATER_VERT_PARS)
      .replace('#include <begin_vertex>', WATER_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', WATER_FRAG_PARS)
      .replace('#include <color_fragment>', WATER_FRAG_COLOR)
      .replace('#include <normal_fragment_maps>', WATER_FRAG_NORMAL)
      .replace('#include <roughnessmap_fragment>', WATER_FRAG_ROUGHNESS)
      .replace('#include <opaque_fragment>', WATER_FRAG_HAZE);
  };

  const mesh = new THREE.Mesh(sharedGeometry, material);
  mesh.name = 'v2-chunk-water';
  mesh.position.set(minX, waterLevelY, minZ);
  mesh.scale.set(sizeM, 1, sizeM);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.renderOrder = 1;
  mesh.frustumCulled = true;

  return {
    mesh,
    material,
    dispose: () => {
      material.dispose();
    },
  };
}
