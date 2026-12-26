/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';

/**
 * Shared metric road-bike anchor constants (1 unit = 1 meter).
 * Coordinate convention in rider-local space:
 *   Origin (0, 0, 0) = road contact midpoint between rear & front tires.
 *   +Z = forward, +Y = road normal (up), +X = rider-left (drivetrain is on -X, disc rotors on +X).
 */
export const BIKE_WHEEL_RADIUS_M = 0.35;
export const BIKE_REAR_HUB_Z = -0.50;
export const BIKE_FRONT_HUB_Z = 0.50;
export const BIKE_HUB_Y = 0.35;
export const BIKE_BB_Z = -0.06;
export const BIKE_BB_Y = 0.28;
export const BIKE_CRANK_LEN_M = 0.175;
export const BIKE_SHOE_BALL_Z_M = 0.098;
export const BIKE_SHOE_SOLE_DROP_Y_M = 0.068;

export interface LoftRingSpec {
  /** Axial position along +Y. */
  y: number;
  /** Half-width along X (lateral). */
  rx: number;
  /** Half-depth along Z (anterior/posterior). */
  rz: number;
  /** Optional lateral center offset along X. */
  ox?: number;
  /** Optional forward/back center offset along Z. */
  oz?: number;
  /** Optional vertex color hex for faces adjacent to this ring (default 0xffffff). */
  color?: number;
  /** Optional side-stripe highlight hex applied to ±X lateral facets on this ring. */
  sideStripeColor?: number;
}

export interface LoftProfileOptions {
  /** Number of vertices around each ring (default 8). */
  radialSegments?: number;
  /** Close the first ring with a flat fan cap (default true). */
  capBottom?: boolean;
  /** Close the last ring with a flat fan cap (default true). */
  capTop?: boolean;
  /** Starting azimuth offset in radians (default Math.PI / radialSegments for flat side/front faces). */
  angleOffset?: number;
  /** Optional bottom cap override color. */
  bottomCapColor?: number;
  /** Optional top cap override color. */
  topCapColor?: number;
}

export interface GeometryPartInput {
  geom: THREE.BufferGeometry;
  color?: number;
}

const UP_Y = new THREE.Vector3(0, 1, 0);

/**
 * Merges multiple BufferGeometries into a single non-indexed flat-shaded BufferGeometry
 * carrying `position`, `normal`, and `color` attributes. Disposes all input geometries.
 */
export function mergePartGeometries(parts: GeometryPartInput[]): THREE.BufferGeometry {
  const expanded: Array<{ pos: Float32Array; norm: Float32Array; col: Float32Array }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    // Always recompute flat face normals on the non-indexed triangle soup
    src.computeVertexNormals();

    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);

    const existingCol = src.getAttribute('color');
    tmpColor.setHex(parts[i].color ?? 0xffffff);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      if (existingCol) {
        col[k] = existingCol.getX(v);
        col[k + 1] = existingCol.getY(v);
        col[k + 2] = existingCol.getZ(v);
      } else {
        col[k] = tmpColor.r;
        col[k + 1] = tmpColor.g;
        col[k + 2] = tmpColor.b;
      }
    }

    expanded.push({ pos, norm, col });
    totalVerts += count;

    if (src !== parts[i].geom) {
      src.dispose();
    }
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, offset);
    outNorm.set(expanded[i].norm, offset);
    outCol.set(expanded[i].col, offset);
    offset += expanded[i].pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Lofts a sequence of anatomical cross-section rings into a crisp non-indexed flat-shaded
 * BufferGeometry with per-face normals and per-band vertex colors.
 */
export function buildLoftedProfileGeometry(
  rings: readonly LoftRingSpec[],
  radialSegmentsOrOptions: number | LoftProfileOptions = 8
): THREE.BufferGeometry {
  const opts: LoftProfileOptions =
    typeof radialSegmentsOrOptions === 'number'
      ? { radialSegments: radialSegmentsOrOptions }
      : radialSegmentsOrOptions;

  const segs = Math.max(3, opts.radialSegments ?? 8);
  const capBottom = opts.capBottom ?? true;
  const capTop = opts.capTop ?? true;
  const angleOffset = opts.angleOffset ?? Math.PI / segs;

  const ringCount = rings.length;
  if (ringCount < 2) {
    throw new Error('buildLoftedProfileGeometry requires at least 2 rings');
  }

  // Precompute ring perimeter coordinates [ringIdx][segIdx]
  const ringPtsX: Float32Array[] = [];
  const ringPtsY: Float32Array[] = [];
  const ringPtsZ: Float32Array[] = [];

  for (let r = 0; r < ringCount; r++) {
    const spec = rings[r];
    const ox = spec.ox ?? 0;
    const oz = spec.oz ?? 0;
    const px = new Float32Array(segs);
    const py = new Float32Array(segs);
    const pz = new Float32Array(segs);
    for (let s = 0; s < segs; s++) {
      // Counter-clockwise in XZ when viewed from +Y -> outward-facing normals
      const theta = angleOffset + (s / segs) * Math.PI * 2;
      px[s] = ox + Math.sin(theta) * spec.rx;
      py[s] = spec.y;
      pz[s] = oz + Math.cos(theta) * spec.rz;
    }
    ringPtsX.push(px);
    ringPtsY.push(py);
    ringPtsZ.push(pz);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const cTmp = new THREE.Color();

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    hexColor: number
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    cTmp.setHex(hexColor);
    colors.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
  };

  for (let r = 0; r < ringCount - 1; r++) {
    const rA = rings[r];
    const rB = rings[r + 1];
    const axArr = ringPtsX[r];
    const ayArr = ringPtsY[r];
    const azArr = ringPtsZ[r];
    const bxArr = ringPtsX[r + 1];
    const byArr = ringPtsY[r + 1];
    const bzArr = ringPtsZ[r + 1];

    const bandColor = rA.color ?? 0xffffff;

    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs;

      // Determine optional crisp lateral side-stripe facet color (facets centered near ±X)
      let faceColor = bandColor;
      if (rA.sideStripeColor !== undefined) {
        const midTheta = angleOffset + ((s + 0.5) / segs) * Math.PI * 2;
        if (Math.abs(Math.sin(midTheta)) > 0.88) {
          faceColor = rA.sideStripeColor;
        }
      }

      const a0x = axArr[s];
      const a0y = ayArr[s];
      const a0z = azArr[s];
      const a1x = axArr[sNext];
      const a1y = ayArr[sNext];
      const a1z = azArr[sNext];

      const b0x = bxArr[s];
      const b0y = byArr[s];
      const b0z = bzArr[s];
      const b1x = bxArr[sNext];
      const b1y = byArr[sNext];
      const b1z = bzArr[sNext];

      // Skip degenerate zero-area triangles at pole rings
      if (rA.rx > 1e-5 || rA.rz > 1e-5) {
        pushTri(a0x, a0y, a0z, a1x, a1y, a1z, b1x, b1y, b1z, faceColor);
      }
      if (rB.rx > 1e-5 || rB.rz > 1e-5) {
        pushTri(a0x, a0y, a0z, b1x, b1y, b1z, b0x, b0y, b0z, faceColor);
      }
    }
  }

  if (capBottom && (rings[0].rx > 1e-5 || rings[0].rz > 1e-5)) {
    const r0 = rings[0];
    const cx = r0.ox ?? 0;
    const cy = r0.y;
    const cz = r0.oz ?? 0;
    const px = ringPtsX[0];
    const py = ringPtsY[0];
    const pz = ringPtsZ[0];
    const col = opts.bottomCapColor ?? r0.color ?? 0xffffff;
    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs;
      pushTri(cx, cy, cz, px[sNext], py[sNext], pz[sNext], px[s], py[s], pz[s], col);
    }
  }

  if (capTop && (rings[ringCount - 1].rx > 1e-5 || rings[ringCount - 1].rz > 1e-5)) {
    const rLast = rings[ringCount - 1];
    const cx = rLast.ox ?? 0;
    const cy = rLast.y;
    const cz = rLast.oz ?? 0;
    const px = ringPtsX[ringCount - 1];
    const py = ringPtsY[ringCount - 1];
    const pz = ringPtsZ[ringCount - 1];
    const col = opts.topCapColor ?? rLast.color ?? 0xffffff;
    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs;
      pushTri(cx, cy, cz, px[s], py[s], pz[s], px[sNext], py[sNext], pz[sNext], col);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Creates a faceted elliptical/aero cross-section tube strictly from point A to point B.
 * Local X is lateral width (`rx`), local Z is profile depth (`rz`) perpendicular to the tube axis.
 */
function makeAeroTubeBetween(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rxStart: number,
  rzStart: number,
  rxEnd: number,
  rzEnd: number,
  radialSegments = 6
): THREE.BufferGeometry {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.004, dir.length());
  dir.divideScalar(len);

  const geom = buildLoftedProfileGeometry(
    [
      { y: 0, rx: rxStart, rz: rzStart },
      { y: len, rx: rxEnd, rz: rzEnd },
    ],
    { radialSegments, capBottom: true, capTop: true }
  );

  // Align local +Y to `dir` while keeping local +X horizontal whenever possible
  const side = new THREE.Vector3().crossVectors(UP_Y, dir);
  let basis: THREE.Matrix4;
  if (side.lengthSq() > 1e-6) {
    // Choose local +X perpendicular to YZ plane (true bike lateral axis) when tube lies in YZ
    const bikeLeft = new THREE.Vector3(1, 0, 0);
    const orthoZ = new THREE.Vector3().crossVectors(bikeLeft, dir);
    if (orthoZ.lengthSq() > 1e-6) {
      orthoZ.normalize();
      const orthoX = new THREE.Vector3().crossVectors(dir, orthoZ).normalize();
      basis = new THREE.Matrix4().makeBasis(orthoX, dir, orthoZ);
    } else {
      const quat = new THREE.Quaternion().setFromUnitVectors(UP_Y, dir);
      basis = new THREE.Matrix4().makeRotationFromQuaternion(quat);
    }
  } else {
    const quat = new THREE.Quaternion().setFromUnitVectors(UP_Y, dir);
    basis = new THREE.Matrix4().makeRotationFromQuaternion(quat);
  }

  basis.setPosition(a);
  geom.applyMatrix4(basis);
  return geom;
}

/**
 * Shared sculpted torso profile definition so `createSculptedTorsoGeometry`,
 * `createSculptedChestBandGeometry`, and `createSculptedJerseyBackPatchGeometry`
 * share the exact silhouette with a natural athletic cycling spine arch.
 * Spans unit spine axis y = 0.132 -> 1.045, anchored at the shared waist/sacrum pivot.
 */
