/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { DustEmitterSample3D } from './pelotonRenderer3d.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';
import type { WeatherPresetId } from './weatherService3d.ts';

export const MAX_DUST_PARTICLES = 560;
const EMITTER_ACCUM_SLOTS = 1024;
const MAX_EMIT_DIST_M = 145;
const MAX_EMIT_DIST_SQ = MAX_EMIT_DIST_M * MAX_EMIT_DIST_M;

export interface DustBiomePalette3D {
  baseHex: string;
  highlightHex: string;
  opacityBoost: number;
}

const BIOME_DUST_PALETTES: Record<string, DustBiomePalette3D> = {
  tuscany: {
    baseHex: '#e9e1ce',
    highlightHex: '#f7f1e1',
    opacityBoost: 1.08,
  },
  arid: {
    baseHex: '#d9b789',
    highlightHex: '#ebd0a8',
    opacityBoost: 1.05,
  },
  desert: {
    baseHex: '#d8b484',
    highlightHex: '#ebd0a6',
    opacityBoost: 1.06,
  },
  mediterranean: {
    baseHex: '#dfd0b4',
    highlightHex: '#f1e5ce',
    opacityBoost: 1.02,
  },
  default: {
    baseHex: '#d5bd99',
    highlightHex: '#e8d5b7',
    opacityBoost: 1.0,
  },
};

