/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { RiderState } from '../types.ts';
import type { TeamBusCameraPreset } from '../cooldownMode.ts';
import { computeRiderPhysiqueScales, type RiderPhysiqueScales } from '../riderPhysique.ts';
import { extractJerseySurname, formatTeamJerseyShortName } from '../uciBibs.ts';
import { resolveRiderKitColors3D, type RiderKitColors } from './teamKitPalette3d.ts';
import { computePerceivedLuminance } from './jerseyBackAtlas3d.ts';
import {
  BIKE_BB_Y,
  BIKE_BB_Z,
  BIKE_CRANK_LEN_M,
  BIKE_FRONT_HUB_Z,
  BIKE_HUB_Y,
  BIKE_REAR_HUB_Z,
  BIKE_SHOE_BALL_Z_M,
  BIKE_SHOE_SOLE_DROP_Y_M,
  createAeroCranksetGeometry,
  createAeroRoadBikeAccentGeometry,
  createAeroRoadBikeFrameGeometry,
  createDeepSectionWheelGeometry,
  createSculptedAeroHelmetGeometry,
  createSculptedChestBandGeometry,
  createSculptedForearmGeometry,
  createSculptedHeadAndNeckGeometry,
  createSculptedJerseyBackPatchGeometry,
  createSculptedLowerLegGeometry,
  createSculptedPelvisGeometry,
  createSculptedProSockGeometry,
  createSculptedSockAndShoeGeometry,
  createSculptedSunglassesFrameGeometry,
  createSculptedSunglassesLensAndStrapGeometry,
  createSculptedThighGeometry,
  createSculptedTorsoGeometry,
  createSculptedUpperArmGeometry,
} from './cyclistGeometry3d.ts';
import {
  ARM_IK_POLE_X,
  ARM_IK_POLE_Y,
  ARM_IK_POLE_Z,
  computeArmPlaneNormal,
  computeDynamicAnklingRad,
  orientLimbSegment,
  solveArmTwoBoneIK,
  solveLegTwoBoneIK,
} from './pelotonRenderer3d.ts';

export interface TeamBusCooldownUpdateParams {
  dt: number;
  playerCadenceRpm: number;
  playerPowerWatts: number;
  cameraPreset: TeamBusCameraPreset;
  isPaused: boolean;
}

export interface TeamBusSetupParams {
  playerRider: RiderState;
  teammates: RiderState[];
  maxAnisotropy?: number;
}

// Exact metric constants from PelotonRenderer3D so cooldown riders match race riders 1:1
const DEG_TO_RAD = Math.PI / 180;
const SEATED_HIP_Y = 1.096;
const SEATED_HIP_Z = -0.198;
const HIP_SOCKET_FWD_OFFSET_M = 0.015;
const TORSO_LEN_M = 0.505;
const THIGH_LEN_M = 0.452;
const CALF_LEN_M = 0.442;
const UPPER_ARM_LEN_M = 0.340;
const FOREARM_LEN_M = 0.312;
const TRAINER_BIKE_LIFT_Y = 0.024; // Sweat mat + front wheel riser clearance

// Relaxed cooldown recovery posture (hands on tops/hoods, ~34° upright back)
const COOLDOWN_TORSO_PITCH_RAD = 34.0 * DEG_TO_RAD;
const COOLDOWN_HEAD_PITCH_RAD = -0.05;
const COOLDOWN_NECK_UP_M = 0.100;
const COOLDOWN_NECK_FWD_M = 0.066;
const COOLDOWN_HAND_X = 0.172;
const COOLDOWN_HAND_Y = 0.916;
const COOLDOWN_HAND_Z = 0.532;

const UP_Y = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const LEG_LATERAL_AXIS = new THREE.Vector3(-1, 0, 0);

// Module-scoped zero-GC scratch vectors/quaternions for camera & per-frame IK
const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();
const _camCurrentLook = new THREE.Vector3();
const _vHipCenter = new THREE.Vector3();
const _vHip = new THREE.Vector3();
const _vKnee = new THREE.Vector3();
const _vCalfMid = new THREE.Vector3();
const _vAnkle = new THREE.Vector3();
const _vShoulder = new THREE.Vector3();
const _vElbow = new THREE.Vector3();
const _vHand = new THREE.Vector3();
const _vArmPole = new THREE.Vector3();
const _vArmPlaneNormal = new THREE.Vector3();
const _vCollarSocket = new THREE.Vector3();
const _vHeadOffset = new THREE.Vector3();
const _vHeadCenter = new THREE.Vector3();
const _vTorsoDir = new THREE.Vector3();
const _vTorsoRight = new THREE.Vector3();
const _vTorsoAnt = new THREE.Vector3();
const _vPelvisUp = new THREE.Vector3();
const _qTorso = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qPelvis = new THREE.Quaternion();
const _qHead = new THREE.Quaternion();
const _qHeadYaw = new THREE.Quaternion();
const _qHeadRoll = new THREE.Quaternion();

interface RacePedalerRig {
  group: THREE.Group;
  bikeAssembly: THREE.Group;
  crankMesh: THREE.Mesh;
  flywheelMesh: THREE.Mesh;
  pelvisMesh: THREE.Mesh;
  torsoGroup: THREE.Group;
  headGroup: THREE.Group;
  leftThigh: THREE.Mesh;
  leftCalf: THREE.Mesh;
  leftSock: THREE.Mesh;
  leftShoe: THREE.Mesh;
  rightThigh: THREE.Mesh;
  rightCalf: THREE.Mesh;
  rightSock: THREE.Mesh;
  rightShoe: THREE.Mesh;
  leftUpperArm: THREE.Mesh;
  leftForearm: THREE.Mesh;
  rightUpperArm: THREE.Mesh;
  rightForearm: THREE.Mesh;
  physique: RiderPhysiqueScales;
  pedalAngle: number;
  baseCadenceRpm: number;
  phaseSeed: number;
}

interface StandingRacePersonRig {
  group: THREE.Group;
  headGroup: THREE.Group;
  rightUpperArm: THREE.Mesh;
  rightForearm: THREE.Mesh;
  bidonMesh: THREE.Mesh | null;
  rightShoulderPos: THREE.Vector3;
  armGirthScale: number;
  upperArmLen: number;
  forearmLen: number;
  phaseOffset: number;
}

interface SharedCyclistGeometries {
  bikeFrame: THREE.BufferGeometry;
  bikeAccent: THREE.BufferGeometry;
  crankset: THREE.BufferGeometry;
  wheelWithSpokes: THREE.BufferGeometry;
  pelvis: THREE.BufferGeometry;
  torso: THREE.BufferGeometry;
  chestBand: THREE.BufferGeometry;
  jerseyBackPatch: THREE.BufferGeometry;
  headAndNeck: THREE.BufferGeometry;
  aeroHelmet: THREE.BufferGeometry;
  sunglassesFrame: THREE.BufferGeometry;
  sunglassesLensStrap: THREE.BufferGeometry;
  upperArm: THREE.BufferGeometry;
  forearm: THREE.BufferGeometry;
  thigh: THREE.BufferGeometry;
  lowerLeg: THREE.BufferGeometry;
  proSock: THREE.BufferGeometry;
  shoe: THREE.BufferGeometry;
}

function createBlankKitColors(): RiderKitColors {
  return {
    jersey: new THREE.Color('#eab308'),
    accent: new THREE.Color('#232732'),
    bib: new THREE.Color('#1f242e'),
    helmet: new THREE.Color('#232732'),
    skin: new THREE.Color('#e5b899'),
    sleeve: new THREE.Color('#eab308'),
    sock: new THREE.Color('#eef2f6'),
  };
}

function colorToCssHex(c: THREE.Color): string {
  return `#${c.getHexString()}`;
}

/**
 * Generates a crisp 128x128 jersey-back decal texture matching `JerseyBackAtlas3D`
 * (team short name across shoulders, rider surname across mid-back, twin pinned UCI bibs).
 */
function createSingleJerseyBackTexture(
  rider: RiderState,
  kit: RiderKitColors,
  maxAnisotropy: number
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, S, S);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const jerseyLum = computePerceivedLuminance(kit.jersey);
  const accentLum = computePerceivedLuminance(kit.accent);
  const teamShort = formatTeamJerseyShortName(rider.team, rider.nationality, rider.raceMode);
  const surname = extractJerseySurname(rider.name || 'RIDER');
  const bibText = String(Math.max(1, Math.round(rider.bib || 1)));

  const drawFittedLabel = (
    text: string,
    centerY: number,
    maxW: number,
    startPx: number,
    minPx: number,
    bgLum: number
  ) => {
    const useDarkInk = bgLum > 0.56;
    const fillCol = useDarkInk ? '#0b1120' : '#ffffff';
    const strokeCol = useDarkInk ? 'rgba(255, 255, 255, 0.92)' : 'rgba(9, 13, 24, 0.94)';

    let fontPx = startPx;
    ctx.font = `900 ${fontPx}px "Arial Narrow", "Impact", "Helvetica Neue", system-ui, sans-serif`;
    let measured = ctx.measureText(text).width;
    while (measured > maxW && fontPx > minPx) {
      fontPx -= 1;
      ctx.font = `900 ${fontPx}px "Arial Narrow", "Impact", "Helvetica Neue", system-ui, sans-serif`;
      measured = ctx.measureText(text).width;
    }

    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.6, fontPx * 0.17);
    ctx.strokeStyle = strokeCol;
    ctx.strokeText(text, S * 0.5, centerY, maxW);
    ctx.fillStyle = fillCol;
    ctx.fillText(text, S * 0.5, centerY, maxW);
  };

  drawFittedLabel(teamShort, 20, S - 16, 21, 12, jerseyLum);
  drawFittedLabel(surname, 54, S - 12, 22, 12, accentLum);

  const bibW = 47;
  const bibH = 38;
  const bibY = 79;
  const bibFontPx = bibText.length >= 3 ? 23 : 27;
  for (const bx of [12, S - 12 - bibW]) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(bx, bibY, bibW, bibH);
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx + 1, bibY + 1, bibW - 2, bibH - 2);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(bx + 3, bibY + 3, 2.5, 2.5);
    ctx.fillRect(bx + bibW - 5.5, bibY + 3, 2.5, 2.5);
    ctx.fillRect(bx + 3, bibY + bibH - 5.5, 2.5, 2.5);
    ctx.fillRect(bx + bibW - 5.5, bibY + bibH - 5.5, 2.5, 2.5);
    ctx.font = `900 ${bibFontPx}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif`;
    ctx.fillStyle = '#090d16';
    ctx.fillText(bibText, bx + bibW * 0.5, bibY + bibH * 0.52, bibW - 8);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}