const TORSO_PROFILE_RINGS: readonly LoftRingSpec[] = [
  // Clean lower jersey waist hem anchored at the shared hip/sacrum waist pivot
  { y: 0.132, rx: 0.136, rz: 0.100, oz: -0.008, color: 0xf4f4f6 },
  // Lower lumbar curve transitioning smoothly from the sacrum into the arched lower back
  { y: 0.210, rx: 0.148, rz: 0.110, oz: -0.028, color: 0xffffff },
  // Tapered athletic obliques & lumbar cycling arch
  { y: 0.375, rx: 0.162, rz: 0.121, oz: -0.052, color: 0xffffff },
  // Ribcage & curved mid-back arch apex
  { y: 0.560, rx: 0.180, rz: 0.130, oz: -0.066, color: 0xffffff },
  // Broad chest & lats rounding smoothly into upper thoracic back & deltoid cradle
  { y: 0.735, rx: 0.188, rz: 0.124, oz: -0.048, color: 0xffffff },
  // Sculpted lateral deltoid shoulder ring rolled slightly forward (receives upper-arm socket at ly=0.850)
  { y: 0.850, rx: 0.180, rz: 0.114, oz: -0.016, color: 0xffffff },
  // Athletic trapezius taper curving smoothly forward toward tucked neck
  { y: 0.940, rx: 0.142, rz: 0.096, oz: 0.014, color: 0xf4f6f9 },
  // Upper trapezius / base of aero jersey collar
  { y: 0.998, rx: 0.106, rz: 0.084, oz: 0.032, color: 0xecf0f4 },
  // Crisp short aero collar rim
  { y: 1.045, rx: 0.080, rz: 0.076, oz: 0.044, color: 0xe2e6ec },
];

/**
 * 1. Sculpted Pelvis / Glutes (Bib Shorts) coupled to the torso's forward pitch around the shared waist/sacrum pivot.
 * Top waist ring (y = +0.070m, rx = 0.128, rz = 0.092) is inset ~0.008m inside the torso's bottom waist cross-section
 * (rx = 0.136, rz = 0.100), while posterior glute vertices are pulled forward (+Z) and rounded smoothly downward into
 * the upper hamstrings/thigh sockets so the butt never juts out behind the lower back.
 */
export function createSculptedPelvisGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Underside saddle contact & perineum/sit-bones base resting flush against the saddle top
      { y: -0.052, rx: 0.102, rz: 0.066, oz: 0.024, color: 0xe6e8ec },
      // Rounded lower glutes curving smoothly forward into upper hamstrings & thigh sockets
      { y: -0.024, rx: 0.136, rz: 0.084, oz: 0.014, color: 0xffffff },
      // Mid hip & sacrum pulled forward (+Z) toward spine centerline (no protruding rear shelf)
      { y: 0.012, rx: 0.144, rz: 0.094, oz: 0.004, color: 0xffffff },
      // Upper hip bevel tapering cleanly into lower waist
      { y: 0.046, rx: 0.138, rz: 0.095, oz: -0.002, color: 0xf4f5f8 },
      // Clean top waist cap inset ~0.008m inside torso lower waist hem (rx 0.128 vs 0.136, rz 0.092 vs 0.100)
      { y: 0.070, rx: 0.128, rz: 0.092, oz: -0.006, color: 0xe2e5ea },
    ],
    { radialSegments: 8, capBottom: true, capTop: true }
  );
}

/**
 * 2. Sculpted Athletic Cyclist Torso (Jersey).
 * Unit spine axis y = 0.132..1.045 (scaled by torsoLen ≈ 0.495m by PelotonRenderer3D).
 */
export function createSculptedTorsoGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(TORSO_PROFILE_RINGS, {
    radialSegments: 8,
    capBottom: true,
    capTop: true,
    bottomCapColor: 0xd8dce2,
    topCapColor: 0xd8dce2,
  });
}

/**
 * 3. Sculpted Jersey Chest / Back Accent Stripe Band.
 * Sampled directly from `TORSO_PROFILE_RINGS` and offset outward by +0.007m so it wraps tightly
 * around the sculpted chest & arched back with zero Z-fighting from side and rear views.
 */
export function createSculptedChestBandGeometry(): THREE.BufferGeometry {
  const radialOffset = 0.007;
  const bandYStations = [0.445, 0.540, 0.720, 0.775];
  const bandRings: LoftRingSpec[] = bandYStations.map((y) => {
    const p = sampleTorsoProfileAtY(y);
    return {
      y,
      rx: p.rx + radialOffset,
      rz: p.rz + radialOffset,
      oz: p.oz,
      color: 0xffffff,
    };
  });

  return buildLoftedProfileGeometry(bandRings, {
    radialSegments: 8,
    capBottom: false,
    capTop: false,
  });
}

/**
 * 4. Sculpted Upper Arm + Aero Short-Sleeve Jersey Cuff (7-sided loft, unit axis y = 0 -> 1).
 * Rounded faceted shoulder cap overlaps deltoid socket cleanly; subtle contrasting cuff gripper band
 * near mid-lower bicep cleanly meets the forearm's elbow cap.
 */
export function createSculptedUpperArmGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Smooth tapered deltoid cap tucked cleanly inside the torso's lateral shoulder cradle
      { y: -0.088, rx: 0.020, rz: 0.022, color: 0xf4f5f8 },
      { y: -0.036, rx: 0.040, rz: 0.042, color: 0xffffff },
      { y: 0.055, rx: 0.047, rz: 0.049, color: 0xffffff },
      // Lean WorldTour skinsuit bicep / tricep taper
      { y: 0.340, rx: 0.044, rz: 0.046, color: 0xffffff },
      { y: 0.640, rx: 0.040, rz: 0.042, color: 0xffffff },
      // Crisp pro aero sleeve cuff gripper band
      { y: 0.760, rx: 0.039, rz: 0.041, color: 0xd0d6e0 },
      { y: 0.895, rx: 0.038, rz: 0.040, color: 0xc2cad6 },
      // Slight inward bevel at cuff opening
      { y: 0.935, rx: 0.034, rz: 0.036, color: 0xb8c0cc },
    ],
    { radialSegments: 7, capBottom: true, capTop: true, topCapColor: 0x9aa3b2 }
  );
}

/**
 * 5. Sculpted Forearm + Fingerless Cycling Glove (6-sided loft, unit axis y = 0 -> 1).
 * Starts with a rounded faceted elbow cap extending above y = 0 (overlapping upper-arm end so the
 * elbow never shows a gap when bent), tapers to a sleek wrist, and finishes in a dark charcoal
 * fingerless cycling glove cuff gripping the hoods/drops.
 */
export function createSculptedForearmGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Rounded faceted elbow cap tucked cleanly into sleeve cuff (zero gap at any elbow bend!)
      { y: -0.135, rx: 0.019, rz: 0.021, color: 0xf0f0f0 },
      { y: -0.055, rx: 0.036, rz: 0.038, color: 0xffffff },
      { y: 0.045, rx: 0.039, rz: 0.041, color: 0xffffff },
      // Lean forearm tapering cleanly to a wiry cyclist wrist
      { y: 0.240, rx: 0.037, rz: 0.040, color: 0xffffff },
      { y: 0.560, rx: 0.029, rz: 0.031, color: 0xffffff },
      { y: 0.785, rx: 0.026, rz: 0.028, color: 0xf4f4f4 },
      // Sculpted dark charcoal fingerless cycling glove wrist cuff & padded palm
      { y: 0.805, rx: 0.030, rz: 0.033, color: 0x2a303b },
      { y: 0.955, rx: 0.034, rz: 0.040, oz: 0.004, color: 0x1e232c },
      // Exposed fingerless knuckle/bar-grip curl
      { y: 1.015, rx: 0.031, rz: 0.036, oz: 0.008, color: 0xe6e6e6 },
      { y: 1.075, rx: 0.019, rz: 0.022, oz: 0.008, color: 0xd8d8d8 },
    ],
    { radialSegments: 6, capBottom: true, capTop: true, topCapColor: 0xc8c8c8 }
  );
}

/**
 * 6. Sculpted Muscular Thigh / Bib Shorts (8-sided loft, unit axis y = 0 -> 1).
 * Rounded hip cap overlaps pelvis cleanly; muscular quad/hamstring bulge tapers smoothly toward the
 * knee and finishes cleanly above the patella with a subtle mid-thigh leg-gripper band & side accent.
 */
export function createSculptedThighGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Rounded hip cap nested cleanly inside pelvis
      { y: -0.095, rx: 0.038, rz: 0.042, color: 0xeceef2 },
      { y: -0.035, rx: 0.072, rz: 0.078, oz: 0.004, color: 0xffffff },
      // Muscular upper quad & hamstring fullness
      { y: 0.140, rx: 0.080, rz: 0.088, oz: 0.007, color: 0xffffff, sideStripeColor: 0xe5eaf2 },
      { y: 0.420, rx: 0.074, rz: 0.082, oz: 0.009, color: 0xffffff, sideStripeColor: 0xe5eaf2 },
      { y: 0.690, rx: 0.064, rz: 0.070, oz: 0.006, color: 0xffffff, sideStripeColor: 0xe5eaf2 },
      // Crisp pro bib leg-gripper band right above knee
      { y: 0.805, rx: 0.059, rz: 0.064, oz: 0.004, color: 0xd2d8e2 },
      { y: 0.905, rx: 0.056, rz: 0.060, oz: 0.002, color: 0xc2c9d6 },
      // Slight inward cuff hem tucking cleanly around top of knee dome
      { y: 0.935, rx: 0.050, rz: 0.053, oz: 0.001, color: 0xaeb6c4 },
    ],
    { radialSegments: 8, capBottom: true, capTop: true, topCapColor: 0x9aa2b0 }
  );
}

/**
 * 7. Sculpted Lower Leg: Rounded Knee Cap -> Bulging Calf -> Slim Ankle (8-sided loft, y = 0 -> 1).
 * Starts with a full faceted knee cap dome extending above y = 0 (tucking cleanly inside the bib
 * leg-gripper cuff so knee gaps never appear at any pedal stroke angle), bulges naturally at the
 * gastrocnemius, and tapers cleanly into the white pro cycling sock cuff.
 */
export function createSculptedLowerLegGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Faceted rounded knee cap dome centered around joint pivot y = 0
      { y: -0.155, rx: 0.026, rz: 0.030, oz: 0.003, color: 0xf0f0f0 },
      { y: -0.075, rx: 0.044, rz: 0.050, oz: 0.006, color: 0xffffff },
      { y: 0.015, rx: 0.047, rz: 0.052, oz: 0.008, color: 0xffffff },
      // Lean Grand Tour lower leg & defined upper calf bulge (protruding subtly -Z posteriorly)
      { y: 0.160, rx: 0.044, rz: 0.049, oz: -0.002, color: 0xffffff },
      { y: 0.360, rx: 0.049, rz: 0.055, oz: -0.010, color: 0xffffff },
      { y: 0.580, rx: 0.043, rz: 0.048, oz: -0.007, color: 0xffffff },
      // Taper smoothly toward Achilles / slim ankle, overlapping inside the pro sock cuff
      { y: 0.840, rx: 0.034, rz: 0.037, oz: -0.002, color: 0xf6f6f6 },
      { y: 1.070, rx: 0.030, rz: 0.033, oz: 0.000, color: 0xeeeeee },
    ],
    { radialSegments: 8, capBottom: true, capTop: true }
  );
}

/**
 * 7b. Sculpted Pro Cycling Sock Shaft (8-sided loft, unit shin axis y = 0 -> 1).
 * Aligned strictly along the rider's actual `vCalfMid -> vAnkle` shin vector via `writeLimbInstance`
 * so the sock wraps seamlessly around the lower calf and tapers into the shoe ankle collar with
 * zero vertical detachment at any pedal angle.
 */
