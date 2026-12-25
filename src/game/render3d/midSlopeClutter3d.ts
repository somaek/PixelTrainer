import * as THREE from 'three';

/**
 * Tuning constants for clumped alpine conifer groves and ultra-cheap opaque
 * mid-slope scrub mounds & faceted slate boulder clusters.
 */
export const MIDSLOPE_CLUTTER_TUNING = {
  /** Low-frequency 2D world-space grove noise scale (~92.6m wavelength, in 75-110m range) */
  groveNoiseScale: 0.0108,
  /** Steep threshold center separating open meadows from dense alpine conifer groves */
  groveThreshold: 0.54,
  /** Steep smoothstep transition half-width around groveThreshold */
  groveTransitionWidth: 0.14,
  /** Height scale boost for mature conifers inside dense grove cores */
  groveCoreHeightBoost: 1.24,
  /** Height taper for saplings along grove fringes */
  groveEdgeSaplingScale: 0.58,
  /** Mid-slope juniper/heather scrub mound scatter density multiplier */
  scrubDensity: 1.0,
  /** Mid-slope faceted slate boulder cluster scatter density multiplier */
  boulderClusterDensity: 1.0,
  /** Vertex-shader shrink-cull start distance from cameraPosition (meters) */
  clutterFadeStart: 160.0,
  /** Vertex-shader shrink-cull collapse distance from cameraPosition (meters) */
  clutterFadeEnd: 220.0,
  /** Lateral distance band from road centerline for mid-slope clutter (meters) */
  clutterMinRoadDistM: 15.0,
  clutterMaxRoadDistM: 200.0,
  /** Vertical terrain embedding depth for slate boulders so they never float on 20m slopes */
  boulderEmbedMinM: 0.25,
  boulderEmbedMaxM: 0.40,
  /** Muted alpine olive, dark juniper, and dry heather-brown scrub palette */
  scrubPaletteHexes: ['#3b4f2b', '#283d26', '#5a5239'] as readonly string[],
  /** Dark-to-mid slate boulder palette harmonized with cliff rock shader */
  boulderPaletteHexes: ['#464e57', '#5a626b', '#6d7378', '#525860'] as readonly string[],
} as const;

export interface AlpineGroveSample {
  /** Underlying smooth 2D world-space noise value in [0, 1] */
  raw: number;
  /** Steeply shaped grove density in [0, 1] (0 = open meadow, 1 = dense grove core) */
  density: number;
  /** Tree height multiplier tapering from saplings on edges to tall mature conifers in cores */
  heightMultiplier: number;
  /** Deduplication cell multiplier (tighter spacing inside grove cores) */
  spacingScale: number;
}

function hash2D(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);
  const top = a + (b - a) * ux;
  const bot = c + (d - c) * ux;
  return top + (bot - top) * uz;
}

/**
 * Samples deterministic 2D world-space alpine conifer grove noise (~92m wavelength)
 * shaped by a steep threshold curve so conifers cluster into dense alpine copses
 * and bands separated by open sunlit meadows.
 */
export function sampleAlpineGroveField(
  x: number,
  z: number,
  seed: number
): AlpineGroveSample {
  const freq = MIDSLOPE_CLUTTER_TUNING.groveNoiseScale;
  // Gentle domain warp produces natural curved alpine treeline bands & copses
  const wx = (valueNoise2D(x * freq * 0.55 + 11.3, z * freq * 0.55 + 4.7, seed ^ 0x51a7) - 0.5) * 22.0;
  const wz = (valueNoise2D(x * freq * 0.55 + 29.1, z * freq * 0.55 + 17.9, seed ^ 0x9e37) - 0.5) * 22.0;

  const px = (x + wx) * freq;
  const pz = (z + wz) * freq;

  // Primary ~92m grove field + secondary ~48m copse lobe for compact 5-15 tree mid-slope copses
  const macro = valueNoise2D(px, pz, seed ^ 0x2c1b);
  const copse = valueNoise2D(px * 1.92 + 7.4, pz * 1.92 - 3.8, seed ^ 0x6f4d);
  const raw = macro * 0.68 + copse * 0.32;

  const lo = MIDSLOPE_CLUTTER_TUNING.groveThreshold - MIDSLOPE_CLUTTER_TUNING.groveTransitionWidth;
  const hi = MIDSLOPE_CLUTTER_TUNING.groveThreshold + MIDSLOPE_CLUTTER_TUNING.groveTransitionWidth;
  const shaped = smoothstep01(lo, hi, raw);
  // Steep contrast curve so open meadows stay clear and grove interiors get dense
  const density = shaped * shaped * (2.0 - shaped);

  const heightMultiplier =
    MIDSLOPE_CLUTTER_TUNING.groveEdgeSaplingScale +
    (MIDSLOPE_CLUTTER_TUNING.groveCoreHeightBoost - MIDSLOPE_CLUTTER_TUNING.groveEdgeSaplingScale) *
      smoothstep01(0.12, 0.88, density);

  // Tighten inter-tree spacing inside grove cores so copses read as rich overlapping clusters
  const spacingScale = 1.0 - 0.44 * smoothstep01(0.25, 0.90, density);

  return { raw, density, heightMultiplier, spacingScale };
}