function createBusLiveryTexture(
  teamName: string,
  kit: RiderKitColors,
  maxAnisotropy: number
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 1024;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const primaryHex = colorToCssHex(kit.jersey);
  const accentHex = colorToCssHex(kit.accent);
  const bibHex = colorToCssHex(kit.bib);

  // Base coach paint in team primary color
  ctx.fillStyle = primaryHex;
  ctx.fillRect(0, 0, w, h);

  // Dynamic diagonal rear dark sweep (WorldTour pro coach aesthetic)
  ctx.fillStyle = '#141923';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w * 0.42, 0);
  ctx.lineTo(w * 0.28, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Secondary accent chevron ribbon
  ctx.fillStyle = accentHex;
  ctx.beginPath();
  ctx.moveTo(w * 0.42, 0);
  ctx.lineTo(w * 0.465, 0);
  ctx.lineTo(w * 0.325, h);
  ctx.lineTo(w * 0.28, h);
  ctx.closePath();
  ctx.fill();

  // Lower luggage bay dark skirt band
  ctx.fillStyle = bibHex;
  ctx.fillRect(0, h * 0.74, w, h * 0.26);

  // Subtle horizontal metallic trim stripe
  ctx.fillStyle = '#d4dae4';
  ctx.fillRect(0, h * 0.735, w, 4);

  // Tinted upper passenger window band (with subtle sky reflection)
  const winGrad = ctx.createLinearGradient(0, h * 0.14, 0, h * 0.45);
  winGrad.addColorStop(0, '#1e293b');
  winGrad.addColorStop(0.55, '#0f172a');
  winGrad.addColorStop(1, '#1e293b');
  ctx.fillStyle = winGrad;
  ctx.fillRect(w * 0.05, h * 0.14, w * 0.88, h * 0.28);

  // Window mullions & subtle diagonal sheen
  ctx.strokeStyle = '#090d14';
  ctx.lineWidth = 5;
  for (let i = 1; i <= 6; i++) {
    const x = w * (0.05 + i * 0.125);
    ctx.beginPath();
    ctx.moveTo(x, h * 0.14);
    ctx.lineTo(x, h * 0.42);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.beginPath();
  ctx.moveTo(w * 0.08, h * 0.14);
  ctx.lineTo(w * 0.32, h * 0.14);
  ctx.lineTo(w * 0.24, h * 0.42);
  ctx.lineTo(w * 0.05, h * 0.42);
  ctx.closePath();
  ctx.fill();

  // Bold hexagonal/shield team badge graphic inspired by WorldTour team coaches
  const badgeCx = w * 0.35;
  const badgeCy = h * 0.46;
  ctx.save();
  ctx.fillStyle = primaryHex;
  ctx.strokeStyle = '#11161f';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(badgeCx, badgeCy - 115);
  ctx.lineTo(badgeCx + 115, badgeCy - 55);
  ctx.lineTo(badgeCx + 115, badgeCy + 65);
  ctx.lineTo(badgeCx, badgeCy + 118);
  ctx.lineTo(badgeCx - 115, badgeCy + 65);
  ctx.lineTo(badgeCx - 115, badgeCy - 55);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Inner dark contrast plate inside shield
  ctx.fillStyle = '#121824';
  ctx.fillRect(badgeCx - 92, badgeCy + 4, 184, 62);
  ctx.restore();

  // Team name lettering across the badge & coach flank
  const cleanName = (teamName || 'WORLDTOUR PRO TEAM').toUpperCase();
  const words = cleanName.split(/\s+/).filter(Boolean);
  const topLine = words.slice(0, Math.max(1, Math.ceil(words.length / 2))).join(' ');
  const bottomLine = words.slice(Math.ceil(words.length / 2)).join(' ') || 'CYCLING TEAM';

  // Choose high-contrast ink over primary color
  const lum = 0.299 * kit.jersey.r + 0.587 * kit.jersey.g + 0.114 * kit.jersey.b;
  const inkOnPrimary = lum > 0.45 ? '#111827' : '#f8fafc';

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = inkOnPrimary;
  ctx.font = '900 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(topLine.slice(0, 18), badgeCx, badgeCy - 30, 195);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(bottomLine.slice(0, 20), badgeCx, badgeCy + 36, 170);

  // Secondary wordmark placed cleanly to the right of the open mid-bus door panel (x > 0.72)
  ctx.textAlign = 'left';
  ctx.fillStyle = inkOnPrimary;
  ctx.font = '900 26px system-ui, -apple-system, sans-serif';
  ctx.fillText(cleanName.slice(0, 22), w * 0.73, h * 0.55, w * 0.23);

  ctx.fillStyle = accentHex;
  ctx.fillRect(w * 0.73, h * 0.615, w * 0.19, 5);

  // Luggage bay vertical panel seams
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.lineWidth = 3;
  for (let i = 1; i <= 5; i++) {
    const sx = w * (0.14 + i * 0.14);
    ctx.beginPath();
    ctx.moveTo(sx, h * 0.74);
    ctx.lineTo(sx, h * 0.98);
    ctx.stroke();
  }

  // Side amber marker reflectors
  ctx.fillStyle = '#f59e0b';
  for (const mx of [0.12, 0.46, 0.76, 0.92]) {
    ctx.fillRect(w * mx, h * 0.89, 14, 5);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.max(1, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}

function createAsphaltTexture(maxAnisotropy: number): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#2d333d';
  ctx.fillRect(0, 0, size, size);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6500; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const shade = 36 + Math.floor(rand() * 28);
    ctx.fillStyle = `rgb(${shade},${shade + 3},${shade + 8})`;
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  tex.anisotropy = Math.max(1, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export class TeamBusCooldown3D {
  public readonly root = new THREE.Group();

  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];

  private playerPedaler: RacePedalerRig | null = null;
  private teammatePedaler: RacePedalerRig | null = null;
  private standingTeammates: StandingRacePersonRig[] = [];

  private cameraInitialized = false;
  private currentPreset: TeamBusCameraPreset = 'bus-awning';
  private animClockSec = 0;
  private isBuilt = false;

  constructor() {
    this.root.name = 'TeamBusCooldownDiorama';
    this.root.visible = false;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private makeRaceLambert(color: THREE.Color | number | string): THREE.MeshLambertMaterial {
    return this.trackMat(
      new THREE.MeshLambertMaterial({
        color,
        vertexColors: true,
        flatShading: true,
      })
    );
  }

  private createSharedRaceGeometries(): SharedCyclistGeometries {
    return {
      bikeFrame: this.trackGeo(createAeroRoadBikeFrameGeometry()),
      bikeAccent: this.trackGeo(createAeroRoadBikeAccentGeometry()),
      crankset: this.trackGeo(createAeroCranksetGeometry(BIKE_CRANK_LEN_M)),
      wheelWithSpokes: this.trackGeo(createDeepSectionWheelGeometry({ includeSpokes: true })),
      pelvis: this.trackGeo(createSculptedPelvisGeometry()),
      torso: this.trackGeo(createSculptedTorsoGeometry()),
      chestBand: this.trackGeo(createSculptedChestBandGeometry()),
      jerseyBackPatch: this.trackGeo(createSculptedJerseyBackPatchGeometry()),
      headAndNeck: this.trackGeo(createSculptedHeadAndNeckGeometry()),
      aeroHelmet: this.trackGeo(createSculptedAeroHelmetGeometry()),
      sunglassesFrame: this.trackGeo(createSculptedSunglassesFrameGeometry()),
      sunglassesLensStrap: this.trackGeo(createSculptedSunglassesLensAndStrapGeometry()),
      upperArm: this.trackGeo(createSculptedUpperArmGeometry()),
      forearm: this.trackGeo(createSculptedForearmGeometry()),
      thigh: this.trackGeo(createSculptedThighGeometry()),
      lowerLeg: this.trackGeo(createSculptedLowerLegGeometry()),
      proSock: this.trackGeo(createSculptedProSockGeometry()),
      shoe: this.trackGeo(createSculptedSockAndShoeGeometry()),
    };
  }

  public buildForTeam(params: TeamBusSetupParams): void {
    this.clearDiorama();

    const maxAniso = Math.max(1, params.maxAnisotropy ?? 4);
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(params.playerRider, kit);
    const teamName = params.playerRider.team || 'WorldTour Team';

    // Exact shared race cyclist & road-bike geometries
    const raceGeos = this.createSharedRaceGeometries();
    const sharedBikeFrameMat = this.makeRaceLambert(0xffffff);
    const sharedBikeAccentMat = this.makeRaceLambert(kit.accent);
    const sharedCrankMat = this.makeRaceLambert(0xffffff);
    const sharedWheelMat = this.makeRaceLambert(0xffffff);
    const sharedLensStrapMat = this.makeRaceLambert(0xffffff);

    // Shared materials for coach, trainers, paddock props
    const primaryPaintMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: kit.jersey,
        roughness: 0.36,
        metalness: 0.14,
      })
    );
    const accentMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: kit.accent,
        roughness: 0.42,
        metalness: 0.12,
      })
    );
    const bibMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: kit.bib,
        roughness: 0.65,
        metalness: 0.05,
      })
    );
    const darkMetalMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b2029',
        roughness: 0.35,
        metalness: 0.72,
      })
    );
    const silverMetalMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#cbd5e1',
        roughness: 0.25,
        metalness: 0.85,
      })
    );
    const rubberMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#171a20',
        roughness: 0.88,
        metalness: 0.02,
      })
    );
    const glassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#0f172a',
        roughness: 0.14,
        metalness: 0.55,
      })
    );
    const interiorDarkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#090c12',
        roughness: 0.9,
        metalness: 0.0,
      })
    );

    // Subtle under-awning bounce fill light so rider kits & faces stay crisp in awning shade
    const awningFillLight = new THREE.PointLight('#fff6e8', 2.2, 13, 1.4);
    awningFillLight.position.set(-1.0, 2.85, 1.85);
    this.root.add(awningFillLight);

    // 1. Paddock Ground Asphalt & Painted Parking Line
    const asphaltTex = createAsphaltTexture(maxAniso);
    if (asphaltTex) this.trackTex(asphaltTex);
    const groundMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#b8c0cc',
        map: asphaltTex ?? undefined,
        roughness: 0.92,
        metalness: 0.02,
      })
    );
    const groundMesh = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(140, 140)), groundMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.receiveShadow = true;
    this.root.add(groundMesh);

    const lineMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#d8dee9',
        roughness: 0.82,
        metalness: 0.0,
      })
    );
    const paddockLine = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(34, 0.14)), lineMat);
    paddockLine.rotation.x = -Math.PI / 2;
    paddockLine.position.set(0, 0.008, 3.65);
    paddockLine.receiveShadow = true;
    this.root.add(paddockLine);

    const grassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3f5a36',
        roughness: 0.95,
        metalness: 0.0,
      })
    );
    const rearVerge = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(140, 50)), grassMat);
    rearVerge.rotation.x = -Math.PI / 2;
    rearVerge.position.set(0, 0.004, -31);
    rearVerge.receiveShadow = true;
    this.root.add(rearVerge);

    // 2. Team WorldTour Bus
    const busGroup = this.buildTeamCoach({
      teamName,
      kit,
      maxAniso,
      primaryPaintMat,
      accentMat,
      bibMat,
      darkMetalMat,
      silverMetalMat,
      rubberMat,
      glassMat,
      interiorDarkMat,
    });
    busGroup.position.set(0, 0, -2.15);
    this.root.add(busGroup);

    // 3. Player on Direct-Drive Smart Trainer (exact race cyclist & aero bike model)
    // Bike local +Z is forward, -X is drivetrain; rotation.y = +1.25 aims bike right/front with drivetrain toward camera
    this.playerPedaler = this.buildRaceStationaryTrainerAndRider({
      rider: params.playerRider,
      raceGeos,
      sharedBikeFrameMat,
      sharedBikeAccentMat,
      sharedCrankMat,
      sharedWheelMat,
      sharedLensStrapMat,
      darkMetalMat,
      silverMetalMat,
      rubberMat,
      accentMat,
      maxAniso,
      baseCadenceRpm: 88,
      phaseSeed: 0.4,
    });
    this.playerPedaler.group.position.set(-1.35, 0, 1.05);
    this.playerPedaler.group.rotation.y = 1.26;
    this.root.add(this.playerPedaler.group);

    // 4. Teammate #1 Spinning on Adjacent Direct-Drive Trainer under the Awning
    const mate0 = params.teammates[0] ?? params.playerRider;
    this.teammatePedaler = this.buildRaceStationaryTrainerAndRider({
      rider: mate0,
      raceGeos,
      sharedBikeFrameMat,
      sharedBikeAccentMat,
      sharedCrankMat,
      sharedWheelMat,
      sharedLensStrapMat,
      darkMetalMat,
      silverMetalMat,
      rubberMat,
      accentMat,
      maxAniso,
      baseCadenceRpm: 82,
      phaseSeed: 2.6,
    });
    this.teammatePedaler.group.position.set(-3.7, 0, 0.92);
    this.teammatePedaler.group.rotation.y = 1.38;
    this.root.add(this.teammatePedaler.group);

    // 5. Standing Teammates & Team Soigneur by the Open Bus Door (same sculpted race cyclist parts!)
    const standPositions: Array<{
      x: number;
      z: number;
      yaw: number;
      rider: RiderState;
      isStaff?: boolean;
    }> = [
      {
        x: 1.02,
        z: 0.78,
        yaw: 0.58,
        rider: params.teammates[1] ?? params.playerRider,
      },
      {
        x: 2.25,
        z: 0.58,
        yaw: -0.62,
        rider: params.teammates[2] ?? mate0,
      },
      {
        x: 2.86,
        z: 1.18,
        yaw: -1.08,
        rider: params.teammates[3] ?? mate0,
      },
      {
        x: 1.66,
        z: 0.16,
        yaw: 0.12,
        rider: params.playerRider,
        isStaff: true,
      },
    ];
    for (let i = 0; i < standPositions.length; i++) {
      const sp = standPositions[i];
      const standing = this.buildStandingRacePerson({
        rider: sp.rider,
        isStaff: Boolean(sp.isStaff),
        phaseOffset: i * 1.7,
        raceGeos,
        sharedLensStrapMat,
        maxAniso,
      });
      standing.group.position.set(sp.x, 0, sp.z);
      standing.group.rotation.y = sp.yaw;
      this.root.add(standing.group);
      this.standingTeammates.push(standing);
    }

    // 6. Spare Team Bikes using exact race aero bike geometry & deep-section wheels
    const spareBike1 = this.buildRaceStaticRoadBike(
      raceGeos,
      sharedBikeFrameMat,
      sharedBikeAccentMat,
      sharedCrankMat,
      sharedWheelMat
    );
    spareBike1.position.set(0.32, 0, 1.48);
    spareBike1.rotation.y = Math.PI * 0.5 + 0.25;
    spareBike1.rotation.z = 0.08;
    this.root.add(spareBike1);

    const spareBike2 = this.buildRaceStaticRoadBike(
      raceGeos,
      sharedBikeFrameMat,
      sharedBikeAccentMat,
      sharedCrankMat,
      sharedWheelMat
    );
    spareBike2.position.set(4.15, 0, 1.05);
    spareBike2.rotation.y = Math.PI * 0.5 - 0.35;
    spareBike2.rotation.z = 0.08;
    this.root.add(spareBike2);

    // 7. Paddock Cooler & Bidon Crate under the awning
    const coolerGroup = new THREE.Group();
    const coolerBody = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.62, 0.42, 0.4)),
      primaryPaintMat
    );
    coolerBody.position.y = 0.21;
    coolerBody.castShadow = true;
    coolerBody.receiveShadow = true;
    coolerGroup.add(coolerBody);
    const coolerLid = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.65, 0.07, 0.43)),
      this.trackMat(new THREE.MeshStandardMaterial({ color: '#eef2f6', roughness: 0.5 }))
    );
    coolerLid.position.y = 0.455;
    coolerLid.castShadow = true;
    coolerGroup.add(coolerLid);
    const bidonGeo = this.trackGeo(new THREE.CylinderGeometry(0.038, 0.038, 0.21, 10));
    for (let b = 0; b < 3; b++) {
      const bidon = new THREE.Mesh(bidonGeo, b % 2 === 0 ? accentMat : primaryPaintMat);
      bidon.position.set(-0.16 + b * 0.16, 0.59, 0.02);
      bidon.castShadow = true;
      coolerGroup.add(bidon);
    }
    coolerGroup.position.set(-0.15, 0, -0.35);
    this.root.add(coolerGroup);

    // 8. Paddock Stanchions & Barriers
    this.buildPaddockBarriers(darkMetalMat, accentMat);

    // 9. Background Paddock Trees & Backdrop Silhouette
    this.buildBackdropTrees();

    this.cameraInitialized = false;
    this.animClockSec = 0;
    this.isBuilt = true;
  }

  private buildTeamCoach(opts: {
    teamName: string;
    kit: RiderKitColors;
    maxAniso: number;
    primaryPaintMat: THREE.MeshStandardMaterial;
    accentMat: THREE.MeshStandardMaterial;
    bibMat: THREE.MeshStandardMaterial;
    darkMetalMat: THREE.MeshStandardMaterial;
    silverMetalMat: THREE.MeshStandardMaterial;
    rubberMat: THREE.MeshStandardMaterial;
    glassMat: THREE.MeshStandardMaterial;
    interiorDarkMat: THREE.MeshStandardMaterial;
  }): THREE.Group {
    const bus = new THREE.Group();
    const busLen = 13.2;
    const busWidth = 2.6;
    const busHeight = 3.25;
    const chassisFloorY = 0.44;

    const liveryTex = createBusLiveryTexture(opts.teamName, opts.kit, opts.maxAniso);
    if (liveryTex) this.trackTex(liveryTex);
    const liverySideMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        map: liveryTex ?? undefined,
        roughness: 0.34,
        metalness: 0.12,
      })
    );

    const hullGeo = this.trackGeo(new THREE.BoxGeometry(busLen, busHeight, busWidth));
    const hullMats = [
      opts.primaryPaintMat,
      opts.bibMat,
      opts.primaryPaintMat,
      opts.darkMetalMat,
      liverySideMat,
      liverySideMat,
    ];
    const hullMesh = new THREE.Mesh(hullGeo, hullMats);
    hullMesh.position.set(0, chassisFloorY + busHeight / 2, 0);
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    bus.add(hullMesh);

    const windshield = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.14, 1.55, 2.34)),
      opts.glassMat
    );
    windshield.position.set(busLen / 2 + 0.02, chassisFloorY + 2.18, 0);
    windshield.rotation.z = 0.06;
    bus.add(windshield);

    const destSign = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.1, 0.24, 1.6)),
      opts.interiorDarkMat
    );
    destSign.position.set(busLen / 2 + 0.04, chassisFloorY + 3.04, 0);
    bus.add(destSign);

    const frontBumper = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.22, 0.52, busWidth + 0.04)),
      opts.bibMat
    );
    frontBumper.position.set(busLen / 2 + 0.05, chassisFloorY + 0.26, 0);
    frontBumper.castShadow = true;
    bus.add(frontBumper);

    const headlightMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#fef9c3',
        emissive: '#fef08a',
        emissiveIntensity: 0.45,
        roughness: 0.2,
      })
    );
    const hlGeo = this.trackGeo(new THREE.BoxGeometry(0.08, 0.16, 0.34));
    for (const side of [-0.92, 0.92]) {
      const hl = new THREE.Mesh(hlGeo, headlightMat);
      hl.position.set(busLen / 2 + 0.14, chassisFloorY + 0.32, side);
      bus.add(hl);
    }

    const mirrorArmGeo = this.trackGeo(new THREE.BoxGeometry(0.55, 0.07, 0.07));
    const mirrorHeadGeo = this.trackGeo(new THREE.BoxGeometry(0.12, 0.36, 0.18));
    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(mirrorArmGeo, opts.primaryPaintMat);
      arm.position.set(busLen / 2 + 0.22, chassisFloorY + 2.68, side * (busWidth / 2 + 0.08));
      bus.add(arm);
      const head = new THREE.Mesh(mirrorHeadGeo, opts.darkMetalMat);
      head.position.set(busLen / 2 + 0.45, chassisFloorY + 2.5, side * (busWidth / 2 + 0.14));
      bus.add(head);
    }

    const hvacGeo = this.trackGeo(new THREE.BoxGeometry(2.6, 0.26, 1.75));
    for (const hx of [-2.4, 1.9]) {
      const hvac = new THREE.Mesh(hvacGeo, opts.silverMetalMat);
      hvac.position.set(hx, chassisFloorY + busHeight + 0.13, 0);
      hvac.castShadow = true;
      bus.add(hvac);
    }

    // Open mid-bus entry doorway (+Z face at x = 1.65)
    const doorX = 1.65;
    const doorW = 1.05;
    const doorH = 2.15;
    const doorwayRecess = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(doorW, doorH, 0.08)),
      opts.interiorDarkMat
    );
    doorwayRecess.position.set(doorX, chassisFloorY + doorH / 2 + 0.02, busWidth / 2 + 0.015);
    bus.add(doorwayRecess);

    const stepGeo = this.trackGeo(new THREE.BoxGeometry(doorW - 0.12, 0.06, 0.28));
    for (let st = 0; st < 3; st++) {
      const step = new THREE.Mesh(stepGeo, opts.silverMetalMat);
      step.position.set(doorX, chassisFloorY + 0.1 + st * 0.22, busWidth / 2 - 0.05);
      bus.add(step);
    }

    const openDoorGeo = this.trackGeo(new THREE.BoxGeometry(0.68, doorH - 0.05, 0.08));
    const leftDoor = new THREE.Mesh(openDoorGeo, opts.primaryPaintMat);
    leftDoor.position.set(doorX - doorW / 2 - 0.38, chassisFloorY + doorH / 2, busWidth / 2 + 0.16);
    leftDoor.rotation.y = -0.18;
    leftDoor.castShadow = true;
    bus.add(leftDoor);

    const rightDoor = new THREE.Mesh(openDoorGeo, opts.primaryPaintMat);
    rightDoor.position.set(doorX + doorW / 2 + 0.38, chassisFloorY + doorH / 2, busWidth / 2 + 0.16);
    rightDoor.rotation.y = 0.18;
    rightDoor.castShadow = true;
    bus.add(rightDoor);

    // 3 Axles (6 grounded wheels)
    const wheelRadius = 0.52;
    const wheelWidth = 0.32;
    const tireGeo = this.trackGeo(
      new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 24)
    );
    tireGeo.rotateX(Math.PI / 2);
    const rimGeo = this.trackGeo(
      new THREE.CylinderGeometry(wheelRadius * 0.58, wheelRadius * 0.58, wheelWidth + 0.02, 18)
    );
    rimGeo.rotateX(Math.PI / 2);
    const hubGeo = this.trackGeo(
      new THREE.CylinderGeometry(wheelRadius * 0.22, wheelRadius * 0.22, wheelWidth + 0.05, 12)
    );
    hubGeo.rotateX(Math.PI / 2);

    for (const ax of [-4.6, -3.15, 4.35]) {
      for (const side of [-1, 1]) {
        const wheelGroup = new THREE.Group();
        const tire = new THREE.Mesh(tireGeo, opts.rubberMat);
        tire.castShadow = true;
        wheelGroup.add(tire);
        const rim = new THREE.Mesh(rimGeo, opts.silverMetalMat);
        wheelGroup.add(rim);
        const hub = new THREE.Mesh(hubGeo, opts.darkMetalMat);
        wheelGroup.add(hub);
        wheelGroup.position.set(ax, wheelRadius, side * (busWidth / 2 - 0.04));
        bus.add(wheelGroup);
      }
    }

    // Extended Retractable Team Awning
    const awningLen = 11.4;
    const awningDepth = 3.45;
    const awningTopY = chassisFloorY + busHeight - 0.06;

    const cassette = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen + 0.2, 0.18, 0.24)),
      opts.darkMetalMat
    );
    cassette.position.set(-0.2, awningTopY, busWidth / 2 + 0.12);
    cassette.castShadow = true;
    bus.add(cassette);

    const awningFabricMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1e2430',
        roughness: 0.75,
        metalness: 0.05,
        side: THREE.DoubleSide,
      })
    );
    const awningPivot = new THREE.Group();
    awningPivot.position.set(-0.2, awningTopY, busWidth / 2 + 0.14);
    awningPivot.rotation.x = 0.16;

    const canopy = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen, 0.045, awningDepth)),
      awningFabricMat
    );
    canopy.position.set(0, 0, awningDepth / 2);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    awningPivot.add(canopy);

    const fascia = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen + 0.08, 0.16, 0.09)),
      opts.darkMetalMat
    );
    fascia.position.set(0, -0.04, awningDepth);
    fascia.castShadow = true;
    awningPivot.add(fascia);

    const fasciaStripe = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen, 0.05, 0.02)),
      opts.primaryPaintMat
    );
    fasciaStripe.position.set(0, -0.04, awningDepth + 0.052);
    awningPivot.add(fasciaStripe);

    const rafterGeo = this.trackGeo(new THREE.BoxGeometry(0.06, 0.06, awningDepth));
    for (const rx of [-5.2, -1.75, 1.75, 5.2]) {
      const rafter = new THREE.Mesh(rafterGeo, opts.silverMetalMat);
      rafter.position.set(rx, -0.05, awningDepth / 2);
      awningPivot.add(rafter);
    }
    bus.add(awningPivot);

    const frontEdgeZ = busWidth / 2 + 0.14 + Math.cos(0.16) * awningDepth;
    const frontEdgeY = awningTopY - Math.sin(0.16) * awningDepth;
    const legGeo = this.trackGeo(new THREE.CylinderGeometry(0.028, 0.032, frontEdgeY, 10));
    const footGeo = this.trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.04, 12));
    for (const lx of [-5.4, 5.0]) {
      const leg = new THREE.Mesh(legGeo, opts.silverMetalMat);
      leg.position.set(lx, frontEdgeY / 2, frontEdgeZ);
      leg.castShadow = true;
      bus.add(leg);

      const foot = new THREE.Mesh(footGeo, opts.darkMetalMat);
      foot.position.set(lx, 0.02, frontEdgeZ);
      bus.add(foot);
    }

    return bus;
  }

  /**
   * Builds a stationary direct-drive smart trainer mounted with the EXACT race aero bike
   * and sculpted WorldTour cyclist model from `cyclistGeometry3d.ts` + `PelotonRenderer3D`.
   * Local coordinates match `cyclistGeometry3d.ts`: +Z forward, +Y up, +X rider-left, -X drivetrain.
   */
  private buildRaceStationaryTrainerAndRider(opts: {
    rider: RiderState;
    raceGeos: SharedCyclistGeometries;
    sharedBikeFrameMat: THREE.MeshLambertMaterial;
    sharedBikeAccentMat: THREE.MeshLambertMaterial;
    sharedCrankMat: THREE.MeshLambertMaterial;
    sharedWheelMat: THREE.MeshLambertMaterial;
    sharedLensStrapMat: THREE.MeshLambertMaterial;
    darkMetalMat: THREE.MeshStandardMaterial;
    silverMetalMat: THREE.MeshStandardMaterial;
    rubberMat: THREE.MeshStandardMaterial;
    accentMat: THREE.MeshStandardMaterial;
    maxAniso: number;
    baseCadenceRpm: number;
    phaseSeed: number;
  }): RacePedalerRig {
    const group = new THREE.Group();
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(opts.rider, kit);
    const physique = computeRiderPhysiqueScales(opts.rider);

    // 1. Rubber Trainer Sweat Mat (aligned along bike +Z axis, grounded at y = 0.008)
    const matMesh = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.94, 0.016, 2.18)),
      opts.rubberMat
    );
    matMesh.position.set(0, 0.008, 0.02);
    matMesh.receiveShadow = true;
    group.add(matMesh);

    const matBorder = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.04, 0.018, 2.08)),
      opts.accentMat
    );
    matBorder.position.set(-0.42, 0.009, 0.02);
    group.add(matBorder);

    // 2. Direct-Drive Smart Trainer Unit positioned squarely at rear dropout (z = BIKE_REAR_HUB_Z)
    const rearHubZ = BIKE_REAR_HUB_Z;
    const trainerCenterFoot = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.16, 0.055, 0.64)),
      opts.darkMetalMat
    );
    trainerCenterFoot.position.set(0, 0.042, rearHubZ - 0.04);
    trainerCenterFoot.castShadow = true;
    group.add(trainerCenterFoot);

    const trainerCrossLeg = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.68, 0.052, 0.14)),
      opts.darkMetalMat
    );
    trainerCrossLeg.position.set(0, 0.042, rearHubZ - 0.12);
    trainerCrossLeg.castShadow = true;
    group.add(trainerCrossLeg);

    // Smart trainer upright tower clamping the rear axle dropouts
    const trainerTower = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.17, 0.41, 0.30)),
      opts.darkMetalMat
    );
    trainerTower.position.set(0, 0.25, rearHubZ - 0.04);
    trainerTower.castShadow = true;
    group.add(trainerTower);

    // Team-colored LED status accent strip on trainer housing
    const trainerAccent = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.178, 0.03, 0.22)),
      opts.accentMat
    );
    trainerAccent.position.set(0, 0.36, rearHubZ - 0.04);
    group.add(trainerAccent);

    // Spinning machined silver direct-drive flywheel on drivetrain (-X) side (rotates around X)
    const flywheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.135, 0.135, 0.055, 22));
    flywheelGeo.rotateZ(Math.PI / 2);
    const flywheelMesh = new THREE.Mesh(flywheelGeo, opts.silverMetalMat);
    flywheelMesh.position.set(-0.088, 0.26, rearHubZ - 0.10);
    const spokeNotch = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.062, 0.22, 0.024)),
      opts.darkMetalMat
    );
    flywheelMesh.add(spokeNotch);
    group.add(flywheelMesh);

    // Front wheel riser block cradling the front tire at z = BIKE_FRONT_HUB_Z
    const riserBlock = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.16, 0.058, 0.25)),
      opts.darkMetalMat
    );
    riserBlock.position.set(0, 0.042, BIKE_FRONT_HUB_Z);
    riserBlock.castShadow = true;
    group.add(riserBlock);

    // 3. Exact Race Aero Bike + Rider Assembly (lifted slightly onto mat/trainer cradle)
    const bikeAssembly = new THREE.Group();
    bikeAssembly.position.y = TRAINER_BIKE_LIFT_Y;
    group.add(bikeAssembly);

    // Frame + team accents + bidon (scaled slightly to rider frame size just like races)
    const frameGroup = new THREE.Group();
    frameGroup.scale.set(1, physique.frameHeightScale, physique.frameReachScale);
    const frameMesh = new THREE.Mesh(opts.raceGeos.bikeFrame, opts.sharedBikeFrameMat);
    frameMesh.castShadow = true;
    frameGroup.add(frameMesh);

    const frameAccentMesh = new THREE.Mesh(opts.raceGeos.bikeAccent, opts.sharedBikeAccentMat);
    frameAccentMesh.castShadow = true;
    frameGroup.add(frameAccentMesh);
    bikeAssembly.add(frameGroup);

    // Front deep-section carbon wheel with spokes (no rear wheel — mounted on direct-drive trainer!)
    const frontWheelMesh = new THREE.Mesh(opts.raceGeos.wheelWithSpokes, opts.sharedWheelMat);
    frontWheelMesh.position.set(0, BIKE_HUB_Y, BIKE_FRONT_HUB_Z * physique.frameReachScale);
    frontWheelMesh.castShadow = true;
    bikeAssembly.add(frontWheelMesh);

    // Spinning 180°-opposed carbon aero crankset at bottom bracket
    const crankMesh = new THREE.Mesh(opts.raceGeos.crankset, opts.sharedCrankMat);
    crankMesh.position.set(0, BIKE_BB_Y, BIKE_BB_Z);
    crankMesh.castShadow = true;
    bikeAssembly.add(crankMesh);

    // 4. Exact Race Sculpted Cyclist Body Parts
    const jerseyMat = this.makeRaceLambert(kit.jersey);
    const chestBandMat = this.makeRaceLambert(kit.accent);
    const sleeveMat = this.makeRaceLambert(kit.sleeve);
    const bibMat = this.makeRaceLambert(kit.bib);
    const helmetMat = this.makeRaceLambert(kit.helmet);
    const skinMat = this.makeRaceLambert(kit.skin);
    const sockMat = this.makeRaceLambert(kit.sock);

    const pelvisMesh = new THREE.Mesh(opts.raceGeos.pelvis, bibMat);
    pelvisMesh.castShadow = true;
    bikeAssembly.add(pelvisMesh);

    // Torso group carries sculpted jersey + chest band + textured jersey-back with surname & UCI bibs
    const torsoGroup = new THREE.Group();
    const torsoMesh = new THREE.Mesh(opts.raceGeos.torso, jerseyMat);
    torsoMesh.castShadow = true;
    torsoGroup.add(torsoMesh);

    const chestBandMesh = new THREE.Mesh(opts.raceGeos.chestBand, chestBandMat);
    chestBandMesh.castShadow = true;
    torsoGroup.add(chestBandMesh);

    const jerseyBackTex = createSingleJerseyBackTexture(opts.rider, kit, opts.maxAniso);
    if (jerseyBackTex) {
      this.trackTex(jerseyBackTex);
      const jerseyBackMat = this.trackMat(
        new THREE.MeshLambertMaterial({
          map: jerseyBackTex,
          transparent: true,
          alphaTest: 0.08,
          side: THREE.FrontSide,
        })
      );
      const jerseyBackMesh = new THREE.Mesh(opts.raceGeos.jerseyBackPatch, jerseyBackMat);
      torsoGroup.add(jerseyBackMesh);
    }
    bikeAssembly.add(torsoGroup);

    // Head group carries sculpted head+neck + vented aero helmet + wrap-around pro shield sunglasses
    const headGroup = new THREE.Group();
    const headMesh = new THREE.Mesh(opts.raceGeos.headAndNeck, skinMat);
    headMesh.castShadow = true;
    headGroup.add(headMesh);

    const helmetMesh = new THREE.Mesh(opts.raceGeos.aeroHelmet, helmetMat);
    helmetMesh.castShadow = true;
    headGroup.add(helmetMesh);

    const glassesFrameMesh = new THREE.Mesh(opts.raceGeos.sunglassesFrame, helmetMat);
    headGroup.add(glassesFrameMesh);

    const glassesLensMesh = new THREE.Mesh(opts.raceGeos.sunglassesLensStrap, opts.sharedLensStrapMat);
    headGroup.add(glassesLensMesh);
    bikeAssembly.add(headGroup);

    // Articulated sculpted limbs (left + right)
    const makeLimb = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      bikeAssembly.add(m);
      return m;
    };

    const rig: RacePedalerRig = {
      group,
      bikeAssembly,
      crankMesh,
      flywheelMesh,
      pelvisMesh,
      torsoGroup,
      headGroup,
      leftThigh: makeLimb(opts.raceGeos.thigh, bibMat),
      leftCalf: makeLimb(opts.raceGeos.lowerLeg, skinMat),
      leftSock: makeLimb(opts.raceGeos.proSock, sockMat),
      leftShoe: makeLimb(opts.raceGeos.shoe, sockMat),
      rightThigh: makeLimb(opts.raceGeos.thigh, bibMat),
      rightCalf: makeLimb(opts.raceGeos.lowerLeg, skinMat),
      rightSock: makeLimb(opts.raceGeos.proSock, sockMat),
      rightShoe: makeLimb(opts.raceGeos.shoe, sockMat),
      leftUpperArm: makeLimb(opts.raceGeos.upperArm, sleeveMat),
      leftForearm: makeLimb(opts.raceGeos.forearm, skinMat),
      rightUpperArm: makeLimb(opts.raceGeos.upperArm, sleeveMat),
      rightForearm: makeLimb(opts.raceGeos.forearm, skinMat),
      physique,
      pedalAngle: opts.phaseSeed,
      baseCadenceRpm: opts.baseCadenceRpm,
      phaseSeed: opts.phaseSeed,
    };

    this.applyRacePedalerKinematics(rig, 0);
    return rig;
  }

  /**
   * Exact analytical 2-bone IK pose update mirrored from `PelotonRenderer3D` (Tier-0)
   * so stationary riders animate with the same crisp pedaling, ankling, arm bend, and subtle sway.
   */
  private applyRacePedalerKinematics(rig: RacePedalerRig, timeSec: number): void {
    const p = rig.physique;
    const heightScale = p.heightScale;
    const girthScale = p.girthScale;
    const thighGirthScale = p.thighGirthScale;
    const armGirthScale = p.armGirthScale;
    const headScale = p.headScale;
    const shoeLengthScale = p.shoeLengthScale;

    const phase = rig.pedalAngle;
    const sinPedal = Math.sin(phase);
    const cos2Pedal = Math.cos(phase * 2);

    // 1. Crank rotation matches PelotonRenderer3D (+phase around +X)
    rig.crankMesh.rotation.set(phase, 0, 0);

    // 2. Hip center & seated recovery torso orientation
    const scaledHipY = BIKE_BB_Y + (SEATED_HIP_Y - BIKE_BB_Y) * heightScale;
    const scaledHipZ = BIKE_BB_Z + (SEATED_HIP_Z - BIKE_BB_Z) * p.frameReachScale;
    const scaledTorsoLen = TORSO_LEN_M * heightScale;
    const verticalHeave = -0.0025 * heightScale * cos2Pedal;
    _vHipCenter.set(0, scaledHipY + verticalHeave, scaledHipZ - 0.008);

    const effectiveTorsoPitch = COOLDOWN_TORSO_PITCH_RAD + Math.sin(timeSec * 1.4 + rig.phaseSeed) * 0.012;
    const torsoSin = Math.sin(effectiveTorsoPitch);
    const torsoCos = Math.cos(effectiveTorsoPitch);
    _vTorsoDir.set(0, torsoSin * scaledTorsoLen - verticalHeave * 0.25, torsoCos * scaledTorsoLen);
    const torsoLen = Math.max(0.32, _vTorsoDir.length());
    _vTorsoDir.divideScalar(torsoLen);

    _qTorso.setFromUnitVectors(UP_Y, _vTorsoDir);
    const torsoRollRad = 0.014 * sinPedal;
    _qRoll.setFromAxisAngle(AXIS_Z, torsoRollRad);
    _qTorso.premultiply(_qRoll);

    _vTorsoRight.set(1, 0, 0).applyQuaternion(_qTorso);
    _vTorsoDir.set(0, 1, 0).applyQuaternion(_qTorso);
    _vTorsoAnt.set(0, 0, 1).applyQuaternion(_qTorso);

    // 3. Pelvis coupled to torso waist pivot
    const torsoLeanFromVert = Math.acos(Math.max(-1, Math.min(1, _vTorsoDir.y)));
    const pelvisLeanRad = torsoLeanFromVert * 0.70;
    const torsoHorizLen = Math.hypot(_vTorsoDir.x, _vTorsoDir.z);
    if (torsoHorizLen > 1e-5) {
      const invH = Math.sin(pelvisLeanRad) / torsoHorizLen;
      _vPelvisUp.set(_vTorsoDir.x * invH, Math.cos(pelvisLeanRad), _vTorsoDir.z * invH);
    } else {
      _vPelvisUp.set(0, 1, 0);
    }
    _qPelvis.setFromUnitVectors(UP_Y, _vPelvisUp);
    const torsoWaistPivotDist = 0.132 * torsoLen;
    const pelvisWaistPivotY = 0.066 * heightScale;
    rig.pelvisMesh.position.set(
      _vHipCenter.x + _vTorsoDir.x * torsoWaistPivotDist - _vPelvisUp.x * pelvisWaistPivotY,
      _vHipCenter.y + _vTorsoDir.y * torsoWaistPivotDist - _vPelvisUp.y * pelvisWaistPivotY,
      _vHipCenter.z + _vTorsoDir.z * torsoWaistPivotDist - _vPelvisUp.z * pelvisWaistPivotY
    );
    rig.pelvisMesh.quaternion.copy(_qPelvis);
    rig.pelvisMesh.scale.set(girthScale, heightScale, girthScale);

    // 4. Torso + Chest Band + Jersey Back
    rig.torsoGroup.position.copy(_vHipCenter);
    rig.torsoGroup.quaternion.copy(_qTorso);
    rig.torsoGroup.scale.set(girthScale, torsoLen, girthScale);

    // 5. Head + Aero Helmet + Sunglasses with natural relaxed glances toward teammates / bus
    _vCollarSocket
      .copy(_vHipCenter)
      .addScaledVector(_vTorsoDir, scaledTorsoLen * 0.97)
      .addScaledVector(_vTorsoAnt, 0.036 * girthScale);
    const headPitch = COOLDOWN_HEAD_PITCH_RAD + Math.sin(timeSec * 0.7 + rig.phaseSeed) * 0.03;
    const headPitchCos = Math.cos(headPitch);
    const headPitchSin = Math.sin(headPitch);
    _vHeadOffset.set(
      0,
      (COOLDOWN_NECK_UP_M * headPitchCos - COOLDOWN_NECK_FWD_M * headPitchSin) * headScale,
      (COOLDOWN_NECK_UP_M * headPitchSin + COOLDOWN_NECK_FWD_M * headPitchCos) * headScale
    );
    _vHeadCenter.copy(_vCollarSocket).add(_vHeadOffset);

    const headYaw = Math.sin(timeSec * 0.55 + rig.phaseSeed) * 0.18;
    _qHead.setFromAxisAngle(AXIS_X, headPitch);
    _qHeadYaw.setFromAxisAngle(AXIS_Y, headYaw);
    _qHead.premultiply(_qHeadYaw);
    _qHeadRoll.setFromAxisAngle(AXIS_Z, -torsoRollRad * 0.6);
    _qHead.premultiply(_qHeadRoll);

    rig.headGroup.position.copy(_vHeadCenter);
    rig.headGroup.quaternion.copy(_qHead);
    rig.headGroup.scale.setScalar(headScale);

    // 6. Left (+1) and Right (-1) Legs & Arms using exact race 2-bone IK
    const scaledThighLen = THIGH_LEN_M * heightScale;
    const scaledCalfLen = CALF_LEN_M * heightScale;
    const scaledUpperArmLen = UPPER_ARM_LEN_M * heightScale;
    const scaledForearmLen = FOREARM_LEN_M * heightScale;
    const scaledHandY = BIKE_BB_Y + (COOLDOWN_HAND_Y - BIKE_BB_Y) * p.frameHeightScale;
    const scaledHandZ = BIKE_BB_Z + (COOLDOWN_HAND_Z - BIKE_BB_Z) * p.frameReachScale;
    const ballZ = BIKE_SHOE_BALL_Z_M * shoeLengthScale;

    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? 1 : -1; // s=0 Left (+X), s=1 Right (-X)
      const legPhase = s === 0 ? phase + Math.PI : phase;

      // Hip socket
      _vHip.set(
        _vHipCenter.x + side * 0.105 * girthScale,
        _vHipCenter.y - 0.03 * heightScale,
        _vHipCenter.z + HIP_SOCKET_FWD_OFFSET_M * heightScale
      );

      // Pedal spindle & dynamic ankling shoe placement
      const pedalX = side * 0.115;
      const pedalY = BIKE_BB_Y + BIKE_CRANK_LEN_M * Math.cos(legPhase);
      const pedalZ = BIKE_BB_Z + BIKE_CRANK_LEN_M * Math.sin(legPhase);
      const footPitch = computeDynamicAnklingRad(legPhase);
      const cosFp = Math.cos(footPitch);
      const sinFp = Math.sin(footPitch);
      _vAnkle.set(
        pedalX,
        pedalY + BIKE_SHOE_SOLE_DROP_Y_M * cosFp + ballZ * sinFp,
        pedalZ + BIKE_SHOE_SOLE_DROP_Y_M * sinFp - ballZ * cosFp
      );

      solveLegTwoBoneIK(_vHip, _vAnkle, side, scaledThighLen, scaledCalfLen, 0, _vKnee);

      // Split knee -> ankle into sculpted calf (0..0.62) + pro sock (0.62..1.00)
      _vCalfMid.lerpVectors(_vKnee, _vAnkle, 0.62);

      const thighMesh = s === 0 ? rig.leftThigh : rig.rightThigh;
      const calfMesh = s === 0 ? rig.leftCalf : rig.rightCalf;
      const sockMesh = s === 0 ? rig.leftSock : rig.rightSock;
      const shoeMesh = s === 0 ? rig.leftShoe : rig.rightShoe;

      orientLimbSegment(thighMesh, _vHip, _vKnee, LEG_LATERAL_AXIS, thighGirthScale);
      orientLimbSegment(calfMesh, _vKnee, _vCalfMid, LEG_LATERAL_AXIS, girthScale);
      orientLimbSegment(sockMesh, _vCalfMid, _vAnkle, LEG_LATERAL_AXIS, girthScale);

      shoeMesh.position.copy(_vAnkle);
      shoeMesh.rotation.set(footPitch, 0, 0);
      shoeMesh.scale.set(1, 1, shoeLengthScale);

      // Arms reaching smoothly from shoulder sockets to hoods/tops
      const sxLocal = side * 0.144 * armGirthScale;
      const syLocal = 0.825 * torsoLen;
      const szLocal = 0.002 * girthScale;
      _vShoulder.set(
        _vHipCenter.x + _vTorsoRight.x * sxLocal + _vTorsoDir.x * syLocal + _vTorsoAnt.x * szLocal,
        _vHipCenter.y + _vTorsoRight.y * sxLocal + _vTorsoDir.y * syLocal + _vTorsoAnt.y * szLocal,
        _vHipCenter.z + _vTorsoRight.z * sxLocal + _vTorsoDir.z * syLocal + _vTorsoAnt.z * szLocal
      );

      _vHand.set(side * COOLDOWN_HAND_X, scaledHandY, scaledHandZ);
      _vArmPole.set(side * ARM_IK_POLE_X, ARM_IK_POLE_Y, ARM_IK_POLE_Z);
      solveArmTwoBoneIK(_vShoulder, _vHand, _vArmPole, scaledUpperArmLen, scaledForearmLen, _vElbow);
      computeArmPlaneNormal(_vShoulder, _vElbow, _vHand, _vArmPole, _vArmPlaneNormal);

      const upperArmMesh = s === 0 ? rig.leftUpperArm : rig.rightUpperArm;
      const forearmMesh = s === 0 ? rig.leftForearm : rig.rightForearm;
      orientLimbSegment(upperArmMesh, _vShoulder, _vElbow, _vArmPlaneNormal, armGirthScale);
      orientLimbSegment(forearmMesh, _vElbow, _vHand, _vArmPlaneNormal, armGirthScale);
    }
  }

  /**
   * Builds standing teammates & team staff by the open bus door using the EXACT same
   * sculpted low-poly cyclist meshes so every character in the paddock shares one cohesive look.
   */
  private buildStandingRacePerson(opts: {
    rider: RiderState;
    isStaff: boolean;
    phaseOffset: number;
    raceGeos: SharedCyclistGeometries;
    sharedLensStrapMat: THREE.MeshLambertMaterial;
    maxAniso: number;
  }): StandingRacePersonRig {
    const group = new THREE.Group();
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(opts.rider, kit);
    const physique = computeRiderPhysiqueScales(opts.rider);
    const h = physique.heightScale;
    const g = physique.girthScale;
    const armG = physique.armGirthScale;
    const headS = physique.headScale;

    const topMat = this.makeRaceLambert(opts.isStaff ? '#1e293b' : kit.jersey);
    const bandMat = this.makeRaceLambert(opts.isStaff ? kit.jersey : kit.accent);
    const sleeveMat = this.makeRaceLambert(opts.isStaff ? '#1e293b' : kit.sleeve);
    const bibMat = this.makeRaceLambert(opts.isStaff ? '#252f3f' : kit.bib);
    const lowerLegMat = this.makeRaceLambert(opts.isStaff ? '#252f3f' : kit.skin);
    const sockMat = this.makeRaceLambert(opts.isStaff ? '#1e2430' : kit.sock);
    const skinMat = this.makeRaceLambert(kit.skin);
    const helmetMat = this.makeRaceLambert(opts.isStaff ? '#342c28' : kit.helmet);

    // Standing joint elevations (grounded shoes flush on paddock asphalt y = 0)
    const ankleY = BIKE_SHOE_SOLE_DROP_Y_M + 0.002;
    const kneeY = ankleY + 0.415 * h;
    const hipY = kneeY + 0.425 * h;
    const torsoLen = TORSO_LEN_M * h;

    // 1. Pelvis & Torso upright
    const pelvis = new THREE.Mesh(opts.raceGeos.pelvis, bibMat);
    pelvis.position.set(0, hipY + 0.02 * h, 0);
    pelvis.scale.set(g, h, g);
    pelvis.castShadow = true;
    group.add(pelvis);

    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, hipY + 0.015 * h, 0);
    torsoGroup.scale.set(g, torsoLen, g);
    const torsoMesh = new THREE.Mesh(opts.raceGeos.torso, topMat);
    torsoMesh.castShadow = true;
    torsoGroup.add(torsoMesh);

    const chestBandMesh = new THREE.Mesh(opts.raceGeos.chestBand, bandMat);
    torsoGroup.add(chestBandMesh);

    if (!opts.isStaff) {
      const jerseyBackTex = createSingleJerseyBackTexture(opts.rider, kit, opts.maxAniso);
      if (jerseyBackTex) {
        this.trackTex(jerseyBackTex);
        const jerseyBackMat = this.trackMat(
          new THREE.MeshLambertMaterial({
            map: jerseyBackTex,
            transparent: true,
            alphaTest: 0.08,
            side: THREE.FrontSide,
          })
        );
        torsoGroup.add(new THREE.Mesh(opts.raceGeos.jerseyBackPatch, jerseyBackMat));
      }
    }
    group.add(torsoGroup);

    // 2. Sculpted Standing Legs & Cycling Shoes
    for (const side of [1, -1]) {
      const stanceX = side * 0.112 * g;
      const footYaw = side * 0.12;
      _vHip.set(side * 0.098 * g, hipY - 0.01 * h, 0);
      _vKnee.set(stanceX, kneeY, 0.022 * h);
      _vAnkle.set(stanceX, ankleY, 0);
      _vCalfMid.lerpVectors(_vKnee, _vAnkle, 0.62);

      const thigh = new THREE.Mesh(opts.raceGeos.thigh, bibMat);
      thigh.castShadow = true;
      orientLimbSegment(thigh, _vHip, _vKnee, LEG_LATERAL_AXIS, physique.thighGirthScale);
      group.add(thigh);

      const calf = new THREE.Mesh(opts.raceGeos.lowerLeg, lowerLegMat);
      calf.castShadow = true;
      orientLimbSegment(calf, _vKnee, _vCalfMid, LEG_LATERAL_AXIS, g);
      group.add(calf);

      const sock = new THREE.Mesh(opts.raceGeos.proSock, sockMat);
      sock.castShadow = true;
      orientLimbSegment(sock, _vCalfMid, _vAnkle, LEG_LATERAL_AXIS, g);
      group.add(sock);

      const shoe = new THREE.Mesh(opts.raceGeos.shoe, sockMat);
      shoe.position.copy(_vAnkle);
      shoe.rotation.set(0, footYaw, 0);
      shoe.scale.set(1, 1, physique.shoeLengthScale);
      shoe.castShadow = true;
      group.add(shoe);
    }

    // 3. Sculpted Head + Aero Helmet + Sunglasses (cyclists) or Cap (staff)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, hipY + torsoLen * 1.15, 0.055 * g);
    headGroup.scale.setScalar(headS);

    const headMesh = new THREE.Mesh(opts.raceGeos.headAndNeck, skinMat);
    headMesh.castShadow = true;
    headGroup.add(headMesh);

    if (opts.isStaff) {
      // Clean low-poly team baseball cap / hair crown for team staff
      const capCrown = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.098, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.52)),
        helmetMat
      );
      capCrown.position.set(0, 0.032, -0.004);
      capCrown.castShadow = true;
      headGroup.add(capCrown);

      const capBrim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.13, 0.014, 0.085)), bandMat);
      capBrim.position.set(0, 0.044, 0.095);
      capBrim.rotation.x = 0.08;
      headGroup.add(capBrim);
    } else {
      const helmetMesh = new THREE.Mesh(opts.raceGeos.aeroHelmet, helmetMat);
      helmetMesh.castShadow = true;
      headGroup.add(helmetMesh);
      headGroup.add(new THREE.Mesh(opts.raceGeos.sunglassesFrame, helmetMat));
      headGroup.add(new THREE.Mesh(opts.raceGeos.sunglassesLensStrap, opts.sharedLensStrapMat));
    }
    group.add(headGroup);

    // 4. Sculpted Arms: Left arm relaxed at side, Right arm holding recovery bidon / gesturing
    const shoulderY = hipY + 0.015 * h + 0.835 * torsoLen;
    const upperArmLen = UPPER_ARM_LEN_M * h;
    const forearmLen = FOREARM_LEN_M * h;

    // Left arm (+X) resting naturally
    const leftShoulder = new THREE.Vector3(0.168 * g, shoulderY, -0.012);
    const leftHand = new THREE.Vector3(0.205 * g, hipY - 0.08 * h, 0.055);
    const leftPole = new THREE.Vector3(0.35, -0.25, -0.9);
    solveArmTwoBoneIK(leftShoulder, leftHand, leftPole, upperArmLen, forearmLen, _vElbow);
    computeArmPlaneNormal(leftShoulder, _vElbow, leftHand, leftPole, _vArmPlaneNormal);

    const leftUpper = new THREE.Mesh(opts.raceGeos.upperArm, sleeveMat);
    leftUpper.castShadow = true;
    orientLimbSegment(leftUpper, leftShoulder, _vElbow, _vArmPlaneNormal, armG);
    group.add(leftUpper);

    const leftFore = new THREE.Mesh(opts.raceGeos.forearm, opts.isStaff ? sleeveMat : skinMat);
    leftFore.castShadow = true;
    orientLimbSegment(leftFore, _vElbow, leftHand, _vArmPlaneNormal, armG);
    group.add(leftFore);

    // Right arm (-X) dynamically animated in update()
    const rightShoulderPos = new THREE.Vector3(-0.168 * g, shoulderY, -0.012);
    const rightUpperArm = new THREE.Mesh(opts.raceGeos.upperArm, sleeveMat);
    rightUpperArm.castShadow = true;
    group.add(rightUpperArm);

    const rightForearm = new THREE.Mesh(opts.raceGeos.forearm, opts.isStaff ? sleeveMat : skinMat);
    rightForearm.castShadow = true;
    group.add(rightForearm);

    let bidonMesh: THREE.Mesh | null = null;
    if (!opts.isStaff) {
      bidonMesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.033, 0.033, 0.19, 8)),
        bandMat
      );
      bidonMesh.castShadow = true;
      group.add(bidonMesh);
    }

    const standingRig: StandingRacePersonRig = {
      group,
      headGroup,
      rightUpperArm,
      rightForearm,
      bidonMesh,
      rightShoulderPos,
      armGirthScale: armG,
      upperArmLen,
      forearmLen,
      phaseOffset: opts.phaseOffset,
    };

    this.applyStandingIdlePose(standingRig, 0);
    return standingRig;
  }

  private applyStandingIdlePose(rig: StandingRacePersonRig, timeSec: number): void {
    const t = timeSec + rig.phaseOffset;
    rig.headGroup.rotation.set(-0.04 + Math.sin(t * 0.48) * 0.03, Math.sin(t * 0.8) * 0.22, 0);

    // Subtle gesturing / sipping bidon motion on right arm
    const wave = Math.sin(t * 1.05);
    _vHand.set(
      rig.rightShoulderPos.x + 0.02 + Math.cos(t * 0.7) * 0.015,
      rig.rightShoulderPos.y - 0.34 + wave * 0.045,
      0.24 + wave * 0.025
    );
    _vArmPole.set(-0.28, -0.55, -0.82);
    solveArmTwoBoneIK(
      rig.rightShoulderPos,
      _vHand,
      _vArmPole,
      rig.upperArmLen,
      rig.forearmLen,
      _vElbow
    );
    computeArmPlaneNormal(rig.rightShoulderPos, _vElbow, _vHand, _vArmPole, _vArmPlaneNormal);

    orientLimbSegment(
      rig.rightUpperArm,
      rig.rightShoulderPos,
      _vElbow,
      _vArmPlaneNormal,
      rig.armGirthScale
    );
    orientLimbSegment(rig.rightForearm, _vElbow, _vHand, _vArmPlaneNormal, rig.armGirthScale);

    if (rig.bidonMesh) {
      rig.bidonMesh.position.set(_vHand.x, _vHand.y + 0.03, _vHand.z + 0.03);
      rig.bidonMesh.rotation.set(0.28 - wave * 0.14, 0, 0.08);
    }
  }

  /**
   * Builds a spare team road bike using the exact race aero bike frame, accents, crankset, and wheels.
   */
  private buildRaceStaticRoadBike(
    raceGeos: SharedCyclistGeometries,
    bikeFrameMat: THREE.MeshLambertMaterial,
    bikeAccentMat: THREE.MeshLambertMaterial,
    crankMat: THREE.MeshLambertMaterial,
    wheelMat: THREE.MeshLambertMaterial
  ): THREE.Group {
    const bike = new THREE.Group();

    const frame = new THREE.Mesh(raceGeos.bikeFrame, bikeFrameMat);
    frame.castShadow = true;
    bike.add(frame);

    const accents = new THREE.Mesh(raceGeos.bikeAccent, bikeAccentMat);
    accents.castShadow = true;
    bike.add(accents);

    const crank = new THREE.Mesh(raceGeos.crankset, crankMat);
    crank.position.set(0, BIKE_BB_Y, BIKE_BB_Z);
    crank.rotation.x = 0.6;
    bike.add(crank);

    for (const wz of [BIKE_REAR_HUB_Z, BIKE_FRONT_HUB_Z]) {
      const wheel = new THREE.Mesh(raceGeos.wheelWithSpokes, wheelMat);
      wheel.position.set(0, BIKE_HUB_Y, wz);
      wheel.castShadow = true;
      bike.add(wheel);
    }

    return bike;
  }

  private buildPaddockBarriers(
    darkMetalMat: THREE.MeshStandardMaterial,
    accentMat: THREE.MeshStandardMaterial
  ): void {
    const baseGeo = this.trackGeo(new THREE.CylinderGeometry(0.18, 0.2, 0.04, 12));
    const postGeo = this.trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.96, 10));
    const tapeGeo = this.trackGeo(new THREE.BoxGeometry(2.35, 0.06, 0.015));

    const postXs = [-5.8, -3.45, 0.55, 2.9, 5.25];
    for (const px of postXs) {
      const base = new THREE.Mesh(baseGeo, darkMetalMat);
      base.position.set(px, 0.02, 2.95);
      this.root.add(base);

      const post = new THREE.Mesh(postGeo, darkMetalMat);
      post.position.set(px, 0.5, 2.95);
      post.castShadow = true;
      this.root.add(post);
    }

    for (const segCenter of [-4.62, 1.72, 4.07]) {
      const ribbon = new THREE.Mesh(tapeGeo, accentMat);
      ribbon.position.set(segCenter, 0.88, 2.95);
      this.root.add(ribbon);
    }
  }

  private buildBackdropTrees(): void {
    const trunkMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: '#4b3b2b', roughness: 0.92 })
    );
    const foliageMat1 = this.trackMat(
      new THREE.MeshStandardMaterial({ color: '#2d4f2e', roughness: 0.88 })
    );
    const foliageMat2 = this.trackMat(
      new THREE.MeshStandardMaterial({ color: '#3b6335', roughness: 0.86 })
    );
    const trunkGeo = this.trackGeo(new THREE.CylinderGeometry(0.16, 0.24, 3.2, 8));
    const crownGeo = this.trackGeo(new THREE.DodecahedronGeometry(2.1, 1));

    const treeCoords: Array<[number, number, number]> = [
      [-14, -10, 1.1],
      [-9, -12, 1.35],
      [-3, -13, 1.05],
      [4, -12, 1.25],
      [10, -11, 1.15],
      [15, -9, 1.3],
      [-17, -4, 1.0],
      [17, -3, 1.1],
    ];
    for (let i = 0; i < treeCoords.length; i++) {
      const [tx, tz, scale] = treeCoords[i];
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 1.6;
      tree.add(trunk);

      const crown = new THREE.Mesh(crownGeo, i % 2 === 0 ? foliageMat1 : foliageMat2);
      crown.position.y = 4.2;
      crown.scale.set(1, 1.25, 1);
      tree.add(crown);

      tree.position.set(tx, 0, tz);
      tree.scale.setScalar(scale);
      this.root.add(tree);
    }
  }

  public update(camera: THREE.PerspectiveCamera, params: TeamBusCooldownUpdateParams): void {
    if (!this.isBuilt) return;
    const dt = params.isPaused ? 0 : Math.min(0.05, Math.max(0, params.dt));
    this.animClockSec += dt;

    // 1. Animate player pedaling & direct-drive flywheel driven by live BLE cadence/watts
    if (this.playerPedaler) {
      const effectiveCadence =
        params.playerCadenceRpm > 5
          ? params.playerCadenceRpm
          : params.playerPowerWatts > 5
          ? Math.max(60, Math.min(105, 65 + params.playerPowerWatts * 0.14))
          : 0;
      const rps = effectiveCadence / 60;
      this.playerPedaler.pedalAngle =
        (this.playerPedaler.pedalAngle + rps * Math.PI * 2 * dt) % (Math.PI * 2);
      this.playerPedaler.flywheelMesh.rotation.x += rps * Math.PI * 10 * dt;
      this.applyRacePedalerKinematics(this.playerPedaler, this.animClockSec);
    }

    // 2. Animate adjacent spinning teammate
    if (this.teammatePedaler) {
      const mateRps = this.teammatePedaler.baseCadenceRpm / 60;
      this.teammatePedaler.pedalAngle =
        (this.teammatePedaler.pedalAngle + mateRps * Math.PI * 2 * dt) % (Math.PI * 2);
      this.teammatePedaler.flywheelMesh.rotation.x += mateRps * Math.PI * 10 * dt;
      this.applyRacePedalerKinematics(this.teammatePedaler, this.animClockSec + 1.4);
    }

    // 3. Subtle natural idle animations on standing teammates & staff by the bus door
    for (let i = 0; i < this.standingTeammates.length; i++) {
      this.applyStandingIdlePose(this.standingTeammates[i], this.animClockSec);
    }

    // 4. Smoothly damped camera across the 3 paddock presets
    this.currentPreset = params.cameraPreset;
    const subtleDrift = Math.sin(this.animClockSec * 0.28) * 0.16;
    if (this.currentPreset === 'rider-side') {
      _camTargetPos.set(-0.55 + subtleDrift * 0.4, 1.45, 3.75);
      _camTargetLook.set(-1.35, 1.05, 0.85);
    } else if (this.currentPreset === 'paddock-wide') {
      _camTargetPos.set(5.4 + subtleDrift, 3.15, 9.2);
      _camTargetLook.set(-0.4, 1.45, -0.5);
    } else {
      _camTargetPos.set(1.65 + subtleDrift * 0.6, 1.92, 6.95);
      _camTargetLook.set(-0.45, 1.48, -0.85);
    }

    if (!this.cameraInitialized) {
      camera.position.copy(_camTargetPos);
      _camCurrentLook.copy(_camTargetLook);
      camera.lookAt(_camCurrentLook);
      this.cameraInitialized = true;
    } else {
      const dampLambda = 4.2;
      const dampDt = Math.max(dt, 0.016);
      camera.position.x = THREE.MathUtils.damp(camera.position.x, _camTargetPos.x, dampLambda, dampDt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, _camTargetPos.y, dampLambda, dampDt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, _camTargetPos.z, dampLambda, dampDt);

      _camCurrentLook.x = THREE.MathUtils.damp(_camCurrentLook.x, _camTargetLook.x, dampLambda, dampDt);
      _camCurrentLook.y = THREE.MathUtils.damp(_camCurrentLook.y, _camTargetLook.y, dampLambda, dampDt);
      _camCurrentLook.z = THREE.MathUtils.damp(_camCurrentLook.z, _camTargetLook.z, dampLambda, dampDt);
      camera.lookAt(_camCurrentLook);
    }
  }

  public clearDiorama(): void {
    while (this.root.children.length > 0) {
      this.root.remove(this.root.children[0]);
    }
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries = [];
    this.materials = [];
    this.textures = [];
    this.playerPedaler = null;
    this.teammatePedaler = null;
    this.standingTeammates = [];
    this.cameraInitialized = false;
    this.isBuilt = false;
  }

  public dispose(): void {
    this.clearDiorama();
  }
}