export function createSculptedProSockGeometry(): THREE.BufferGeometry {
  return buildLoftedProfileGeometry(
    [
      // Crisp white ribbed top cuff slightly proud of lower calf skin (clean overlap, zero Z-fighting)
      { y: -0.050, rx: 0.039, rz: 0.042, color: 0xf4f6f9 },
      { y: 0.005, rx: 0.041, rz: 0.044, color: 0xffffff },
      // Thin dark pro sock upper accent stripe near top cuff
      { y: 0.045, rx: 0.041, rz: 0.044, color: 0x2d3748 },
      { y: 0.145, rx: 0.041, rz: 0.044, color: 0x2d3748 },
      // Sleek aero sock body tapering naturally toward the Achilles & ankle
      { y: 0.175, rx: 0.040, rz: 0.043, color: 0xffffff },
      { y: 0.520, rx: 0.037, rz: 0.040, color: 0xffffff },
      { y: 0.860, rx: 0.035, rz: 0.038, color: 0xf8fafc },
      // Rounded ankle dome tucked cleanly inside the shoe's ankle collar
      { y: 1.030, rx: 0.033, rz: 0.036, color: 0xf2f5f9 },
      { y: 1.120, rx: 0.025, rz: 0.028, color: 0xe6ebf2 },
    ],
    { radialSegments: 8, capBottom: true, capTop: true, bottomCapColor: 0xdce2ea }
  );
}

/**
 * 8. Sculpted Aero Road Cycling Shoe (~32 tris + low ankle collar + carbon sole + cleat).
 * Anchored at ankle `(0, 0, 0)` pointing forward (`+Z`), pitching smoothly with the pedal stroke
 * while cradling the shin-aligned `createSculptedProSockGeometry()` at the ankle joint.
 */
export function createSculptedSockAndShoeGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];

  // Low sculpted ankle collar cradling the shin-aligned sock seamlessly at every footPitch angle
  const ankleCollar = buildLoftedProfileGeometry(
    [
      { y: -0.018, rx: 0.038, rz: 0.044, color: 0xf2f5f8 },
      { y: 0.012, rx: 0.039, rz: 0.044, color: 0xffffff },
      { y: 0.024, rx: 0.036, rz: 0.041, color: 0xf4f6f9 },
    ],
    { radialSegments: 8, capBottom: true, capTop: true, topCapColor: 0xdce2ea }
  );
  parts.push({ geom: ankleCollar });

  // Sculpted low-poly aero road shoe (~30 tris): lofted along Z (heel -> midfoot -> sloped toe box)
  // Built along +Y first then rotated +90 deg around X so loft axis points forward (+Z),
  // local Y becomes +Z, local Z becomes -Y!
  const shoeUpper = buildLoftedProfileGeometry(
    [
      // Contoured rounded heel cup back (z = -0.068)
      { y: -0.068, rx: 0.022, rz: 0.018, oz: 0.022, color: 0xe4e8ee },
      // Heel cup body (z = -0.046)
      { y: -0.046, rx: 0.039, rz: 0.034, oz: 0.028, color: 0xf2f5f8 },
      // Ankle collar / high instep arch (z = 0.008)
      { y: 0.008, rx: 0.044, rz: 0.036, oz: 0.026, color: 0xffffff },
      // Boa dial midfoot / sloped instep (z = 0.072)
      { y: 0.072, rx: 0.045, rz: 0.028, oz: 0.034, color: 0xffffff },
      // Tapered aero forefoot (z = 0.135)
      { y: 0.135, rx: 0.038, rz: 0.019, oz: 0.041, color: 0xf4f6fa },
      // Sleek tapered toe tip (z = 0.172)
      { y: 0.172, rx: 0.020, rz: 0.011, oz: 0.046, color: 0xe6eaf0 },
    ],
    { radialSegments: 6, capBottom: true, capTop: true }
  );
  // Rotate +90 deg around X: (x, y, z) -> (x, -z, y) so oz=+0.028 moves to y=-0.028 (below ankle)
  shoeUpper.rotateX(Math.PI / 2);
  parts.push({ geom: shoeUpper });

  // Thin dark sculpted carbon sole plate underneath shoe (y = -0.062..-0.052)
  const carbonSole = buildLoftedProfileGeometry(
    [
      { y: -0.062, rx: 0.024, rz: 0.007, oz: 0.057, color: 0x1b202a },
      { y: -0.030, rx: 0.038, rz: 0.007, oz: 0.057, color: 0x1e2430 },
      { y: 0.055, rx: 0.043, rz: 0.007, oz: 0.057, color: 0x1e2430 },
      { y: 0.132, rx: 0.036, rz: 0.006, oz: 0.056, color: 0x1b202a },
      { y: 0.170, rx: 0.018, rz: 0.005, oz: 0.054, color: 0x171b23 },
    ],
    { radialSegments: 4, capBottom: true, capTop: true }
  );
  carbonSole.rotateX(Math.PI / 2);
  parts.push({ geom: carbonSole });

  // Two subtle dark Boa dials & retention straps across the white instep (visible in side & rear 3/4 views)
  for (const dialSpec of [
    { z: 0.048, y: -0.011, w: 0.088 },
    { z: 0.098, y: -0.024, w: 0.082 },
  ]) {
    const strap = new THREE.BoxGeometry(dialSpec.w, 0.010, 0.013);
    strap.rotateX(0.32);
    strap.translate(0, dialSpec.y, dialSpec.z);
    parts.push({ geom: strap, color: 0x202632 });
    for (const side of [-1, 1]) {
      const boa = new THREE.BoxGeometry(0.010, 0.014, 0.014);
      boa.translate(side * (dialSpec.w * 0.5 + 0.002), dialSpec.y - 0.002, dialSpec.z);
      parts.push({ geom: boa, color: 0x151a24 });
    }
  }

  // Compact road cleat + pedal spindle block directly beneath ball of foot (forefoot)
  const cleat = new THREE.BoxGeometry(0.054, 0.016, 0.058);
  cleat.translate(0, -BIKE_SHOE_SOLE_DROP_Y_M, BIKE_SHOE_BALL_Z_M);
  parts.push({ geom: cleat, color: 0x11151d });

  return mergePartGeometries(parts);
}

interface AngledNeckStation {
  cy: number;
  cz: number;
  rx: number;
  rPerp: number;
  color: number;
}

/**
 * Lofts an elliptical neck tube perpendicular to the forward-leaning cervical spine curve
 * so the angled neck stays sleek behind the jaw and enters the jersey collar without bulging.
 */
function buildAngledNeckGeometry(
  stations: readonly AngledNeckStation[],
  segs = 7
): THREE.BufferGeometry {
  const count = stations.length;
  const angleOffset = Math.PI / segs;
  const ringPtsX: Float32Array[] = [];
  const ringPtsY: Float32Array[] = [];
  const ringPtsZ: Float32Array[] = [];

  for (let i = 0; i < count; i++) {
    const prev = stations[Math.max(0, i - 1)];
    const next = stations[Math.min(count - 1, i + 1)];
    let ty = next.cy - prev.cy;
    let tz = next.cz - prev.cz;
    const len = Math.hypot(ty, tz) || 1;
    ty /= len;
    tz /= len;
    // Right-handed frame (N, +X, T): N = (0, -tz, ty) points anterior-downward
    const ny = -tz;
    const nz = ty;
    const st = stations[i];
    const px = new Float32Array(segs);
    const py = new Float32Array(segs);
    const pz = new Float32Array(segs);
    for (let s = 0; s < segs; s++) {
      const theta = angleOffset + (s / segs) * Math.PI * 2;
      const c = Math.cos(theta) * st.rPerp;
      px[s] = Math.sin(theta) * st.rx;
      py[s] = st.cy + ny * c;
      pz[s] = st.cz + nz * c;
    }
    ringPtsX.push(px);
    ringPtsY.push(py);
    ringPtsZ.push(pz);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const cTmp = new THREE.Color();

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    hexColor: number
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    cTmp.setHex(hexColor);
    colors.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
  };

  for (let r = 0; r < count - 1; r++) {
    const axArr = ringPtsX[r];
    const ayArr = ringPtsY[r];
    const azArr = ringPtsZ[r];
    const bxArr = ringPtsX[r + 1];
    const byArr = ringPtsY[r + 1];
    const bzArr = ringPtsZ[r + 1];
    const bandColor = stations[r].color;

    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs;
      pushTri(
        axArr[s],
        ayArr[s],
        azArr[s],
        axArr[sNext],
        ayArr[sNext],
        azArr[sNext],
        bxArr[sNext],
        byArr[sNext],
        bzArr[sNext],
        bandColor
      );
      pushTri(
        axArr[s],
        ayArr[s],
        azArr[s],
        bxArr[sNext],
        byArr[sNext],
        bzArr[sNext],
        bxArr[s],
        byArr[s],
        bzArr[s],
        bandColor
      );
    }
  }

  // Cap tapered lower collar root
  const r0 = stations[0];
  const px0 = ringPtsX[0];
  const py0 = ringPtsY[0];
  const pz0 = ringPtsZ[0];
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs;
    pushTri(
      0,
      r0.cy,
      r0.cz,
      px0[sNext],
      py0[sNext],
      pz0[sNext],
      px0[s],
      py0[s],
      pz0[s],
      r0.color
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * 9. Sculpted Low-Poly Head + Neck (~76 tris).
 * Angled cervical neck connects cleanly downward/backward into the jersey collar; sculpted jawline,
 * chin, cheekbones, nose bridge, and subtle ear bevels using neutral white/light-grey vertex
 * shading so the deterministic natural skin tone palette multiplies cleanly.
 */
export function createSculptedHeadAndNeckGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];

  // Slender forward-angled cervical neck seated squarely inside the torso collar without dangling below the chin
  const neck = buildAngledNeckGeometry(
    [
      { cy: -0.100, cz: -0.098, rx: 0.032, rPerp: 0.032, color: 0xd6d6d6 },
      { cy: -0.084, cz: -0.072, rx: 0.041, rPerp: 0.038, color: 0xe2e2e2 },
      { cy: -0.064, cz: -0.042, rx: 0.039, rPerp: 0.038, color: 0xebebeb },
      { cy: -0.042, cz: -0.014, rx: 0.041, rPerp: 0.042, color: 0xf2f2f2 },
    ],
    7
  );
  parts.push({ geom: neck });

  // Sculpted faceted head (chin -> jaw -> cheeks -> brow -> cranium)
  const head = buildLoftedProfileGeometry(
    [
      // Defined chin underside
      { y: -0.092, rx: 0.032, rz: 0.044, oz: 0.032, color: 0xe2e2e2 },
      // Angled jawline & chin front
      { y: -0.062, rx: 0.064, rz: 0.078, oz: 0.018, color: 0xf5f5f5 },
      // Lower cheeks & mouth plane
      { y: -0.022, rx: 0.079, rz: 0.090, oz: 0.008, color: 0xffffff },
      // Cheekbones & upper face
      { y: 0.022, rx: 0.083, rz: 0.092, oz: 0.002, color: 0xffffff },
      // Brow ridge (tucking cleanly into helmet brim)
      { y: 0.060, rx: 0.078, rz: 0.088, oz: -0.004, color: 0xf4f4f4 },
      // Upper cranium tucked inside aero helmet shell (zero poke-through)
      { y: 0.092, rx: 0.056, rz: 0.066, oz: -0.012, color: 0xe8e8e8 },
    ],
    { radialSegments: 8, capBottom: true, capTop: true }
  );
  parts.push({ geom: head });

  // Sculpted low-poly nose bridge & tip (+Z face focal feature)
  const nose = buildLoftedProfileGeometry(
    [
      { y: -0.026, rx: 0.015, rz: 0.016, oz: 0.086, color: 0xf2f2f2 },
      { y: -0.014, rx: 0.013, rz: 0.022, oz: 0.092, color: 0xffffff },
      { y: 0.016, rx: 0.010, rz: 0.012, oz: 0.088, color: 0xffffff },
    ],
    { radialSegments: 4, capBottom: true, capTop: true }
  );
  parts.push({ geom: nose });

  // Subtle faceted ear bevels on ±X
  for (const side of [-1, 1]) {
    const ear = new THREE.BoxGeometry(0.018, 0.036, 0.024);
    ear.translate(side * 0.082, -0.004, -0.008);
    parts.push({ geom: ear, color: 0xf0f0f0 });
  }

  return mergePartGeometries(parts);
}

