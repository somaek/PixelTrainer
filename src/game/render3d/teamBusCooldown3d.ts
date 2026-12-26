/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { RiderState } from '../types.ts';
import type { TeamBusCameraPreset } from '../cooldownMode.ts';
import { resolveRiderKitColors3D, type RiderKitColors } from './teamKitPalette3d.ts';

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

interface AnimatedPedalerRig {
  group: THREE.Group;
  crankGroup: THREE.Group;
  flywheelMesh: THREE.Mesh;
  leftThigh: THREE.Group;
  leftShin: THREE.Group;
  rightThigh: THREE.Group;
  rightShin: THREE.Group;
  torsoGroup: THREE.Group;
  pedalAngle: number;
  baseCadenceRpm: number;
}

interface StandingTeammateRig {
  group: THREE.Group;
  headGroup: THREE.Group;
  rightArmGroup: THREE.Group;
  phaseOffset: number;
}

// Module-scoped zero-GC scratch vectors for camera damping
const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();
const _camCurrentLook = new THREE.Vector3();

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
  const badgeCx = w * 0.38;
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

  // Secondary wordmark on right front flank
  ctx.textAlign = 'left';
  ctx.fillStyle = inkOnPrimary;
  ctx.font = '900 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(cleanName.slice(0, 22), w * 0.54, h * 0.56, w * 0.36);

  ctx.fillStyle = accentHex;
  ctx.fillRect(w * 0.54, h * 0.625, w * 0.22, 6);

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

  // Deterministic subtle asphalt aggregate grain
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

  private playerPedaler: AnimatedPedalerRig | null = null;
  private teammatePedaler: AnimatedPedalerRig | null = null;
  private standingTeammates: StandingTeammateRig[] = [];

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

  public buildForTeam(params: TeamBusSetupParams): void {
    this.clearDiorama();

    const maxAniso = Math.max(1, params.maxAnisotropy ?? 4);
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(params.playerRider, kit);
    const teamName = params.playerRider.team || 'WorldTour Team';

    // Shared materials with varied roughness/metalness for crisp PBR contrast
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

    // Painted white paddock boundary stripe (matches reference photo)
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

    // Subtle green grass verge behind the paddock road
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

    // 2. Team WorldTour Bus (Composite multi-part group)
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

    // 3. Player Stationary Trainer Rig (foreground-left under the awning)
    this.playerPedaler = this.buildStationaryTrainerAndRider({
      rider: params.playerRider,
      darkMetalMat,
      silverMetalMat,
      rubberMat,
      accentMat,
      baseCadenceRpm: 88,
    });
    this.playerPedaler.group.position.set(-1.35, 0, 1.05);
    this.playerPedaler.group.rotation.y = 0.24;
    this.root.add(this.playerPedaler.group);

    // 4. Teammate #1 Spinning on Adjacent Trainer under the Awning
    const mate0 = params.teammates[0] ?? params.playerRider;
    this.teammatePedaler = this.buildStationaryTrainerAndRider({
      rider: mate0,
      darkMetalMat,
      silverMetalMat,
      rubberMat,
      accentMat,
      baseCadenceRpm: 82,
    });
    this.teammatePedaler.group.position.set(-3.75, 0, 0.9);
    this.teammatePedaler.group.rotation.y = 0.16;
    this.root.add(this.teammatePedaler.group);

    // 5. Standing Teammates & Team Soigneur chatting by the Open Bus Door
    const standPositions: Array<{ x: number; z: number; yaw: number; rider: RiderState; isStaff?: boolean }> = [
      {
        x: 1.05,
        z: 0.75,
        yaw: 0.55,
        rider: params.teammates[1] ?? params.playerRider,
      },
      {
        x: 2.25,
        z: 0.55,
        yaw: -0.65,
        rider: params.teammates[2] ?? mate0,
      },
      {
        x: 2.85,
        z: 1.15,
        yaw: -1.15,
        rider: params.teammates[3] ?? mate0,
      },
      {
        x: 1.65,
        z: 0.2,
        yaw: 0.15,
        rider: params.playerRider,
        isStaff: true,
      },
    ];
    for (let i = 0; i < standPositions.length; i++) {
      const sp = standPositions[i];
      const standing = this.buildStandingPerson(sp.rider, Boolean(sp.isStaff), i * 1.7);
      standing.group.position.set(sp.x, 0, sp.z);
      standing.group.rotation.y = sp.yaw;
      this.root.add(standing.group);
      this.standingTeammates.push(standing);
    }

    // 6. Spare Team Bikes propped near the bus & paddock barriers
    const spareBike1 = this.buildStaticRoadBike(kit.jersey, darkMetalMat, silverMetalMat, rubberMat);
    spareBike1.position.set(0.35, 0, 1.45);
    spareBike1.rotation.y = -0.22;
    spareBike1.rotation.x = -0.1;
    this.root.add(spareBike1);

    const spareBike2 = this.buildStaticRoadBike(kit.jersey, darkMetalMat, silverMetalMat, rubberMat);
    spareBike2.position.set(4.15, 0, 1.05);
    spareBike2.rotation.y = 0.35;
    spareBike2.rotation.x = -0.1;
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
    // Bidons standing on top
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

    // Multi-material coach hull: +Z and -Z faces use the sharp CanvasTexture team livery
    const hullGeo = this.trackGeo(new THREE.BoxGeometry(busLen, busHeight, busWidth));
    const hullMats = [
      opts.primaryPaintMat, // +X front
      opts.bibMat,          // -X rear
      opts.primaryPaintMat, // +Y roof
      opts.darkMetalMat,    // -Y undercarriage
      liverySideMat,        // +Z awning/door side
      liverySideMat,        // -Z far side
    ];
    const hullMesh = new THREE.Mesh(hullGeo, hullMats);
    hullMesh.position.set(0, chassisFloorY + busHeight / 2, 0);
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    bus.add(hullMesh);

    // Sloped aerodynamic front brow & panoramic windshield (+X nose)
    const windshield = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.14, 1.55, 2.34)),
      opts.glassMat
    );
    windshield.position.set(busLen / 2 + 0.02, chassisFloorY + 2.18, 0);
    windshield.rotation.z = 0.06;
    bus.add(windshield);

    // Front destination LED sign above windshield
    const destSign = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.1, 0.24, 1.6)),
      opts.interiorDarkMat
    );
    destSign.position.set(busLen / 2 + 0.04, chassisFloorY + 3.04, 0);
    bus.add(destSign);

    // Front bumper, grille & warm white headlights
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

    // Swept side mirrors on front +X corners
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

    // Roof HVAC pods & satellite dome
    const hvacGeo = this.trackGeo(new THREE.BoxGeometry(2.6, 0.26, 1.75));
    for (const hx of [-2.4, 1.9]) {
      const hvac = new THREE.Mesh(hvacGeo, opts.silverMetalMat);
      hvac.position.set(hx, chassisFloorY + busHeight + 0.13, 0);
      hvac.castShadow = true;
      bus.add(hvac);
    }

    // Open mid-bus entry doorway (+Z face at x = 1.65) with dark stairwell & swung-open panels
    const doorX = 1.65;
    const doorW = 1.05;
    const doorH = 2.15;
    const doorwayRecess = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(doorW, doorH, 0.08)),
      opts.interiorDarkMat
    );
    doorwayRecess.position.set(doorX, chassisFloorY + doorH / 2 + 0.02, busWidth / 2 + 0.015);
    bus.add(doorwayRecess);

    // Interior bus steps
    const stepGeo = this.trackGeo(new THREE.BoxGeometry(doorW - 0.12, 0.06, 0.28));
    for (let st = 0; st < 3; st++) {
      const step = new THREE.Mesh(stepGeo, opts.silverMetalMat);
      step.position.set(doorX, chassisFloorY + 0.1 + st * 0.22, busWidth / 2 - 0.05);
      bus.add(step);
    }

    // Two swung-open painted bus door panels flanking the entry (just like the reference photo!)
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

    // 3 Axles (1 front + 2 rear tag axles = 6 grounded wheels)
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

    const axleXs = [-4.6, -3.15, 4.35];
    for (const ax of axleXs) {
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

    // Extended Retractable Team Awning projecting over +Z paddock
    const awningLen = 11.4;
    const awningDepth = 3.45;
    const awningTopY = chassisFloorY + busHeight - 0.06;

    // Cassette housing along bus roof edge
    const cassette = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen + 0.2, 0.18, 0.24)),
      opts.darkMetalMat
    );
    cassette.position.set(-0.2, awningTopY, busWidth / 2 + 0.12);
    cassette.castShadow = true;
    bus.add(cassette);

    // Sloped canopy fabric panel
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
    awningPivot.rotation.x = 0.16; // gentle rain-runoff slope toward paddock

    const canopy = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(awningLen, 0.045, awningDepth)),
      awningFabricMat
    );
    canopy.position.set(0, 0, awningDepth / 2);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    awningPivot.add(canopy);

    // Front fascia beam with team accent trim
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

    // Underside tension rafters
    const rafterGeo = this.trackGeo(new THREE.BoxGeometry(0.06, 0.06, awningDepth));
    for (const rx of [-5.2, -1.75, 1.75, 5.2]) {
      const rafter = new THREE.Mesh(rafterGeo, opts.silverMetalMat);
      rafter.position.set(rx, -0.05, awningDepth / 2);
      awningPivot.add(rafter);
    }
    bus.add(awningPivot);

    // Telescopic awning support legs grounded on paddock asphalt (y = 0)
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

  private buildStationaryTrainerAndRider(opts: {
    rider: RiderState;
    darkMetalMat: THREE.MeshStandardMaterial;
    silverMetalMat: THREE.MeshStandardMaterial;
    rubberMat: THREE.MeshStandardMaterial;
    accentMat: THREE.MeshStandardMaterial;
    baseCadenceRpm: number;
  }): AnimatedPedalerRig {
    const group = new THREE.Group();
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(opts.rider, kit);

    const jerseyMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.jersey, roughness: 0.7, metalness: 0.02 })
    );
    const accentMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.accent, roughness: 0.65, metalness: 0.05 })
    );
    const sleeveMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.sleeve, roughness: 0.7, metalness: 0.02 })
    );
    const bibMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.bib, roughness: 0.78, metalness: 0.02 })
    );
    const helmetMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.helmet, roughness: 0.32, metalness: 0.12 })
    );
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.skin, roughness: 0.72, metalness: 0.0 })
    );
    const sockMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.sock, roughness: 0.75, metalness: 0.0 })
    );
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.jersey, roughness: 0.28, metalness: 0.35 })
    );

    // 1. Rubber Trainer Sweat Mat (grounded at y = 0.008)
    const matMesh = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.15, 0.016, 0.94)),
      opts.rubberMat
    );
    matMesh.position.set(0.05, 0.008, 0);
    matMesh.receiveShadow = true;
    group.add(matMesh);

    const matBorder = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.05, 0.018, 0.04)),
      accentMat
    );
    matBorder.position.set(0.05, 0.009, 0.42);
    group.add(matBorder);

    // 2. Direct-Drive Smart Trainer Unit (rear axle at x = -0.52, y = 0.35)
    const rearAxleX = -0.52;
    const axleY = 0.35;

    // A-frame trainer stabilizer legs
    const trainerCenterFoot = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.62, 0.06, 0.14)),
      opts.darkMetalMat
    );
    trainerCenterFoot.position.set(rearAxleX, 0.045, 0);
    trainerCenterFoot.castShadow = true;
    group.add(trainerCenterFoot);

    const trainerCrossLeg = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.14, 0.055, 0.66)),
      opts.darkMetalMat
    );
    trainerCrossLeg.position.set(rearAxleX - 0.1, 0.045, 0);
    trainerCrossLeg.castShadow = true;
    group.add(trainerCrossLeg);

    // Main direct-drive trainer body tower
    const trainerTower = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.32, 0.42, 0.18)),
      opts.darkMetalMat
    );
    trainerTower.position.set(rearAxleX - 0.04, 0.26, 0);
    trainerTower.castShadow = true;
    group.add(trainerTower);

    // Spinning machined silver flywheel disk (rotates around Z axis)
    const flywheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.135, 0.135, 0.06, 20));
    flywheelGeo.rotateX(Math.PI / 2);
    const flywheelMesh = new THREE.Mesh(flywheelGeo, opts.silverMetalMat);
    flywheelMesh.position.set(rearAxleX - 0.12, 0.26, 0.08);
    // Add spoke notch on flywheel so rotation is visibly crisp
    const spokeNotch = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.22, 0.025, 0.068)),
      opts.darkMetalMat
    );
    flywheelMesh.add(spokeNotch);
    group.add(flywheelMesh);

    // Front wheel riser block & front wheel (x = +0.52)
    const frontAxleX = 0.52;
    const riserBlock = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.24, 0.065, 0.16)),
      opts.darkMetalMat
    );
    riserBlock.position.set(frontAxleX, 0.045, 0);
    group.add(riserBlock);

    const wheelTorus = this.trackGeo(new THREE.TorusGeometry(0.32, 0.024, 10, 26));
    const frontWheel = new THREE.Mesh(wheelTorus, opts.rubberMat);
    frontWheel.position.set(frontAxleX, axleY + 0.03, 0);
    frontWheel.castShadow = true;
    group.add(frontWheel);

    const frontRim = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(0.285, 0.015, 8, 26)),
      opts.darkMetalMat
    );
    frontRim.position.set(frontAxleX, axleY + 0.03, 0);
    group.add(frontRim);

    // 3. Road Bike Frame mounted onto Direct-Drive Trainer (facing +X)
    const bbX = -0.1;
    const bbY = 0.29;
    const seatTopX = -0.26;
    const seatTopY = 0.86;
    const headTopX = 0.36;
    const headTopY = 0.84;

    const addTube = (
      x1: number,
      y1: number,
      z1: number,
      x2: number,
      y2: number,
      z2: number,
      r: number,
      mat: THREE.Material
    ) => {
      const p1 = new THREE.Vector3(x1, y1, z1);
      const p2 = new THREE.Vector3(x2, y2, z2);
      const len = p1.distanceTo(p2);
      if (len < 1e-4) return;
      const geo = this.trackGeo(new THREE.CylinderGeometry(r, r, len, 8));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(p1).add(p2).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        p2.clone().sub(p1).normalize()
      );
      mesh.castShadow = true;
      group.add(mesh);
    };

    // Main triangle + fork + stays
    addTube(bbX, bbY, 0, seatTopX, seatTopY, 0, 0.02, frameMat);
    addTube(bbX, bbY, 0, headTopX, headTopY - 0.12, 0, 0.022, frameMat);
    addTube(seatTopX, seatTopY - 0.05, 0, headTopX, headTopY - 0.04, 0, 0.018, frameMat);
    addTube(headTopX, headTopY, 0, frontAxleX, axleY + 0.03, 0.045, 0.015, frameMat);
    addTube(headTopX, headTopY, 0, frontAxleX, axleY + 0.03, -0.045, 0.015, frameMat);
    addTube(bbX, bbY, 0.04, rearAxleX, axleY, 0.06, 0.013, frameMat);
    addTube(bbX, bbY, -0.04, rearAxleX, axleY, -0.06, 0.013, frameMat);
    addTube(seatTopX, seatTopY - 0.08, 0.025, rearAxleX, axleY, 0.06, 0.011, frameMat);
    addTube(seatTopX, seatTopY - 0.08, -0.025, rearAxleX, axleY, -0.06, 0.011, frameMat);

    // Saddle & stem/handlebars
    const saddle = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.24, 0.04, 0.12)),
      opts.darkMetalMat
    );
    saddle.position.set(seatTopX - 0.02, seatTopY + 0.07, 0);
    group.add(saddle);

    addTube(headTopX, headTopY, 0, headTopX + 0.11, headTopY + 0.05, 0, 0.016, opts.darkMetalMat);
    const handlebar = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8)),
      opts.darkMetalMat
    );
    handlebar.rotation.x = Math.PI / 2;
    handlebar.position.set(headTopX + 0.12, headTopY + 0.05, 0);
    group.add(handlebar);

    // Rotating crankset & chainring at bottom bracket
    const crankGroup = new THREE.Group();
    crankGroup.position.set(bbX, bbY, 0);
    const chainring = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.095, 0.095, 0.014, 16)),
      opts.silverMetalMat
    );
    chainring.rotation.x = Math.PI / 2;
    chainring.position.z = 0.055;
    crankGroup.add(chainring);

    const crankArmGeo = this.trackGeo(new THREE.BoxGeometry(0.025, 0.17, 0.016));
    const rightCrank = new THREE.Mesh(crankArmGeo, opts.darkMetalMat);
    rightCrank.position.set(0, -0.08, 0.08);
    crankGroup.add(rightCrank);
    const leftCrank = new THREE.Mesh(crankArmGeo, opts.darkMetalMat);
    leftCrank.position.set(0, 0.08, -0.08);
    crankGroup.add(leftCrank);
    group.add(crankGroup);

    // 4. Mounted Cyclist (Articulated Torso + 2-Bone Pedaling Legs)
    const hipY = seatTopY + 0.13;
    const hipX = seatTopX - 0.01;

    const pelvis = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.22, 0.14, 0.28)),
      bibMat
    );
    pelvis.position.set(hipX, hipY, 0);
    pelvis.castShadow = true;
    group.add(pelvis);

    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(hipX, hipY + 0.04, 0);
    torsoGroup.rotation.z = -0.72; // realistic forward road-bike posture toward +X

    const torsoMesh = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.24, 0.48, 0.32)),
      jerseyMat
    );
    torsoMesh.position.set(0, 0.24, 0);
    torsoMesh.castShadow = true;
    torsoGroup.add(torsoMesh);

    const chestBand = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.252, 0.12, 0.33)),
      accentMat
    );
    chestBand.position.set(0, 0.27, 0);
    torsoGroup.add(chestBand);

    // Head & Aero Cycling Helmet
    const headMesh = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.105, 14, 12)), skinMat);
    headMesh.position.set(0.05, 0.56, 0);
    headMesh.castShadow = true;
    torsoGroup.add(headMesh);

    const helmetMesh = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.118, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62)),
      helmetMat
    );
    helmetMesh.position.set(0.03, 0.585, 0);
    helmetMesh.rotation.z = 0.25;
    helmetMesh.castShadow = true;
    torsoGroup.add(helmetMesh);

    // Arms reaching forward to the hoods
    const upperArmGeo = this.trackGeo(new THREE.CylinderGeometry(0.044, 0.038, 0.28, 8));
    const foreArmGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.03, 0.28, 8));
    for (const side of [-1, 1]) {
      const sleeve = new THREE.Mesh(upperArmGeo, sleeveMat);
      sleeve.position.set(0.13, 0.34, side * 0.19);
      sleeve.rotation.z = -0.95;
      sleeve.castShadow = true;
      torsoGroup.add(sleeve);

      const foreArm = new THREE.Mesh(foreArmGeo, skinMat);
      foreArm.position.set(0.32, 0.22, side * 0.19);
      foreArm.rotation.z = -1.25;
      foreArm.castShadow = true;
      torsoGroup.add(foreArm);
    }
    group.add(torsoGroup);

    // Articulated Left & Right Legs (Thigh -> Shin -> Sock -> Cycling Shoe)
    const buildLeg = (zOffset: number) => {
      const thighGroup = new THREE.Group();
      thighGroup.position.set(hipX, hipY - 0.02, zOffset);

      const thighMesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.068, 0.054, 0.41, 10)),
        bibMat
      );
      thighMesh.position.y = -0.205;
      thighMesh.castShadow = true;
      thighGroup.add(thighMesh);

      const shinGroup = new THREE.Group();
      shinGroup.position.y = -0.41;

      const calfMesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.048, 0.038, 0.27, 10)),
        skinMat
      );
      calfMesh.position.y = -0.135;
      calfMesh.castShadow = true;
      shinGroup.add(calfMesh);

      const sockMesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.04, 0.036, 0.15, 10)),
        sockMat
      );
      sockMesh.position.y = -0.34;
      shinGroup.add(sockMesh);

      const shoeMesh = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.22, 0.075, 0.088)),
        sockMat
      );
      shoeMesh.position.set(0.055, -0.43, 0);
      shoeMesh.castShadow = true;
      shinGroup.add(shoeMesh);

      thighGroup.add(shinGroup);
      group.add(thighGroup);
      return { thighGroup, shinGroup };
    };

    const leftLeg = buildLeg(-0.11);
    const rightLeg = buildLeg(0.11);

    const rig: AnimatedPedalerRig = {
      group,
      crankGroup,
      flywheelMesh,
      leftThigh: leftLeg.thighGroup,
      leftShin: leftLeg.shinGroup,
      rightThigh: rightLeg.thighGroup,
      rightShin: rightLeg.shinGroup,
      torsoGroup,
      pedalAngle: opts.baseCadenceRpm * 0.03,
      baseCadenceRpm: opts.baseCadenceRpm,
    };

    this.applyLegKinematics(rig, 0);
    return rig;
  }

  private applyLegKinematics(rig: AnimatedPedalerRig, timeSec: number): void {
    const bbX = -0.1;
    const bbY = 0.29;
    const hipX = -0.27;
    const hipY = 0.97;
    const crankR = 0.17;
    const l1 = 0.41;
    const l2 = 0.41;

    rig.crankGroup.rotation.z = -rig.pedalAngle;

    const solveLeg = (angle: number, thigh: THREE.Group, shin: THREE.Group) => {
      const px = bbX + Math.sin(angle) * crankR;
      const py = bbY + Math.cos(angle) * crankR;
      const dx = px - hipX;
      const dy = py - hipY;
      const dist = Math.max(0.18, Math.min(l1 + l2 - 0.02, Math.hypot(dx, dy)));

      // Law of cosines for knee bend (knee bends forward toward +X)
      const cosKnee = Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - dist * dist) / (2 * l1 * l2)));
      const kneeInterior = Math.acos(cosKnee);
      const cosHipOffset = Math.max(
        -1,
        Math.min(1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist))
      );
      const hipOffset = Math.acos(cosHipOffset);
      // Angle from straight down (-Y) toward +X
      const baseAngle = Math.atan2(dx, -dy);
      const thighAngle = baseAngle + hipOffset;
      const shinRelAngle = -(Math.PI - kneeInterior);

      thigh.rotation.z = thighAngle;
      shin.rotation.z = shinRelAngle;
    };

    solveLeg(rig.pedalAngle, rig.rightThigh, rig.rightShin);
    solveLeg(rig.pedalAngle + Math.PI, rig.leftThigh, rig.leftShin);

    // Subtle realistic cadence shoulder sway
    rig.torsoGroup.rotation.x = Math.sin(rig.pedalAngle) * 0.035;
    rig.torsoGroup.rotation.z = -0.72 + Math.sin(timeSec * 2.1) * 0.015;
  }

  private buildStandingPerson(
    rider: RiderState,
    isStaff: boolean,
    phaseOffset: number
  ): StandingTeammateRig {
    const group = new THREE.Group();
    const kit = createBlankKitColors();
    resolveRiderKitColors3D(rider, kit);

    const topMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isStaff ? '#1e293b' : kit.jersey,
        roughness: 0.72,
      })
    );
    const bandMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isStaff ? kit.jersey : kit.accent,
        roughness: 0.65,
      })
    );
    const bottomMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isStaff ? '#252f3f' : kit.bib,
        roughness: 0.8,
      })
    );
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: kit.skin, roughness: 0.72 })
    );
    const helmetMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isStaff ? '#3b2f2f' : kit.helmet,
        roughness: isStaff ? 0.85 : 0.35,
      })
    );
    const shoeMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: isStaff ? '#1f242e' : kit.sock, roughness: 0.7 })
    );

    // Legs (grounded cleanly at y = 0)
    const legGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.045, 0.44, 10));
    const lowerLegGeo = this.trackGeo(new THREE.CylinderGeometry(0.044, 0.036, 0.42, 10));
    const shoeGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.07, 0.24));

    for (const side of [-0.1, 0.1]) {
      const upper = new THREE.Mesh(legGeo, bottomMat);
      upper.position.set(side, 0.68, 0);
      upper.castShadow = true;
      group.add(upper);

      const lower = new THREE.Mesh(lowerLegGeo, isStaff ? bottomMat : skinMat);
      lower.position.set(side, 0.26, 0);
      lower.castShadow = true;
      group.add(lower);

      const shoe = new THREE.Mesh(shoeGeo, shoeMat);
      shoe.position.set(side, 0.035, 0.04);
      shoe.castShadow = true;
      group.add(shoe);
    }

    // Torso
    const torso = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.36, 0.54, 0.21)), topMat);
    torso.position.set(0, 1.16, 0);
    torso.castShadow = true;
    group.add(torso);

    const band = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.37, 0.11, 0.22)), bandMat);
    band.position.set(0, 1.2, 0);
    group.add(band);

    // Left arm hanging naturally
    const armGeo = this.trackGeo(new THREE.CylinderGeometry(0.042, 0.034, 0.52, 8));
    const leftArm = new THREE.Mesh(armGeo, isStaff ? topMat : skinMat);
    leftArm.position.set(-0.23, 1.12, 0);
    leftArm.rotation.z = 0.08;
    leftArm.castShadow = true;
    group.add(leftArm);

    // Right arm (with subtle gesture / holding bidon)
    const rightArmGroup = new THREE.Group();
    rightArmGroup.position.set(0.23, 1.36, 0);
    const rightArm = new THREE.Mesh(armGeo, isStaff ? topMat : skinMat);
    rightArm.position.y = -0.24;
    rightArm.castShadow = true;
    rightArmGroup.add(rightArm);
    if (!isStaff) {
      const bottle = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.034, 0.034, 0.19, 8)),
        bandMat
      );
      bottle.position.set(0, -0.5, 0.07);
      rightArmGroup.add(bottle);
    }
    group.add(rightArmGroup);

    // Head & Helmet / Hair
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.54, 0);
    const head = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.105, 12, 10)), skinMat);
    head.castShadow = true;
    headGroup.add(head);

    const cap = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.116, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58)),
      helmetMat
    );
    cap.position.y = 0.02;
    cap.castShadow = true;
    headGroup.add(cap);
    group.add(headGroup);

    return { group, headGroup, rightArmGroup, phaseOffset };
  }

  private buildStaticRoadBike(
    frameColor: THREE.Color,
    darkMetalMat: THREE.MeshStandardMaterial,
    silverMetalMat: THREE.MeshStandardMaterial,
    rubberMat: THREE.MeshStandardMaterial
  ): THREE.Group {
    const bike = new THREE.Group();
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: frameColor, roughness: 0.3, metalness: 0.32 })
    );
    const wheelGeo = this.trackGeo(new THREE.TorusGeometry(0.32, 0.022, 8, 22));
    for (const wx of [-0.52, 0.52]) {
      const wheel = new THREE.Mesh(wheelGeo, rubberMat);
      wheel.position.set(wx, 0.34, 0);
      wheel.castShadow = true;
      bike.add(wheel);
      const hub = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.09, 8)),
        silverMetalMat
      );
      hub.rotation.x = Math.PI / 2;
      hub.position.set(wx, 0.34, 0);
      bike.add(hub);
    }

    const topTube = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.58, 8)),
      frameMat
    );
    topTube.rotation.z = Math.PI / 2;
    topTube.position.set(0.04, 0.78, 0);
    topTube.castShadow = true;
    bike.add(topTube);

    const downTube = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.66, 8)),
      frameMat
    );
    downTube.position.set(0.1, 0.54, 0);
    downTube.rotation.z = -0.78;
    downTube.castShadow = true;
    bike.add(downTube);

    const seatTube = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.58, 8)),
      frameMat
    );
    seatTube.position.set(-0.18, 0.58, 0);
    seatTube.rotation.z = 0.25;
    bike.add(seatTube);

    const saddle = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.22, 0.035, 0.11)),
      darkMetalMat
    );
    saddle.position.set(-0.26, 0.9, 0);
    bike.add(saddle);

    const bars = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.013, 0.013, 0.38, 8)),
      darkMetalMat
    );
    bars.rotation.x = Math.PI / 2;
    bars.position.set(0.42, 0.84, 0);
    bike.add(bars);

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

    // Retractable barrier ribbons between posts (leaving clean view gap in front of player)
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

    // 1. Animate player pedaling & flywheel driven by real-time BLE cadence/watts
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
      this.playerPedaler.flywheelMesh.rotation.z -= rps * Math.PI * 10 * dt;
      this.applyLegKinematics(this.playerPedaler, this.animClockSec);
    }

    // 2. Animate adjacent spinning teammate
    if (this.teammatePedaler) {
      const mateRps = this.teammatePedaler.baseCadenceRpm / 60;
      this.teammatePedaler.pedalAngle =
        (this.teammatePedaler.pedalAngle + mateRps * Math.PI * 2 * dt) % (Math.PI * 2);
      this.teammatePedaler.flywheelMesh.rotation.z -= mateRps * Math.PI * 10 * dt;
      this.applyLegKinematics(this.teammatePedaler, this.animClockSec + 1.4);
    }

    // 3. Subtle natural idle animations on standing teammates by the bus door
    for (let i = 0; i < this.standingTeammates.length; i++) {
      const st = this.standingTeammates[i];
      const t = this.animClockSec + st.phaseOffset;
      st.headGroup.rotation.y = Math.sin(t * 0.85) * 0.18;
      st.rightArmGroup.rotation.x = -0.18 + Math.sin(t * 1.1) * 0.12;
    }

    // 4. Smoothly damped camera across the 3 paddock presets
    this.currentPreset = params.cameraPreset;
    const subtleDrift = Math.sin(this.animClockSec * 0.28) * 0.18;
    if (this.currentPreset === 'rider-side') {
      _camTargetPos.set(-0.55 + subtleDrift * 0.4, 1.48, 3.85);
      _camTargetLook.set(-1.35, 1.05, 0.75);
    } else if (this.currentPreset === 'paddock-wide') {
      _camTargetPos.set(5.4 + subtleDrift, 3.15, 9.2);
      _camTargetLook.set(-0.4, 1.45, -0.5);
    } else {
      // 'bus-awning' hero framing matching the WorldTour team bus paddock photo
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
