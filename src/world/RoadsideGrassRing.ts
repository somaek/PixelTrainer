/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Zero-CPU toroidal GPU roadside grass ring for World Engine V2.
 *
 * Allocates a single `THREE.InstancedMesh` of crossed 3-blade grass tufts once at boot
 * (`frustumCulled = false`) with preset instance counts:
 *  - Low:          4,000 tufts (`90 m` box)
 *  - Medium:       9,000 tufts (`105 m` box)
 *  - High / Ultra: 16,000 tufts (`110 m` box)
 *
 * Every frame binds the 4 surrounding LOD 0 chunks from `TerrainChunkManager` into
 * `uChunkBounds[4]`, `uHeightMaps[4]` (`THREE.RedFormat` + `THREE.HalfFloatType` +
 * `THREE.LinearFilter` for universal WebGL2 compatibility), `uSplatMaps[4]`, and
 * `uControlMaps[4]` ONLY when the surrounding chunk set changes.
 *
 * The vertex shader (`MeshStandardMaterial` + `onBeforeCompile`) modulo-wraps each tuft
 * toroidally around `uCameraPos.xz`, snaps exact ground Y from the owning chunk heightmap,
 * collapses scale to `0.0` on water (`waterMask > 0.02`), roads (`roadMask > 0.78`),
 * urban (`urban > 0.45`), or outer ring boundary fade, and applies tip-only wind bend
 * with zero per-frame CPU matrix updates.
 */

import * as THREE from 'three';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import type { BiomePalette } from './BiomeAtlas.ts';
import type { LoadedTerrainChunk } from './TerrainChunkManager.ts';

export interface GrassRingPresetConfig {
  readonly count: number;
  readonly boxSizeM: number;
  readonly halfExtentM: number;
}

/**
 * Resolves toroidal grass ring tuft count and wrap box extent for a graphics preset.
 */
export function getGrassRingPresetConfig(tier: GraphicsPresetTier): GrassRingPresetConfig {
  switch (tier) {
    case 'low':
      return { count: 4000, boxSizeM: 90, halfExtentM: 45 };
    case 'medium':
      return { count: 9000, boxSizeM: 105, halfExtentM: 52.5 };
    case 'high':
    case 'ultra':
      return { count: 16000, boxSizeM: 110, halfExtentM: 55 };
  }
}