/**
 * Shared wrap-around panoramic shield curve (left -> right across X) modeled on Tadej Pogačar's
 * modern half-rim pro cycling shield sunglasses (Scicon Aeroshade / Oakley Sutro Lite silhouette):
 *   - Tall brow-hugging upper edge (~7mm below the helmet front brow lip at y = 0.045m)
 *   - Deep rimless cheek sweep down to y = -0.020m
 *   - Crisp inverted-V keyhole nose-bridge cutout at center (x = 0, yBot = +0.015m) so the nose sits cleanly underneath
 *   - Tight wrap curvature staying strictly inside ±0.082m lateral temple width
 */
interface ShieldStationSpec {
  x: number;
  zFront: number;
  yTop: number;
  yBot: number;
}

const SHIELD_LENS_STATIONS: readonly ShieldStationSpec[] = [
  { x: -0.082, zFront: 0.050, yTop: 0.032, yBot: -0.001 },
  { x: -0.074, zFront: 0.070, yTop: 0.035, yBot: -0.010 },
  { x: -0.058, zFront: 0.087, yTop: 0.037, yBot: -0.017 },
  { x: -0.036, zFront: 0.100, yTop: 0.038, yBot: -0.020 },
  { x: -0.016, zFront: 0.1055, yTop: 0.038, yBot: -0.014 },
  { x: 0.0, zFront: 0.107, yTop: 0.0385, yBot: 0.015 },
  { x: 0.016, zFront: 0.1055, yTop: 0.038, yBot: -0.014 },
  { x: 0.036, zFront: 0.100, yTop: 0.038, yBot: -0.020 },
  { x: 0.058, zFront: 0.087, yTop: 0.037, yBot: -0.017 },
  { x: 0.074, zFront: 0.070, yTop: 0.035, yBot: -0.010 },
  { x: 0.082, zFront: 0.050, yTop: 0.032, yBot: -0.001 },
];

/**
 * Builds a thin (~4.5mm), watertight, flat-shaded curved multi-panel dark smoke shield lens
 * directly from `SHIELD_LENS_STATIONS` with guaranteed outward normals and subtle polycarbonate sheen.
 */
function buildCurvedShieldLensGeometry(): THREE.BufferGeometry {
  const thickness = 0.0045;
  const positions: number[] = [];
  const colors: number[] = [];
  const cDark = new THREE.Color(0x111824);
  const cMid = new THREE.Color(0x182232);
  const cSheen = new THREE.Color(0x273954);
  const cEdge = new THREE.Color(0x0d131d);

  // Precompute front and inward-offset back vertices at each station
  const n = SHIELD_LENS_STATIONS.length;
  const fx = new Float32Array(n);
  const fz = new Float32Array(n);
  const bx = new Float32Array(n);
  const bz = new Float32Array(n);
  const yt = new Float32Array(n);
  const yb = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const st = SHIELD_LENS_STATIONS[i];
    fx[i] = st.x;
    fz[i] = st.zFront;
    yt[i] = st.yTop;
    yb[i] = st.yBot;

    // Approximate outward radial direction in XZ from head center (0, 0.012)
    const rx = st.x;
    const rz = st.zFront - 0.012;
    const rLen = Math.max(1e-5, Math.hypot(rx, rz));
    bx[i] = st.x - (rx / rLen) * thickness;
    bz[i] = st.zFront - (rz / rLen) * thickness;
  }

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bxp: number,
    byp: number,
    bzp: number,
    cx: number,
    cy: number,
    cz: number,
    col: THREE.Color
  ) => {
    positions.push(ax, ay, az, bxp, byp, bzp, cx, cy, cz);
    colors.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
  };

  for (let i = 0; i < n - 1; i++) {
    const x0 = fx[i];
    const z0 = fz[i];
    const x1 = fx[i + 1];
    const z1 = fz[i + 1];

    const ix0 = bx[i];
    const iz0 = bz[i];
    const ix1 = bx[i + 1];
    const iz1 = bz[i + 1];

    const yt0 = yt[i];
    const yb0 = yb[i];
    const yt1 = yt[i + 1];
    const yb1 = yb[i + 1];

    // Subtle angled polycarbonate sheen across rider-left upper-mid cheek panels
    const panelCol = i === 6 || i === 7 ? cSheen : i === 2 || i === 3 || i === 5 ? cMid : cDark;

    // Front face (outward normal +Z/+X: CCW when viewed from +Z -> BL, BR, TR and BL, TR, TL)
    pushTri(x0, yb0, z0, x1, yb1, z1, x1, yt1, z1, panelCol);
    pushTri(x0, yb0, z0, x1, yt1, z1, x0, yt0, z0, panelCol);

    // Back face (facing inward toward face)
    pushTri(ix1, yb1, iz1, ix0, yb0, iz0, ix0, yt0, iz0, cEdge);
    pushTri(ix1, yb1, iz1, ix0, yt0, iz0, ix1, yt1, iz1, cEdge);

    // Top rim edge (outward normal +Y)
    pushTri(x0, yt0, z0, x1, yt1, z1, ix1, yt1, iz1, cEdge);
    pushTri(x0, yt0, z0, ix1, yt1, iz1, ix0, yt0, iz0, cEdge);

    // Bottom rimless bevel edge (outward normal -Y)
    pushTri(ix0, yb0, iz0, ix1, yb1, iz1, x1, yb1, z1, cEdge);
    pushTri(ix0, yb0, iz0, x1, yb1, z1, x0, yb0, z0, cEdge);
  }

  // Left cap (i = 0, outward normal -X)
  pushTri(bx[0], yb[0], bz[0], fx[0], yb[0], fz[0], fx[0], yt[0], fz[0], cEdge);
  pushTri(bx[0], yb[0], bz[0], fx[0], yt[0], fz[0], bx[0], yt[0], bz[0], cEdge);

  // Right cap (i = n - 1, outward normal +X)
  const last = n - 1;
  pushTri(fx[last], yb[last], fz[last], bx[last], yb[last], bz[last], bx[last], yt[last], bz[last], cEdge);
  pushTri(fx[last], yb[last], fz[last], bx[last], yt[last], bz[last], fx[last], yt[last], fz[last], cEdge);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * 10a. Tadej-Style Half-Rim Sunglasses Frame (Helmet-Matched via `aPartMask = 1`):
 * Sculpted curved upper brow bar, signature inverted-V keyhole nose-bridge arch, and slim
 * temple arms tucked tightly along the sides of the head. Bright neutral vertex colors so
 * each rider's helmet color (`aAltColor`) tints the frame cleanly.
 */
export function createSculptedSunglassesFrameGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];
  const frameBright = 0xffffff;
  const frameShade = 0xe8edf4;

  // 1. Curved segmented half-rim top brow bar tracing SHIELD_LENS_STATIONS upper arc
  for (let i = 0; i < SHIELD_LENS_STATIONS.length - 1; i++) {
    const a = SHIELD_LENS_STATIONS[i];
    const b = SHIELD_LENS_STATIONS[i + 1];
    const isOuter = i === 0 || i === SHIELD_LENS_STATIONS.length - 2;
    const radH = isOuter ? 0.0028 : 0.0033;
    const radD = isOuter ? 0.0030 : 0.0034;
    parts.push({
      geom: makeAeroTubeBetween(
        a.x,
        a.yTop + 0.0014,
        a.zFront - 0.0012,
        b.x,
        b.yTop + 0.0014,
        b.zFront - 0.0012,
        radH,
        radD,
        radH,
        radD,
        4
      ),
      color: frameBright,
    });
  }

  // 2. Signature inverted-V keyhole nose-bridge frame arch framing the center cutout over the nose
  for (const side of [-1, 1]) {
    // Upper-to-lower diagonal bridge arm flanking the nose
    parts.push({
      geom: makeAeroTubeBetween(
        0,
        0.0175,
        0.1072,
        side * 0.0155,
        -0.0125,
        0.1055,
        0.0026,
        0.0028,
        0.0022,
        0.0024,
        4
      ),
      color: frameBright,
    });

    // Subtle vertical center brow-to-keyhole bridge strut connecting top rim to keyhole apex
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.0025,
        0.0385,
        0.1072,
        side * 0.0025,
        0.0175,
        0.1072,
        0.0020,
        0.0022,
        0.0020,
        0.0022,
        4
      ),
      color: frameShade,
    });

    // 3. Slim temple arm sweeping tightly back from outer shield corner over ear inside helmet cutout
    // Stays strictly within ±0.085m so temples never stick out wide past the cheeks/helmet
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.082,
        0.025,
        0.049,
        side * 0.0815,
        0.021,
        0.004,
        0.0026,
        0.0038,
        0.0024,
        0.0034,
        4
      ),
      color: frameShade,
    });
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.0815,
        0.021,
        0.004,
        side * 0.077,
        0.014,
        -0.028,
        0.0024,
        0.0034,
        0.0020,
        0.0028,
        4
      ),
      color: frameShade,
    });
  }

  return mergePartGeometries(parts);
}

/**
 * 10b. Curved Dark Smoke Wrap-Around Shield Lens + Tight Cheek-Hugging Helmet Y-Straps
 * (Routed to `aPartMask = 2` so lens & straps preserve crisp untinted raw dark vertex colors).
 */
export function createSculptedSunglassesLensAndStrapGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];
  const strapCol = 0x1b2029;

  // Curved panoramic dark smoke wrap-around shield lens with keyhole nose cutout
  parts.push({ geom: buildCurvedShieldLensGeometry() });

  // Tight cheek-hugging helmet Y-straps (2-segment front contour follows cheek/jaw surface tightly
  // so straps neither clip into the cheek nor stick out past the helmet silhouette)
  for (const side of [-1, 1]) {
    // Upper front Y-strap from helmet temple anchor hugging cheek down to mid-cheek
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.080,
        0.024,
        0.004,
        side * 0.0785,
        -0.018,
        0.012,
        0.0030,
        0.0042,
        0.0030,
        0.0042,
        4
      ),
      color: strapCol,
    });

    // Lower front Y-strap angling cleanly along jawline to below-ear Y-junction
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.0785,
        -0.018,
        0.012,
        side * 0.065,
        -0.056,
        0.020,
        0.0030,
        0.0042,
        0.0030,
        0.0042,
        4
      ),
      color: strapCol,
    });

    // Rear occipital retention strap from under occipital cradle forward to below-ear Y-junction
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.050,
        -0.034,
        -0.078,
        side * 0.065,
        -0.056,
        0.020,
        0.0028,
        0.0038,
        0.0028,
        0.0038,
        4
      ),
      color: strapCol,
    });

    // Lower chin strap hugging tightly under the jaw to the chin buckle
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.065,
        -0.056,
        0.020,
        side * 0.014,
        -0.090,
        0.030,
        0.0030,
        0.0040,
        0.0030,
        0.0040,
        4
      ),
      color: strapCol,
    });
  }

  // Compact chin strap buckle under jaw
  const buckle = new THREE.BoxGeometry(0.028, 0.007, 0.011);
  buckle.translate(0, -0.090, 0.030);
  parts.push({ geom: buckle, color: strapCol });

  return mergePartGeometries(parts);
}

