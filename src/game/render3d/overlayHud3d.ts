/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { PelotonGroup, RiderPacelineState, RiderState } from '../types.ts';
import { STAGE_RACE_JERSEY_META } from '../stageRace.ts';
import type { ArchMarker3D } from './roadMeshBuilder.ts';
import type { RiderHeadAnchor3D } from './pelotonRenderer3d.ts';
import type { CameraMode3D } from './cameraRig3d.ts';
import type { PaceCarHudAnchor3D } from './paceCar3d.ts';
import { createRoadFrame3D, type CourseSpline3D } from './courseSpline3d.ts';

export interface OverlayHud3DOptions {
  enabled?: boolean;
  selectedRiderId?: string | null;
  cameraMode?: CameraMode3D;
  pacelineDebug?: boolean;
  groups?: readonly PelotonGroup[];
  courseSpline?: CourseSpline3D | null;
  maxVisibleNameTags?: number;
}

const MAX_CANDIDATES = 256;
const MAX_PLACED_RECTS = 64;
const MAX_VISIBLE_RIDER_TAGS = 24;
const TAG_TEXT_REFRESH_MS = 95; // ~10.5 Hz text/status metadata cadence while positions project at 60fps
const BEHIND_CAMERA_DOT_MARGIN = 0.05;

const MAX_TAG_DIST_M = 38;
const MAX_PLAYER_TAG_DIST_M = 75;
const FADE_START_DIST_M = 18;
const FADE_END_DIST_M = 36;
const MAX_TAG_DIST_HELI_M = 95;
const MAX_PLAYER_TAG_DIST_HELI_M = 150;
const HELI_FADE_START_DIST_M = 52;
const HELI_FADE_END_DIST_M = 92;
const MIN_FADE_ALPHA = 0.50;
const RECT_PAD_PX = 4;
const NUDGE_UP_PX = 10;

const FONT_PLAYER = 'bold 10px monospace';
const FONT_RIDER = 'bold 9.5px monospace';
const FONT_PILL = 'bold 8px monospace';

const STATUS_NONE = 0;
const STATUS_SPRINT = 1;
const STATUS_ATTACK = 2;
const STATUS_PULLING = 3;
const STATUS_ROTATING = 4;
const STATUS_BONK = 5;
const STATUS_MOVING_UP = 6;
const STATUS_CHASE = 7;

const STATUS_LABELS: readonly string[] = [
  '',
  'SPRINT',
  'ATTACK',
  'PULLING',
  'ROTATING',
  'BONK',
  'MOVING UP',
  'CHASE',
];

const STATUS_BG: readonly string[] = [
  '',
  '#16a34a',
  '#dc2626',
  '#ea580c',
  '#7c2d12',
  '#991b1b',
  '#0284c7',
  '#d97706',
];

const STATUS_FG: readonly string[] = [
  '',
  '#ffffff',
  '#ffffff',
  '#ffffff',
  '#fef08a',
  '#fecaca',
  '#ffffff',
  '#ffffff',
];

interface CachedRiderTagMeta {
  lastUpdatedMs: number;
  selectedSnapshot: string | null;
  isPlayer: boolean;
  isSelected: boolean;
  isTeammate: boolean;
  isLeader: boolean;
  isBreakaway: boolean;
  statusKind: number;
  roleTag: string;
  bibText: string;
  displayName: string;
  jerseyKey: string;
  jerseyMeta: { color: string; strokeColor: string } | null;
  font: string;
  bibPillW: number;
  roleW: number;
  dotBlockW: number;
  statusW: number;
  cardW: number;
  cardH: number;
}

interface CandidateSlot {
  rider: RiderState | null;
  meta: CachedRiderTagMeta | null;
  sx: number;
  sy: number;
  distM: number;
  priority: number;
  alpha: number;
  isPlayer: boolean;
  isSelected: boolean;
  isTeammate: boolean;
  isLeader: boolean;
  isBreakaway: boolean;
  statusKind: number;
  roleTag: string;
  bibText: string;
}

interface PlacedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function extractLastName(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return 'RIDER';
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 12);
  // Handle common European compound surnames (van, de, van der, della, etc.)
  const last = parts[parts.length - 1];
  const prev = parts[parts.length - 2]?.toLowerCase();
  if (
    prev === 'van' ||
    prev === 'de' ||
    prev === 'del' ||
    prev === 'da' ||
    prev === 'di' ||
    prev === 'la' ||
    prev === 'le'
  ) {
    return `${parts[parts.length - 2]} ${last}`.slice(0, 14);
  }
  return last.slice(0, 12);
}

function resolveTeammateRoleTag(rider: RiderState): string {
  const role = rider.teamRole;
  if (role === 'leader') return 'L1';
  if (role === 'secondary-leader') return 'L2';
  if (role === 'third-leader') return 'L3';
  if (role === 'domestique') return 'DOM';
  return 'TEAM';
}

function resolveRiderStatusKind(rider: RiderState, isPlayerOrMate: boolean): number {
  if (rider.isBonked) return STATUS_BONK;
  if (
    (rider.sprintElapsedSeconds ?? 0) > 0 ||
    (Boolean(rider.contestingBannerId) && (rider.power || 0) >= (rider.criticalPower || 300) * 1.2)
  ) {
    return STATUS_SPRINT;
  }
  if (
    rider.targetRole === 'bridge' ||
    rider.targetRole === 'follow-attack' ||
    (rider.chaseCommitTimer ?? 0) > 0 ||
    (rider.chaseStatus &&
      rider.chaseStatus !== 'IDLE' &&
      rider.chaseStatus !== 'PEELING_OFF')
  ) {
    return STATUS_CHASE;
  }
  if (
    (rider.targetRole === 'attack' || (rider.attackCommitTimer ?? 0) > 0) &&
    !rider.isMovingUp
  ) {
    return STATUS_ATTACK;
  }
  if (
    rider.isMovingUp ||
    (rider.sprintTrainStatus === 'FORMING_TRAIN' &&
      typeof rider.sprintTrainTargetZ === 'number' &&
      rider.sprintTrainTargetZ > rider.distance + 1.2)
  ) {
    return STATUS_MOVING_UP;
  }
  if (rider.pacelinePhase === 'pulling') {
    return STATUS_PULLING;
  }
  if (isPlayerOrMate && rider.pacelinePhase === 'rotating-off') {
    return STATUS_ROTATING;
  }
  return STATUS_NONE;
}