function hash1D(i: number, salt: number): number {
  let h = (Math.imul(i | 0, 374761393) ^ Math.imul(salt | 0, 668265263)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Builds a single crossed 3-blade grass tuft geometry (9 triangles total) with `uv.y`
 * encoding height along the blade (`0.0` at ground root -> `1.0` at pointed tip).
 */
function buildCrossedGrassTuftGeometry(): THREE.BufferGeometry {
  const bladeCount = 3;
  // Each blade: 5 vertices (bottom-L, bottom-R, mid-L, mid-R, tip) -> 3 triangles (9 indices)
  const positions = new Float32Array(bladeCount * 5 * 3);
  const normals = new Float32Array(bladeCount * 5 * 3);
  const uvs = new Float32Array(bladeCount * 5 * 2);
  const indices = new Uint16Array(bladeCount * 9);

  const bladeSpecs = [
    { angle: 0.0, height: 0.56, halfW: 0.088, lean: 0.12, offsetX: 0.0, offsetZ: 0.0 },
    { angle: Math.PI / 3, height: 0.48, halfW: 0.078, lean: 0.15, offsetX: 0.06, offsetZ: -0.04 },
    { angle: (Math.PI * 2) / 3, height: 0.62, halfW: 0.084, lean: 0.13, offsetX: -0.06, offsetZ: 0.05 },
  ];

  let vPtr = 0;
  let iPtr = 0;

  for (let b = 0; b < bladeCount; b++) {
    const spec = bladeSpecs[b];
    const cosA = Math.cos(spec.angle);
    const sinA = Math.sin(spec.angle);
    // Blade tangent (width axis) and perpendicular lean direction
    const tx = cosA;
    const tz = sinA;
    const lx = -sinA;
    const lz = cosA;

    const baseVert = vPtr;
    const w0 = spec.halfW;
    const w1 = spec.halfW * 0.62;
    const y1 = spec.height * 0.54;
    const y2 = spec.height;
    const lean1 = spec.lean * 0.35;
    const lean2 = spec.lean;

    const verts: Array<[number, number, number, number, number]> = [
      // [x, y, z, u, v]
      [spec.offsetX - tx * w0, 0, spec.offsetZ - tz * w0, 0, 0],
      [spec.offsetX + tx * w0, 0, spec.offsetZ + tz * w0, 1, 0],
      [spec.offsetX - tx * w1 + lx * lean1, y1, spec.offsetZ - tz * w1 + lz * lean1, 0.15, 0.54],
      [spec.offsetX + tx * w1 + lx * lean1, y1, spec.offsetZ + tz * w1 + lz * lean1, 0.85, 0.54],
      [spec.offsetX + lx * lean2, y2, spec.offsetZ + lz * lean2, 0.5, 1.0],
    ];

    for (let k = 0; k < verts.length; k++) {
      const [vx, vy, vz, vu, vv] = verts[k];
      positions[vPtr * 3] = vx;
      positions[vPtr * 3 + 1] = vy;
      positions[vPtr * 3 + 2] = vz;

      // Soft upward-biased normal so grass blends smoothly with terrain lighting
      const nx = lx * 0.25;
      const ny = 0.94;
      const nz = lz * 0.25;
      const nLen = Math.hypot(nx, ny, nz);
      normals[vPtr * 3] = nx / nLen;
      normals[vPtr * 3 + 1] = ny / nLen;
      normals[vPtr * 3 + 2] = nz / nLen;

      uvs[vPtr * 2] = vu;
      uvs[vPtr * 2 + 1] = vv;
      vPtr++;
    }

    // Quad lower (2 tris) + tip triangle (1 tri)
    indices[iPtr++] = baseVert + 0;
    indices[iPtr++] = baseVert + 1;
    indices[iPtr++] = baseVert + 2;

    indices[iPtr++] = baseVert + 1;
    indices[iPtr++] = baseVert + 3;
    indices[iPtr++] = baseVert + 2;

    indices[iPtr++] = baseVert + 2;
    indices[iPtr++] = baseVert + 3;
    indices[iPtr++] = baseVert + 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Generates stratified-jittered `(offsetX, offsetZ, randomSeed)` per-instance offsets
 * uniformly covering `[-halfExtentM, +halfExtentM]` with zero clumping or gaps.
 */
export function buildGrassRingBaseOffsets(count: number, boxSizeM: number): Float32Array {
  const offsets = new Float32Array(count * 3);
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = boxSizeM / cols;
  const cellH = boxSizeM / rows;
  const half = boxSizeM * 0.5;

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const jx = hash1D(i, 19);
    const jz = hash1D(i, 47);
    const seed = hash1D(i, 97);

    offsets[i * 3] = -half + (col + jx) * cellW;
    offsets[i * 3 + 1] = -half + (row + jz) * cellH;
    offsets[i * 3 + 2] = seed;
  }
  return offsets;
}

function createDummyHeightTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint16Array([0]),
    1,
    1,
    THREE.RedFormat,
    THREE.HalfFloatType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function createDummySplatTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([255, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function createDummyControlTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0]),
    1,
    1,
    THREE.RGFormat,
    THREE.UnsignedByteType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

export interface GrassRingSharedUniforms {
  uCameraPos: { value: THREE.Vector3 };
  uTime: { value: number };
  uHalfExtent: { value: number };
  uChunkBounds: { value: THREE.Vector4[] };
  uHeightMaps: { value: THREE.DataTexture[] };
  uSplatMaps: { value: THREE.DataTexture[] };
  uControlMaps: { value: THREE.DataTexture[] };
  uGrassBaseTint: { value: THREE.Color };
  uGrassTipTint: { value: THREE.Color };
  uFarmTint: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
}

const GRASS_VERT_PARS = /* glsl */ `
#include <common>
attribute vec3 aBaseOffset;

uniform vec3 uCameraPos;
uniform float uTime;
uniform float uHalfExtent;
uniform vec4 uChunkBounds[4];
uniform sampler2D uHeightMaps[4];
uniform sampler2D uSplatMaps[4];
uniform sampler2D uControlMaps[4];
uniform vec4 uHazeAndBiome;

varying float vGrassHeightFrac;
varying float vGrassSeed;
varying float vGrassFarmWeight;
varying vec3 vGrassWorldPos;
`;

const GRASS_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vec3 grassWorldCenter = vec3(0.0);
{
  float boxSize = uHalfExtent * 2.0;
  // Toroidal modulo-wrap anchored in world space so blades never slide with the camera
  vec2 relXZ = mod(aBaseOffset.xy - uCameraPos.xz + uHalfExtent, boxSize) - uHalfExtent;
  vec2 worldXZ = uCameraPos.xz + relXZ;

  bool hasChunk = false;
  float groundY = 0.0;
  vec4 splatVal = vec4(1.0, 0.0, 0.0, 0.0);
  vec2 ctrlVal = vec2(0.0, 0.0);

  // Constant-index unrolled lookups across 4 surrounding LOD 0 chunks (strict WebGL2 spec compliant)
  if (!hasChunk && uChunkBounds[0].w > 0.5) {
    vec2 cuv = (worldXZ - uChunkBounds[0].xy) / uChunkBounds[0].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      vec2 huv = (cuv * 63.0 + 0.5) / 64.0;
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      groundY = texture2D(uHeightMaps[0], huv).r;
      splatVal = texture2D(uSplatMaps[0], muv);
      ctrlVal = texture2D(uControlMaps[0], muv).rg;
      hasChunk = true;
    }
  }
  if (!hasChunk && uChunkBounds[1].w > 0.5) {
    vec2 cuv = (worldXZ - uChunkBounds[1].xy) / uChunkBounds[1].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      vec2 huv = (cuv * 63.0 + 0.5) / 64.0;
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      groundY = texture2D(uHeightMaps[1], huv).r;
      splatVal = texture2D(uSplatMaps[1], muv);
      ctrlVal = texture2D(uControlMaps[1], muv).rg;
      hasChunk = true;
    }
  }
  if (!hasChunk && uChunkBounds[2].w > 0.5) {
    vec2 cuv = (worldXZ - uChunkBounds[2].xy) / uChunkBounds[2].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      vec2 huv = (cuv * 63.0 + 0.5) / 64.0;
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      groundY = texture2D(uHeightMaps[2], huv).r;
      splatVal = texture2D(uSplatMaps[2], muv);
      ctrlVal = texture2D(uControlMaps[2], muv).rg;
      hasChunk = true;
    }
  }
  if (!hasChunk && uChunkBounds[3].w > 0.5) {
    vec2 cuv = (worldXZ - uChunkBounds[3].xy) / uChunkBounds[3].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      vec2 huv = (cuv * 63.0 + 0.5) / 64.0;
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      groundY = texture2D(uHeightMaps[3], huv).r;
      splatVal = texture2D(uSplatMaps[3], muv);
      ctrlVal = texture2D(uControlMaps[3], muv).rg;
      hasChunk = true;
    }
  }

  float roadMask = ctrlVal.r;
  float waterMask = ctrlVal.g;
  float splatSum = splatVal.r + splatVal.g + splatVal.b + splatVal.a;
  vec4 splatN = splatSum > 0.001 ? (splatVal / splatSum) : vec4(1.0, 0.0, 0.0, 0.0);
  float urban = splatN.a;

  // Smooth fade near outer ring boundary to eliminate pop-in on toroidal wrap
  float boxFrac = max(abs(relXZ.x), abs(relXZ.y)) / max(uHalfExtent, 1.0);
  float edgeFade = 1.0 - smoothstep(0.72, 0.98, boxFrac);

  // Strict ecological collapse to 0.0 on water, roads, urban, or unbound chunk
  float validMask = hasChunk ? 1.0 : 0.0;
  if (waterMask > 0.02 || roadMask > 0.78 || urban > 0.45) {
    validMask = 0.0;
  }

  // Smooth shoulder taper right next to asphalt edge so tufts hug the gravel verge cleanly
  float shoulderTaper = smoothstep(0.78, 0.65, roadMask);
  float vergeLushness = mix(1.0, 1.18, smoothstep(0.15, 0.35, roadMask) * shoulderTaper);
  float seed = aBaseOffset.z;
  float randScale = 0.78 + fract(seed * 17.31) * 0.64;
  float aridity = uHazeAndBiome.w;
  float biomeHeight = mix(1.08, 0.62, aridity) * (0.82 + 0.28 * splatN.r);
  float tuftScale = validMask * edgeFade * shoulderTaper * vergeLushness * randScale * biomeHeight;

  // Per-tuft deterministic yaw rotation
  float yaw = seed * 6.2831853;
  float cy = cos(yaw);
  float sy = sin(yaw);
  vec3 localPos = transformed;
  localPos.xz = vec2(localPos.x * cy - localPos.z * sy, localPos.x * sy + localPos.z * cy);
  localPos *= tuftScale;

  // Tip-only wind bend driven by uTime and coherent world-space gust waves
  float bladeFrac = uv.y;
  float bendW = bladeFrac * bladeFrac * tuftScale;
  float gustPhase = worldXZ.x * 0.24 + worldXZ.y * 0.19 + seed * 4.5;
  float windX = (sin(uTime * 2.15 + gustPhase) * 0.65 + sin(uTime * 4.1 + gustPhase * 1.6) * 0.35) * 0.16;
  float windZ = cos(uTime * 1.75 + gustPhase * 1.25) * 0.10;
  localPos.x += windX * bendW;
  localPos.z += windZ * bendW;
  localPos.y -= (abs(windX) + abs(windZ)) * 0.22 * bendW;

  // Earth curvature drop matching TerrainMaterial so blades sit flush on the surface
  vec2 camDeltaXZ = worldXZ - cameraPosition.xz;
  float curvDrop = dot(camDeltaXZ, camDeltaXZ) / 14880000.0;

  grassWorldCenter = vec3(worldXZ.x, groundY - 0.01 - curvDrop, worldXZ.y);
  transformed = grassWorldCenter + localPos;

  vGrassHeightFrac = bladeFrac;
  vGrassSeed = seed;
  vGrassFarmWeight = splatN.b;
  vGrassWorldPos = transformed;
}
`;

const GRASS_VERT_PROJECT = /* glsl */ `
vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
gl_Position = projectionMatrix * mvPosition;
`;

const GRASS_FRAG_PARS = /* glsl */ `
#include <common>
uniform vec3 uGrassBaseTint;
uniform vec3 uGrassTipTint;
uniform vec3 uFarmTint;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;