/**
 * 10. Combined Wrap-Around Half-Rim Shield Sunglasses + Helmet Y-Straps (backward-compatible helper).
 */
export function createSculptedSunglassesAndStrapGeometry(): THREE.BufferGeometry {
  return mergePartGeometries([
    { geom: createSculptedSunglassesFrameGeometry() },
    { geom: createSculptedSunglassesLensAndStrapGeometry() },
  ]);
}

/**
 * 11. Sculpted Modern Pro Road Aero Helmet (MET Trenta / S-Works Evade / Giro Aries profile).
 * - Front brow lip sits snugly at y ≈ 0.046m (~1.2cm above the sunglasses brow bar at y = 0.034m).
 * - Rear occipital shell extends downward (yBot ≈ -0.034m at z ≈ -0.086..-0.105m) to cradle the back
 *   of the skull while curving up (yBot ≈ +0.020m at z ≈ -0.012m) to clear the ears & sunglass arms.
 * - Fuller, rounded cranial dome (yTop ≈ 0.136m) tapering into a sleek truncated Kamm-tail rear
 *   (z ≈ -0.142m) with crisp longitudinal aero ribs (#ffffff), recessed dark-charcoal vent channels
 *   and rear exhaust ports (#1e232a), and a dark occipital retention cradle under the rear rim.
 */
export function createSculptedAeroHelmetGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];
  const ventDark = 0x1e232a;
  const shellMain = 0xffffff;
  const shellTrim = 0xe8ecf2;

  // Helper to build a sculpted longitudinal aero rib strictly from rear Kamm-tail (-Z) to front brow (+Z)
  // so loft ring `y` values are strictly INCREASING (guaranteed outward-facing normals!).
  const buildAeroRib = (
    xCenter: number,
    halfWidth: number,
    yTopScale: number,
    occipitalDrop: number,
    earCutoutLift: number,
    zInset: number,
    color: number
  ): THREE.BufferGeometry => {
    const stations = [
      // Sleek truncated Kamm-tail rear (-Z) -> strictly increasing z to front brow (+Z)
      {
        z: -0.144 + zInset,
        yBot: -0.006 + occipitalDrop * 0.45,
        yTop: 0.087 * yTopScale,
        hw: halfWidth * 0.64,
      },
      // Deep occipital skull wrap cradling the back of the head behind the ears
      {
        z: -0.088,
        yBot: -0.022 + occipitalDrop,
        yTop: 0.125 * yTopScale,
        hw: halfWidth * 0.94,
      },
      // Sleek lower-profile cranial dome apex with side ear/sunglass-arm cutout arch
      {
        z: -0.012,
        yBot: 0.020 + earCutoutLift,
        yTop: 0.136 * yTopScale,
        hw: halfWidth * 1.01,
      },
      // Forehead / forward crown sloping sleekly toward brow
      {
        z: 0.054,
        yBot: 0.033 + earCutoutLift * 0.4,
        yTop: 0.121 * yTopScale,
        hw: halfWidth * 0.95,
      },
      // Low snug front brow lip sitting ~1.2cm above the sunglasses visor (y = 0.034)
      {
        z: 0.108 - zInset,
        yBot: 0.045,
        yTop: 0.077 * yTopScale,
        hw: halfWidth * 0.76,
      },
    ];

    const rings: LoftRingSpec[] = stations.map((st) => {
      const yMid = 0.5 * (st.yBot + st.yTop);
      const ry = Math.max(0.010, 0.5 * (st.yTop - st.yBot));
      // Taper lateral X smoothly toward the truncated Kamm-tail rear and front brow
      const tailTaper = st.z < -0.04 ? 1.0 - ((-st.z - 0.04) / 0.12) * 0.34 : 1.0;
      const browTaper = st.z > 0.05 ? 1.0 - ((st.z - 0.05) / 0.07) * 0.20 : 1.0;
      return {
        y: st.z,
        rx: st.hw,
        rz: ry,
        ox: xCenter * tailTaper * browTaper,
        oz: -yMid, // After rotateX(+PI/2), (x, y, z) -> (x, -z, y) so -yMid maps to +yMid
        color,
      };
    });

    const rib = buildLoftedProfileGeometry(rings, {
      radialSegments: 6,
      capBottom: true,
      capTop: true,
    });
    rib.rotateX(Math.PI / 2);
    return rib;
  };

  // Recessed inner dark-charcoal aero vent core & occipital liner fully enclosing the cranium
  // (strictly increasing y = z before rotateX(PI/2) so normals face 100% outward!)
  const coreRings: LoftRingSpec[] = [
    // Kamm-tail recessed dark exhaust port core
    { y: -0.136, rx: 0.053, rz: 0.041, oz: -0.039, color: ventDark },
    // Deep occipital skull liner wrapping down to y = -0.032 around the back of the head (z = -0.088)
    { y: -0.088, rx: 0.089, rz: 0.072, oz: -0.043, color: ventDark },
    // Mid-cranium vent core clearing the ears at yBot = +0.020
    { y: -0.012, rx: 0.095, rz: 0.052, oz: -0.072, color: ventDark },
    // Forehead intake vent core
    { y: 0.054, rx: 0.090, rz: 0.040, oz: -0.073, color: ventDark },
    // Front brow vent channel recessed behind brow bridge
    { y: 0.102, rx: 0.068, rz: 0.015, oz: -0.060, color: ventDark },
  ];
  const ventCore = buildLoftedProfileGeometry(coreRings, {
    radialSegments: 8,
    capBottom: true,
    capTop: true,
  });
  ventCore.rotateX(Math.PI / 2);
  parts.push({ geom: ventCore });

  // 5 sculpted longitudinal aero shell ribs separated by crisp dark recessed vent channels:
  // 1. Center crown spine rib (full snug dome height)
  parts.push({ geom: buildAeroRib(0.0, 0.021, 1.02, 0.004, 0.006, 0.0, shellMain) });
  // 2 & 3. Left/right upper crown aero ribs (natural rounded lateral dome curve)
  parts.push({ geom: buildAeroRib(-0.044, 0.019, 0.97, -0.004, 0.004, 0.003, shellMain) });
  parts.push({ geom: buildAeroRib(0.044, 0.019, 0.97, -0.004, 0.004, 0.003, shellMain) });
  // 4 & 5. Left/right temple & deep occipital side shells (snug aero profile clearing head temples)
  parts.push({ geom: buildAeroRib(-0.085, 0.020, 0.83, -0.012, 0.002, 0.007, shellMain) });
  parts.push({ geom: buildAeroRib(0.085, 0.020, 0.83, -0.012, 0.002, 0.007, shellMain) });

  // Sculpted front brow rim sitting snugly at yBot ≈ 0.045m (~1.1cm above sunglasses brow bar at y = 0.034m)
  const browBridge = buildLoftedProfileGeometry(
    [
      { y: -0.090, rx: 0.013, rz: 0.013, oz: -0.056, color: shellMain },
      { y: -0.052, rx: 0.015, rz: 0.016, oz: -0.060, color: shellMain },
      { y: 0.0, rx: 0.017, rz: 0.017, oz: -0.062, color: shellMain },
      { y: 0.052, rx: 0.015, rz: 0.016, oz: -0.060, color: shellMain },
      { y: 0.090, rx: 0.013, rz: 0.013, oz: -0.056, color: shellMain },
    ],
    { radialSegments: 5, capBottom: true, capTop: true }
  );
  browBridge.rotateZ(Math.PI / 2);
  browBridge.rotateX(Math.PI / 2);
  browBridge.translate(0, 0.0, 0.098);
  parts.push({ geom: browBridge });

  // Sculpted upper Kamm-tail aero exhaust bridge linking the crown ribs across the top of the rear tail
  const rearBridge = buildLoftedProfileGeometry(
    [
      { y: -0.068, rx: 0.014, rz: 0.015, oz: -0.068, color: shellTrim },
      { y: -0.034, rx: 0.016, rz: 0.019, oz: -0.076, color: shellMain },
      { y: 0.0, rx: 0.018, rz: 0.020, oz: -0.078, color: shellMain },
      { y: 0.034, rx: 0.016, rz: 0.019, oz: -0.076, color: shellMain },
      { y: 0.068, rx: 0.014, rz: 0.015, oz: -0.068, color: shellTrim },
    ],
    { radialSegments: 5, capBottom: true, capTop: true }
  );
  rearBridge.rotateZ(Math.PI / 2);
  rearBridge.rotateX(Math.PI / 2);
  rearBridge.translate(0, 0.0, -0.136);
  parts.push({ geom: rearBridge });

  // Sculpted lower occipital shell bridge wrapping around the lower back of the skull (y ≈ -0.032..0.000)
  // below the dark rear exhaust ports so the back of the head is cradled inside the painted shell
  const occipitalBridge = buildLoftedProfileGeometry(
    [
      { y: -0.076, rx: 0.014, rz: 0.016, oz: 0.014, color: shellTrim },
      { y: -0.040, rx: 0.016, rz: 0.018, oz: 0.018, color: shellMain },
      { y: 0.0, rx: 0.017, rz: 0.019, oz: 0.020, color: shellMain },
      { y: 0.040, rx: 0.016, rz: 0.018, oz: 0.018, color: shellMain },
      { y: 0.076, rx: 0.014, rz: 0.016, oz: 0.014, color: shellTrim },
    ],
    { radialSegments: 5, capBottom: true, capTop: true }
  );
  occipitalBridge.rotateZ(Math.PI / 2);
  occipitalBridge.rotateX(Math.PI / 2);
  occipitalBridge.translate(0, 0.0, -0.104);
  parts.push({ geom: occipitalBridge });

  // Thin dark occipital retention cradle & fit-dial band under the rear occipital rim (y ≈ -0.035, z ≈ -0.084)
  // connecting visually into the rear retention straps
  const retention = new THREE.BoxGeometry(0.108, 0.014, 0.024);
  retention.translate(0, -0.034, -0.084);
  parts.push({ geom: retention, color: ventDark });

  return mergePartGeometries(parts);
}

/**
 * 12. Modern Faceted Aero Road Bike Frame (~210 tris, 100% InstancedMesh-shared).
 * Features: hydroformed diamond/hexagonal aero downtube, gently sloping top tube, aero bladed
 * seat tube + seatpost + sleek racing saddle, dropped seatstays, solid chainstays, tapered bladed
 * front fork, curved low-poly drop handlebars + forward stem + tall ergonomic STI brake hoods,
 * sculpted spider crankset & metallic chainring (-X), rear cassette + rear derailleur (-X),
 * bottle cage, and crisp white seatpost race-number plate.
 */
export function createAeroRoadBikeFrameGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];

  const carbonMain = 0x262c38;
  const carbonMid = 0x313949;
  const carbonDark = 0x1a1e27;
  const matteBlack = 0x14171f;
  const alloyLight = 0x94a3b8;
  const alloyMid = 0x64748b;
  const racePlateWhite = 0xf4f7fb;

  const seatClampY = 0.825;
  const seatClampZ = -0.175;
  const droppedStayY = 0.705;
  const droppedStayZ = -0.150;
  const headTopY = 0.855;
  const headTopZ = 0.372;
  const headBotY = 0.722;
  const headBotZ = 0.408;

  // --- HYDROFORMED AERO FRONT TRIANGLE ---
  // Thick diamond/hexagonal aero downtube (deep Z profile, crisp lateral facets)
  parts.push({
    geom: makeAeroTubeBetween(
      0,
      BIKE_BB_Y + 0.008,
      BIKE_BB_Z + 0.015,
      0,
      headBotY + 0.015,
      headBotZ - 0.005,
      0.021,
      0.033,
      0.019,
      0.030,
      6
    ),
    color: carbonMain,
  });

  // Compact sloping tapered aero top tube
  parts.push({
    geom: makeAeroTubeBetween(
      0,
      seatClampY - 0.016,
      seatClampZ + 0.008,
      0,
      headTopY - 0.018,
      headTopZ - 0.008,
      0.016,
      0.020,
      0.019,
      0.024,
      6
    ),
    color: carbonMid,
  });

  // Aero bladed seat tube
  parts.push({
    geom: makeAeroTubeBetween(
      0,
      BIKE_BB_Y,
      BIKE_BB_Z,
      0,
      seatClampY,
      seatClampZ,
      0.017,
      0.027,
      0.014,
      0.022,
      6
    ),
    color: carbonMain,
  });

  // Sculpted tapered slammed aero head tube
  parts.push({
    geom: makeAeroTubeBetween(
      0,
      headBotY - 0.006,
      headBotZ,
      0,
      headTopY + 0.012,
      headTopZ,
      0.023,
      0.027,
      0.021,
      0.025,
      6
    ),
    color: carbonDark,
  });

  // Bottom bracket shell housing
  const bbShell = new THREE.CylinderGeometry(0.028, 0.028, 0.078, 6);
  bbShell.rotateZ(Math.PI / 2);
  bbShell.translate(0, BIKE_BB_Y, BIKE_BB_Z);
  parts.push({ geom: bbShell, color: carbonDark });

  // --- DROPPED SEATSTAYS, SOLID CHAINSTAYS & BLADED AERO FORK ---
  for (const side of [-1, 1]) {
    const rearX = side * 0.056;
    // Solid rectangular-ish aero chainstays
    parts.push({
      geom: makeAeroTubeBetween(
        rearX,
        BIKE_HUB_Y,
        BIKE_REAR_HUB_Z,
        side * 0.028,
        BIKE_BB_Y,
        BIKE_BB_Z,
        0.009,
        0.014,
        0.012,
        0.019,
        4
      ),
      color: carbonDark,
    });

    // Modern aero dropped seatstays meeting seat tube below top tube
    parts.push({
      geom: makeAeroTubeBetween(
        rearX,
        BIKE_HUB_Y + 0.006,
        BIKE_REAR_HUB_Z,
        side * 0.015,
        droppedStayY,
        droppedStayZ,
        0.007,
        0.010,
        0.008,
        0.011,
        4
      ),
      color: carbonMid,
    });

    // Tapered bladed aero front fork legs
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.048,
        BIKE_HUB_Y,
        BIKE_FRONT_HUB_Z,
        side * 0.020,
        headBotY,
        headBotZ,
        0.008,
        0.018,
        0.013,
        0.025,
        4
      ),
      color: carbonMain,
    });
  }

  // --- EXPOSED WORLDTOUR AERO SEATPOST, SHORT-NOSE RACING SADDLE & RACE-NUMBER PLATE ---
  parts.push({
    geom: makeAeroTubeBetween(
      0,
      seatClampY,
      seatClampZ,
      0,
      1.032,
      -0.210,
      0.010,
      0.020,
      0.010,
      0.018,
      4
    ),
    color: carbonDark,
  });

  // Sculpted low-poly short-nose pro racing saddle (top ~1.054m, ~16.6cm saddle-to-bar drop)
  const saddle = buildLoftedProfileGeometry(
    [
      { y: -0.318, rx: 0.056, rz: 0.011, oz: -1.048, color: matteBlack },
      { y: -0.262, rx: 0.072, rz: 0.014, oz: -1.042, color: matteBlack },
      { y: -0.188, rx: 0.042, rz: 0.013, oz: -1.038, color: matteBlack },
      { y: -0.078, rx: 0.020, rz: 0.010, oz: -1.036, color: carbonDark },
    ],
    { radialSegments: 6, capBottom: true, capTop: true }
  );
  saddle.rotateX(Math.PI / 2);
  parts.push({ geom: saddle });

  // Crisp white seatpost race-number plate tucked behind exposed seatpost
  const racePlate = new THREE.BoxGeometry(0.007, 0.064, 0.054);
  racePlate.rotateX(-0.18);
  racePlate.translate(0, 0.900, -0.226);
  parts.push({ geom: racePlate, color: racePlateWhite });

  // --- SLAMMED INTEGRATED AERO COCKPIT: LONG STEM, NARROW 38cm DROP BARS & STI HOODS ---
  // Slammed long forward aero stem
  parts.push({
    geom: makeAeroTubeBetween(0, headTopY + 0.007, headTopZ - 0.002, 0, 0.888, 0.482, 0.015, 0.018, 0.015, 0.018, 4),
    color: carbonDark,
  });
  // Narrow 38cm aero flat-top handlebar crossbar
  parts.push({
    geom: makeAeroTubeBetween(-0.190, 0.888, 0.482, 0.190, 0.888, 0.482, 0.013, 0.018, 0.013, 0.018, 4),
    color: carbonDark,
  });

  for (const side of [-1, 1]) {
    const bx = side * 0.190;
    const hx = side * 0.184; // Subtle inward pro hood cant
    // Forward reach ramp into hood
    parts.push({
      geom: makeAeroTubeBetween(bx, 0.888, 0.482, hx, 0.894, 0.546, 0.013, 0.013, 0.013, 0.013, 4),
      color: matteBlack,
    });
    // Ergonomic STI brake hood angled slightly inward & forward
    parts.push({
      geom: makeAeroTubeBetween(hx, 0.894, 0.540, side * 0.180, 0.962, 0.564, 0.014, 0.019, 0.011, 0.014, 4),
      color: matteBlack,
    });
    // Metallic brake lever blade descending in front of curved drop
    parts.push({
      geom: makeAeroTubeBetween(side * 0.182, 0.930, 0.568, side * 0.186, 0.828, 0.558, 0.005, 0.007, 0.004, 0.005, 4),
      color: alloyMid,
    });
    // Smooth 3-segment curved drop hook (matches sprint/drops hand anchors at y≈0.768, z≈0.500)
    parts.push({
      geom: makeAeroTubeBetween(hx, 0.892, 0.544, side * 0.194, 0.824, 0.552, 0.012, 0.012, 0.012, 0.012, 4),
      color: matteBlack,
    });
    parts.push({
      geom: makeAeroTubeBetween(side * 0.194, 0.824, 0.552, side * 0.196, 0.766, 0.514, 0.012, 0.012, 0.012, 0.012, 4),
      color: matteBlack,
    });
    parts.push({
      geom: makeAeroTubeBetween(side * 0.196, 0.766, 0.514, side * 0.196, 0.758, 0.436, 0.012, 0.012, 0.011, 0.011, 4),
      color: matteBlack,
    });
  }

  // --- DRIVETRAIN (-X right side): SPIDER CRANKSET, CHAINRING, CASSETTE & DERAILLEUR ---
  // Metallic outer chainring teeth ring
  const chainringOuter = new THREE.CylinderGeometry(0.098, 0.098, 0.007, 10);
  chainringOuter.rotateZ(Math.PI / 2);
  chainringOuter.translate(-0.046, BIKE_BB_Y, BIKE_BB_Z);
  parts.push({ geom: chainringOuter, color: alloyLight });

  // Sculpted dark charcoal aero crankset spider core
  const crankSpider = new THREE.CylinderGeometry(0.068, 0.062, 0.013, 6);
  crankSpider.rotateZ(Math.PI / 2);
  crankSpider.translate(-0.049, BIKE_BB_Y, BIKE_BB_Z);
  parts.push({ geom: crankSpider, color: carbonDark });

  // Rear cassette (stepped metallic gear cluster on -X)
  const cassette = new THREE.CylinderGeometry(0.052, 0.026, 0.028, 8);
  cassette.rotateZ(Math.PI / 2);
  cassette.translate(-0.036, BIKE_HUB_Y, BIKE_REAR_HUB_Z);
  parts.push({ geom: cassette, color: alloyLight });

  // Compact rear derailleur body + pulley cage beneath rear dropout (-X)
  const derailleur = new THREE.BoxGeometry(0.018, 0.072, 0.034);
  derailleur.rotateX(0.24);
  derailleur.translate(-0.060, BIKE_HUB_Y - 0.062, BIKE_REAR_HUB_Z - 0.008);
  parts.push({ geom: derailleur, color: carbonDark });

  // Subtle lower chain run silhouette connecting chainring to rear derailleur
  parts.push({
    geom: makeAeroTubeBetween(
      -0.048,
      BIKE_BB_Y + 0.088,
      BIKE_BB_Z,
      -0.042,
      BIKE_HUB_Y + 0.044,
      BIKE_REAR_HUB_Z,
      0.0035,
      0.004,
      0.0035,
      0.004,
      4
    ),
    color: alloyMid,
  });

  // Minimal downtube bottle cage cradle resting on upper face of downtube
  parts.push({
    geom: makeAeroTubeBetween(0, 0.432, 0.062, 0, 0.564, 0.194, 0.019, 0.008, 0.019, 0.008, 4),
    color: matteBlack,
  });

  return mergePartGeometries(parts);
}

/**
 * 13. Aero Road Bike Team-Colored Paint Accents + Downtube Water Bottle (Bidon).
 * Rendered via a single 1x-per-rider `InstancedMesh` colored with `kitColors.accent` (or jersey),
 * giving every team distinctive pro frame accents and a matching bidon tucked in the bottle cage.
 */
export function createAeroRoadBikeAccentGeometry(): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];

  // Top-tube paint accent band (cleanly offset outward around compact sloping top tube)
  parts.push({
    geom: makeAeroTubeBetween(0, 0.815, -0.020, 0, 0.830, 0.240, 0.0195, 0.0235, 0.021, 0.0255, 6),
    color: 0xffffff,
  });

  // Downtube pro paint panel (cleanly wraps mid-downtube sides)
  parts.push({
    geom: makeAeroTubeBetween(0, 0.459, 0.125, 0, 0.625, 0.291, 0.023, 0.0345, 0.022, 0.0335, 6),
    color: 0xffffff,
  });

  // Tapered fork blade outer paint tips
  for (const side of [-1, 1]) {
    parts.push({
      geom: makeAeroTubeBetween(
        side * 0.043,
        0.417,
        0.483,
        side * 0.031,
        0.573,
        0.445,
        0.0105,
        0.020,
        0.0125,
        0.023,
        4
      ),
      color: 0xffffff,
    });
  }

  // Sculpted cycling water bottle (bidon) nestled cleanly in downtube bottle cage
  const bidon = buildLoftedProfileGeometry(
    [
      { y: 0.0, rx: 0.031, rz: 0.031, color: 0xf4f6fa },
      { y: 0.022, rx: 0.035, rz: 0.035, color: 0xffffff },
      { y: 0.132, rx: 0.035, rz: 0.035, color: 0xffffff },
      // Grip neck indentation
      { y: 0.156, rx: 0.029, rz: 0.029, color: 0xe6ebf2 },
      // Screw cap & bite valve (dark charcoal)
      { y: 0.168, rx: 0.033, rz: 0.033, color: 0x222832 },
      { y: 0.194, rx: 0.024, rz: 0.024, color: 0x1c222b },
      { y: 0.214, rx: 0.009, rz: 0.009, color: 0x2c3442 },
    ],
    { radialSegments: 7, capBottom: true, capTop: true }
  );
  // Align bidon parallel to downtube and seat cleanly on upper downtube cradle
  bidon.rotateX(0.784);
  bidon.translate(0, 0.460, 0.042);
  parts.push({ geom: bidon });

  return mergePartGeometries(parts);
}