function detRand(seed: number, salt: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(salt + 17, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 12)) >>> 0) / 4294967295;
}

/**
 * Builds an opaque low-poly alpine juniper / heather scrub mound geometry (21 or 27 tris,
 * strictly within 18-28 triangles):
 * - Lumpy flattened organic dome silhouette with skirt seated slightly below y=0
 * - Smooth outward-and-upward blended normals (matching conifers so shadowed shrubs never crush black)
 * - Baked darkened bottom AO (0.58-0.66) rising to warm lifted top crown (1.05)
 */
export function buildAlpineScrubMoundGeometry(variantIdx: 0 | 1): THREE.BufferGeometry {
  const segs = variantIdx === 0 ? 7 : 9; // 7*3 = 21 tris, 9*3 = 27 tris
  const baseRadius = variantIdx === 0 ? 1.02 : 1.18;
  const shoulderRadius = variantIdx === 0 ? 0.78 : 0.92;
  const crownHeight = variantIdx === 0 ? 0.56 : 0.68;
  const seed = variantIdx === 0 ? 3101 : 4729;

  interface Vert {
    x: number;
    y: number;
    z: number;
    nx: number;
    ny: number;
    nz: number;
    r: number;
    g: number;
    b: number;
  }

  const baseRing: Vert[] = [];
  const shoulderRing: Vert[] = [];

  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2.0 + (detRand(seed, i * 11 + 1) - 0.5) * 0.16;
    // Asymmetric multi-lobe organic lumpiness
    const lobe =
      1.0 +
      0.18 * Math.sin(a * 2.0 + variantIdx * 1.4) +
      0.12 * Math.cos(a * 3.0 - variantIdx * 0.9) +
      (detRand(seed, i * 11 + 2) - 0.5) * 0.14;

    const br = baseRadius * lobe;
    const bx = Math.cos(a) * br;
    const bz = Math.sin(a) * br;
    const by = -0.07; // Subtle skirt tuck so mound never hovers on 20m slopes

    // Outward-and-upward blended normal (matches alpine conifers)
    const bLen = Math.hypot(bx * 0.85, 0.52, bz * 0.85) || 1;
    const baseAo = 0.58 + detRand(seed, i * 11 + 3) * 0.08; // 0.58..0.66 (in 0.55..0.70)
    baseRing.push({
      x: bx,
      y: by,
      z: bz,
      nx: (bx * 0.85) / bLen,
      ny: 0.52 / bLen,
      nz: (bz * 0.85) / bLen,
      r: baseAo * 0.94,
      g: baseAo * 0.98,
      b: baseAo * 1.02,
    });

    const aMid = a + 0.18 * Math.sin(i * 1.7 + variantIdx);
    const sr = shoulderRadius * (lobe * 0.94 + (detRand(seed, i * 11 + 4) - 0.5) * 0.14);
    const sx = Math.cos(aMid) * sr;
    const sz = Math.sin(aMid) * sr;
    const sy =
      crownHeight *
      (0.58 + 0.14 * Math.sin(a * 2.0 + variantIdx * 2.1) + (detRand(seed, i * 11 + 5) - 0.5) * 0.12);
    const sLen = Math.hypot(sx * 0.72, sy + 0.65, sz * 0.72) || 1;
    const midTint = 0.86 + detRand(seed, i * 11 + 6) * 0.12;
    shoulderRing.push({
      x: sx,
      y: sy,
      z: sz,
      nx: (sx * 0.72) / sLen,
      ny: (sy + 0.65) / sLen,
      nz: (sz * 0.72) / sLen,
      r: midTint * 1.01,
      g: midTint * 1.02,
      b: midTint * 0.96,
    });
  }

  const apexX = variantIdx === 0 ? 0.06 : -0.10;
  const apexZ = variantIdx === 0 ? -0.05 : 0.08;
  const apex: Vert = {
    x: apexX,
    y: crownHeight,
    z: apexZ,
    nx: 0.04,
    ny: 0.998,
    nz: -0.04,
    r: 1.06,
    g: 1.05,
    b: 0.96,
  };

  const triCount = segs * 3;
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const colors = new Float32Array(triCount * 9);
  let pOff = 0;

  const pushTri = (a: Vert, b: Vert, c: Vert) => {
    const verts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const v = verts[k];
      positions[pOff] = v.x;
      positions[pOff + 1] = v.y;
      positions[pOff + 2] = v.z;
      normals[pOff] = v.nx;
      normals[pOff + 1] = v.ny;
      normals[pOff + 2] = v.nz;
      colors[pOff] = v.r;
      colors[pOff + 1] = v.g;
      colors[pOff + 2] = v.b;
      pOff += 3;
    }
  };

  for (let i = 0; i < segs; i++) {
    const ni = (i + 1) % segs;
    const b0 = baseRing[i];
    const b1 = baseRing[ni];
    const s0 = shoulderRing[i];
    const s1 = shoulderRing[ni];

    // Outward CCW winding
    pushTri(b0, s0, b1);
    pushTri(b1, s0, s1);
    pushTri(s0, apex, s1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds an opaque angular faceted slate boulder geometry (30 or 36 triangles,
 * strictly within 24-40 triangles):
 * - Irregular fractured rock planes matching cliff crag silhouette
 * - Crisp per-face flat normals
 * - Darkened base AO (0.60-0.70) rising to sunlit slate bevel crowns (1.02)
 */
export function buildMidSlopeSlateBoulderGeometry(variantIdx: 0 | 1): THREE.BufferGeometry {
  const segs = variantIdx === 0 ? 7 : 9; // 4 * 7 = 28 tris, 4 * 9 = 36 tris (strictly in 24-40)
  const seed = variantIdx === 0 ? 6113 : 8291;
  const rx = variantIdx === 0 ? 1.15 : 1.32;
  const rz = variantIdx === 0 ? 0.94 : 1.02;
  const hTop = variantIdx === 0 ? 0.84 : 1.04;

  interface RockPt {
    x: number;
    y: number;
    z: number;
    shade: number;
  }

  const botCenter: RockPt = { x: 0, y: -0.24, z: 0, shade: 0.60 };
  const topCenter: RockPt = {
    x: variantIdx === 0 ? 0.14 : -0.18,
    y: hTop,
    z: variantIdx === 0 ? -0.10 : 0.12,
    shade: 1.04,
  };

  const lowerRing: RockPt[] = [];
  const upperRing: RockPt[] = [];

  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2.0 + (detRand(seed, i * 13 + 1) - 0.5) * 0.24;
    const facScale = 0.80 + detRand(seed, i * 13 + 2) * 0.36;
    const lx = Math.cos(a) * rx * facScale;
    const lz = Math.sin(a) * rz * facScale;
    const ly = -0.02 + detRand(seed, i * 13 + 3) * 0.24;
    lowerRing.push({
      x: lx,
      y: ly,
      z: lz,
      shade: 0.64 + detRand(seed, i * 13 + 4) * 0.08,
    });

    const aUp = a + 0.22 + (detRand(seed, i * 13 + 5) - 0.5) * 0.18;
    const upScale = (0.52 + detRand(seed, i * 13 + 6) * 0.30) * facScale;
    const ux = Math.cos(aUp) * rx * upScale + topCenter.x * 0.35;
    const uz = Math.sin(aUp) * rz * upScale + topCenter.z * 0.35;
    // Diagonal fractured plane slant so rock reads like split alpine slate
    const planeTilt = (ux * 0.14 - uz * 0.11) * (variantIdx === 0 ? 1.0 : -1.2);
    const uy = hTop * (0.64 + detRand(seed, i * 13 + 7) * 0.24) + planeTilt;
    upperRing.push({
      x: ux,
      y: Math.max(ly + 0.18, uy),
      z: uz,
      shade: 0.90 + detRand(seed, i * 13 + 8) * 0.14,
    });
  }

  const triCount = segs * 4;
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const colors = new Float32Array(triCount * 9);
  let pOff = 0;

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();

  const pushFacet = (a: RockPt, b: RockPt, c: RockPt) => {
    vA.set(a.x, a.y, a.z);
    vB.set(b.x, b.y, b.z);
    vC.set(c.x, c.y, c.z);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fn.crossVectors(e1, e2).normalize();
    if (fn.lengthSq() < 1e-6) fn.set(0, 1, 0);

    // Subtle per-face tonal break for crisp low-poly slate facets
    const facetContrast = 0.94 + Math.max(0, fn.y) * 0.10;
    const pts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const p = pts[k];
      const s = Math.min(1.08, p.shade * facetContrast);
      positions[pOff] = p.x;
      positions[pOff + 1] = p.y;
      positions[pOff + 2] = p.z;
      normals[pOff] = fn.x;
      normals[pOff + 1] = fn.y;
      normals[pOff + 2] = fn.z;
      // Subtle cool slate tint (instanceColor applies regional slate variation)
      colors[pOff] = s * 0.97;
      colors[pOff + 1] = s * 0.99;
      colors[pOff + 2] = s * 1.03;
      pOff += 3;
    }
  };

  for (let i = 0; i < segs; i++) {
    const ni = (i + 1) % segs;
    const l0 = lowerRing[i];
    const l1 = lowerRing[ni];
    const u0 = upperRing[i];
    const u1 = upperRing[ni];

    // Bottom cap (outward downward)
    pushFacet(botCenter, l0, l1);
    // Lower->upper side faces (outward CCW)
    pushFacet(l0, u0, l1);
    pushFacet(l1, u0, u1);
    // Top faceted crown
    pushFacet(u0, topCenter, u1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Injects zero-CPU vertex-shader shrink & cull across 160-220m from cameraPosition.
 * Past clutterFadeEnd (220m), instances collapse to gl_Position = vec4(0.0, 0.0, 0.0, 1.0)
 * so the hardware primitive clipper discards them before rasterization.
 */
function patchVertexShrinkCullShader(
  shader: THREE.WebGLProgramParametersWithUniforms,
  fadeStart: number,
  fadeEnd: number
): void {
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vec4 _msOriginLocal = vec4( 0.0, 0.0, 0.0, 1.0 );
      #ifdef USE_INSTANCING
        _msOriginLocal = instanceMatrix * _msOriginLocal;
      #endif
      vec3 _msWorldOrigin = ( modelMatrix * _msOriginLocal ).xyz;
      float _msCamDist = length( _msWorldOrigin - cameraPosition );
      float _msShrinkScale = 1.0 - smoothstep( ${fadeStart.toFixed(1)}, ${fadeEnd.toFixed(1)}, _msCamDist );
      transformed *= _msShrinkScale;`
    )
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      if ( _msShrinkScale <= 0.001 ) {
        gl_Position = vec4( 0.0, 0.0, 0.0, 1.0 );
      }`
    );
}

/**
 * Creates the opaque wrap-lit material for alpine juniper / heather scrub mounds:
 * - Zero alpha-test overdraw (`transparent: false`, `alphaTest: 0`)
 * - Wrap diffuse lighting + cool shadow floor matching conifers so shadowed shrubs never crush to black
 * - Zero-CPU vertex-shader shrink & cull across 160-220m
 */
export function createMidSlopeScrubMaterial(
  cacheKey = 'midslope-alpine-scrub-opaque-v1'
): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: false,
    alphaTest: 0,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexColors: true,
    flatShading: false,
    reflectivity: 0.0,
    fog: true,
  });

  material.onBeforeCompile = (shader) => {
    patchVertexShrinkCullShader(
      shader,
      MIDSLOPE_CLUTTER_TUNING.clutterFadeStart,
      MIDSLOPE_CLUTTER_TUNING.clutterFadeEnd
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_lambert_pars_fragment>',
      `varying vec3 vViewPosition;
      struct LambertMaterial {
        vec3 diffuseColor;
        float specularStrength;
      };
      void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
        float rawDotNL = dot( geometryNormal, directLight.direction );
        float wrapDotNL = max( 0.0, ( rawDotNL + 0.42 ) / 1.42 );
        vec3 irradiance = wrapDotNL * directLight.color;
        reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
      }
      void RE_IndirectDiffuse_Lambert( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
        vec3 coolShadowFloor = vec3( 0.048, 0.068, 0.088 ) * PI;
        reflectedLight.indirectDiffuse += ( irradiance + coolShadowFloor ) * BRDF_Lambert( material.diffuseColor );
      }
      #define RE_Direct RE_Direct_Lambert
      #define RE_IndirectDiffuse RE_IndirectDiffuse_Lambert`
    );
  };

  material.customProgramCacheKey = () => cacheKey;
  return material;
}

/**
 * Creates the matte opaque faceted material for mid-slope slate boulder clusters:
 * - Zero alpha-test overdraw (`transparent: false`, `alphaTest: 0`)
 * - Crisp faceted shading matching stylized cliff crags
 * - Zero-CPU vertex-shader shrink & cull across 160-220m
 */
export function createMidSlopeBoulderMaterial(
  cacheKey = 'midslope-slate-boulder-opaque-v1'
): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: false,
    alphaTest: 0,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexColors: true,
    flatShading: true,
    reflectivity: 0.0,
    fog: true,
  });

  material.onBeforeCompile = (shader) => {
    patchVertexShrinkCullShader(
      shader,
      MIDSLOPE_CLUTTER_TUNING.clutterFadeStart,
      MIDSLOPE_CLUTTER_TUNING.clutterFadeEnd
    );
  };

  material.customProgramCacheKey = () => cacheKey;
  return material;
}