export function resolveRiderStatusLabel(
  rider: RiderState,
  isPlayerOrMate = false
): string {
  return STATUS_LABELS[resolveRiderStatusKind(rider, isPlayerOrMate)] ?? '';
}

/**
 * Minimal 3D HUD tag eligibility policy: since every rider's team name, surname, and twin UCI
 * race bibs are printed directly on their 3D jersey back, floating tags stay reserved strictly
 * for high-signal riders (active player/camera focus, squad teammates, classification jersey
 * wearers, and riders actively pulling, attacking, sprinting, rotating, or bonking).
 */
export function shouldShowMinimalRiderTag(
  rider: RiderState,
  selectedRiderId: string | null | undefined,
  cameraMode: CameraMode3D = 'chase'
): boolean {
  const isPlayer = Boolean(rider.isPlayer);
  const isSelected = Boolean(selectedRiderId && rider.id === selectedRiderId);
  const isPrimary = isPlayer || isSelected;
  const isActiveCameraRider = selectedRiderId ? isSelected : isPlayer;

  if (cameraMode === 'first-person' && isActiveCameraRider) {
    return false;
  }
  if (isPrimary) return true;
  const isTeammate = Boolean(rider.isUserTeam && !isPlayer);
  if (isTeammate) return true;
  if (rider.activeJersey) return true;
  return resolveRiderStatusKind(rider, false) !== STATUS_NONE;
}

/**
 * Lightweight 2D Canvas HUD overlay stacked directly over the WebGL 3D canvas:
 * projects crisp retro rider name tags, status badges (YOU / PULLING / ATTACK / SPRINT),
 * teammate/leader highlights, and upcoming arch approach callouts with strict AABB overlap culling
 * and zero per-frame DOM or heap allocations.
 */
export class OverlayHud3D {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private cssWidth = 960;
  private cssHeight = 540;
  private dpr = 1;
  private disposed = false;
  private hadDrawnContent = true;

  // Pre-allocated pools & scratch Vector3 objects (zero per-frame heap churn)
  private readonly candidates: CandidateSlot[] = [];
  private readonly order = new Int32Array(MAX_CANDIDATES);
  private readonly placed: PlacedRect[] = [];
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpDebugFrame = createRoadFrame3D();
  private readonly tmpDebugProj = new THREE.Vector3();
  private readonly debugGroupMemberSet = new Set<string>();
  private readonly breakawayRiderSet = new Set<string>();

  // Read-mostly text & width caches + throttled per-rider tag metadata (~10 Hz content refresh)
  private readonly lastNameCache = new Map<string, string>();
  private readonly playerNameCache = new Map<string, string>();
  private readonly bibTextCache = new Map<number, string>();
  private readonly widthCache = new Map<string, number>();
  private readonly tagMetaCache = new Map<string, CachedRiderTagMeta>();

  constructor() {
    for (let i = 0; i < MAX_CANDIDATES; i++) {
      this.candidates.push({
        rider: null,
        meta: null,
        sx: 0,
        sy: 0,
        distM: 0,
        priority: 0,
        alpha: 1,
        isPlayer: false,
        isSelected: false,
        isTeammate: false,
        isLeader: false,
        isBreakaway: false,
        statusKind: STATUS_NONE,
        roleTag: '',
        bibText: '',
      });
    }
    for (let i = 0; i < MAX_PLACED_RECTS; i++) {
      this.placed.push({ x: 0, y: 0, w: 0, h: 0 });
    }
  }

  public mount(canvas: HTMLCanvasElement | null): void {
    if (this.disposed) return;
    if (this.canvas === canvas) return;
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    if (canvas) {
      this.applyCanvasResolution();
    }
  }

  public resize(width: number, height: number, dpr = 1): void {
    this.cssWidth = Math.max(1, Math.round(width));
    this.cssHeight = Math.max(1, Math.round(height));
    this.dpr = clamp(Number.isFinite(dpr) ? dpr : 1, 1, 1.25);
    this.hadDrawnContent = true;
    this.applyCanvasResolution();
  }

  public clear(): void {
    if (!this.ctx || !this.canvas) return;
    if (!this.hadDrawnContent) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.hadDrawnContent = false;
  }