/**
 * 14. Deep-Section (~58mm) Matte Carbon Aero Road Wheel + Tire + Hub Caps + Silver Disc Brake Rotor.
 * Centered at (0, 0, 0) in YZ plane (spin axis = +X).
 * Outer rubber tire radius is strictly 0.350m so tires rest cleanly tangent to road y = 0.0.
 */
export function createDeepSectionWheelGeometry(options?: { includeSpokes?: boolean }): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];
  const segs = 16;
  const includeSpokes = options?.includeSpokes ?? true;

  // Build custom 16-segment radial aero rim + rubber tire cross-section revolved around +X
  // Outer radius strictly = 0.350m at tire crown; deep-section 58mm carbon rim spans 0.326m -> 0.268m.
  const tireDark = 0x14171e;
  const carbonRim = 0x1f2531;
  const carbonRimEdge = 0x2d3546;
  const rimDecal = 0x5a687e;

  const crossSection: Array<{ x: number; r: number }> = [
    { x: 0.0, r: 0.350 },     // Tire outer crown (strictly 0.350m!)
    { x: 0.0145, r: 0.339 },  // 28mm road tire right shoulder
    { x: 0.016, r: 0.326 },   // Wide aero rim/tire bead junction
    { x: 0.0155, r: 0.292 },  // Deep-section aero carbon sidewall bulge
    { x: 0.010, r: 0.274 },   // Lower carbon fairing bevel
    { x: 0.0045, r: 0.268 },  // Inner aero rim nose (58mm deep section)
    { x: -0.0045, r: 0.268 },
    { x: -0.010, r: 0.274 },
    { x: -0.0155, r: 0.292 },
    { x: -0.016, r: 0.326 },
    { x: -0.0145, r: 0.339 },
  ];

  const pCount = crossSection.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const cTmp = new THREE.Color();

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    hex: number
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    cTmp.setHex(hex);
    colors.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
  };

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    // Subtle rim brand glint decals on two opposing arcs so wheel spin reads clearly
    const isDecalSeg = i === 0 || i === 8;

    for (let p = 0; p < pCount; p++) {
      const pNext = (p + 1) % pCount;
      const ptA = crossSection[p];
      const ptB = crossSection[pNext];

      // Determine strip color: tire crown/shoulders vs 58mm deep-section carbon rim fairing
      let faceColor = carbonRim;
      if (p === 0 || p === 1 || p === pCount - 1 || p === pCount - 2) {
        faceColor = tireDark;
      } else if (p === 2 || p === 8) {
        faceColor = isDecalSeg ? rimDecal : carbonRim;
      } else if (p === 3 || p === 7) {
        faceColor = isDecalSeg ? rimDecal : carbonRimEdge;
      } else {
        faceColor = carbonRimEdge;
      }

      const v00x = ptA.x;
      const v00y = ptA.r * c0;
      const v00z = ptA.r * s0;

      const v10x = ptA.x;
      const v10y = ptA.r * c1;
      const v10z = ptA.r * s1;

      const v01x = ptB.x;
      const v01y = ptB.r * c0;
      const v01z = ptB.r * s0;

      const v11x = ptB.x;
      const v11y = ptB.r * c1;
      const v11z = ptB.r * s1;

      // Outward-facing counter-clockwise winding around revolved cross-section
      pushTri(v00x, v00y, v00z, v11x, v11y, v11z, v01x, v01y, v01z, faceColor);
      pushTri(v00x, v00y, v00z, v10x, v10y, v10z, v11x, v11y, v11z, faceColor);
    }
  }

  const rimTireGeom = new THREE.BufferGeometry();
  rimTireGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  rimTireGeom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  parts.push({ geom: rimTireGeom });

  // Central aero hub body & axle end-caps
  const hubBody = new THREE.CylinderGeometry(0.025, 0.025, 0.090, 8);
  hubBody.rotateZ(Math.PI / 2);
  parts.push({ geom: hubBody, color: 0x3b4454 });

  // Left & right hub flanges
  for (const side of [-1, 1]) {
    const flange = new THREE.CylinderGeometry(0.036, 0.036, 0.008, 8);
    flange.rotateZ(Math.PI / 2);
    flange.translate(side * 0.028, 0, 0);
    parts.push({ geom: flange, color: 0x64748b });
  }

  // Silver road disc brake rotor on rider-left (+X) side of hub
  const rotor = new THREE.CylinderGeometry(0.074, 0.074, 0.004, 10);
  rotor.rotateZ(Math.PI / 2);
  rotor.translate(0.036, 0, 0);
  parts.push({ geom: rotor, color: 0xb6c2d2 });

  // Inner dark centerlock spider on disc rotor
  const rotorSpider = new THREE.CylinderGeometry(0.042, 0.042, 0.006, 6);
  rotorSpider.rotateZ(Math.PI / 2);
  rotorSpider.translate(0.036, 0, 0);
  parts.push({ geom: rotorSpider, color: 0x262d38 });

  if (includeSpokes) {
    // 8 crisp low-poly 3D bladed aero spokes spanning hub flanges -> inner carbon rim
    const spokeCount = 8;
    const spokeColorA = 0xa8b5c8;
    const spokeColorB = 0x8594a8;
    for (let s = 0; s < spokeCount; s++) {
      const angle = (s / spokeCount) * Math.PI * 2;
      const flangeX = s % 2 === 0 ? 0.024 : -0.024;
      const sinA = Math.sin(angle);
      const cosA = Math.cos(angle);
      parts.push({
        geom: makeAeroTubeBetween(
          flangeX,
          cosA * 0.032,
          sinA * 0.032,
          0,
          cosA * 0.270,
          sinA * 0.270,
          0.0022,
          0.0032,
          0.0020,
          0.0028,
          3
        ),
        color: s % 2 === 0 ? spokeColorA : spokeColorB,
      });
    }
  }

  return mergePartGeometries(parts);
}

/**
 * 14b. Annular YZ Spoke / High-Speed Motion-Blur Disc (0.030m -> 0.268m inside 58mm deep-section rim).
 * Rendered via a shader-driven InstancedMesh that smoothly crossfades discrete spokes into a subtle
 * radial blur above ~25 km/h to eliminate stroboscopic aliasing against the road.
 */