export function resolveDustBiomePalette(biomeId: string): DustBiomePalette3D {
  const key = biomeId.toLowerCase();
  if (key in BIOME_DUST_PALETTES) {
    return BIOME_DUST_PALETTES[key];
  }
  if (key.includes('tuscan') || key.includes('strade')) {
    return BIOME_DUST_PALETTES.tuscany;
  }
  if (key.includes('arid') || key.includes('desert') || key.includes('spain') || key.includes('utah')) {
    return BIOME_DUST_PALETTES.arid;
  }
  if (key.includes('medit') || key.includes('provence') || key.includes('coast')) {
    return BIOME_DUST_PALETTES.mediterranean;
  }
  return BIOME_DUST_PALETTES.default;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Generates a soft, organic multi-lobe cloud puff CanvasTexture with zero hard borders.
 * Returns null cleanly in headless Node environments without a DOM.
 */
function createDustPuffTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);

  // Build an organic billowing puff from overlapping off-center radial lobes
  const lobes: Array<[number, number, number, number]> = [
    [0.5, 0.52, 0.36, 0.72],
    [0.37, 0.48, 0.25, 0.56],
    [0.64, 0.49, 0.24, 0.54],
    [0.46, 0.37, 0.23, 0.50],
    [0.56, 0.62, 0.24, 0.46],
    [0.39, 0.60, 0.20, 0.38],
    [0.60, 0.39, 0.19, 0.38],
  ];

  for (let i = 0; i < lobes.length; i++) {
    const [cxFrac, cyFrac, radFrac, peakA] = lobes[i];
    const cx = cxFrac * size;
    const cy = cyFrac * size;
    const r = radFrac * size;
    const grad = ctx.createRadialGradient(cx, cy, r * 0.06, cx, cy, r);
    grad.addColorStop(0, `rgba(255, 255, 255, ${peakA.toFixed(3)})`);
    grad.addColorStop(0.48, `rgba(252, 250, 246, ${(peakA * 0.56).toFixed(3)})`);
    grad.addColorStop(0.78, `rgba(246, 242, 236, ${(peakA * 0.18).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(246, 242, 236, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Smooth circular edge mask to guarantee zero visible quad boundaries
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    size * 0.16,
    size * 0.5,
    size * 0.5,
    size * 0.49
  );
  mask.addColorStop(0, 'rgba(255, 255, 255, 1)');
  mask.addColorStop(0.72, 'rgba(255, 255, 255, 0.88)');
  mask.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Single-draw-call, zero-GC pooled instanced billboard dust plume system for 3D dirt roads.
 * Emits lively rear-tire puffs behind moving cyclists on dirt/gravel sectors that expand and
 * coalesce into a sunlit peloton dust haze, automatically suppressed during rain and snow.
 */
export class DustPlumeSystem3D {
  public readonly root = new THREE.Group();

  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly texture: THREE.CanvasTexture | null;
  private readonly mesh: THREE.InstancedMesh;
  private readonly instanceAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly instanceAlphaArray: Float32Array;

  // Struct-of-Arrays particle pool (zero per-frame heap allocations)
  private readonly px = new Float32Array(MAX_DUST_PARTICLES);
  private readonly py = new Float32Array(MAX_DUST_PARTICLES);
  private readonly pz = new Float32Array(MAX_DUST_PARTICLES);
  private readonly vx = new Float32Array(MAX_DUST_PARTICLES);
  private readonly vy = new Float32Array(MAX_DUST_PARTICLES);
  private readonly vz = new Float32Array(MAX_DUST_PARTICLES);
  private readonly age = new Float32Array(MAX_DUST_PARTICLES);
  private readonly life = new Float32Array(MAX_DUST_PARTICLES);
  private readonly startScale = new Float32Array(MAX_DUST_PARTICLES);
  private readonly endScale = new Float32Array(MAX_DUST_PARTICLES);
  private readonly rot = new Float32Array(MAX_DUST_PARTICLES);
  private readonly rotVel = new Float32Array(MAX_DUST_PARTICLES);
  private readonly baseAlpha = new Float32Array(MAX_DUST_PARTICLES);
  private readonly shade = new Float32Array(MAX_DUST_PARTICLES);

  private readonly emitterAccum = new Float32Array(EMITTER_ACCUM_SLOTS);
  private nextSpawnCursor = 0;
  private activeCount = 0;
  private rngState = 0x51a7c3d9;
  private windPhase = 0;

  private biomeId = 'default';
  private palette: DustBiomePalette3D = BIOME_DUST_PALETTES.default;
  private readonly baseColor = new THREE.Color(BIOME_DUST_PALETTES.default.baseHex);
  private readonly highlightColor = new THREE.Color(BIOME_DUST_PALETTES.default.highlightHex);
  private readonly tmpSunMix = new THREE.Color('#ffffff');
  private readonly tmpPuffColor = new THREE.Color();

  // Reusable math temporaries
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpRollAxis = new THREE.Vector3(0, 0, 1);
  private readonly tmpRollQuat = new THREE.Quaternion();
  private readonly tmpFinalQuat = new THREE.Quaternion();
  private readonly tmpMat = new THREE.Matrix4();

  private disposed = false;

  constructor() {
    this.root.name = 'peloton-dust-plumes';
    this.age.fill(-1);

    this.texture = createDustPuffTexture();
    this.geometry = new THREE.PlaneGeometry(1, 1);

    this.instanceAlphaArray = new Float32Array(MAX_DUST_PARTICLES);
    this.instanceAlphaAttr = new THREE.InstancedBufferAttribute(this.instanceAlphaArray, 1);
    this.instanceAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('instanceAlpha', this.instanceAlphaAttr);

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: true,
    });
    this.material.customProgramCacheKey = () => 'dust-plume-instanced-alpha-v1';
    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float instanceAlpha;\nvarying float vInstanceAlpha;'
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvInstanceAlpha = instanceAlpha;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying float vInstanceAlpha;'
        )
        .replace(
          '#include <map_fragment>',
          '#include <map_fragment>\ndiffuseColor.a *= vInstanceAlpha;'
        );
    };

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_DUST_PARTICLES);
    this.mesh.name = 'peloton-dust-instanced-mesh';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Initialize instanceColor attribute up front so shader compiles with USE_INSTANCING_COLOR
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
      this.mesh.setColorAt(i, white);
    }
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.root.add(this.mesh);
  }

  public setBiome(biomeId: string): void {
    this.biomeId = biomeId || 'default';
    this.palette = resolveDustBiomePalette(this.biomeId);
    this.baseColor.set(this.palette.baseHex);
    this.highlightColor.set(this.palette.highlightHex);
  }

  public getBiomePalette(): DustBiomePalette3D {
    return this.palette;
  }

  public setStylePreset(preset: Render3DStylePreset): void {
    if (!this.texture) return;
    if (preset === 'n64') {
      this.texture.minFilter = THREE.NearestFilter;
      this.texture.magFilter = THREE.NearestFilter;
      this.texture.generateMipmaps = false;
    } else {
      this.texture.minFilter = THREE.LinearMipmapLinearFilter;
      this.texture.magFilter = THREE.LinearFilter;
      this.texture.generateMipmaps = true;
    }
    this.texture.needsUpdate = true;
  }

  public getActiveParticleCount(): number {
    return this.activeCount;
  }

  public reset(): void {
    this.age.fill(-1);
    this.emitterAccum.fill(0);
    this.nextSpawnCursor = 0;
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  public update(
    emitters: readonly DustEmitterSample3D[],
    emitterCount: number,
    cameraPos: THREE.Vector3,
    cameraQuat: THREE.Quaternion,
    dtSec: number,
    weatherPreset: WeatherPresetId,
    sunTintColor?: THREE.Color
  ): void {
    if (this.disposed) return;

    const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(0.1, dtSec) : 0;
    const isWetWeather = weatherPreset === 'rain' || weatherPreset === 'snow';
    const isOvercast = weatherPreset === 'overcast' || weatherPreset === 'misty';

    if (dt > 0) {
      this.windPhase += dt * 0.45;
      const windX = Math.sin(this.windPhase) * 0.42;
      const windZ = Math.cos(this.windPhase * 0.77 + 1.1) * 0.42;

      // 1. Advance existing particles
      for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
        const a = this.age[i];
        if (a < 0) continue;
        const nextAge = a + dt;
        if (nextAge >= this.life[i]) {
          this.age[i] = -1;
          continue;
        }
        this.age[i] = nextAge;

        // Air drag slows initial rear-tire kick smoothly into hanging dust haze
        const drag = Math.exp(-1.55 * dt);
        this.vx[i] = this.vx[i] * drag + windX * dt * 0.75;
        this.vy[i] = this.vy[i] * Math.exp(-0.95 * dt) + 0.14 * dt;
        this.vz[i] = this.vz[i] * drag + windZ * dt * 0.75;

        this.px[i] += this.vx[i] * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += this.vz[i] * dt;
        this.rot[i] += this.rotVel[i] * dt;
      }

      // 2. Emit new puffs behind moving riders on dry dirt roads
      if (!isWetWeather && emitterCount > 0) {
        const camX = cameraPos.x;
        const camY = cameraPos.y;
        const camZ = cameraPos.z;
        const safeCount = Math.min(emitterCount, emitters.length);

        let nearCount = 0;
        for (let i = 0; i < safeCount; i++) {
          const em = emitters[i];
          if (em.dirtWeight <= 0.05 || em.speedMps <= 2.2) continue;
          const dx = em.x - camX;
          const dy = em.y - camY;
          const dz = em.z - camZ;
          if (dx * dx + dy * dy + dz * dz <= MAX_EMIT_DIST_SQ) {
            nearCount++;
          }
        }

        if (nearCount > 0) {
          // Graceful budget scaling keeps solo trails crisp and pelotons lush without starving the pool
          const budgetScale = nearCount <= 10 ? 1.0 : Math.max(0.28, Math.pow(10 / nearCount, 0.62));
          const groupFactor = clamp((nearCount - 2) / 14, 0, 1);

          for (let i = 0; i < safeCount; i++) {
            const em = emitters[i];
            if (em.dirtWeight <= 0.05 || em.speedMps <= 2.2) continue;

            const dx = em.x - camX;
            const dy = em.y - camY;
            const dz = em.z - camZ;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq > MAX_EMIT_DIST_SQ) continue;

            const speedNorm = clamp((em.speedMps - 2.0) / 11.5, 0.15, 1.35);
            const distFalloff = distSq > 95 * 95 ? 0.55 : 1.0;
            // ~6.5–13.5 puffs/sec per fast solo rider; smoothly throttled in large bunches
            const rateHz = (6.2 + 5.8 * speedNorm) * em.dirtWeight * budgetScale * distFalloff;
            const slot = em.riderSeed & (EMITTER_ACCUM_SLOTS - 1);
            let accum = this.emitterAccum[slot] + rateHz * dt;
            if (accum > 2.5) accum = 2.5;

            while (accum >= 1.0) {
              accum -= 1.0;
              const isGroupVeil = groupFactor > 0.15 && this.nextRand() < 0.22 + 0.18 * groupFactor;
              this.spawnPuff(em, speedNorm, groupFactor, isGroupVeil, isOvercast);
            }
            this.emitterAccum[slot] = accum;
          }
        }
      }
    }

    // 3. Build camera-facing instanced matrices, colors, and per-puff alpha
    if (sunTintColor) {
      // Softly blend dust hue toward scene sun light so sunny stages glow and overcast stays natural
      this.tmpSunMix.setRGB(
        0.74 + 0.26 * sunTintColor.r,
        0.74 + 0.26 * sunTintColor.g,
        0.74 + 0.26 * sunTintColor.b
      );
    } else {
      this.tmpSunMix.setRGB(1, 1, 1);
    }

    const overcastScale = isOvercast ? 0.86 : 1.0;
    const opacityBoost = this.palette.opacityBoost * overcastScale;

    let visibleCount = 0;
    for (let i = 0; i < MAX_DUST_PARTICLES; i++) {
      const a = this.age[i];
      if (a < 0) continue;

      const t = clamp(a / this.life[i], 0, 1);
      // Smooth quick billow expansion (fast early bloom, gradual late drift)
      const growT = 1 - (1 - t) * (1 - t);
      const scale = this.startScale[i] + (this.endScale[i] - this.startScale[i]) * growT;

      // Crisp fade-in over first 10% of life, silky fade-out over the remaining 90%
      const fadeIn = t < 0.1 ? t / 0.1 : 1.0;
      const fadeOut = (1 - t) * (1 - t);
      const alpha = clamp(this.baseAlpha[i] * fadeIn * fadeOut * opacityBoost, 0, 0.56);
      if (alpha <= 0.004) continue;

      this.tmpPos.set(this.px[i], this.py[i], this.pz[i]);
      this.tmpScale.set(scale, scale * 0.86, 1);
      this.tmpRollQuat.setFromAxisAngle(this.tmpRollAxis, this.rot[i]);
      this.tmpFinalQuat.copy(cameraQuat).multiply(this.tmpRollQuat);
      this.tmpMat.compose(this.tmpPos, this.tmpFinalQuat, this.tmpScale);
      this.mesh.setMatrixAt(visibleCount, this.tmpMat);

      // Slightly brighten puffs as they catch sunlight higher above the road
      const liftTint = clamp(this.shade[i] * 0.65 + t * 0.35, 0, 1);
      this.tmpPuffColor
        .copy(this.baseColor)
        .lerp(this.highlightColor, liftTint)
        .multiply(this.tmpSunMix);
      this.mesh.setColorAt(visibleCount, this.tmpPuffColor);
      this.instanceAlphaArray[visibleCount] = alpha;
      visibleCount++;
    }

    this.activeCount = visibleCount;
    this.mesh.count = visibleCount;
    this.mesh.visible = visibleCount > 0;
    if (visibleCount > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.needsUpdate = true;
      }
      this.instanceAlphaAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.texture?.dispose();
  }

  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0xffffff) / 0x1000000;
  }

  private allocateSlot(): number {
    // Prefer an inactive slot first; fall back to ring-buffer overwrite if pool is saturated
    for (let step = 0; step < 32; step++) {
      const idx = (this.nextSpawnCursor + step) % MAX_DUST_PARTICLES;
      if (this.age[idx] < 0) {
        this.nextSpawnCursor = (idx + 1) % MAX_DUST_PARTICLES;
        return idx;
      }
    }
    const idx = this.nextSpawnCursor;
    this.nextSpawnCursor = (idx + 1) % MAX_DUST_PARTICLES;
    return idx;
  }

  private spawnPuff(
    em: DustEmitterSample3D,
    speedNorm: number,
    groupFactor: number,
    isGroupVeil: boolean,
    isOvercast: boolean
  ): void {
    const idx = this.allocateSlot();

    // Right vector orthogonal to forward tangent in horizontal plane
    let rx = -em.fwdZ;
    let rz = em.fwdX;
    const rLen = Math.hypot(rx, rz);
    if (rLen > 1e-4) {
      rx /= rLen;
      rz /= rLen;
    } else {
      rx = 1;
      rz = 0;
    }

    const backJitter = 0.14 + this.nextRand() * 0.42;
    const latJitter = (this.nextRand() - 0.5) * (isGroupVeil ? 0.65 : 0.24);
    const liftJitter = 0.14 + this.nextRand() * (isGroupVeil ? 0.34 : 0.16);

    this.px[idx] = em.x - em.fwdX * backJitter + rx * latJitter;
    this.py[idx] = em.y + liftJitter;
    this.pz[idx] = em.z - em.fwdZ * backJitter + rz * latJitter;

    // Gentle backward wake kick + lateral turbulence + thermal rise
    const wakeSpeed = (0.55 + this.nextRand() * 1.15) * (0.65 + 0.55 * speedNorm);
    const latSpeed = (this.nextRand() - 0.5) * (isGroupVeil ? 1.35 : 0.72);
    const upSpeed = isGroupVeil
      ? 0.48 + this.nextRand() * 0.52
      : 0.34 + this.nextRand() * 0.44 * (0.7 + 0.4 * speedNorm);

    this.vx[idx] = -em.fwdX * wakeSpeed + rx * latSpeed;
    this.vy[idx] = upSpeed;
    this.vz[idx] = -em.fwdZ * wakeSpeed + rz * latSpeed;

    this.age[idx] = 0;
    this.life[idx] = isGroupVeil
      ? 2.0 + this.nextRand() * 1.05
      : 1.35 + this.nextRand() * 0.85;

    if (isGroupVeil) {
      this.startScale[idx] = 0.55 + this.nextRand() * 0.30;
      this.endScale[idx] = 2.65 + this.nextRand() * 1.45 + groupFactor * 0.65;
      this.baseAlpha[idx] = (0.14 + this.nextRand() * 0.08) * em.dirtWeight;
    } else {
      this.startScale[idx] = 0.26 + this.nextRand() * 0.18;
      this.endScale[idx] = (1.35 + this.nextRand() * 1.05) * (0.85 + 0.35 * speedNorm);
      this.baseAlpha[idx] =
        (0.24 + this.nextRand() * 0.16) *
        em.dirtWeight *
        (0.78 + 0.28 * speedNorm) *
        (1.0 - 0.18 * groupFactor);
    }

    if (isOvercast) {
      this.baseAlpha[idx] *= 0.9;
    }

    this.rot[idx] = this.nextRand() * Math.PI * 2;
    this.rotVel[idx] = (this.nextRand() - 0.5) * 0.72;
    this.shade[idx] = this.nextRand();
  }
}