  public render(
    camera: THREE.PerspectiveCamera,
    riders: readonly RiderHeadAnchor3D[],
    riderCount: number,
    playerState: RiderState | null,
    archMarkers: readonly ArchMarker3D[],
    options?: OverlayHud3DOptions,
    paceCarAnchor?: Readonly<PaceCarHudAnchor3D> | null
  ): void {
    if (this.disposed || !this.ctx || !this.canvas) return;

    const showTags = options?.enabled !== false;
    const showPacelineDebug = Boolean(options?.pacelineDebug);
    if (!showTags && !showPacelineDebug) {
      this.clear();
      return;
    }

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    this.hadDrawnContent = true;

    if (!showTags && showPacelineDebug) {
      this.renderPacelineDebugOverlay(ctx, camera, riders, riderCount, playerState, options);
      ctx.globalAlpha = 1.0;
      return;
    }

    const w = this.cssWidth;
    const h = this.cssHeight;
    const camPos = camera.position;
    camera.getWorldDirection(this.tmpCamFwd);
    const fwdX = this.tmpCamFwd.x;
    const fwdY = this.tmpCamFwd.y;
    const fwdZ = this.tmpCamFwd.z;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const selectedId = options?.selectedRiderId ?? null;
    const cameraMode = options?.cameraMode ?? 'chase';
    const isFirstPerson = cameraMode === 'first-person';
    const isHelicopter = cameraMode === 'helicopter';
    const baseMaxDist = isHelicopter ? MAX_TAG_DIST_HELI_M : MAX_TAG_DIST_M;
    const primaryMaxDist = isHelicopter ? MAX_PLAYER_TAG_DIST_HELI_M : MAX_PLAYER_TAG_DIST_M;
    const fadeStartDist = isHelicopter ? HELI_FADE_START_DIST_M : FADE_START_DIST_M;
    const fadeEndDist = isHelicopter ? HELI_FADE_END_DIST_M : FADE_END_DIST_M;

    const maxVisibleTags =
      typeof options?.maxVisibleNameTags === 'number' &&
      Number.isFinite(options.maxVisibleNameTags) &&
      options.maxVisibleNameTags >= 0
        ? Math.floor(options.maxVisibleNameTags)
        : MAX_VISIBLE_RIDER_TAGS;

    // Identify Group 1 breakaway riders ahead of a larger chasing pack (zero per-frame alloc)
    this.breakawayRiderSet.clear();
    const groups = options?.groups;
    const leadGroupLeaderId = groups && groups.length > 0 ? groups[0].leaderId : null;
    if (groups && groups.length > 1) {
      const g0 = groups[0];
      let largestGroupSize = g0.riderIds.length;
      for (let gi = 1; gi < groups.length; gi++) {
        if (groups[gi].riderIds.length > largestGroupSize) {
          largestGroupSize = groups[gi].riderIds.length;
        }
      }
      if (g0.riderIds.length < largestGroupSize || g0.riderIds.length <= 16) {
        for (let ri = 0; ri < g0.riderIds.length; ri++) {
          this.breakawayRiderSet.add(g0.riderIds[ri]);
        }
      }
    }

    // 1. Distance + behind-camera cull BEFORE Vector3.project, then score display priority
    const limit = maxVisibleTags > 0 ? Math.min(riderCount, riders.length, MAX_CANDIDATES) : 0;
    let candCount = 0;

    for (let i = 0; i < limit; i++) {
      const anchor = riders[i];
      const rider = anchor.rider;
      if (!rider) continue;

      const isPlayer = Boolean(rider.isPlayer);
      const isSelected = Boolean(selectedId && rider.id === selectedId);
      const isPrimary = isPlayer || isSelected;
      const isActiveCameraRider = selectedId ? isSelected : isPlayer;

      // In first-person view, suppress the active rider's own tag while keeping key rivals & teammates visible
      if (isFirstPerson && isActiveCameraRider) continue;

      const dx = anchor.x - camPos.x;
      const dy = anchor.y - camPos.y;
      const dz = anchor.z - camPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const maxDist = isPrimary ? primaryMaxDist : baseMaxDist;
      if (distSq > maxDist * maxDist) continue;

      // Reject riders behind the camera before paying 4x4 matrix projection cost
      if (dx * fwdX + dy * fwdY + dz * fwdZ <= BEHIND_CAMERA_DOT_MARGIN) continue;

      const isTeammate = Boolean(rider.isUserTeam && !isPlayer);
      const isLeader = Boolean(rider.activeJersey);
      const isBreakaway = this.breakawayRiderSet.has(rider.id);

      const meta = this.getOrRefreshTagMeta(
        ctx,
        rider,
        selectedId,
        isPlayer,
        isSelected,
        isTeammate,
        isLeader,
        isBreakaway,
        nowMs
      );
      const statusKind = meta.statusKind;

      // Minimal HUD policy: regular pack riders are read straight off their 3D jersey back
      if (!isPrimary && !isTeammate && !isLeader && !isBreakaway && statusKind === STATUS_NONE) {
        continue;
      }

      this.tmpProj.set(anchor.x, anchor.y, anchor.z).project(camera);
      // Discard riders outside normalized clip depth
      if (this.tmpProj.z > 1 || this.tmpProj.z < -1) continue;

      const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
      const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
      if (sx < -60 || sx > w + 60 || sy < 16 || sy > h + 20) continue;

      const distM = Math.sqrt(distSq);
      const isHighSignal =
        statusKind === STATUS_ATTACK ||
        statusKind === STATUS_SPRINT ||
        statusKind === STATUS_CHASE;

      let priority = 100;
      if (isPrimary) {
        priority = 1000;
      } else if (isTeammate) {
        priority =
          700 +
          (statusKind !== STATUS_NONE ? 40 : 0) +
          (rider.teamRole === 'leader' ? 10 : 0);
      } else if (isLeader) {
        priority =
          560 +
          (rider.activeJersey === 'gc' ? 20 : 0) +
          (isHighSignal ? 30 : 0);
      } else if (isBreakaway) {
        priority =
          540 +
          (leadGroupLeaderId === rider.id ? 15 : 0) +
          (isHighSignal ? 25 : 0);
      } else if (isHighSignal) {
        priority = 500;
      } else if (statusKind === STATUS_PULLING || statusKind === STATUS_MOVING_UP) {
        priority = 300;
      }

      // Softly fade alpha with distance; keep active player crisp at 1.0
      let alpha = 1.0;
      if (!isPrimary && distM > fadeStartDist) {
        const fadeT = clamp(
          (distM - fadeStartDist) / (fadeEndDist - fadeStartDist),
          0,
          1
        );
        alpha = 1.0 - fadeT * (1.0 - MIN_FADE_ALPHA);
      }

      const slot = this.candidates[candCount];
      slot.rider = rider;
      slot.meta = meta;
      slot.sx = sx;
      slot.sy = sy;
      slot.distM = distM;
      slot.priority = priority;
      slot.alpha = alpha;
      slot.isPlayer = isPlayer;
      slot.isSelected = isSelected;
      slot.isTeammate = isTeammate;
      slot.isLeader = isLeader;
      slot.isBreakaway = isBreakaway;
      slot.statusKind = statusKind;
      slot.roleTag = meta.roleTag;
      slot.bibText = meta.bibText;
      this.order[candCount] = candCount;
      candCount++;
    }

    // 2. Zero-allocation insertion sort: higher priority first, then closer distance ascending
    for (let i = 1; i < candCount; i++) {
      const keyIdx = this.order[i];
      const key = this.candidates[keyIdx];
      let j = i - 1;
      while (j >= 0) {
        const prev = this.candidates[this.order[j]];
        const shouldSwap =
          key.priority > prev.priority ||
          (key.priority === prev.priority && key.distM < prev.distM);
        if (!shouldSwap) break;
        this.order[j + 1] = this.order[j];
        j--;
      }
      this.order[j + 1] = keyIdx;
    }

    // 2b. Project and draw Official Commissaire Pace Car badge first so rider tags never collide with it
    let placedCount = 0;
    let drawnRiders = 0;
    ctx.textBaseline = 'middle';

    if (paceCarAnchor && paceCarAnchor.visible && paceCarAnchor.fadeAlpha > 0.02) {
      const dx = paceCarAnchor.x - camPos.x;
      const dy = paceCarAnchor.y - camPos.y;
      const dz = paceCarAnchor.z - camPos.z;
      const maxPaceDist = isHelicopter ? 220 : 140;
      if (
        dx * dx + dy * dy + dz * dz <= maxPaceDist * maxPaceDist &&
        dx * fwdX + dy * fwdY + dz * fwdZ > BEHIND_CAMERA_DOT_MARGIN
      ) {
        this.tmpProj.set(paceCarAnchor.x, paceCarAnchor.y, paceCarAnchor.z).project(camera);
        if (this.tmpProj.z <= 1 && this.tmpProj.z >= -1) {
          const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
          const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
          if (sx >= -60 && sx <= w + 60 && sy >= 14 && sy <= h + 20) {
            const tagText = paceCarAnchor.active
              ? `PACE CAR · ${Math.round(paceCarAnchor.powerWatts)}W`
              : 'KM 0 · LIVE!';
            const textW = this.measureCached(ctx, FONT_PILL, tagText);
            const pillW = Math.ceil(Math.max(80, textW + 14));
            const pillH = 14;
            const pointerH = 4;
            const px = Math.round(clamp(sx - pillW * 0.5, 4, Math.max(4, w - pillW - 4)));
            const py = Math.round(sy - pillH - pointerH);

            if (placedCount < MAX_PLACED_RECTS) {
              const rect = this.placed[placedCount++];
              rect.x = px - RECT_PAD_PX;
              rect.y = py - RECT_PAD_PX;
              rect.w = pillW + RECT_PAD_PX * 2;
              rect.h = pillH + pointerH + RECT_PAD_PX * 2;
            }

            ctx.globalAlpha = paceCarAnchor.fadeAlpha;
            ctx.fillStyle = paceCarAnchor.active
              ? 'rgba(15, 23, 42, 0.88)'
              : 'rgba(185, 28, 28, 0.92)';
            ctx.strokeStyle = paceCarAnchor.active ? '#f59e0b' : '#fef08a';
            ctx.lineWidth = 1.25;
            ctx.fillRect(px, py, pillW, pillH);
            ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);

            ctx.font = FONT_PILL;
            ctx.fillStyle = '#fef08a';
            ctx.textAlign = 'center';
            ctx.fillText(tagText, px + pillW * 0.5, py + pillH * 0.5 + 0.5);

            const tipX = Math.round(clamp(sx, px + 5, px + pillW - 5));
            const baseY = py + pillH;
            ctx.fillStyle = paceCarAnchor.active ? '#f59e0b' : '#fef08a';
            ctx.beginPath();
            ctx.moveTo(tipX - 3.5, baseY);
            ctx.lineTo(tipX + 3.5, baseY);
            ctx.lineTo(tipX, baseY + 3.5);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = 1.0;
          }
        }
      }
    }

