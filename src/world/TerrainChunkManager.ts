/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * 3-Ring streaming terrain chunk manager for World Engine V2.
 *
 * Streams concentric LOD 0 / LOD 1 / LOD 2 terrain chunks around the camera/peloton
 * across a pool of 2–3 `terrainWorker.ts` instances with a camera-forward priority queue,
 * suppresses Ring 1/2 overlap Z-fighting, exposes the 4 surrounding LOD 0 chunks for
 * Pass 3 GPU grass snapping, and disposes all GPU buffers/textures immediately on eviction.
 */

import * as THREE from 'three';
import { createRoadFrame3D, type CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import {
  getWorldEngineV2PresetConfig,
  type GraphicsPresetTier,
} from '../game/render3d/graphicsPresets.ts';
import type { CourseRoute } from '../game/types.ts';
import {
  BIOME_PALETTES,
  createBiomeAtlasTexture,
  createBiomeNormalAtlasTexture,
  type BiomePalette,
  type BiomePaletteId,
} from './BiomeAtlas.ts';
import { FacadeAtlasCache, getRegionalFacadeSpec } from './FacadeAtlas.ts';
import {
  fetchAndDecodeTerrariumTile,
  sampleTerrariumGridBilinear,
} from './FarHorizonLayer.ts';
import {
  applyPaletteToTownUniforms,
  createTownAtlasMaterial,
  createTownSharedUniforms,
  fillLod0CoverageMaskBytes,
  LOD0_COVERAGE_GRID_SIZE,
  type TownSharedUniforms,
} from './TownMaterial.ts';
import {
  buildFallbackClimateSummary,
  deriveClimateForestProfile,
  fetchRouteClimateSummary,
  type ClimateForestProfile,
  type ClimateSummary,
} from './ClimateLookup.ts';
import { getCosRefLat, latLonToTileXY, localXZToLatLon } from './geoProjection.ts';
import { extractRoadSegmentsFromSpline } from './roadSegmentExtractor.ts';
import {
  computeCorridorDatumOffsetAtXZ,
  computeSmoothedCorridorDatumProfile,
  decodeFloat16,
  sampleCorridorDatumAtDistance,
  type CorridorDatumProfile,
  type CorridorDatumSample,
} from './terrainChunkBuilder.ts';
import {
  applyPaletteToTerrainUniforms,
  createTerrainChunkMaterial,
  createTerrainSharedUniforms,
  type TerrainSharedUniforms,
} from './TerrainMaterial.ts';
import { getFoliagePresetCapacities } from './FoliageScatter.ts';
import {
  CONTROL_TEXTURE_SIZE,
  HEIGHTMAP_F16_SIZE,
  SAT_LUMA_TEXTURE_SIZE,
  SPLAT_TEXTURE_SIZE,
  type BuildingFootprint,
  type ChunkFoliageBuffers,
  type ChunkLod,
  type ChunkPayload,
  type ChunkRequest,
  type RoadSegment2D,
  type TerrainWorkerCommand,
  type TerrainWorkerMessage,
} from './terrainTypes.ts';
import {
  createChunkWaterMesh,
  createSharedWaterPlaneGeometry,
  createWaterSharedUniforms,
  type ChunkWaterHandle,
  type WaterSharedUniforms,
} from './WaterLayer.ts';

export interface RingLodSpec {
  readonly lod: ChunkLod;
  readonly radiusM: number;
  readonly chunkSizeM: number;
  readonly segments: number;
}

export interface StreamingPresetRings {
  readonly ring0: RingLodSpec;
  readonly ring1: RingLodSpec;
  readonly ring2: RingLodSpec | null;
}

/**
 * Resolves the 3 concentric LOD ring specifications for the active graphics preset.
 *
 *  - Low:          Ring 0 0.75km (512m @ 32), Ring 1 2.4km (1024m @ 16), Ring 2 off
 *  - Medium:       Ring 0 0.95km (512m @ 40), Ring 1 3.0km (1024m @ 20), Ring 2 7.5km (2048m @ 12)
 *  - High / Ultra: Ring 0 1.15km (512m @ 48), Ring 1 3.8km (2048m @ 24), Ring 2 11.0km (4096m @ 16)
 */
export function getStreamingRingsForPreset(tier: GraphicsPresetTier): StreamingPresetRings {
  switch (tier) {
    case 'low':
      return {
        ring0: { lod: 0, radiusM: 750, chunkSizeM: 512, segments: 32 },
        ring1: { lod: 1, radiusM: 2400, chunkSizeM: 1024, segments: 16 },
        ring2: null,
      };
    case 'medium':
      return {
        ring0: { lod: 0, radiusM: 950, chunkSizeM: 512, segments: 40 },
        ring1: { lod: 1, radiusM: 3000, chunkSizeM: 1024, segments: 20 },
        ring2: { lod: 2, radiusM: 7500, chunkSizeM: 2048, segments: 12 },
      };
    case 'high':
    case 'ultra':
      return {
        ring0: { lod: 0, radiusM: 1150, chunkSizeM: 512, segments: 48 },
        ring1: { lod: 1, radiusM: 3800, chunkSizeM: 2048, segments: 24 },
        ring2: { lod: 2, radiusM: 11000, chunkSizeM: 4096, segments: 16 },
      };
  }
}

/**
 * Computes the median of a numeric array (returns `0` for empty input).
 */
export function computeMedianOffset(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export function makeRingChunkKey(lod: ChunkLod, cx: number, cz: number): string {
  return `l${lod}:${cx}:${cz}`;
}

export interface DesiredChunkCandidate {
  key: string;
  lod: ChunkLod;
  cx: number;
  cz: number;
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  distM: number;
  priority: number;
}

/**
 * Pure priority calculation: lower score means higher priority.
 * Favors finer LODs and chunks closest in front of the camera forward direction.
 */
export function computeChunkPriorityScore(
  lod: ChunkLod,
  centerX: number,
  centerZ: number,
  camX: number,
  camZ: number,
  fwdX: number,
  fwdZ: number
): { distM: number; priority: number } {
  const dx = centerX - camX;
  const dz = centerZ - camZ;
  const distM = Math.hypot(dx, dz);
  const fwdLen = Math.hypot(fwdX, fwdZ);
  let forwardDot = 0;
  if (distM > 1e-3 && fwdLen > 1e-3) {
    forwardDot = (dx * fwdX + dz * fwdZ) / (distM * fwdLen);
    if (forwardDot < -1) forwardDot = -1;
    if (forwardDot > 1) forwardDot = 1;
  } else {
    forwardDot = 1;
  }
  const dirWeight = 1.0 - 0.42 * forwardDot;
  const lodBias = lod === 0 ? 0 : lod === 1 ? 650 : 2200;
  return {
    distM,
    priority: lodBias + distM * dirWeight,
  };
}

/**
 * Enumerates all desired chunks across active LOD rings around `(camX, camZ)`,
 * sorted by priority (closest in front of camera first).
 */
export function computeDesiredRingChunks(
  camX: number,
  camZ: number,
  fwdX: number,
  fwdZ: number,
  rings: StreamingPresetRings
): DesiredChunkCandidate[] {
  const candidates: DesiredChunkCandidate[] = [];
  const specs: RingLodSpec[] = rings.ring2
    ? [rings.ring0, rings.ring1, rings.ring2]
    : [rings.ring0, rings.ring1];

  for (let r = 0; r < specs.length; r++) {
    const spec = specs[r];
    const size = spec.chunkSizeM;
    const minCx = Math.floor((camX - spec.radiusM) / size);
    const maxCx = Math.floor((camX + spec.radiusM) / size);
    const minCz = Math.floor((camZ - spec.radiusM) / size);
    const maxCz = Math.floor((camZ + spec.radiusM) / size);
    const radiusPadSq = (spec.radiusM + size * 0.48) ** 2;
    // Avoid building coarse chunks whose entire footprint lies strictly inside the finer ring
    const innerSkipR = r > 0 ? Math.max(0, specs[r - 1].radiusM - size * 0.65) : 0;
    const innerSkipSq = innerSkipR * innerSkipR;

    for (let cz = minCz; cz <= maxCz; cz++) {
      const minZ = cz * size;
      const centerZ = minZ + size * 0.5;
      const dz = centerZ - camZ;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const minX = cx * size;
        const centerX = minX + size * 0.5;
        const dx = centerX - camX;
        const distSq = dx * dx + dz * dz;
        if (distSq > radiusPadSq) continue;
        if (innerSkipSq > 0 && distSq < innerSkipSq) continue;

        const { distM, priority } = computeChunkPriorityScore(
          spec.lod,
          centerX,
          centerZ,
          camX,
          camZ,
          fwdX,
          fwdZ
        );
        candidates.push({
          key: makeRingChunkKey(spec.lod, cx, cz),
          lod: spec.lod,
          cx,
          cz,
          minX,
          minZ,
          sizeM: size,
          segments: spec.segments,
          distM,
          priority,
        });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates;
}

/**
 * Returns `true` when a coarse Ring 1 or Ring 2 chunk is completely
 * covered by loaded finer child chunks (`childRatio x childRatio` power-of-2 grid alignment).
 */
export function isCoarseChunkFullyCovered(
  lod: ChunkLod,
  cx: number,
  cz: number,
  loadedKeys: ReadonlySet<string>,
  childRatio = 2,
  ring1ChildRatio = 2
): boolean {
  if (lod === 0) return false;
  const ratio = Math.max(1, Math.round(childRatio));
  const childLod = (lod - 1) as ChunkLod;
  const baseX = cx * ratio;
  const baseZ = cz * ratio;

  for (let dz = 0; dz < ratio; dz++) {
    for (let dx = 0; dx < ratio; dx++) {
      const subX = baseX + dx;
      const subZ = baseZ + dz;
      const key = makeRingChunkKey(childLod, subX, subZ);
      if (loadedKeys.has(key)) continue;
      if (childLod === 1 && isCoarseChunkFullyCovered(1, subX, subZ, loadedKeys, ring1ChildRatio, ring1ChildRatio)) {
        continue;
      }
      return false;
    }
  }
  return true;
}

/**
 * Computes the 4 LOD 0 chunk keys (`chunkSizeM = 512m`) surrounding world `(x, z)`
 * for Pass 3 GPU grass heightmap snapping.
 */
export function getSurroundingLod0ChunkKeys(
  x: number,
  z: number,
  lod0ChunkSizeM = 512
): [string, string, string, string] {
  const gx = x / lod0ChunkSizeM;
  const gz = z / lod0ChunkSizeM;
  const cx = Math.floor(gx);
  const cz = Math.floor(gz);
  const x0 = gx - cx < 0.5 ? cx - 1 : cx;
  const z0 = gz - cz < 0.5 ? cz - 1 : cz;
  return [
    makeRingChunkKey(0, x0, z0),
    makeRingChunkKey(0, x0 + 1, z0),
    makeRingChunkKey(0, x0, z0 + 1),
    makeRingChunkKey(0, x0 + 1, z0 + 1),
  ];
}

export interface LoadedTerrainChunk {
  readonly key: string;
  readonly lod: ChunkLod;
  readonly cx: number;
  readonly cz: number;
  readonly minX: number;
  readonly minZ: number;
  readonly sizeM: number;
  readonly segments: number;
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.MeshStandardMaterial;
  readonly splatTexture: THREE.DataTexture;
  readonly splatRgba: Uint8Array;
  readonly hasUrban: boolean;
  readonly controlTexture: THREE.DataTexture;
  readonly satLumaTexture: THREE.DataTexture | null;
  readonly heightMapF16: Uint16Array;
  readonly heightMapTexture: THREE.DataTexture | null;
  readonly heightMapSegments: number;
  readonly waterLevelY: number | null;
  readonly water: ChunkWaterHandle | null;
  readonly townMesh: THREE.Mesh | null;
  readonly townGeometry: THREE.BufferGeometry | null;
  readonly buildingCount: number;
  readonly buildings: BuildingFootprint[];
  readonly foliage: ChunkFoliageBuffers;
}

export interface TerrainChunkManagerStats {
  activeChunks: number;
  lod0Count: number;
  lod1Count: number;
  lod2Count: number;
  waterChunks: number;
  townChunks: number;
  buildingCount: number;
  queuedCount: number;
  inFlightCount: number;
  totalBuilt: number;
  totalEvicted: number;
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  activeKey: string | null;
  activeRequestId: number | null;
}

interface QueuedChunkJob {
  key: string;
  lod: ChunkLod;
  cx: number;
  cz: number;
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  priority: number;
  generation: number;
}

export interface TerrainChunkManagerOptions {
  presetTier?: GraphicsPresetTier;
  maxAnisotropy?: number;
  workerCount?: number;
  initialPalette?: BiomePalette;
  onChunkMounted?: (chunk: LoadedTerrainChunk) => void;
  onChunkEvicted?: (chunkKey: string, lod: ChunkLod) => void;
  onChunkVisibilityChanged?: (chunkKey: string, lod: ChunkLod, visible: boolean) => void;
  onAllChunksCleared?: () => void;
  onDemDatumCalibrated?: (offsetM: number) => void;
  onClimateResolved?: (summary: ClimateSummary) => void;
}

const DEM_CALIBRATION_SAMPLE_COUNT = 54;
const DEM_CALIBRATION_TIMEOUT_MS = 3500;
const DEM_CALIBRATION_MAX_ABS_OFFSET_M = 500;

function filterRoadSegmentsForBounds(
  allSegments: readonly RoadSegment2D[],
  minX: number,
  minZ: number,
  sizeM: number,
  padM = 36
): RoadSegment2D[] {
  if (allSegments.length === 0) return [];
  const xLo = minX - padM;
  const xHi = minX + sizeM + padM;
  const zLo = minZ - padM;
  const zHi = minZ + sizeM + padM;

  const out: RoadSegment2D[] = [];
  for (let i = 0; i < allSegments.length; i++) {
    const s = allSegments[i];
    const sMinX = s.x0 < s.x1 ? s.x0 : s.x1;
    const sMaxX = s.x0 > s.x1 ? s.x0 : s.x1;
    const sMinZ = s.z0 < s.z1 ? s.z0 : s.z1;
    const sMaxZ = s.z0 > s.z1 ? s.z0 : s.z1;
    if (sMaxX < xLo || sMinX > xHi || sMaxZ < zLo || sMinZ > zHi) {
      continue;
    }
    out.push(s);
  }
  return out;
}

/**
 * Streaming 3-ring terrain chunk manager owning a 2–3 worker pool, shared biome atlas,
 * shared PBR/water uniforms, priority queue, overlap suppression, and deterministic GPU disposal.
 */
export class TerrainChunkManager {
  public readonly root = new THREE.Group();
  public readonly biomeAtlas: THREE.DataArrayTexture;
  public readonly biomeNormalAtlas: THREE.DataArrayTexture;
  public readonly terrainUniforms: TerrainSharedUniforms;
  public readonly waterUniforms: WaterSharedUniforms;
  public readonly townUniforms: TownSharedUniforms;

  private readonly fallbackSatMap: THREE.DataTexture;

  private readonly facadeAtlasCache: FacadeAtlasCache;
  private readonly townMaterial: THREE.MeshStandardMaterial;
  private readonly townMaterialLod1: THREE.MeshStandardMaterial;
  private readonly lod0CoverageBytes = new Uint8Array(
    LOD0_COVERAGE_GRID_SIZE * LOD0_COVERAGE_GRID_SIZE * 4
  );
  private readonly sharedWaterGeometry: THREE.BufferGeometry;
  private readonly chunks = new Map<string, LoadedTerrainChunk>();
  private readonly loadedKeys = new Set<string>();
  private readonly inFlightKeys = new Set<string>();
  private readonly pendingByRequestId = new Map<
    number,
    { key: string; lod: ChunkLod; cx: number; cz: number; generation: number; slotIdx: number }
  >();
  private queue: QueuedChunkJob[] = [];
  private readonly workers: WorkerSlot[] = [];
  private targetWorkerCount: number;
  private readonly onChunkMounted: ((chunk: LoadedTerrainChunk) => void) | null;
  private readonly onChunkEvicted: ((chunkKey: string, lod: ChunkLod) => void) | null;
  private readonly onChunkVisibilityChanged:
    | ((chunkKey: string, lod: ChunkLod, visible: boolean) => void)
    | null;
  private readonly onAllChunksCleared: (() => void) | null;
  private readonly onDemDatumCalibrated: ((offsetM: number) => void) | null;
  private readonly onClimateResolved: ((summary: ClimateSummary) => void) | null;

  private presetTier: GraphicsPresetTier;
  private rings: StreamingPresetRings;
  private activeBiomeId: BiomePaletteId;
  private biomeAridity: number;
  private meanTempC = 12;
  private climateSummary: ClimateSummary | null = null;
  private forestProfile: ClimateForestProfile = deriveClimateForestProfile(0.28, 12, 200);
  private generation = 1;
  private nextRequestId = 1;

  private courseId: string | null = null;
  private originLat = 0;
  private originLon = 0;
  private cosRefLat = 1;
  private baseElevationM = 0;
  private demDatumOffsetM = 0;
  private corridorDatumProfile: CorridorDatumProfile | null = null;
  private demDatumCalibrated = false;
  private calibratingDem = false;
  private demCalibrationTimer: ReturnType<typeof setTimeout> | null = null;
  private calibrationDemTiles = new Map<string, Float32Array>();
  private calibrationDemZoom = 13;
  private fallbackLocalY = 0;
  private hasRealGeo = false;
  private allRoadSegments: RoadSegment2D[] = [];

  private lastStreamCamX = Number.NaN;
  private lastStreamCamZ = Number.NaN;
  private lastStreamFwdX = 0;
  private lastStreamFwdZ = -1;
  private lastPresetChanged = false;
  private totalBuilt = 0;
  private totalEvicted = 0;
  private disposed = false;

  constructor(options: TerrainChunkManagerOptions = {}) {
    this.root.name = 'v2-terrain-chunk-manager';
    this.presetTier = options.presetTier ?? 'high';
    this.rings = getStreamingRingsForPreset(this.presetTier);

    const hwCores =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 4;
    const defaultWorkers = hwCores >= 6 ? 3 : 2;
    this.targetWorkerCount = Math.max(1, Math.min(3, options.workerCount ?? defaultWorkers));
    this.onChunkMounted = options.onChunkMounted ?? null;
    this.onChunkEvicted = options.onChunkEvicted ?? null;
    this.onChunkVisibilityChanged = options.onChunkVisibilityChanged ?? null;
    this.onAllChunksCleared = options.onAllChunksCleared ?? null;
    this.onDemDatumCalibrated = options.onDemDatumCalibrated ?? null;
    this.onClimateResolved = options.onClimateResolved ?? null;

    const maxAniso = Math.max(1, options.maxAnisotropy ?? 4);
    this.biomeAtlas = createBiomeAtlasTexture(maxAniso);
    this.biomeNormalAtlas = createBiomeNormalAtlasTexture(maxAniso);
    this.fallbackSatMap = new THREE.DataTexture(
      new Uint8Array([128]),
      1,
      1,
      THREE.RedFormat,
      THREE.UnsignedByteType
    );
    this.fallbackSatMap.colorSpace = THREE.NoColorSpace;
    this.fallbackSatMap.needsUpdate = true;
    const palette = options.initialPalette ?? BIOME_PALETTES.alps_alpine;
    this.activeBiomeId = palette.id;
    this.biomeAridity = palette.aridity;
    this.terrainUniforms = createTerrainSharedUniforms(
      this.biomeAtlas,
      this.biomeNormalAtlas,
      palette
    );
    this.waterUniforms = createWaterSharedUniforms();
    this.townUniforms = createTownSharedUniforms(palette);
    this.facadeAtlasCache = new FacadeAtlasCache(maxAniso);
    const initialFacadeAtlas = this.facadeAtlasCache.getTexture(palette.id);
    this.townMaterial = createTownAtlasMaterial(initialFacadeAtlas, this.townUniforms);
    this.townMaterialLod1 = createTownAtlasMaterial(initialFacadeAtlas, this.townUniforms, {
      excludeLod0Coverage: true,
    });
    this.sharedWaterGeometry = createSharedWaterPlaneGeometry(8);
  }

  public setPalette(palette: BiomePalette): void {
    this.activeBiomeId = palette.id;
    // Preserve live Open-Meteo / cached aridity over static palette preset defaults
    if (
      !this.climateSummary ||
      (this.climateSummary.source !== 'open-meteo' && this.climateSummary.source !== 'cache')
    ) {
      this.biomeAridity = palette.aridity;
    }
    applyPaletteToTerrainUniforms(this.terrainUniforms, palette);
    applyPaletteToTownUniforms(this.townUniforms, palette);
    const nextAtlas = this.facadeAtlasCache.getTexture(palette.id);
    if (this.townMaterial.map !== nextAtlas) {
      this.townMaterial.map = nextAtlas;
      this.townMaterial.needsUpdate = true;
    }
    if (this.townMaterialLod1.map !== nextAtlas) {
      this.townMaterialLod1.map = nextAtlas;
      this.townMaterialLod1.needsUpdate = true;
    }
  }

  public getClimateSummary(): ClimateSummary | null {
    return this.climateSummary;
  }

  public getForestProfile(): ClimateForestProfile {
    return this.forestProfile;
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    const clamped = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
    this.biomeAtlas.anisotropy = clamped;
    this.biomeAtlas.needsUpdate = true;
    this.biomeNormalAtlas.anisotropy = clamped;
    this.biomeNormalAtlas.needsUpdate = true;
    this.facadeAtlasCache.setMaxAnisotropy(maxAnisotropy);
  }

  public setMaxWorkers(count: number): void {
    this.targetWorkerCount = Math.max(1, Math.min(3, Math.floor(count)));
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    if (this.presetTier === tier) return;
    this.presetTier = tier;
    this.rings = getStreamingRingsForPreset(tier);
    // Changing preset changes segment counts per ring, so rebuild cleanly
    this.generation++;
    this.evictAllChunks();
    this.queue.length = 0;
    this.inFlightKeys.clear();
    this.lastPresetChanged = true;
  }

  public getActiveRing2RadiusM(): number {
    return this.rings.ring2 ? this.rings.ring2.radiusM : this.rings.ring1.radiusM;
  }

  public getDemDatumOffsetM(): number {
    return this.demDatumOffsetM;
  }

  public getCorridorDatumProfile(): CorridorDatumProfile | null {
    return this.corridorDatumProfile;
  }

  public isDemDatumCalibrated(): boolean {
    return this.demDatumCalibrated;
  }

  /**
   * Samples uncarved calibrated Terrarium DEM elevation in local world Y (falling back to
   * loaded terrain chunk height if outside calibration tiles). Returns `null` if unavailable.
   */
  public sampleCalibratedDemHeight(worldX: number, worldZ: number): number | null {
    if (this.hasRealGeo && this.calibrationDemTiles.size > 0) {
      const geo = localXZToLatLon(
        worldX,
        worldZ,
        this.originLat,
        this.originLon,
        this.cosRefLat
      );
      const rawElevM = sampleTerrariumGridBilinear(
        this.calibrationDemTiles,
        geo.lat,
        geo.lon,
        this.calibrationDemZoom
      );
      if (rawElevM !== null) {
        const datumOffset = computeCorridorDatumOffsetAtXZ(
          worldX,
          worldZ,
          this.allRoadSegments,
          this.demDatumOffsetM
        );
        return rawElevM + datumOffset - this.baseElevationM;
      }
    }
    return this.sampleLoadedHeight(worldX, worldZ);
  }

  /**
   * Returns calibrated uncarved DEM local Y (falling back to loaded chunk height if needed)
   * alongside the rider's current `roadY` and vertical datum offset for telemetry.
   */
  public getElevationDiagnostics(
    worldX: number,
    worldZ: number,
    roadY: number
  ): { demY: number | null; roadY: number; offsetM: number; calibrated: boolean } {
    return {
      demY: this.sampleCalibratedDemHeight(worldX, worldZ),
      roadY,
      offsetM: this.demDatumOffsetM,
      calibrated: this.demDatumCalibrated,
    };
  }

  private clearDemCalibrationTimer(): void {
    if (this.demCalibrationTimer !== null) {
      clearTimeout(this.demCalibrationTimer);
      this.demCalibrationTimer = null;
    }
  }

  private async calibrateDemDatumOffset(
    spline: CourseSpline3D,
    expectedGen: number
  ): Promise<void> {
    const finishCalibration = (offsetM: number) => {
      if (this.disposed || this.generation !== expectedGen || this.demDatumCalibrated) return;
      this.clearDemCalibrationTimer();
      this.demDatumOffsetM = offsetM;
      this.demDatumCalibrated = true;
      this.calibratingDem = false;
      this.onDemDatumCalibrated?.(offsetM);
      this.pumpWorkerPool();
    };

    // Guard against stalled network fetches so terrain always starts streaming within 3.5s
    this.clearDemCalibrationTimer();
    this.demCalibrationTimer = setTimeout(() => {
      finishCalibration(0);
    }, DEM_CALIBRATION_TIMEOUT_MS);

    try {
      const frame = createRoadFrame3D();
      const cosRefLat = getCosRefLat(spline.meanLat);
      const points: Array<{ distM: number; lat: number; lon: number; roadAbsElevM: number }> = [];
      const spanM = Math.max(0, spline.totalDistanceM);

      for (let i = 0; i < DEM_CALIBRATION_SAMPLE_COUNT; i++) {
        const distM =
          DEM_CALIBRATION_SAMPLE_COUNT > 1
            ? (spanM * i) / (DEM_CALIBRATION_SAMPLE_COUNT - 1)
            : 0;
        spline.sampleRoadFrame(distM, 0, frame);
        const geo = localXZToLatLon(
          frame.position.x,
          frame.position.z,
          spline.originLat,
          spline.originLon,
          cosRefLat
        );
        points.push({
          distM,
          lat: geo.lat,
          lon: geo.lon,
          roadAbsElevM: spline.baseElevationM + frame.position.y,
        });
      }

      // Prefer z=13 for high-resolution alignment, fall back to z=12 if route spans >12 tiles
      let zoom = 13;
      const collectTiles = (z: number) => {
        const map = new Map<string, { z: number; x: number; y: number }>();
        for (let i = 0; i < points.length; i++) {
          const tc = latLonToTileXY(points[i].lat, points[i].lon, z, 256);
          const key = `${z}/${tc.x}/${tc.y}`;
          if (!map.has(key)) {
            map.set(key, { z, x: tc.x, y: tc.y });
          }
        }
        return Array.from(map.values());
      };

      let coords = collectTiles(zoom);
      if (coords.length > 12) {
        zoom = 12;
        coords = collectTiles(zoom);
      }

      const decodedTiles = new Map<string, Float32Array>();
      let cursor = 0;
      const limit = Math.min(6, coords.length);
      await Promise.all(
        Array.from({ length: limit }, async () => {
          while (cursor < coords.length) {
            if (this.disposed || this.generation !== expectedGen || this.demDatumCalibrated) {
              return;
            }
            const coord = coords[cursor++];
            const grid = await fetchAndDecodeTerrariumTile(coord);
            if (grid) {
              decodedTiles.set(`${coord.z}/${coord.x}/${coord.y}`, grid);
            }
          }
        })
      );

      if (this.disposed || this.generation !== expectedGen || this.demDatumCalibrated) {
        return;
      }

      const corridorSamples: CorridorDatumSample[] = [];
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const rawDemM = sampleTerrariumGridBilinear(decodedTiles, pt.lat, pt.lon, zoom);
        if (rawDemM !== null && Number.isFinite(rawDemM)) {
          corridorSamples.push({
            distM: pt.distM,
            rawResidualM: pt.roadAbsElevM - rawDemM,
          });
        }
      }

      this.calibrationDemTiles = decodedTiles;
      this.calibrationDemZoom = zoom;
      const profile = computeSmoothedCorridorDatumProfile(
        corridorSamples,
        DEM_CALIBRATION_MAX_ABS_OFFSET_M
      );
      this.corridorDatumProfile = profile;

      // Attach smoothly calibrated local corridor datum offset to every road segment
      let cumDistM = spline.minDistM;
      for (let s = 0; s < this.allRoadSegments.length; s++) {
        const seg = this.allRoadSegments[s];
        const segLen3D = Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0, seg.z1 - seg.z0);
        const midDistM = cumDistM + 0.5 * segLen3D;
        seg.localDatumOffset =
          corridorSamples.length > 0
            ? sampleCorridorDatumAtDistance(profile, midDistM)
            : 0;
        cumDistM += segLen3D;
      }

      finishCalibration(profile.globalMedianOffset);
    } catch {
      finishCalibration(0);
    }
  }

  public setCourse(spline: CourseSpline3D, course: CourseRoute): void {
    if (this.disposed) return;
    this.generation++;
    const myGen = this.generation;
    this.clearDemCalibrationTimer();
    this.evictAllChunks();
    this.queue.length = 0;
    this.inFlightKeys.clear();
    this.calibrationDemTiles.clear();

    this.courseId = course.id;
    this.originLat = spline.originLat;
    this.originLon = spline.originLon;
    this.cosRefLat = getCosRefLat(spline.meanLat);
    this.baseElevationM = spline.baseElevationM;
    this.hasRealGeo = spline.hasRealGeo;
    this.demDatumOffsetM = 0;
    this.corridorDatumProfile = null;
    this.fallbackLocalY = 0;
    this.allRoadSegments = extractRoadSegmentsFromSpline(spline, course);

    this.lastStreamCamX = Number.NaN;
    this.lastStreamCamZ = Number.NaN;
    this.lastPresetChanged = true;
    this.climateSummary = null;
    const fallbackClimate = buildFallbackClimateSummary(
      spline.meanLat,
      spline.originLon,
      spline.baseElevationM
    );
    this.meanTempC = fallbackClimate.meanTempC;
    this.forestProfile = deriveClimateForestProfile(
      this.biomeAridity,
      this.meanTempC,
      spline.baseElevationM,
      spline.meanLat,
      spline.originLon
    );

    // Query Open-Meteo trailing 365-day De Martonne climate at route midpoint (never blocks load)
    if (spline.hasRealGeo) {
      const midFrame = createRoadFrame3D();
      spline.sampleRoadFrame(spline.totalDistanceM * 0.5, 0, midFrame);
      const midGeo = localXZToLatLon(
        midFrame.position.x,
        midFrame.position.z,
        spline.originLat,
        spline.originLon,
        this.cosRefLat
      );
      void fetchRouteClimateSummary(midGeo.lat, midGeo.lon, spline.baseElevationM).then(
        (summary) => {
          if (this.disposed || this.generation !== myGen) return;
          const prevAridity = this.biomeAridity;
          const prevTemp = this.meanTempC;
          this.climateSummary = summary;
          this.biomeAridity = summary.aridity;
          this.meanTempC = summary.meanTempC;
          this.forestProfile = deriveClimateForestProfile(
            summary.aridity,
            summary.meanTempC,
            spline.baseElevationM,
            spline.meanLat,
            midGeo.lon
          );
          // Re-stream chunks only if live climate shifted aridity or temperature materially after chunks mounted
          if (
            this.demDatumCalibrated &&
            (Math.abs(prevAridity - summary.aridity) > 0.12 ||
              Math.abs(prevTemp - summary.meanTempC) > 2.0) &&
            this.chunks.size > 0
          ) {
            this.evictAllChunks();
            this.queue.length = 0;
            this.inFlightKeys.clear();
            this.lastPresetChanged = true;
          }
          this.onClimateResolved?.(summary);
          this.pumpWorkerPool();
        }
      );
    }

    if (spline.hasRealGeo && typeof document !== 'undefined') {
      this.demDatumCalibrated = false;
      this.calibratingDem = true;
      void this.calibrateDemDatumOffset(spline, myGen);
    } else {
      this.demDatumCalibrated = true;
      this.calibratingDem = false;
      this.onDemDatumCalibrated?.(0);
    }
  }

  /**
   * Advances water animation and streams/evicts chunks around `(cameraPos, camFwd)`.
   */
  public update(
    cameraPos: THREE.Vector3,
    camFwdX: number,
    camFwdZ: number,
    dtSeconds: number
  ): void {
    if (this.disposed || !this.courseId) return;

    const safeDt = Math.max(0, Math.min(0.1, dtSeconds));
    this.waterUniforms.uTime.value += safeDt;
    this.terrainUniforms.uTime.value += safeDt;

    const movedSq =
      Number.isFinite(this.lastStreamCamX) && Number.isFinite(this.lastStreamCamZ)
        ? (cameraPos.x - this.lastStreamCamX) ** 2 + (cameraPos.z - this.lastStreamCamZ) ** 2
        : Infinity;

    const fwdDelta =
      Math.abs(camFwdX - this.lastStreamFwdX) + Math.abs(camFwdZ - this.lastStreamFwdZ);

    if (this.lastPresetChanged || movedSq >= 36 * 36 || fwdDelta >= 0.28) {
      this.lastStreamCamX = cameraPos.x;
      this.lastStreamCamZ = cameraPos.z;
      this.lastStreamFwdX = camFwdX;
      this.lastStreamFwdZ = camFwdZ;
      this.lastPresetChanged = false;
      this.refreshStreamingSet(cameraPos.x, cameraPos.z, camFwdX, camFwdZ);
    }

    this.pumpWorkerPool();
  }

  /**
   * Returns up to 4 loaded LOD 0 chunks currently surrounding world `(x, z)`
   * (used by Pass 3 GPU grass instancing to snap blades onto `heightMapF16`).
   */
  public getSurroundingLod0Chunks(x: number, z: number): LoadedTerrainChunk[] {
    const keys = getSurroundingLod0ChunkKeys(x, z, this.rings.ring0.chunkSizeM);
    const result: LoadedTerrainChunk[] = [];
    for (let i = 0; i < keys.length; i++) {
      const chunk = this.chunks.get(keys[i]);
      if (chunk) result.push(chunk);
    }
    return result;
  }

  /**
   * Samples world terrain height at `(x, z)` from the finest loaded chunk's `heightMapF16`,
   * or returns `null` if no chunk covering `(x, z)` is currently loaded.
   */
  public sampleLoadedHeight(x: number, z: number): number | null {
    const specs: RingLodSpec[] = this.rings.ring2
      ? [this.rings.ring0, this.rings.ring1, this.rings.ring2]
      : [this.rings.ring0, this.rings.ring1];

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const cx = Math.floor(x / spec.chunkSizeM);
      const cz = Math.floor(z / spec.chunkSizeM);
      const chunk = this.chunks.get(makeRingChunkKey(spec.lod, cx, cz));
      if (!chunk) continue;

      const u = Math.max(0, Math.min(1, (x - chunk.minX) / chunk.sizeM));
      const v = Math.max(0, Math.min(1, (z - chunk.minZ) / chunk.sizeM));
      const gx = u * (HEIGHTMAP_F16_SIZE - 1);
      const gz = v * (HEIGHTMAP_F16_SIZE - 1);
      const x0 = Math.floor(gx);
      const z0 = Math.floor(gz);
      const x1 = Math.min(HEIGHTMAP_F16_SIZE - 1, x0 + 1);
      const z1 = Math.min(HEIGHTMAP_F16_SIZE - 1, z0 + 1);
      const fx = gx - x0;
      const fz = gz - z0;

      const h00 = decodeFloat16(chunk.heightMapF16[z0 * HEIGHTMAP_F16_SIZE + x0]);
      const h10 = decodeFloat16(chunk.heightMapF16[z0 * HEIGHTMAP_F16_SIZE + x1]);
      const h01 = decodeFloat16(chunk.heightMapF16[z1 * HEIGHTMAP_F16_SIZE + x0]);
      const h11 = decodeFloat16(chunk.heightMapF16[z1 * HEIGHTMAP_F16_SIZE + x1]);

      const hx0 = h00 + (h10 - h00) * fx;
      const hx1 = h01 + (h11 - h01) * fx;
      return hx0 + (hx1 - hx0) * fz;
    }
    return null;
  }

  /**
   * Samples world-space urban/settlement density (`0..1`) from the finest loaded chunk's
   * `splatRgba` alpha channel (zero extra memory or GPU readbacks). Used by V2 road skirts
   * to morph rural verges into raised granite curbs and concrete sidewalks inside towns.
   */
  public sampleUrbanAtWorldXZ(x: number, z: number): number {
    const specs: RingLodSpec[] = this.rings.ring2
      ? [this.rings.ring0, this.rings.ring1, this.rings.ring2]
      : [this.rings.ring0, this.rings.ring1];

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const cx = Math.floor(x / spec.chunkSizeM);
      const cz = Math.floor(z / spec.chunkSizeM);
      const chunk = this.chunks.get(makeRingChunkKey(spec.lod, cx, cz));
      if (!chunk) continue;
      if (!chunk.hasUrban) return 0;

      const u = Math.max(0, Math.min(1, (x - chunk.minX) / chunk.sizeM));
      const v = Math.max(0, Math.min(1, (z - chunk.minZ) / chunk.sizeM));
      const gx = u * (SPLAT_TEXTURE_SIZE - 1);
      const gz = v * (SPLAT_TEXTURE_SIZE - 1);
      const x0 = Math.floor(gx);
      const z0 = Math.floor(gz);
      const x1 = Math.min(SPLAT_TEXTURE_SIZE - 1, x0 + 1);
      const z1 = Math.min(SPLAT_TEXTURE_SIZE - 1, z0 + 1);
      const fx = gx - x0;
      const fz = gz - z0;

      const rgba = chunk.splatRgba;
      const u00 = rgba[(z0 * SPLAT_TEXTURE_SIZE + x0) * 4 + 3] / 255;
      const u10 = rgba[(z0 * SPLAT_TEXTURE_SIZE + x1) * 4 + 3] / 255;
      const u01 = rgba[(z1 * SPLAT_TEXTURE_SIZE + x0) * 4 + 3] / 255;
      const u11 = rgba[(z1 * SPLAT_TEXTURE_SIZE + x1) * 4 + 3] / 255;

      const ux0 = u00 + (u10 - u00) * fx;
      const ux1 = u01 + (u11 - u01) * fx;
      return ux0 + (ux1 - ux0) * fz;
    }
    return 0;
  }

  private getChildRatioForLod(lod: ChunkLod): number {
    if (lod === 1) {
      return Math.max(1, Math.round(this.rings.ring1.chunkSizeM / this.rings.ring0.chunkSizeM));
    }
    if (lod === 2 && this.rings.ring2) {
      return Math.max(1, Math.round(this.rings.ring2.chunkSizeM / this.rings.ring1.chunkSizeM));
    }
    return 2;
  }

  public getStats(): TerrainChunkManagerStats {
    let lod0Count = 0;
    let lod1Count = 0;
    let lod2Count = 0;
    let waterChunks = 0;
    let townChunks = 0;
    let buildingCount = 0;
    for (const chunk of this.chunks.values()) {
      if (chunk.lod === 0) lod0Count++;
      else if (chunk.lod === 1) lod1Count++;
      else lod2Count++;
      if (chunk.water) waterChunks++;
      if (chunk.townMesh) {
        townChunks++;
        buildingCount += chunk.buildingCount;
      }
    }
    return {
      activeChunks: this.chunks.size,
      lod0Count,
      lod1Count,
      lod2Count,
      waterChunks,
      townChunks,
      buildingCount,
      queuedCount: this.queue.length,
      inFlightCount: this.inFlightKeys.size,
      totalBuilt: this.totalBuilt,
      totalEvicted: this.totalEvicted,
    };
  }

  private refreshStreamingSet(
    camX: number,
    camZ: number,
    fwdX: number,
    fwdZ: number
  ): void {
    const desired = computeDesiredRingChunks(camX, camZ, fwdX, fwdZ, this.rings);
    const desiredKeys = new Set<string>();
    for (let i = 0; i < desired.length; i++) {
      desiredKeys.add(desired[i].key);
    }

    // Evict chunks outside hysteresis radius immediately and release all GPU resources
    const specsByLod: Record<ChunkLod, RingLodSpec | null> = {
      0: this.rings.ring0,
      1: this.rings.ring1,
      2: this.rings.ring2,
    };

    const toEvict: string[] = [];
    for (const [key, chunk] of this.chunks) {
      if (desiredKeys.has(key)) continue;
      const spec = specsByLod[chunk.lod];
      if (!spec) {
        toEvict.push(key);
        continue;
      }
      const centerX = chunk.minX + chunk.sizeM * 0.5;
      const centerZ = chunk.minZ + chunk.sizeM * 0.5;
      const keepRadius = spec.radiusM + spec.chunkSizeM * 1.35;
      const dx = centerX - camX;
      const dz = centerZ - camZ;
      if (dx * dx + dz * dz > keepRadius * keepRadius) {
        toEvict.push(key);
      }
    }

    for (let i = 0; i < toEvict.length; i++) {
      this.evictChunk(toEvict[i]);
    }

    // Rebuild priority queue with missing chunks (skip coarse chunks already covered by loaded finer children)
    const nextQueue: QueuedChunkJob[] = [];
    const gen = this.generation;
    for (let i = 0; i < desired.length; i++) {
      const c = desired[i];
      if (this.chunks.has(c.key) || this.inFlightKeys.has(c.key)) continue;
      if (
        c.lod > 0 &&
        isCoarseChunkFullyCovered(
          c.lod,
          c.cx,
          c.cz,
          this.loadedKeys,
          this.getChildRatioForLod(c.lod),
          this.getChildRatioForLod(1)
        )
      ) {
        continue;
      }
      nextQueue.push({
        key: c.key,
        lod: c.lod,
        cx: c.cx,
        cz: c.cz,
        minX: c.minX,
        minZ: c.minZ,
        sizeM: c.sizeM,
        segments: c.segments,
        priority: c.priority,
        generation: gen,
      });
    }

    this.queue = nextQueue;
    this.refreshLod0CoverageMask(camX, camZ);
    this.updateCoarseOverlapVisibility();
  }

  private ensureWorkerPool(): void {
    if (this.disposed || typeof Worker === 'undefined') return;
    while (this.workers.length < this.targetWorkerCount) {
      const slotIdx = this.workers.length;
      const worker = new Worker(new URL('./terrainWorker.ts', import.meta.url), {
        type: 'module',
      });
      const slot: WorkerSlot = {
        worker,
        busy: false,
        activeKey: null,
        activeRequestId: null,
      };

      worker.onmessage = (ev: MessageEvent<TerrainWorkerMessage>) => {
        this.handleWorkerMessage(slotIdx, ev.data);
      };

      worker.onerror = (ev) => {
        console.warn('[WorldEngineV2] Terrain worker error:', ev.message || ev);
        this.releaseWorkerSlot(slotIdx);
        this.pumpWorkerPool();
      };

      this.workers.push(slot);
    }
  }

  private releaseWorkerSlot(slotIdx: number): void {
    const slot = this.workers[slotIdx];
    if (!slot) return;
    if (slot.activeRequestId !== null) {
      this.pendingByRequestId.delete(slot.activeRequestId);
    }
    if (slot.activeKey !== null) {
      this.inFlightKeys.delete(slot.activeKey);
    }
    slot.busy = false;
    slot.activeKey = null;
    slot.activeRequestId = null;
  }

  private pumpWorkerPool(): void {
    if (this.disposed || this.calibratingDem || this.queue.length === 0) return;
    this.ensureWorkerPool();
    if (this.workers.length === 0) return;

    const ring1Ratio = this.getChildRatioForLod(1);
    for (let i = 0; i < this.workers.length; i++) {
      const slot = this.workers[i];
      if (slot.busy) continue;

      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        if (job.generation !== this.generation) continue;
        if (this.chunks.has(job.key) || this.inFlightKeys.has(job.key)) continue;
        if (
          job.lod > 0 &&
          isCoarseChunkFullyCovered(
            job.lod,
            job.cx,
            job.cz,
            this.loadedKeys,
            this.getChildRatioForLod(job.lod),
            ring1Ratio
          )
        ) {
          continue;
        }

        const requestId = this.nextRequestId++;
        const roadPadM = Math.max(720, (job.sizeM / job.segments) * 1.5 + 705);
        const roadSegments = filterRoadSegmentsForBounds(
          this.allRoadSegments,
          job.minX,
          job.minZ,
          job.sizeM,
          roadPadM
        );

        const foliageCaps = getFoliagePresetCapacities(this.presetTier);
        const v2PresetCfg = getWorldEngineV2PresetConfig(this.presetTier);
        const facadeSpec = getRegionalFacadeSpec(this.activeBiomeId);
        const request: ChunkRequest = {
          requestId,
          chunkKey: job.key,
          lod: job.lod,
          minX: job.minX,
          minZ: job.minZ,
          sizeM: job.sizeM,
          segments: job.segments,
          originLat: this.originLat,
          originLon: this.originLon,
          cosRefLat: this.cosRefLat,
          baseElevationM: this.baseElevationM,
          demDatumOffsetM: this.demDatumOffsetM,
          fallbackLocalY: this.fallbackLocalY,
          roadSegments,
          biomeAridity: this.biomeAridity,
          meanTempC: this.meanTempC,
          coniferRatio: this.forestProfile.coniferRatio,
          treeHeightScale: this.forestProfile.treeHeightScale,
          forestDensityScale: this.forestProfile.forestDensityScale,
          densityScale: foliageCaps.densityScale,
          includeBuildings: job.lod <= v2PresetCfg.buildingsMaxLod,
          preferredRoofCols: facadeSpec.preferredRoofCols,
          offlineOnly: !this.hasRealGeo,
        };

        slot.busy = true;
        slot.activeKey = job.key;
        slot.activeRequestId = requestId;
        this.inFlightKeys.add(job.key);
        this.pendingByRequestId.set(requestId, {
          key: job.key,
          lod: job.lod,
          cx: job.cx,
          cz: job.cz,
          generation: job.generation,
          slotIdx: i,
        });

        const cmd: TerrainWorkerCommand = { type: 'build-chunk', request };
        slot.worker.postMessage(cmd);
        break;
      }
    }
  }

  private handleWorkerMessage(slotIdx: number, msg: TerrainWorkerMessage | undefined): void {
    if (!msg) return;
    if (msg.type === 'chunk-error') {
      this.releaseWorkerSlot(slotIdx);
      this.pumpWorkerPool();
      return;
    }

    const payload = msg.payload;
    const pending = this.pendingByRequestId.get(payload.requestId);
    this.releaseWorkerSlot(slotIdx);

    if (!this.disposed && pending && pending.generation === this.generation) {
      this.mountChunkPayload(pending.key, pending.lod, pending.cx, pending.cz, payload);
    }

    this.pumpWorkerPool();
  }

  private mountChunkPayload(
    key: string,
    lod: ChunkLod,
    cx: number,
    cz: number,
    payload: ChunkPayload
  ): void {
    if (this.chunks.has(key)) {
      this.evictChunk(key);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(payload.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(payload.normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(payload.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(payload.indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    // Per-chunk RGBA8 biome splat texture (linear data weights, flipY=false matches chunk UVs)
    const splatTexture = new THREE.DataTexture(
      payload.splatRgba,
      SPLAT_TEXTURE_SIZE,
      SPLAT_TEXTURE_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    splatTexture.wrapS = THREE.ClampToEdgeWrapping;
    splatTexture.wrapT = THREE.ClampToEdgeWrapping;
    splatTexture.minFilter = THREE.LinearFilter;
    splatTexture.magFilter = THREE.LinearFilter;
    splatTexture.generateMipmaps = false;
    splatTexture.flipY = false;
    splatTexture.needsUpdate = true;

    // Per-chunk RGBA8 control mask (512x512 on LOD 0, 256x256 on LOD 1/2):
    // R=GPX road mask, G=water mask, B=OSM paved roads, A=OSM unpaved tracks
    const controlSize = payload.controlSize || CONTROL_TEXTURE_SIZE;
    const controlTexture = new THREE.DataTexture(
      payload.controlRgba,
      controlSize,
      controlSize,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    controlTexture.wrapS = THREE.ClampToEdgeWrapping;
    controlTexture.wrapT = THREE.ClampToEdgeWrapping;
    controlTexture.minFilter = THREE.LinearMipmapLinearFilter;
    controlTexture.magFilter = THREE.LinearFilter;
    controlTexture.generateMipmaps = true;
    controlTexture.anisotropy = Math.min(8, Math.max(1, this.biomeAtlas.anisotropy));
    controlTexture.flipY = false;
    controlTexture.needsUpdate = true;

    // Exact Float32 vertex elevation grid (segments+1)^2 for Pass 3 GPU triangle-exact grass snapping (LOD 0 only)
    let heightMapTexture: THREE.DataTexture | null = null;
    let heightMapSegments = payload.segments;
    if (lod === 0) {
      const vertDim = payload.segments + 1;
      if (
        payload.vertexHeightsF32 &&
        payload.vertexHeightsF32.length === vertDim * vertDim
      ) {
        heightMapTexture = new THREE.DataTexture(
          payload.vertexHeightsF32,
          vertDim,
          vertDim,
          THREE.RedFormat,
          THREE.FloatType
        );
        heightMapTexture.wrapS = THREE.ClampToEdgeWrapping;
        heightMapTexture.wrapT = THREE.ClampToEdgeWrapping;
        heightMapTexture.minFilter = THREE.NearestFilter;
        heightMapTexture.magFilter = THREE.NearestFilter;
        heightMapTexture.generateMipmaps = false;
        heightMapTexture.flipY = false;
        heightMapTexture.needsUpdate = true;
        heightMapSegments = payload.segments;
      } else {
        heightMapTexture = new THREE.DataTexture(
          payload.heightMapF16,
          HEIGHTMAP_F16_SIZE,
          HEIGHTMAP_F16_SIZE,
          THREE.RedFormat,
          THREE.HalfFloatType
        );
        heightMapTexture.wrapS = THREE.ClampToEdgeWrapping;
        heightMapTexture.wrapT = THREE.ClampToEdgeWrapping;
        heightMapTexture.minFilter = THREE.NearestFilter;
        heightMapTexture.magFilter = THREE.NearestFilter;
        heightMapTexture.generateMipmaps = false;
        heightMapTexture.flipY = false;
        heightMapTexture.needsUpdate = true;
        heightMapSegments = HEIGHTMAP_F16_SIZE - 1;
      }
    }

    // Optional per-chunk 128x128 R8 satellite luminance map for macro bare-hill normal relief
    let satLumaTexture: THREE.DataTexture | null = null;
    if (
      payload.satLuma &&
      payload.satLuma.length === SAT_LUMA_TEXTURE_SIZE * SAT_LUMA_TEXTURE_SIZE
    ) {
      satLumaTexture = new THREE.DataTexture(
        payload.satLuma,
        SAT_LUMA_TEXTURE_SIZE,
        SAT_LUMA_TEXTURE_SIZE,
        THREE.RedFormat,
        THREE.UnsignedByteType
      );
      satLumaTexture.colorSpace = THREE.NoColorSpace;
      satLumaTexture.wrapS = THREE.ClampToEdgeWrapping;
      satLumaTexture.wrapT = THREE.ClampToEdgeWrapping;
      satLumaTexture.minFilter = THREE.LinearMipmapLinearFilter;
      satLumaTexture.magFilter = THREE.LinearFilter;
      satLumaTexture.generateMipmaps = true;
      satLumaTexture.flipY = false;
      satLumaTexture.needsUpdate = true;
    }

    // Offset terrain back in depth (+2 LOD 0, +4 LOD 1, +6 LOD 2) opposing V2 road ribbon (-2/-2)
    const polyOffset = lod === 0 ? 2 : lod === 1 ? 4.0 : 6.0;
    const material = createTerrainChunkMaterial({
      sharedUniforms: this.terrainUniforms,
      splatMap: splatTexture,
      controlMap: controlTexture,
      satMap: satLumaTexture ?? this.fallbackSatMap,
      hasSatMap: satLumaTexture !== null,
      lodPolygonOffsetFactor: polyOffset,
      lodPolygonOffsetUnits: polyOffset,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `v2-terrain-${key}`;
    mesh.castShadow = false;
    mesh.receiveShadow = lod === 0;
    mesh.frustumCulled = true;

    // Planar Fresnel water on LOD 0 near field; LOD 1 & LOD 2 water shades inside TerrainMaterial (0 extra draw calls)
    let water: ChunkWaterHandle | null = null;
    if (lod === 0 && payload.waterLevelY !== null && Number.isFinite(payload.waterLevelY)) {
      water = createChunkWaterMesh(
        this.sharedWaterGeometry,
        this.waterUniforms,
        controlTexture,
        payload.minX,
        payload.minZ,
        payload.sizeM,
        payload.waterLevelY
      );
      this.root.add(water.mesh);
    }

    // Single-draw-call merged pitched-roof town mesh built in the worker
    let townGeometry: THREE.BufferGeometry | null = null;
    let townMesh: THREE.Mesh | null = null;
    const buildingCount = payload.townMesh ? payload.townMesh.buildingCount : 0;
    if (payload.townMesh && payload.townMesh.indices.length > 0 && buildingCount > 0) {
      townGeometry = new THREE.BufferGeometry();
      townGeometry.setAttribute('position', new THREE.BufferAttribute(payload.townMesh.positions, 3));
      townGeometry.setAttribute('normal', new THREE.BufferAttribute(payload.townMesh.normals, 3));
      townGeometry.setAttribute('uv', new THREE.BufferAttribute(payload.townMesh.uvs, 2));
      townGeometry.setAttribute('color', new THREE.BufferAttribute(payload.townMesh.colors, 3));
      townGeometry.setAttribute('aAtlasCell', new THREE.BufferAttribute(payload.townMesh.atlasCells, 2));
      const townVertCount = payload.townMesh.positions.length / 3;
      const townCentroids =
        payload.townMesh.centroids && payload.townMesh.centroids.length === townVertCount * 2
          ? payload.townMesh.centroids
          : new Float32Array(townVertCount * 2);
      townGeometry.setAttribute('aBuildingCentroid', new THREE.BufferAttribute(townCentroids, 2));
      townGeometry.setIndex(new THREE.BufferAttribute(payload.townMesh.indices, 1));
      townGeometry.computeBoundingBox();
      townGeometry.computeBoundingSphere();

      townMesh = new THREE.Mesh(
        townGeometry,
        lod === 0 ? this.townMaterial : this.townMaterialLod1
      );
      townMesh.name = `v2-town-${key}`;
      townMesh.castShadow = lod === 0;
      townMesh.receiveShadow = lod === 0;
      townMesh.frustumCulled = true;
      this.root.add(townMesh);
    }

    this.root.add(mesh);

    let hasUrban = buildingCount > 0;
    if (!hasUrban) {
      const rgba = payload.splatRgba;
      // Stride-16 scan across the 256x256 splat alpha channel (<0.02 ms)
      for (let i = 3; i < rgba.length; i += 64) {
        if (rgba[i] > 96) {
          hasUrban = true;
          break;
        }
      }
    }

    const record: LoadedTerrainChunk = {
      key,
      lod,
      cx,
      cz,
      minX: payload.minX,
      minZ: payload.minZ,
      sizeM: payload.sizeM,
      segments: payload.segments,
      mesh,
      geometry,
      material,
      splatTexture,
      splatRgba: payload.splatRgba,
      hasUrban,
      controlTexture,
      satLumaTexture,
      heightMapF16: payload.heightMapF16,
      heightMapTexture,
      heightMapSegments,
      waterLevelY: payload.waterLevelY,
      water,
      townMesh,
      townGeometry,
      buildingCount,
      buildings: payload.buildings,
      foliage: payload.foliage,
    };

    this.chunks.set(key, record);
    this.loadedKeys.add(key);
    this.totalBuilt++;
    if (lod === 0) {
      this.refreshLod0CoverageMask();
    }
    this.updateCoarseOverlapVisibility();
    this.onChunkMounted?.(record);
  }

  private refreshLod0CoverageMask(
    camX = this.lastStreamCamX,
    camZ = this.lastStreamCamZ
  ): void {
    const refX = Number.isFinite(camX) ? camX : 0;
    const refZ = Number.isFinite(camZ) ? camZ : 0;
    const lod0SizeM = this.rings.ring0.chunkSizeM;
    const { baseCx, baseCz } = fillLod0CoverageMaskBytes(
      this.lod0CoverageBytes,
      LOD0_COVERAGE_GRID_SIZE,
      lod0SizeM,
      refX,
      refZ,
      (cx, cz) => this.chunks.has(makeRingChunkKey(0, cx, cz))
    );
    this.townUniforms.uLod0CoverageInfo.value.set(
      baseCx,
      baseCz,
      lod0SizeM,
      LOD0_COVERAGE_GRID_SIZE
    );
    const maskTex = this.townUniforms.uLod0CoverageMask.value;
    const dst = maskTex.image.data as Uint8Array | undefined;
    if (dst && dst.length === this.lod0CoverageBytes.length) {
      dst.set(this.lod0CoverageBytes);
      maskTex.needsUpdate = true;
    }
  }

  /**
   * Hides any Ring 1 or Ring 2 chunk whose footprint is 100% covered by loaded finer chunks
   * so coarse and fine rings never overlap or double-draw.
   */
  private updateCoarseOverlapVisibility(): void {
    const hasCam = Number.isFinite(this.lastStreamCamX) && Number.isFinite(this.lastStreamCamZ);
    const ring1Ratio = this.getChildRatioForLod(1);
    const townLod1VisibleRadiusM = this.presetTier === 'medium' ? 2400 : 2800;
    const townLod1VisibleRadiusSq = townLod1VisibleRadiusM * townLod1VisibleRadiusM;
    // Planar Fresnel water renders on near LOD 0 chunks; beyond 780m TerrainMaterial shades ocean/rivers
    const planarWaterRadiusSq = 780 * 780;

    for (const chunk of this.chunks.values()) {
      const covered =
        chunk.lod > 0 &&
        isCoarseChunkFullyCovered(
          chunk.lod,
          chunk.cx,
          chunk.cz,
          this.loadedKeys,
          this.getChildRatioForLod(chunk.lod),
          ring1Ratio
        );
      const nextVisible = !covered;
      const changed = chunk.mesh.visible !== nextVisible;
      chunk.mesh.visible = nextVisible;

      let distSq = 0;
      if (hasCam && (chunk.water || (chunk.townMesh && chunk.lod > 0))) {
        const dx = chunk.minX + chunk.sizeM * 0.5 - this.lastStreamCamX;
        const dz = chunk.minZ + chunk.sizeM * 0.5 - this.lastStreamCamZ;
        distSq = dx * dx + dz * dz;
      }

      if (chunk.water) {
        chunk.water.mesh.visible = nextVisible && (!hasCam || distSq <= planarWaterRadiusSq);
      }
      if (chunk.townMesh) {
        chunk.townMesh.visible =
          nextVisible && (chunk.lod === 0 || !hasCam || distSq <= townLod1VisibleRadiusSq);
      }
      if (changed) {
        this.onChunkVisibilityChanged?.(chunk.key, chunk.lod, nextVisible);
      }
    }
  }

  private evictChunk(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.chunks.delete(key);
    this.loadedKeys.delete(key);
    this.onChunkEvicted?.(key, chunk.lod);

    this.root.remove(chunk.mesh);
    if (chunk.water) {
      this.root.remove(chunk.water.mesh);
      chunk.water.dispose();
    }
    if (chunk.townMesh) {
      this.root.remove(chunk.townMesh);
    }
    chunk.townGeometry?.dispose();
    chunk.geometry.dispose();
    chunk.splatTexture.dispose();
    chunk.controlTexture.dispose();
    chunk.satLumaTexture?.dispose();
    chunk.heightMapTexture?.dispose();
    chunk.material.dispose();
    this.totalEvicted++;
    if (chunk.lod === 0) {
      this.refreshLod0CoverageMask();
    }
  }

  private evictAllChunks(): void {
    this.onAllChunksCleared?.();
    const keys = Array.from(this.chunks.keys());
    for (let i = 0; i < keys.length; i++) {
      this.evictChunk(keys[i]);
    }
    this.refreshLod0CoverageMask();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.clearDemCalibrationTimer();
    this.calibrationDemTiles.clear();
    this.evictAllChunks();
    this.queue.length = 0;
    this.inFlightKeys.clear();
    this.pendingByRequestId.clear();

    for (let i = 0; i < this.workers.length; i++) {
      this.workers[i].worker.terminate();
    }
    this.workers.length = 0;

    this.sharedWaterGeometry.dispose();
    this.townMaterial.dispose();
    this.townMaterialLod1.dispose();
    this.townUniforms.uLod0CoverageMask.value.dispose();
    this.facadeAtlasCache.dispose();
    this.fallbackSatMap.dispose();
    this.biomeNormalAtlas.dispose();
    this.biomeAtlas.dispose();
  }
}