varying float vGrassHeightFrac;
varying float vGrassSeed;
varying float vGrassFarmWeight;
varying vec3 vGrassWorldPos;
`;

const GRASS_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
{
  vec3 rootCol = mix(uGrassBaseTint * 0.58, uFarmTint * 0.62, vGrassFarmWeight * 0.55);
  vec3 tipCol = mix(uGrassTipTint * 1.15, uFarmTint * 1.25, vGrassFarmWeight * 0.5);
  float warmShift = 0.86 + vGrassSeed * 0.28;
  vec3 bladeCol = mix(rootCol, tipCol, smoothstep(0.08, 0.92, vGrassHeightFrac)) * warmShift;
  diffuseColor.rgb *= bladeCol;
}
`;

const GRASS_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vGrassWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  float avgHeight = max(0.0, 0.5 * (vGrassWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 140.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterTint, hazeFactor);
}
`;

export function applyPaletteToGrassUniforms(
  uniforms: GrassRingSharedUniforms,
  palette: BiomePalette
): void {
  const aridity = palette.aridity;
  uniforms.uGrassBaseTint.value.setRGB(
    palette.grassTint.r * (0.95 + aridity * 0.14),
    palette.grassTint.g * (1.02 - aridity * 0.08),
    palette.grassTint.b * 0.92
  );
  uniforms.uGrassTipTint.value.setRGB(
    Math.min(1, palette.grassTint.r * 1.48 + aridity * 0.18),
    Math.min(1, palette.grassTint.g * 1.45),
    Math.min(1, palette.grassTint.b * 1.15)
  );
  uniforms.uFarmTint.value.setRGB(palette.farmTint.r, palette.farmTint.g, palette.farmTint.b);
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = aridity;
}

/**
 * Single-draw-call GPU toroidal roadside grass ring.
 */
export class RoadsideGrassRing {
  public readonly root = new THREE.Group();
  public readonly uniforms: GrassRingSharedUniforms;

  private readonly dummyHeightTex: THREE.DataTexture;
  private readonly dummySplatTex: THREE.DataTexture;
  private readonly dummyControlTex: THREE.DataTexture;
  private readonly material: THREE.MeshStandardMaterial;

  private presetTier: GraphicsPresetTier;
  private config: GrassRingPresetConfig;
  private mesh: THREE.InstancedMesh;
  private geometry: THREE.BufferGeometry;
  private boundChunkKeys: [string, string, string, string] = ['', '', '', ''];
  private boundCount = 0;
  private disposed = false;

  constructor(palette: BiomePalette, presetTier: GraphicsPresetTier = 'high') {
    this.root.name = 'v2-roadside-grass-ring';
    this.presetTier = presetTier;
    this.config = getGrassRingPresetConfig(presetTier);

    this.dummyHeightTex = createDummyHeightTexture();
    this.dummySplatTex = createDummySplatTexture();
    this.dummyControlTex = createDummyControlTexture();

    this.uniforms = {
      uCameraPos: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uHalfExtent: { value: this.config.halfExtentM },
      uChunkBounds: {
        value: [
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
        ],
      },
      uHeightMaps: {
        value: [this.dummyHeightTex, this.dummyHeightTex, this.dummyHeightTex, this.dummyHeightTex],
      },
      uSplatMaps: {
        value: [this.dummySplatTex, this.dummySplatTex, this.dummySplatTex, this.dummySplatTex],
      },
      uControlMaps: {
        value: [
          this.dummyControlTex,
          this.dummyControlTex,
          this.dummyControlTex,
          this.dummyControlTex,
        ],
      },
      uGrassBaseTint: { value: new THREE.Color() },
      uGrassTipTint: { value: new THREE.Color() },
      uFarmTint: { value: new THREE.Color() },
      uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
      uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.6).normalize() },
      uSunColor: { value: new THREE.Color('#fff5db') },
      uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
      uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
    };

    applyPaletteToGrassUniforms(this.uniforms, palette);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0.0,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.material.customProgramCacheKey = () => 'v2-toroidal-grass-ring-v1';
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uCameraPos = this.uniforms.uCameraPos;
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.uniforms.uHalfExtent = this.uniforms.uHalfExtent;
      shader.uniforms.uChunkBounds = this.uniforms.uChunkBounds;
      shader.uniforms.uHeightMaps = this.uniforms.uHeightMaps;
      shader.uniforms.uSplatMaps = this.uniforms.uSplatMaps;
      shader.uniforms.uControlMaps = this.uniforms.uControlMaps;
      shader.uniforms.uGrassBaseTint = this.uniforms.uGrassBaseTint;
      shader.uniforms.uGrassTipTint = this.uniforms.uGrassTipTint;
      shader.uniforms.uFarmTint = this.uniforms.uFarmTint;
      shader.uniforms.uHazeColor = this.uniforms.uHazeColor;
      shader.uniforms.uSunDir = this.uniforms.uSunDir;
      shader.uniforms.uSunColor = this.uniforms.uSunColor;
      shader.uniforms.uHazeAndBiome = this.uniforms.uHazeAndBiome;
      shader.uniforms.uAtmoStyle = this.uniforms.uAtmoStyle;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', GRASS_VERT_PARS)
        .replace('#include <begin_vertex>', GRASS_VERT_BEGIN)
        .replace('#include <project_vertex>', GRASS_VERT_PROJECT);

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', GRASS_FRAG_PARS)
        .replace('#include <color_fragment>', GRASS_FRAG_COLOR)
        .replace('#include <opaque_fragment>', GRASS_FRAG_HAZE);
    };

    const built = this.createMeshForConfig(this.config);
    this.geometry = built.geometry;
    this.mesh = built.mesh;
    this.root.add(this.mesh);
  }

  private createMeshForConfig(cfg: GrassRingPresetConfig): {
    geometry: THREE.BufferGeometry;
    mesh: THREE.InstancedMesh;
  } {
    const geometry = buildCrossedGrassTuftGeometry();
    const offsets = buildGrassRingBaseOffsets(cfg.count, cfg.boxSizeM);
    geometry.setAttribute('aBaseOffset', new THREE.InstancedBufferAttribute(offsets, 3));

    const mesh = new THREE.InstancedMesh(geometry, this.material, cfg.count);
    mesh.name = 'v2-toroidal-grass-mesh';
    mesh.count = cfg.count;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = this.presetTier !== 'low';

    // Initialize instance matrices to identity once at boot (never updated on CPU per frame)
    const identity = new THREE.Matrix4();
    for (let i = 0; i < cfg.count; i++) {
      mesh.setMatrixAt(i, identity);
    }
    mesh.instanceMatrix.needsUpdate = true;
    return { geometry, mesh };
  }

  public setPalette(palette: BiomePalette): void {
    applyPaletteToGrassUniforms(this.uniforms, palette);
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    if (this.disposed || this.presetTier === tier) return;
    this.presetTier = tier;
    const nextCfg = getGrassRingPresetConfig(tier);
    const needsRebuild =
      nextCfg.count !== this.config.count || nextCfg.boxSizeM !== this.config.boxSizeM;
    this.config = nextCfg;
    this.uniforms.uHalfExtent.value = nextCfg.halfExtentM;

    if (needsRebuild) {
      this.root.remove(this.mesh);
      this.mesh.dispose();
      this.geometry.dispose();
      const built = this.createMeshForConfig(nextCfg);
      this.geometry = built.geometry;
      this.mesh = built.mesh;
      this.root.add(this.mesh);
    } else {
      this.mesh.receiveShadow = tier !== 'low';
    }
  }

  /**
   * Clears active chunk texture bindings (e.g. when switching courses or evicting all chunks)
   * so the shader never holds references to disposed chunk textures.
   */
  public clearChunkBindings(): void {
    if (this.disposed) return;
    const bounds = this.uniforms.uChunkBounds.value;
    const hMaps = this.uniforms.uHeightMaps.value;
    const sMaps = this.uniforms.uSplatMaps.value;
    const cMaps = this.uniforms.uControlMaps.value;
    for (let i = 0; i < 4; i++) {
      bounds[i].set(0, 0, 512, 0);
      hMaps[i] = this.dummyHeightTex;
      sMaps[i] = this.dummySplatTex;
      cMaps[i] = this.dummyControlTex;
      this.boundChunkKeys[i] = '';
    }
    this.boundCount = 0;
    this.mesh.visible = false;
  }

  /**
   * Updates `uCameraPos`, `uTime`, and re-binds the 4 surrounding LOD 0 chunk textures
   * ONLY when the surrounding chunk set changes. Zero CPU instance matrix updates!
   */
  public update(
    cameraPos: THREE.Vector3,
    surroundingLod0Chunks: readonly LoadedTerrainChunk[],
    dtSeconds: number
  ): void {
    if (this.disposed) return;

    this.uniforms.uCameraPos.value.copy(cameraPos);
    this.uniforms.uTime.value += Math.max(0, Math.min(0.1, dtSeconds));

    let changed = false;
    let activeCount = 0;
    for (let i = 0; i < 4; i++) {
      const chunk = surroundingLod0Chunks[i];
      const nextKey = chunk && chunk.heightMapTexture ? chunk.key : '';
      if (nextKey) activeCount++;
      if (this.boundChunkKeys[i] !== nextKey) {
        changed = true;
      }
    }

    if (changed) {
      const bounds = this.uniforms.uChunkBounds.value;
      const hMaps = this.uniforms.uHeightMaps.value;
      const sMaps = this.uniforms.uSplatMaps.value;
      const cMaps = this.uniforms.uControlMaps.value;

      for (let i = 0; i < 4; i++) {
        const chunk = surroundingLod0Chunks[i];
        if (chunk && chunk.heightMapTexture) {
          bounds[i].set(chunk.minX, chunk.minZ, chunk.sizeM, 1.0);
          hMaps[i] = chunk.heightMapTexture;
          sMaps[i] = chunk.splatTexture;
          cMaps[i] = chunk.controlTexture;
          this.boundChunkKeys[i] = chunk.key;
        } else {
          bounds[i].set(0, 0, 512, 0.0);
          hMaps[i] = this.dummyHeightTex;
          sMaps[i] = this.dummySplatTex;
          cMaps[i] = this.dummyControlTex;
          this.boundChunkKeys[i] = '';
        }
      }
      this.boundCount = activeCount;
    }

    this.mesh.visible = this.boundCount > 0;
  }

  public getStats(): { drawCalls: number; tuftCount: number; boundChunks: number; boxSizeM: number } {
    return {
      drawCalls: this.mesh.visible ? 1 : 0,
      tuftCount: this.mesh.visible ? this.config.count : 0,
      boundChunks: this.boundCount,
      boxSizeM: this.config.boxSizeM,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearChunkBindings();
    this.root.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.dummyHeightTex.dispose();
    this.dummySplatTex.dispose();
    this.dummyControlTex.dispose();
  }
}