    // 3. Place and draw up to maxVisibleTags with strict AABB overlap culling (positions update every frame; text meta is cached ~10 Hz)
    for (let i = 0; i < candCount && drawnRiders < maxVisibleTags; i++) {
      const c = this.candidates[this.order[i]];
      const meta = c.meta!;
      const isPrimary = c.isPlayer || c.isSelected;
      const cardH = meta.cardH;
      const cardW = meta.cardW;

      const hasStatus = c.statusKind !== STATUS_NONE;
      const statusH = hasStatus ? 12 : 0;
      const statusGap = hasStatus ? 2 : 0;
      const pointerH = isPrimary ? 4 : 0;

      const totalH = cardH + statusH + statusGap + pointerH;
      const baseX = Math.round(c.sx - cardW * 0.5);
      // Anchor tightly just 2px above the rider's actual animated helmet crown
      let cardY = Math.round(c.sy - cardH - pointerH - 2);
      let boxTopY = cardY - statusH - statusGap;

      // Clamp gently inside viewport horizontal margins so tags don't clip off-edge
      const clampedX = clamp(baseX, 4, Math.max(4, w - cardW - 4));

      let collides = this.overlapsAny(
        clampedX - RECT_PAD_PX,
        boxTopY - RECT_PAD_PX,
        cardW + RECT_PAD_PX * 2,
        totalH + RECT_PAD_PX * 2,
        placedCount
      );

      if (collides) {
        if (isPrimary) {
          // Gently nudge upward once strictly for the active primary rider so rivals never stack into the sky
          const nudgedCardY = cardY - NUDGE_UP_PX;
          const nudgedTopY = boxTopY - NUDGE_UP_PX;
          cardY = nudgedCardY;
          boxTopY = nudgedTopY;
          collides = false;
        }
      }

      if (collides) continue;

      if (placedCount < MAX_PLACED_RECTS) {
        const rect = this.placed[placedCount++];
        rect.x = clampedX - RECT_PAD_PX;
        rect.y = boxTopY - RECT_PAD_PX;
        rect.w = cardW + RECT_PAD_PX * 2;
        rect.h = totalH + RECT_PAD_PX * 2;
      }

      this.drawRiderTag(
        ctx,
        c,
        meta,
        clampedX,
        cardY
      );
      drawnRiders++;
    }