export function createWheelSpokeBlurDiscGeometry(
  innerR = 0.030,
  outerR = 0.268,
  segs = 20
): THREE.BufferGeometry {
  const positions = new Float32Array(segs * 6 * 3);
  const normals = new Float32Array(segs * 6 * 3);
  const colors = new Float32Array(segs * 6 * 3);

  let pOff = 0;
  const pushVert = (y: number, z: number): void => {
    positions[pOff] = 0;
    positions[pOff + 1] = y;
    positions[pOff + 2] = z;
    normals[pOff] = 1;
    normals[pOff + 1] = 0;
    normals[pOff + 2] = 0;
    colors[pOff] = 1;
    colors[pOff + 1] = 1;
    colors[pOff + 2] = 1;
    pOff += 3;
  };

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const iy0 = innerR * c0;
    const iz0 = innerR * s0;
    const oy0 = outerR * c0;
    const oz0 = outerR * s0;
    const iy1 = innerR * c1;
    const iz1 = innerR * s1;
    const oy1 = outerR * c1;
    const oz1 = outerR * s1;

    pushVert(iy0, iz0);
    pushVert(oy0, oz0);
    pushVert(oy1, oz1);

    pushVert(iy0, iz0);
    pushVert(oy1, oz1);
    pushVert(iy1, iz1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * 15. Sculpted 180°-Opposed Road Crankset (Left & Right Crank Arms + BB Spindle).
 * Centered at bottom bracket origin `(0, 0, 0)` so rotating around `+X` by `+effectivePedalPhase`
 * places the right (`-X`) crank eye at `(y = +L cos θ, z = +L sin θ)` and the left (`+X`) crank eye
 * at `(y = -L cos θ, z = -L sin θ)`, matching the 2-bone leg IK pedal targets identically.
 * Uses compact spindle stubs meeting the underside of each shoe cleat without bulky pedals.
 */
export function createAeroCranksetGeometry(crankLenM = BIKE_CRANK_LEN_M): THREE.BufferGeometry {
  const parts: GeometryPartInput[] = [];
  const carbonArm = 0x1c222d;
  const carbonCap = 0x2a3342;
  const alloyAccent = 0x94a3b8;
  const spindleSteel = 0x64748b;

  // Bottom-bracket through-spindle axle linking both crank arms across the BB shell
  const bbSpindle = new THREE.CylinderGeometry(0.015, 0.015, 0.140, 8);
  bbSpindle.rotateZ(Math.PI / 2);
  parts.push({ geom: bbSpindle, color: spindleSteel });

  // Right (drivetrain, -X) arm points +Y at phase=0; Left (+X) arm points -Y (180 deg opposed)
  const armSpecs: ReadonlyArray<{ sideX: number; dirY: number }> = [
    { sideX: -1, dirY: 1 }, // Right crank arm (-X), outside chainring at -0.048m
    { sideX: 1, dirY: -1 }, // Left crank arm (+X), non-drive side
  ];

  for (let a = 0; a < armSpecs.length; a++) {
    const { sideX, dirY } = armSpecs[a];
    const bbX = sideX * 0.068;
    const tipX = sideX * 0.096;
    const stubEndX = sideX * 0.122;
    const tipY = dirY * crankLenM;

    // Rounded crank-arm BB pivot boss / preload cap
    const boss = new THREE.CylinderGeometry(0.022, 0.022, 0.016, 8);
    boss.rotateZ(Math.PI / 2);
    boss.translate(bbX, 0, 0);
    parts.push({ geom: boss, color: carbonCap });

    // Subtle machined alloy center cap ring
    const boltCap = new THREE.CylinderGeometry(0.010, 0.010, 0.018, 6);
    boltCap.rotateZ(Math.PI / 2);
    boltCap.translate(bbX + sideX * 0.002, 0, 0);
    parts.push({ geom: boltCap, color: alloyAccent });

    // Sleek flared aero carbon crank arm tapering from BB boss out to pedal eye
    parts.push({
      geom: makeAeroTubeBetween(
        bbX,
        dirY * 0.006,
        0,
        tipX,
        tipY,
        0,
        0.0085,
        0.0195,
        0.0072,
        0.0135,
        6
      ),
      color: carbonArm,
    });

    // Subtle metallic outer crank-arm graphic stripe along mid-arm for visual spin read
    parts.push({
      geom: makeAeroTubeBetween(
        bbX + sideX * 0.008 + (tipX - bbX) * 0.22,
        dirY * (crankLenM * 0.22),
        0,
        bbX + sideX * 0.007 + (tipX - bbX) * 0.74,
        dirY * (crankLenM * 0.74),
        0,
        0.0025,
        0.0075,
        0.0022,
        0.0055,
        4
      ),
      color: alloyAccent,
    });

    // Rounded pedal eye at crank tip
    const pedalEye = new THREE.CylinderGeometry(0.014, 0.014, 0.015, 6);
    pedalEye.rotateZ(Math.PI / 2);
    pedalEye.translate(tipX, tipY, 0);
    parts.push({ geom: pedalEye, color: carbonCap });

    // Compact pedal spindle stub extending horizontally into the cycling shoe cleat
    const spindleStub = new THREE.CylinderGeometry(0.0065, 0.0055, Math.abs(stubEndX - tipX), 6);
    spindleStub.rotateZ(Math.PI / 2);
    spindleStub.translate((tipX + stubEndX) * 0.5, tipY, 0);
    parts.push({ geom: spindleStub, color: alloyAccent });
  }

  return mergePartGeometries(parts);
}

/**
 * Helper to linearly interpolate torso cross-section parameters at any unit spine height `y`.
 */
function sampleTorsoProfileAtY(y: number): { rx: number; rz: number; oz: number } {
  const rings = TORSO_PROFILE_RINGS;
  if (y <= rings[0].y) {
    return { rx: rings[0].rx, rz: rings[0].rz, oz: rings[0].oz ?? 0 };
  }
  const last = rings[rings.length - 1];
  if (y >= last.y) {
    return { rx: last.rx, rz: last.rz, oz: last.oz ?? 0 };
  }
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (y >= a.y && y <= b.y) {
      const t = (y - a.y) / Math.max(1e-5, b.y - a.y);
      return {
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
        oz: (a.oz ?? 0) + ((b.oz ?? 0) - (a.oz ?? 0)) * t,
      };
    }
  }
  return { rx: last.rx, rz: last.rz, oz: last.oz ?? 0 };
}

/**
 * 16. Sculpted Curved Jersey-Back Graphic Patch (Team Name, Rider Surname & Twin UCI Pocket Bibs).
 * Hugs the exact posterior arc of `TORSO_PROFILE_RINGS` from lower pockets (`y = 0.175`) up to the
 * shoulder blades (`y = 0.945`), offset radially outward by `+0.0115m` (cleanly proud of both the
 * torso and the `+0.007m` chest band with zero Z-fighting).
 *
 * UV Convention (viewed from behind looking along `+Z`):
 *   - `u = 0` = rider-left (`+X`, screen-left), `u = 1` = rider-right (`-X`, screen-right)
 *   - `v = 0` = lower pockets (`y = 0.175`), `v = 1` = upper shoulders (`y = 0.945`)
 *   - Outward face normals point toward `-Z` (backward toward chase camera).
 */
export function createSculptedJerseyBackPatchGeometry(): THREE.BufferGeometry {
  const ySamples = [0.175, 0.285, 0.415, 0.540, 0.670, 0.790, 0.885, 0.945];
  const yMin = ySamples[0];
  const yMax = ySamples[ySamples.length - 1];
  const radialOffset = 0.0115;
  const cols = 8;
  // Span ~122° across the back centered at theta = PI (-Z posterior centerline)
  const halfArc = Math.PI * 0.34;
  const thetaLeft = Math.PI - halfArc; // sin > 0 -> +X (rider-left = screen-left from rear)
  const thetaRight = Math.PI + halfArc; // sin < 0 -> -X (rider-right = screen-right from rear)

  const rows = ySamples.length;
  const gridX: Float32Array[] = [];
  const gridY: Float32Array[] = [];
  const gridZ: Float32Array[] = [];
  const gridU: Float32Array[] = [];
  const gridV: Float32Array[] = [];

  for (let r = 0; r < rows; r++) {
    const y = ySamples[r];
    const profile = sampleTorsoProfileAtY(y);
    const rx = profile.rx + radialOffset;
    const rz = profile.rz + radialOffset;
    const oz = profile.oz;
    const v = (y - yMin) / (yMax - yMin);

    const px = new Float32Array(cols + 1);
    const py = new Float32Array(cols + 1);
    const pz = new Float32Array(cols + 1);
    const pu = new Float32Array(cols + 1);
    const pv = new Float32Array(cols + 1);

    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const theta = thetaLeft + u * (thetaRight - thetaLeft);
      // Shape subtle 3-pocket fullness & upper-back race radio directly on the jersey back surface (zero clipping)
      const pocketBand = y >= 0.22 && y <= 0.39 ? Math.sin(((y - 0.22) / 0.17) * Math.PI) : 0;
      const lateralTaper = Math.sin(u * Math.PI);
      const radioBand =
        y >= 0.82 && y <= 0.90 && Math.abs(u - 0.5) < 0.18
          ? Math.sin(((y - 0.82) / 0.08) * Math.PI) * Math.cos(((u - 0.5) / 0.18) * Math.PI * 0.5)
          : 0;
      const extraOut = pocketBand * lateralTaper * 0.0040 + radioBand * 0.0045;
      px[c] = Math.sin(theta) * (rx + extraOut);
      py[c] = y;
      pz[c] = oz + Math.cos(theta) * (rz + extraOut);
      pu[c] = u;
      pv[c] = v;
    }

    gridX.push(px);
    gridY.push(py);
    gridZ.push(pz);
    gridU.push(pu);
    gridV.push(pv);
  }

  const positions: number[] = [];
  const uvs: number[] = [];

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      // Quad vertices viewed from behind (-Z): A=BL, B=BR, C=TR, D=TL
      const ax = gridX[r][c];
      const ay = gridY[r][c];
      const az = gridZ[r][c];
      const au = gridU[r][c];
      const av = gridV[r][c];

      const bx = gridX[r][c + 1];
      const by = gridY[r][c + 1];
      const bz = gridZ[r][c + 1];
      const bu = gridU[r][c + 1];
      const bv = gridV[r][c + 1];

      const cx = gridX[r + 1][c + 1];
      const cy = gridY[r + 1][c + 1];
      const cz = gridZ[r + 1][c + 1];
      const cu = gridU[r + 1][c + 1];
      const cv = gridV[r + 1][c + 1];

      const dx = gridX[r + 1][c];
      const dy = gridY[r + 1][c];
      const dz = gridZ[r + 1][c];
      const du = gridU[r + 1][c];
      const dv = gridV[r + 1][c];

      // Outward CCW winding when facing the rider's back from -Z: (B-A)x(C-A) points along -Z
      positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      uvs.push(au, av, bu, bv, cu, cv);

      positions.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
      uvs.push(au, av, cu, cv, du, dv);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

export interface MaskedGeometryPartInput {
  geom: THREE.BufferGeometry;
  /** Per-vertex part mask consumed by PelotonRenderer3D's instanced dual-tint shader (0, 1, or 2). */
  mask: number;
}

/**
 * Merges multiple flat-shaded BufferGeometries carrying `position`, `normal`, and `color` into a
 * single BufferGeometry with an additional float `aPartMask` attribute so multiple independently
 * colored sub-parts share one InstancedMesh draw call with zero visual compromise.
 * Disposes all input geometries.
 */
export function mergeMaskedGeometries(parts: MaskedGeometryPartInput[]): THREE.BufferGeometry {
  const expanded: Array<{
    pos: Float32Array;
    norm: Float32Array;
    col: Float32Array;
    mask: Float32Array;
  }> = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }

    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const colAttr = src.getAttribute('color');
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const mask = new Float32Array(count);
    const maskVal = parts[i].mask;

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      if (colAttr) {
        col[k] = colAttr.getX(v);
        col[k + 1] = colAttr.getY(v);
        col[k + 2] = colAttr.getZ(v);
      } else {
        col[k] = 1;
        col[k + 1] = 1;
        col[k + 2] = 1;
      }
      mask[v] = maskVal;
    }

    expanded.push({ pos, norm, col, mask });
    totalVerts += count;

    if (src !== parts[i].geom) {
      src.dispose();
    }
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);
  const outMask = new Float32Array(totalVerts);

  let vecOffset = 0;
  let vertOffset = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, vecOffset);
    outNorm.set(expanded[i].norm, vecOffset);
    outCol.set(expanded[i].col, vecOffset);
    outMask.set(expanded[i].mask, vertOffset);
    vecOffset += expanded[i].pos.length;
    vertOffset += expanded[i].mask.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.setAttribute('aPartMask', new THREE.BufferAttribute(outMask, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Consolidated Aero Road Bike: carbon frame + fork + cockpit + saddle + drivetrain (mask 0)
 * merged with team-tinted frame paint accents + bidon (mask 1) into a single draw call.
 */
export function createConsolidatedBikeGeometry(): THREE.BufferGeometry {
  return mergeMaskedGeometries([
    { geom: createAeroRoadBikeFrameGeometry(), mask: 0 },
    { geom: createAeroRoadBikeAccentGeometry(), mask: 1 },
  ]);
}

/**
 * Consolidated Cyclist Torso: sculpted jersey (mask 0, instanceColor) merged with
 * sculpted chest/back accent stripe band (mask 1, aAltColor) into a single draw call.
 */
export function createConsolidatedTorsoGeometry(): THREE.BufferGeometry {
  return mergeMaskedGeometries([
    { geom: createSculptedTorsoGeometry(), mask: 0 },
    { geom: createSculptedChestBandGeometry(), mask: 1 },
  ]);
}

/**
 * Consolidated Cyclist Head Assembly: faceted head + neck (mask 0, skin instanceColor),
 * ribbed vented aero helmet + half-rim sunglasses frame/brow/temples (mask 1, helmet aAltColor),
 * and curved dark smoke shield lens + cheek-hugging Y-straps (mask 2, raw untinted vertex colors)
 * merged into a single draw call.
 */
export function createConsolidatedHeadHelmetGeometry(): THREE.BufferGeometry {
  return mergeMaskedGeometries([
    { geom: createSculptedHeadAndNeckGeometry(), mask: 0 },
    { geom: createSculptedAeroHelmetGeometry(), mask: 1 },
    { geom: createSculptedSunglassesFrameGeometry(), mask: 1 },
    { geom: createSculptedSunglassesLensAndStrapGeometry(), mask: 2 },
  ]);
}

/**
 * Consolidated Lower Leg + Pro Cycling Sock along the unified knee->ankle unit shin axis (y = 0..1):
 * - Knee cap + sculpted calf spans y = 0..0.62 (mask 0, rider skin instanceColor)
 * - Ribbed pro cycling sock spans y = 0.62..1.00 (mask 1, team sock aAltColor)
 * Cuts shin/sock draw calls in half while guaranteeing exact alignment along the shin vector.
 */
export function createConsolidatedLowerLegAndSockGeometry(): THREE.BufferGeometry {
  const lowerLeg = createSculptedLowerLegGeometry();
  const legPos = lowerLeg.getAttribute('position');
  for (let i = 0; i < legPos.count; i++) {
    legPos.setY(i, legPos.getY(i) * 0.62);
  }
  legPos.needsUpdate = true;
  lowerLeg.computeVertexNormals();

  const sock = createSculptedProSockGeometry();
  const sockPos = sock.getAttribute('position');
  for (let i = 0; i < sockPos.count; i++) {
    sockPos.setY(i, 0.62 + sockPos.getY(i) * 0.38);
  }
  sockPos.needsUpdate = true;
  sock.computeVertexNormals();

  return mergeMaskedGeometries([
    { geom: lowerLeg, mask: 0 },
    { geom: sock, mask: 1 },
  ]);
}