    // 4. Optional crisp upcoming arch distance callout (KOM / Sprint / 1 KM / Finish 55m–240m ahead)
    if (archMarkers.length > 0 && playerState) {
      const playerDistM = playerState.distance;
      for (let i = 0; i < archMarkers.length && placedCount < MAX_PLACED_RECTS; i++) {
        const arch = archMarkers[i];
        if (arch.kind === 'start') continue;
        const aheadM = arch.distM - playerDistM;
        if (aheadM < 55 || aheadM > 240) continue;

        const adx = arch.worldX - camPos.x;
        const ady = arch.worldY - camPos.y;
        const adz = arch.worldZ - camPos.z;
        if (adx * fwdX + ady * fwdY + adz * fwdZ <= BEHIND_CAMERA_DOT_MARGIN) continue;

        this.tmpProj.set(arch.worldX, arch.worldY, arch.worldZ).project(camera);
        if (this.tmpProj.z > 1 || this.tmpProj.z < -1) continue;

        const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
        const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
        if (sx < 40 || sx > w - 40 || sy < 52 || sy > h * 0.65) continue;

        const roundedM = Math.max(50, Math.round(aheadM / 10) * 10);
        const tagText = `${arch.label} · ${roundedM}m`;
        const textW = this.measureCached(ctx, FONT_PILL, tagText);
        const pillW = Math.ceil(textW + 12);
        const pillH = 14;
        const px = Math.round(clamp(sx - pillW * 0.5, 6, Math.max(6, w - pillW - 6)));
        const py = Math.round(sy - pillH - 4);

        if (
          this.overlapsAny(
            px - RECT_PAD_PX,
            py - RECT_PAD_PX,
            pillW + RECT_PAD_PX * 2,
            pillH + RECT_PAD_PX * 2,
            placedCount
          )
        ) {
          continue;
        }

        const rect = this.placed[placedCount++];
        rect.x = px - RECT_PAD_PX;
        rect.y = py - RECT_PAD_PX;
        rect.w = pillW + RECT_PAD_PX * 2;
        rect.h = pillH + RECT_PAD_PX * 2;

        const borderCol =
          arch.kind === 'finish'
            ? '#fde047'
            : arch.kind === 'flamme-rouge' || arch.kind === 'kom'
            ? '#ef4444'
            : '#10b981';

        ctx.globalAlpha = 0.88;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fillRect(px, py, pillW, pillH);
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);

        ctx.font = FONT_PILL;
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.fillText(tagText, px + pillW * 0.5, py + pillH * 0.5 + 0.5);
      }
    }

    if (showPacelineDebug) {
      this.renderPacelineDebugOverlay(ctx, camera, riders, riderCount, playerState, options);
    }

    ctx.globalAlpha = 1.0;
  }

  private renderPacelineDebugOverlay(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    riders: readonly RiderHeadAnchor3D[],
    riderCount: number,
    playerState: RiderState | null,
    options?: OverlayHud3DOptions
  ): void {
    const groups = options?.groups;
    if (!groups || groups.length === 0) return;

    const selectedId = options?.selectedRiderId ?? playerState?.id ?? null;
    let focusGroup: PelotonGroup | null = null;
    if (selectedId) {
      for (let i = 0; i < groups.length; i++) {
        if (groups[i].riderIds.includes(selectedId)) {
          focusGroup = groups[i];
          break;
        }
      }
    }
    if (!focusGroup) {
      for (let i = 0; i < groups.length; i++) {
        if (groups[i].pacelineState) {
          focusGroup = groups[i];
          break;
        }
      }
    }
    if (!focusGroup) return;

    const pl = focusGroup.pacelineState;
    const w = this.cssWidth;
    const h = this.cssHeight;
    const camPos = camera.position;
    const spline = options?.courseSpline ?? null;

    this.debugGroupMemberSet.clear();
    for (let i = 0; i < focusGroup.riderIds.length; i++) {
      this.debugGroupMemberSet.add(focusGroup.riderIds[i]);
    }

    // 1. Project straight parallel still-air workingLane & dropBackLane ribbons onto the road surface
    if (pl && spline) {
      const centerDistM =
        playerState && this.debugGroupMemberSet.has(playerState.id)
          ? playerState.distance
          : focusGroup.leadDistance;
      const workingLaneM = pl.workingLaneM ?? 0;
      const dropBackLaneM = pl.dropBackLaneM ?? -1.17;

      this.drawDebugRoadLaneRibbon(
        ctx,
        camera,
        spline,
        centerDistM - 22,
        centerDistM + 34,
        workingLaneM,
        'rgba(16, 185, 129, 0.88)',
        false,
        'WORK',
        w,
        h
      );
      this.drawDebugRoadLaneRibbon(
        ctx,
        camera,
        spline,
        centerDistM - 22,
        centerDistM + 34,
        dropBackLaneM,
        'rgba(245, 158, 11, 0.88)',
        true,
        'DROP',
        w,
        h
      );
    }

    // 2. Per-rider paceline state & queue position pills for riders in the focused group
    const limit = Math.min(riderCount, riders.length, MAX_CANDIDATES);
    const maxDebugDistSq = 120 * 120;
    camera.getWorldDirection(this.tmpCamFwd);
    const fwdX = this.tmpCamFwd.x;
    const fwdY = this.tmpCamFwd.y;
    const fwdZ = this.tmpCamFwd.z;
    ctx.textBaseline = 'middle';

    for (let i = 0; i < limit; i++) {
      const anchor = riders[i];
      const rider = anchor.rider;
      if (!rider || !this.debugGroupMemberSet.has(rider.id)) continue;

      const dx = anchor.x - camPos.x;
      const dy = anchor.y - camPos.y;
      const dz = anchor.z - camPos.z;
      if (dx * dx + dy * dy + dz * dz > maxDebugDistSq) continue;
      if (dx * fwdX + dy * fwdY + dz * fwdZ <= BEHIND_CAMERA_DOT_MARGIN) continue;

      this.tmpDebugProj.set(anchor.x, anchor.y, anchor.z).project(camera);
      if (this.tmpDebugProj.z > 1 || this.tmpDebugProj.z < -1) continue;

      const sx = (this.tmpDebugProj.x * 0.5 + 0.5) * w;
      const sy = (-this.tmpDebugProj.y * 0.5 + 0.5) * h;
      if (sx < -40 || sx > w + 40 || sy < 24 || sy > h + 16) continue;

      const state: RiderPacelineState = rider.pacelineState ?? 'SOLO';
      const qIdx = rider.pacelineQueueIndex ?? -1;
      let label: string;
      let bg: string;
      let fg: string;

      if (state === 'PULLING') {
        label = 'W0 PULL';
        bg = '#10b981';
        fg = '#022c22';
      } else if (state === 'SWINGING_OFF') {
        label = 'SWING';
        bg = '#f59e0b';
        fg = '#451a03';
      } else if (state === 'DRIFTING_BACK') {
        label = 'DRIFT';
        bg = '#fb923c';
        fg = '#431407';
      } else if (state === 'REJOINING') {
        label = 'REJOIN';
        bg = '#38bdf8';
        fg = '#082f49';
      } else if (state === 'DRAFTING') {
        label = qIdx >= 0 ? `W${qIdx} DRAFT` : 'DRAFT';
        bg = 'rgba(14, 165, 233, 0.9)';
        fg = '#f0f9ff';
      } else if (state === 'SITTING_IN') {
        label = qIdx >= 0 ? `S${qIdx} SIT` : 'SIT';
        bg = 'rgba(100, 116, 139, 0.9)';
        fg = '#f8fafc';
      } else if (state === 'MOVING_UP') {
        label = 'MOVING UP';
        bg = '#0284c7';
        fg = '#ffffff';
      } else if (state === 'CHASING') {
        label = 'CHASE';
        bg = '#d97706';
        fg = '#ffffff';
      } else if (state === 'ATTACKING') {
        label = 'ATTACK';
        bg = '#ef4444';
        fg = '#ffffff';
      } else {
        label = 'SOLO';
        bg = 'rgba(71, 85, 105, 0.85)';
        fg = '#e2e8f0';
      }

      const textW = this.measureCached(ctx, FONT_PILL, label);
      const pillW = Math.ceil(textW + 10);
      const pillH = 13;
      const px = Math.round(clamp(sx - pillW * 0.5, 4, Math.max(4, w - pillW - 4)));
      const py = Math.round(sy - 36);

      ctx.globalAlpha = 0.92;
      ctx.fillStyle = bg;
      ctx.fillRect(px, py, pillW, pillH);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);

      ctx.font = FONT_PILL;
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.fillText(label, px + pillW * 0.5, py + pillH * 0.5 + 0.5);
    }

    // 3. Compact top-center Paceline Mode, Target Speed, Harmony & Queue summary banner
    const mode = pl?.mode ?? 'SINGLE_PACELINE';
    const modeLabel = mode === 'THROUGH_AND_OFF' ? 'THROUGH-AND-OFF' : 'SINGLE PACELINE';
    const targetKph = ((pl?.groupTargetSpeedMps ?? focusGroup.avgSpeed) * 3.6).toFixed(1);
    const harmonyPct = Math.round(focusGroup.harmony ?? 100);
    const urgencyPct = Math.round((pl?.urgency ?? 0) * 100);
    const workCount = pl?.workingQueue?.length ?? 0;
    const sitCount = pl?.sitInQueue?.length ?? 0;
    const dropCount = pl?.droppingIds?.length ?? 0;
    const hesitation = pl?.pullThroughHesitationSec ?? 0;

    const summaryText =
      `${modeLabel}  |  ${targetKph} km/h  |  HARM ${harmonyPct}%  |  URG ${urgencyPct}%  |  W:${workCount} S:${sitCount} D:${dropCount}` +
      (hesitation > 0.05 ? `  |  HES ${hesitation.toFixed(1)}s` : '');

    ctx.globalAlpha = 0.94;
    ctx.font = FONT_PLAYER;
    const bannerTextW = ctx.measureText(summaryText).width;
    const bannerW = Math.min(w - 24, Math.ceil(bannerTextW + 22));
    const bannerH = 22;
    const bx = Math.round((w - bannerW) * 0.5);
    const by = 128;

    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.fillRect(bx, by, bannerW, bannerH);
    ctx.strokeStyle = mode === 'THROUGH_AND_OFF' ? '#10b981' : '#38bdf8';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(bx + 0.5, by + 0.5, bannerW - 1, bannerH - 1);

    ctx.fillStyle = mode === 'THROUGH_AND_OFF' ? '#6ee7b7' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.fillText(summaryText, bx + bannerW * 0.5, by + bannerH * 0.5 + 0.5);
    ctx.globalAlpha = 1.0;
  }

  private drawDebugRoadLaneRibbon(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    spline: CourseSpline3D,
    startDistM: number,
    endDistM: number,
    laneM: number,
    strokeColor: string,
    dashed: boolean,
    label: string,
    w: number,
    h: number
  ): void {
    const stepM = 2;
    const totalLen = spline.totalDistanceM;
    const clampedStart = Math.max(0, startDistM);
    const clampedEnd = Math.min(totalLen, endDistM);
    if (clampedEnd <= clampedStart + 1) return;

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.4;
    if (dashed) {
      ctx.setLineDash([7, 5]);
    }
    ctx.beginPath();

    let started = false;
    let labelX = 0;
    let labelY = 0;
    let hasLabelPos = false;
    const labelTargetDist = clampedStart + (clampedEnd - clampedStart) * 0.58;

    for (let d = clampedStart; d <= clampedEnd; d += stepM) {
      spline.sampleRoadFrame(d, laneM, this.tmpDebugFrame);
      this.tmpDebugProj
        .set(
          this.tmpDebugFrame.position.x,
          this.tmpDebugFrame.position.y + 0.08,
          this.tmpDebugFrame.position.z
        )
        .project(camera);

      if (this.tmpDebugProj.z < -1 || this.tmpDebugProj.z > 1) {
        started = false;
        continue;
      }

      const sx = (this.tmpDebugProj.x * 0.5 + 0.5) * w;
      const sy = (-this.tmpDebugProj.y * 0.5 + 0.5) * h;

      if (!started) {
        ctx.moveTo(sx, sy);
        started = true;
      } else {
        ctx.lineTo(sx, sy);
      }

      if (!hasLabelPos && d >= labelTargetDist && sx > 32 && sx < w - 32 && sy > 48 && sy < h - 24) {
        labelX = sx;
        labelY = sy;
        hasLabelPos = true;
      }
    }

    ctx.stroke();
    ctx.setLineDash([]);

    if (hasLabelPos) {
      const tw = this.measureCached(ctx, FONT_PILL, label);
      const pw = Math.ceil(tw + 8);
      const ph = 12;
      const lx = Math.round(labelX - pw * 0.5);
      const ly = Math.round(labelY - ph * 0.5);
      ctx.fillStyle = 'rgba(2, 6, 23, 0.84)';
      ctx.fillRect(lx, ly, pw, ph);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, pw - 1, ph - 1);
      ctx.font = FONT_PILL;
      ctx.fillStyle = strokeColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + pw * 0.5, ly + ph * 0.5 + 0.5);
    }

    ctx.restore();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    for (let i = 0; i < this.candidates.length; i++) {
      this.candidates[i].rider = null;
      this.candidates[i].meta = null;
    }
    this.lastNameCache.clear();
    this.playerNameCache.clear();
    this.bibTextCache.clear();
    this.widthCache.clear();
    this.tagMetaCache.clear();
    this.breakawayRiderSet.clear();
    this.debugGroupMemberSet.clear();
    this.ctx = null;
    this.canvas = null;
  }

  private applyCanvasResolution(): void {
    if (!this.canvas) return;
    const targetW = Math.max(1, Math.round(this.cssWidth * this.dpr));
    const targetH = Math.max(1, Math.round(this.cssHeight * this.dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  private getLastName(fullName: string): string {
    let cached = this.lastNameCache.get(fullName);
    if (cached === undefined) {
      cached = extractLastName(fullName);
      this.lastNameCache.set(fullName, cached);
    }
    return cached;
  }

  private getPlayerDisplayName(fullName: string): string {
    let cached = this.playerNameCache.get(fullName);
    if (cached === undefined) {
      cached = `${this.getLastName(fullName)} (YOU)`;
      this.playerNameCache.set(fullName, cached);
    }
    return cached;
  }

  private getBibText(bib: number): string {
    const safeBib = Number.isFinite(bib) && bib > 0 ? Math.round(bib) : 0;
    if (safeBib <= 0) return '';
    let cached = this.bibTextCache.get(safeBib);
    if (cached === undefined) {
      cached = String(safeBib);
      this.bibTextCache.set(safeBib, cached);
    }
    return cached;
  }

  private measureCached(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}|${text}`;
    let w = this.widthCache.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      this.widthCache.set(key, w);
    }
    return w;
  }

  /**
   * Throttles per-rider tag text, badge, and pixel-width recomputation (~10.5 Hz / 95 ms)
   * separately from 60 Hz 3D->2D coordinate projection. Immediately refreshes on camera-target
   * or leader/breakaway tier transitions so discrete user actions never feel stale.
   */
  private getOrRefreshTagMeta(
    ctx: CanvasRenderingContext2D,
    rider: RiderState,
    selectedId: string | null,
    isPlayer: boolean,
    isSelected: boolean,
    isTeammate: boolean,
    isLeader: boolean,
    isBreakaway: boolean,
    nowMs: number
  ): CachedRiderTagMeta {
    const jerseyKey = rider.activeJersey ?? '';
    let meta = this.tagMetaCache.get(rider.id);
    if (
      meta &&
      nowMs - meta.lastUpdatedMs < TAG_TEXT_REFRESH_MS &&
      meta.selectedSnapshot === selectedId &&
      meta.isPlayer === isPlayer &&
      meta.isSelected === isSelected &&
      meta.isTeammate === isTeammate &&
      meta.isLeader === isLeader &&
      meta.isBreakaway === isBreakaway &&
      meta.jerseyKey === jerseyKey
    ) {
      return meta;
    }

    const isPrimary = isPlayer || isSelected;
    const statusKind = resolveRiderStatusKind(rider, isPrimary || isTeammate);
    const roleTag = isTeammate ? resolveTeammateRoleTag(rider) : '';
    const bibText = this.getBibText(rider.bib);
    const displayName = isPlayer
      ? this.getPlayerDisplayName(rider.name)
      : this.getLastName(rider.name);
    const jerseyMeta = rider.activeJersey ? STAGE_RACE_JERSEY_META[rider.activeJersey] : null;
    const font = isPrimary ? FONT_PLAYER : FONT_RIDER;

    const nameW = this.measureCached(ctx, font, displayName);
    const bibPillW = bibText
      ? Math.ceil(Math.max(16, this.measureCached(ctx, FONT_PILL, bibText) + 6))
      : 0;
    const roleW = roleTag ? this.measureCached(ctx, FONT_PILL, roleTag) + 8 : 0;
    const dotBlockW = jerseyMeta ? 10 : 0;
    const statusW =
      statusKind !== STATUS_NONE
        ? Math.ceil(this.measureCached(ctx, FONT_PILL, STATUS_LABELS[statusKind]) + 10)
        : 0;

    const cardH = isPrimary ? 16 : 14;
    const extraPad = (bibPillW > 0 ? bibPillW + 4 : 0) + (roleW > 0 ? roleW + 4 : 0);
    const cardW = Math.ceil(
      Math.max(isPrimary ? 56 : 42, nameW + dotBlockW + extraPad + 10)
    );

    if (!meta) {
      meta = {
        lastUpdatedMs: nowMs,
        selectedSnapshot: selectedId,
        isPlayer,
        isSelected,
        isTeammate,
        isLeader,
        isBreakaway,
        statusKind,
        roleTag,
        bibText,
        displayName,
        jerseyKey,
        jerseyMeta,
        font,
        bibPillW,
        roleW,
        dotBlockW,
        statusW,
        cardW,
        cardH,
      };
      this.tagMetaCache.set(rider.id, meta);
    } else {
      meta.lastUpdatedMs = nowMs;
      meta.selectedSnapshot = selectedId;
      meta.isPlayer = isPlayer;
      meta.isSelected = isSelected;
      meta.isTeammate = isTeammate;
      meta.isLeader = isLeader;
      meta.isBreakaway = isBreakaway;
      meta.statusKind = statusKind;
      meta.roleTag = roleTag;
      meta.bibText = bibText;
      meta.displayName = displayName;
      meta.jerseyKey = jerseyKey;
      meta.jerseyMeta = jerseyMeta;
      meta.font = font;
      meta.bibPillW = bibPillW;
      meta.roleW = roleW;
      meta.dotBlockW = dotBlockW;
      meta.statusW = statusW;
      meta.cardW = cardW;
      meta.cardH = cardH;
    }

    return meta;
  }

  private overlapsAny(x: number, y: number, w: number, h: number, count: number): boolean {
    const x2 = x + w;
    const y2 = y + h;
    for (let i = 0; i < count; i++) {
      const r = this.placed[i];
      if (x < r.x + r.w && x2 > r.x && y < r.y + r.h && y2 > r.y) {
        return true;
      }
    }
    return false;
  }

  private drawRiderTag(
    ctx: CanvasRenderingContext2D,
    c: CandidateSlot,
    meta: CachedRiderTagMeta,
    x: number,
    y: number
  ): void {
    const isPrimary = c.isPlayer || c.isSelected;
    const cardW = meta.cardW;
    const cardH = meta.cardH;
    const jerseyMeta = meta.jerseyMeta;
    const bibPillW = meta.bibPillW;
    const roleW = meta.roleW;
    const dotBlockW = meta.dotBlockW;
    ctx.globalAlpha = c.alpha;

    // 1. Optional live status pill badge directly above the name card
    if (c.statusKind !== STATUS_NONE) {
      const statusText = STATUS_LABELS[c.statusKind];
      const stW = meta.statusW;
      const stH = 12;
      const stX = Math.round(x + (cardW - stW) * 0.5);
      const stY = y - stH - 2;

      ctx.fillStyle = STATUS_BG[c.statusKind];
      ctx.fillRect(stX, stY, stW, stH);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.lineWidth = 1;
      ctx.strokeRect(stX + 0.5, stY + 0.5, stW - 1, stH - 1);

      ctx.font = FONT_PILL;
      ctx.fillStyle = STATUS_FG[c.statusKind];
      ctx.textAlign = 'center';
      ctx.fillText(statusText, stX + stW * 0.5, stY + stH * 0.5 + 0.5);
    }

    // 2. Main retro rider name badge card
    if (isPrimary) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.strokeStyle = c.isPlayer ? '#fbbf24' : '#38bdf8';
      ctx.lineWidth = 1.4;
    } else if (c.isTeammate) {
      ctx.fillStyle = 'rgba(12, 74, 110, 0.88)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.2;
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
      ctx.strokeStyle = jerseyMeta
        ? jerseyMeta.color
        : c.statusKind === STATUS_ATTACK || c.statusKind === STATUS_SPRINT
        ? '#f87171'
        : c.statusKind === STATUS_CHASE
        ? '#f59e0b'
        : c.isBreakaway
        ? '#38bdf8'
        : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = jerseyMeta || c.isBreakaway ? 1.25 : 1;
    }

    ctx.fillRect(x, y, cardW, cardH);
    ctx.strokeRect(x + 0.5, y + 0.5, cardW - 1, cardH - 1);

    let cursorX = x + 4;
    const midY = y + cardH * 0.5 + 0.5;

    // Miniature white UCI paper-bib badge synced with the 3D jersey pocket bibs
    if (c.bibText && bibPillW > 0) {
      const pillH = cardH - 4;
      const pillY = y + 2;
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(cursorX, pillY, bibPillW, pillH);
      ctx.font = FONT_PILL;
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.fillText(c.bibText, cursorX + bibPillW * 0.5, midY);
      cursorX += bibPillW + 4;
    }

    // Optional GC/KOM/Points classification jersey dot
    if (jerseyMeta && dotBlockW > 0) {
      const r = isPrimary ? 3.2 : 2.8;
      const cx = cursorX + r;
      ctx.beginPath();
      ctx.arc(cx, y + cardH * 0.5, r, 0, Math.PI * 2);
      ctx.fillStyle = jerseyMeta.color;
      ctx.fill();
      ctx.strokeStyle = jerseyMeta.strokeColor;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      cursorX += dotBlockW;
    }

    // Optional teammate role tag pill (L1 / DOM / SPR / CLM / BRK)
    if (c.roleTag && roleW > 0) {
      const pillH = cardH - 4;
      const pillY = y + 2;
      const pillInnerW = roleW - 2;
      ctx.fillStyle = c.roleTag === 'L1' || c.roleTag === 'L2' ? '#0284c7' : '#0369a1';
      ctx.fillRect(cursorX, pillY, pillInnerW, pillH);
      ctx.font = FONT_PILL;
      ctx.fillStyle = '#e0f2fe';
      ctx.textAlign = 'center';
      ctx.fillText(c.roleTag, cursorX + pillInnerW * 0.5, midY);
      cursorX += roleW + 2;
    }

    // Rider last name (or LASTNAME (YOU))
    ctx.font = meta.font;
    ctx.fillStyle = c.isPlayer ? '#fde047' : c.isSelected || c.isTeammate ? '#e0f2fe' : '#f8fafc';
    ctx.textAlign = 'left';
    ctx.fillText(meta.displayName, cursorX, midY);

    // 3. Tiny 3px downward pointer tick beneath the active player / selected rider tag
    if (isPrimary) {
      const tipX = Math.round(clamp(c.sx, x + 5, x + cardW - 5));
      const baseY = y + cardH;
      ctx.fillStyle = c.isPlayer ? '#fbbf24' : '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(tipX - 3.5, baseY);
      ctx.lineTo(tipX + 3.5, baseY);
      ctx.lineTo(tipX, baseY + 3.5);
      ctx.closePath();
      ctx.fill();
    }
  }
}
