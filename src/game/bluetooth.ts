/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AeroPosture,
  BikeControlAction,
  BikeGearState,
  BluetoothTelemetryState,
  FtmsSimTelemetry,
} from './types.ts';
import { CRR_TARMAC, calculateWindResistanceCoeff } from './physics.ts';
import { computeEffectiveGearCwMultiplier } from './drivetrain.ts';

// Standard Bluetooth SIG GATT Service & Characteristic UUIDs
export const BLE_FTMS_SERVICE = 0x1826; // Fitness Machine Service
export const BLE_FTMS_INDOOR_BIKE_DATA = 0x2ad2;
export const BLE_FTMS_CONTROL_POINT = 0x2ad9;

export const BLE_CPS_SERVICE = 0x1818; // Cycling Power Service
export const BLE_CPS_MEASUREMENT = 0x2a63;

export const BLE_HRS_SERVICE = 0x180d; // Heart Rate Service
export const BLE_HRS_MEASUREMENT = 0x2a37;

// OpenBikeControl (OBC) BLE GATT Service & Characteristics (Stages SB200 & compatible controllers)
export const BLE_OBC_SERVICE = 'd273f680-d548-419d-b9d1-fa0472345229';
export const BLE_OBC_BUTTON_STATE = 'd273f681-d548-419d-b9d1-fa0472345229';
export const BLE_OBC_HAPTIC_FEEDBACK = 'd273f682-d548-419d-b9d1-fa0472345229';
export const BLE_OBC_APP_INFO = 'd273f683-d548-419d-b9d1-fa0472345229';

export const OBC_MSG_BUTTON_STATE = 0x01;
export const OBC_MSG_APP_INFO = 0x04;

export const OBC_BTN_SHIFT_UP = 0x01;
export const OBC_BTN_SHIFT_DOWN = 0x02;
export const OBC_BTN_GEAR_SET = 0x03; // Flat virtual gear (value = gear + 1; 0x02 => gear 1)
export const OBC_BTN_CHAINRING_SET = 0x04; // Front chainring (value = front + 1; 0x02 => ring 1)
export const OBC_BTN_CASSETTE_SET = 0x05; // Rear cassette cog (value = rear + 1; 0x02 => cog 1)
export const OBC_BTN_NAV_LEFT = 0x12; // Navigation Left (digital)
export const OBC_BTN_NAV_RIGHT = 0x13; // Navigation Right (digital)
export const OBC_BTN_STEER_LEFT = 0x18; // Steer Left (digital)
export const OBC_BTN_STEER_RIGHT = 0x19; // Steer Right (digital)

export const OBC_SUPPORTED_BUTTON_IDS = [
  OBC_BTN_SHIFT_UP,
  OBC_BTN_SHIFT_DOWN,
  OBC_BTN_GEAR_SET,
  OBC_BTN_CHAINRING_SET,
  OBC_BTN_CASSETTE_SET,
  OBC_BTN_NAV_LEFT,
  OBC_BTN_NAV_RIGHT,
  OBC_BTN_STEER_LEFT,
  OBC_BTN_STEER_RIGHT,
] as const;

export interface OpenBikeControlButtonEntry {
  buttonId: number;
  state: number;
}

/**
 * Parses an OpenBikeControl Button State packet (characteristic d273f681):
 * [0x01, buttonId1, state1, buttonId2, state2, ...]
 */
export function parseOpenBikeControlButtonState(
  dataView: DataView
): OpenBikeControlButtonEntry[] {
  if (dataView.byteLength < 3) return [];
  if (dataView.getUint8(0) !== OBC_MSG_BUTTON_STATE) return [];
  const entries: OpenBikeControlButtonEntry[] = [];
  for (let offset = 1; offset + 1 < dataView.byteLength; offset += 2) {
    entries.push({
      buttonId: dataView.getUint8(offset),
      state: dataView.getUint8(offset + 1),
    });
  }
  return entries;
}

/**
 * Applies OpenBikeControl gear updates (0x04 chainring, 0x05 cassette, 0x03 flat gear)
 * to the current BikeGearState. Per OBC spec, gear position is encoded as (position + 1),
 * so 0x02 = gear 1, 0x03 = gear 2, etc., while 0x00/0x01 are ignored for gear selection.
 */
export function applyOpenBikeControlGearUpdate(
  prev: BikeGearState | null | undefined,
  entries: OpenBikeControlButtonEntry[],
  nowMs = Date.now()
): BikeGearState | null {
  let frontGear = prev?.frontGear ?? null;
  let rearGear = prev?.rearGear ?? null;
  let flatGear = prev?.flatGear ?? null;
  let mode: 'chainring-cassette' | 'flat' = prev?.mode ?? 'chainring-cassette';
  let sawChainringOrCassette = false;
  let sawFlatGear = false;
  let changed = false;

  for (const { buttonId, state } of entries) {
    if (state < 0x02) continue;
    const gearNumber = state - 1;
    if (buttonId === OBC_BTN_CHAINRING_SET) {
      frontGear = gearNumber;
      sawChainringOrCassette = true;
      changed = true;
    } else if (buttonId === OBC_BTN_CASSETTE_SET) {
      rearGear = gearNumber;
      sawChainringOrCassette = true;
      changed = true;
    } else if (buttonId === OBC_BTN_GEAR_SET) {
      if (flatGear !== gearNumber) {
        sawFlatGear = true;
      }
      flatGear = gearNumber;
      changed = true;
    }
  }

  if (!changed) {
    return prev ?? null;
  }

  if (sawChainringOrCassette) {
    mode = 'chainring-cassette';
  } else if (sawFlatGear || (frontGear === null && rearGear === null && flatGear !== null)) {
    mode = 'flat';
  }

  return {
    frontGear,
    rearGear,
    flatGear,
    mode,
    updatedAtMs: nowMs,
  };
}

/**
 * Infers a discrete gear shift direction ('up' = harder gear, 'down' = easier gear)
 * from consecutive BikeGearState snapshots when an OpenBikeControl controller (such as
 * a Stages SB200) reports updated gear indices rather than momentary shift button presses.
 */
export function resolveOpenBikeControlGearShiftDirection(
  prevGear: BikeGearState | null | undefined,
  nextGear: BikeGearState | null | undefined
): 'up' | 'down' | null {
  if (!prevGear || !nextGear || prevGear === nextGear) return null;
  if (
    prevGear.flatGear !== null &&
    nextGear.flatGear !== null &&
    nextGear.flatGear !== prevGear.flatGear
  ) {
    return nextGear.flatGear > prevGear.flatGear ? 'up' : 'down';
  }
  if (
    prevGear.frontGear !== null &&
    nextGear.frontGear !== null &&
    nextGear.frontGear !== prevGear.frontGear
  ) {
    return nextGear.frontGear > prevGear.frontGear ? 'up' : 'down';
  }
  if (
    prevGear.rearGear !== null &&
    nextGear.rearGear !== null &&
    nextGear.rearGear !== prevGear.rearGear
  ) {
    return nextGear.rearGear > prevGear.rearGear ? 'up' : 'down';
  }
  return null;
}

/**
 * Formats live bike gearing for HUD display (e.g., "2-7" for 2x drivetrains or "14" for flat/Dream Drive).
 */
export function formatBikeGearLabel(gear: BikeGearState | null | undefined): string | null {
  if (!gear) return null;
  if (gear.mode === 'chainring-cassette') {
    if (gear.frontGear !== null && gear.rearGear !== null) {
      return `${gear.frontGear}-${gear.rearGear}`;
    }
    if (gear.rearGear !== null) {
      return `R${gear.rearGear}`;
    }
    if (gear.frontGear !== null) {
      return `F${gear.frontGear}`;
    }
  }
  if (gear.flatGear !== null) {
    return `${gear.flatGear}`;
  }
  if (gear.frontGear !== null && gear.rearGear !== null) {
    return `${gear.frontGear}-${gear.rearGear}`;
  }
  if (gear.rearGear !== null) {
    return `R${gear.rearGear}`;
  }
  return null;
}

/**
 * Encodes an OpenBikeControl App Information packet (0x04) for characteristic d273f683:
 * [0x04, version=0x01, idLen, ...idUtf8, verLen, ...verUtf8, btnCount, ...buttonIds]
 */
export function encodeOpenBikeControlAppInfo(
  appId = 'peloton-pro',
  appVersion = '1.0.0',
  supportedButtons: readonly number[] = OBC_SUPPORTED_BUTTON_IDS
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const idBytes = encoder.encode(appId.slice(0, 32));
  const verBytes = encoder.encode(appVersion.slice(0, 32));
  const btnCount = Math.min(255, supportedButtons.length);
  const out = new Uint8Array(
    new ArrayBuffer(2 + 1 + idBytes.length + 1 + verBytes.length + 1 + btnCount)
  );
  let offset = 0;
  out[offset++] = OBC_MSG_APP_INFO;
  out[offset++] = 0x01;
  out[offset++] = idBytes.length;
  out.set(idBytes, offset);
  offset += idBytes.length;
  out[offset++] = verBytes.length;
  out.set(verBytes, offset);
  offset += verBytes.length;
  out[offset++] = btnCount;
  for (let i = 0; i < btnCount; i++) {
    out[offset++] = supportedButtons[i] & 0xff;
  }
  return out;
}

export interface ParsedIndoorBikeData {
  speedKph?: number;
  cadenceRpm?: number;
  powerWatts?: number;
  heartRateBpm?: number;
}

/**
 * Parses Bluetooth SIG FTMS Indoor Bike Data (0x2AD2) characteristic payload.
 * Note FTMS Bit 0 ("More Data"): 0 means Instantaneous Speed IS present, 1 means NOT present.
 */
export function parseFtmsIndoorBikeData(dataView: DataView): ParsedIndoorBikeData {
  if (dataView.byteLength < 2) return {};
  const flags = dataView.getUint16(0, true);
  let offset = 2;
  const result: ParsedIndoorBikeData = {};

  // Bit 0 === 0 => Instantaneous Speed present (uint16, 0.01 km/h)
  if ((flags & 0x0001) === 0 && offset + 2 <= dataView.byteLength) {
    result.speedKph = Math.round(dataView.getUint16(offset, true) * 0.01 * 10) / 10;
    offset += 2;
  }

  // Bit 1 => Average Speed present (uint16)
  if ((flags & 0x0002) !== 0 && offset + 2 <= dataView.byteLength) {
    offset += 2;
  }

  // Bit 2 => Instantaneous Cadence present (uint16, 0.5 rpm resolution)
  if ((flags & 0x0004) !== 0 && offset + 2 <= dataView.byteLength) {
    result.cadenceRpm = Math.round(dataView.getUint16(offset, true) * 0.5);
    offset += 2;
  }

  // Bit 3 => Average Cadence present (uint16)
  if ((flags & 0x0008) !== 0 && offset + 2 <= dataView.byteLength) {
    offset += 2;
  }

  // Bit 4 => Total Distance present (uint24 = 3 bytes)
  if ((flags & 0x0010) !== 0 && offset + 3 <= dataView.byteLength) {
    offset += 3;
  }

  // Bit 5 => Resistance Level present (sint16)
  if ((flags & 0x0020) !== 0 && offset + 2 <= dataView.byteLength) {
    offset += 2;
  }

  // Bit 6 => Instantaneous Power present (sint16, 1 W resolution)
  if ((flags & 0x0040) !== 0 && offset + 2 <= dataView.byteLength) {
    result.powerWatts = Math.max(0, dataView.getInt16(offset, true));
    offset += 2;
  }

  // Bit 7 => Average Power present (sint16)
  if ((flags & 0x0080) !== 0 && offset + 2 <= dataView.byteLength) {
    offset += 2;
  }

  // Bit 8 => Expended Energy present (total uint16 + per hour uint16 + per min uint8 = 5 bytes)
  if ((flags & 0x0100) !== 0 && offset + 5 <= dataView.byteLength) {
    offset += 5;
  }

  // Bit 9 => Heart Rate present (uint8, bpm)
  if ((flags & 0x0200) !== 0 && offset + 1 <= dataView.byteLength) {
    const hr = dataView.getUint8(offset);
    if (hr > 0) result.heartRateBpm = hr;
    offset += 1;
  }

  return result;
}

export interface CrankRevState {
  revs: number;
  time1024: number;
}

export interface ParsedCyclingPower {
  powerWatts: number;
  cadenceRpm?: number;
  nextCrank?: CrankRevState;
}

/**
 * Parses Bluetooth SIG Cycling Power Measurement (0x2A63) characteristic payload.
 */
export function parseCyclingPowerMeasurement(
  dataView: DataView,
  prevCrank?: CrankRevState
): ParsedCyclingPower {
  if (dataView.byteLength < 4) {
    return { powerWatts: 0, nextCrank: prevCrank };
  }
  const flags = dataView.getUint16(0, true);
  const powerWatts = Math.max(0, dataView.getInt16(2, true));
  let offset = 4;

  // Bit 0 => Pedal Power Balance present (uint8)
  if ((flags & 0x0001) !== 0) offset += 1;
  // Bit 2 => Accumulated Torque present (uint16)
  if ((flags & 0x0004) !== 0) offset += 2;
  // Bit 4 => Wheel Revolution Data present (uint32 + uint16 = 6 bytes)
  if ((flags & 0x0010) !== 0) offset += 6;

  // Bit 5 => Crank Revolution Data present (uint16 revs + uint16 last event time 1/1024s)
  let cadenceRpm: number | undefined;
  let nextCrank = prevCrank;

  if ((flags & 0x0020) !== 0 && offset + 4 <= dataView.byteLength) {
    const revs = dataView.getUint16(offset, true);
    const time1024 = dataView.getUint16(offset + 2, true);
    nextCrank = { revs, time1024 };

    if (prevCrank) {
      const deltaRevs = (revs - prevCrank.revs + 65536) % 65536;
      const deltaTimeTicks = (time1024 - prevCrank.time1024 + 65536) % 65536;
      if (deltaRevs > 0 && deltaTimeTicks > 0) {
        const deltaSeconds = deltaTimeTicks / 1024;
        if (deltaSeconds <= 4.0) {
          cadenceRpm = Math.min(180, Math.round((deltaRevs / deltaSeconds) * 60));
        } else {
          cadenceRpm = 0;
        }
      } else if (deltaRevs === 0 && deltaTimeTicks > 2048) {
        cadenceRpm = 0;
      }
    }
  }

  return {
    powerWatts,
    cadenceRpm,
    nextCrank,
  };
}

/**
 * Parses Bluetooth SIG Heart Rate Measurement (0x2A37) characteristic payload.
 */
export function parseHeartRateMeasurement(dataView: DataView): { heartRateBpm: number } {
  if (dataView.byteLength < 2) return { heartRateBpm: 0 };
  const flags = dataView.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  if (isUint16 && dataView.byteLength >= 3) {
    return { heartRateBpm: dataView.getUint16(1, true) };
  }
  return { heartRateBpm: dataView.getUint8(1) };
}

export const FTMS_RESPONSE_CODE = 0x80;
export const FTMS_RESULT_SUCCESS = 0x01;
export const FTMS_RESULT_CONTROL_NOT_PERMITTED = 0x05;

export interface ParsedFtmsControlResponse {
  requestOpcode: number;
  resultCode: number;
}

/**
 * Parses FTMS Control Point (0x2AD9) response code indications: [0x80, requestOpcode, resultCode].
 */
export function parseFtmsControlPointResponse(
  dataView: DataView
): ParsedFtmsControlResponse | null {
  if (dataView.byteLength < 3) return null;
  if (dataView.getUint8(0) !== FTMS_RESPONSE_CODE) return null;
  return {
    requestOpcode: dataView.getUint8(1),
    resultCode: dataView.getUint8(2),
  };
}

/**
 * Encodes FTMS Control Point opcode 0x11: Set Indoor Bike Simulation Parameters.
 * - Wind speed: sint16 (0.001 m/s) — defaults to 0 m/s (normal still air)
 * - Grade: sint16 (0.01 % grade, e.g. +8% -> 800, -5% -> -500)
 * - Crr: uint8 (0.0001 resolution, e.g. tarmac 0.0045 -> 45, sterrato 0.0070 -> 70, cobbles 0.0095 -> 95)
 * - Cw: uint8 (0.01 kg/m resolution, dynamically reduced by drafting physics & posture)
 */
export function encodeFtmsSimulationParameters(params: {
  gradeDecimal: number;
  crr?: number;
  cwKgPerM?: number;
  cdaBase?: number;
  posture?: AeroPosture;
  altitudeMeters?: number;
  draftBenefit?: number;
  windSpeedMps?: number;
  gradeScalePercent?: number;
  gearScaleFactor?: number;
}): Uint8Array {
  const gradeScale = Math.max(0, Math.min(1, (params.gradeScalePercent ?? 100) / 100));
  const scaledGradePercent = params.gradeDecimal * 100 * gradeScale;
  const gradeRaw = Math.max(-4000, Math.min(4000, Math.round(scaledGradePercent * 100)));

  const windRaw = Math.max(-30000, Math.min(30000, Math.round((params.windSpeedMps ?? 0) * 1000)));
  const crrRaw = Math.max(10, Math.min(255, Math.round((params.crr ?? CRR_TARMAC) * 10000)));
  const draft = Math.max(0, Math.min(0.5, params.draftBenefit ?? 0));

  const baseCw =
    params.cwKgPerM !== undefined
      ? params.cwKgPerM
      : params.cdaBase !== undefined
      ? calculateWindResistanceCoeff({
          cdaBase: params.cdaBase,
          draftReduction: draft,
          posture: params.posture ?? 'hoods',
          altitudeMeters: params.altitudeMeters ?? 150,
        })
      : 0.51 * (1 - draft);

  const gearCwMultiplier = computeEffectiveGearCwMultiplier(
    params.gearScaleFactor ?? 1.0,
    params.gradeDecimal
  );
  const effectiveCw = baseCw * gearCwMultiplier;
  const cwRaw = Math.max(8, Math.min(255, Math.round(effectiveCw * 100)));

  const buf = new ArrayBuffer(7);
  const view = new DataView(buf);
  view.setUint8(0, 0x11);
  view.setInt16(1, windRaw, true);
  view.setInt16(3, gradeRaw, true);
  view.setUint8(5, crrRaw);
  view.setUint8(6, cwRaw);
  return new Uint8Array(buf);
}

/**
 * Encodes FTMS Control Point opcode 0x05: Set Target Power (ERG mode, sint16 Watts).
 */
export function encodeFtmsTargetPower(watts: number): Uint8Array {
  const clamped = Math.max(0, Math.min(2000, Math.round(watts)));
  const buf = new ArrayBuffer(3);
  const view = new DataView(buf);
  view.setUint8(0, 0x05);
  view.setInt16(1, clamped, true);
  return new Uint8Array(buf);
}

export function isWebBluetoothSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { bluetooth?: unknown }).bluetooth !== 'undefined'
  );
}

interface BleCharacteristicLike {
  startNotifications: () => Promise<unknown>;
  addEventListener: (type: string, listener: (e: Event) => void) => void;
  readValue?: () => Promise<DataView>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
}

interface BleServiceLike {
  getCharacteristic: (uuid: number | string) => Promise<BleCharacteristicLike>;
}

interface BleServerLike {
  connected: boolean;
  disconnect: () => void;
  getPrimaryService: (uuid: number | string) => Promise<BleServiceLike>;
}

interface BleDeviceLike {
  name?: string;
  gatt?: {
    connect: () => Promise<BleServerLike>;
    connected: boolean;
  };
  addEventListener: (type: string, listener: () => void) => void;
}

export const ERG_MIN_WATTS = 30;
export const ERG_MAX_WATTS = 1200;

const SIM_MIN_WRITE_INTERVAL_MS = 350;
const SIM_URGENT_GRADE_INTERVAL_MS = 200;
const SIM_URGENT_GRADE_DELTA_RAW = 50; // >= 0.50% grade jump uses faster 200ms cadence
const SIM_GRADE_HYSTERESIS_RAW = 15; // >= 0.15% grade change
const SIM_CW_HYSTERESIS_RAW = 2; // >= 0.02 kg/m change (filters ±0.01 drafting jitter)
const SIM_HEARTBEAT_MS = 2000;
const CONTROL_REACQUIRE_COOLDOWN_MS = 2000;
const CONTROL_WRITE_ERROR_BACKOFF_MS = 150;

interface PendingSimCommand {
  bytes: Uint8Array;
  gradeRaw: number;
  crr: number;
  cwRaw: number;
  urgent: boolean;
}

interface PriorityControlCommand {
  bytes: Uint8Array;
  settleAfterMs?: number;
  resolve: () => void;
}

export class BluetoothCyclingManager {
  private state: BluetoothTelemetryState = {
    supported: isWebBluetoothSupported(),
    trainerStatus: 'disconnected',
    trainerName: null,
    trainerError: null,
    supportsSimControl: false,
    hrStatus: 'disconnected',
    hrName: null,
    hrError: null,
    controllerStatus: 'disconnected',
    controllerName: null,
    controllerError: null,
    controllerSource: null,
    bikeGear: null,
    lastControllerPacketMs: 0,
    rawPowerWatts: 0,
    cadenceRpm: null,
    trainerSpeedKph: null,
    heartRateBpm: null,
    lastPowerPacketMs: 0,
    lastHrPacketMs: 0,
    trainerControlMode: 'sim',
    ergTargetWatts: null,
  };

  private listeners = new Set<(state: BluetoothTelemetryState) => void>();
  private controllerActionListeners = new Set<(action: BikeControlAction) => void>();
  private trainerDevice: BleDeviceLike | null = null;
  private trainerServer: BleServerLike | null = null;
  private ftmsControlChar: BleCharacteristicLike | null = null;
  private hrDevice: BleDeviceLike | null = null;
  private hrServer: BleServerLike | null = null;
  private controllerDevice: BleDeviceLike | null = null;
  private controllerServer: BleServerLike | null = null;
  private obcButtonStates = new Map<number, number>();
  private prevCrank: CrankRevState | undefined;

  private controlMode: 'sim' | 'erg' = 'sim';
  private lastSentErgWatts: number | null = null;
  private lastSimSentMs = 0;
  private lastSimUiEmitMs = 0;
  private lastSentGradeRaw = Number.NaN;
  private lastSentCrr = Number.NaN;
  private lastSentCwRaw = Number.NaN;
  private priorityControlQueue: PriorityControlCommand[] = [];
  private pendingSimCommand: PendingSimCommand | null = null;
  private lastAttemptedSimCommand: PendingSimCommand | null = null;
  private controlDrainActive = false;
  private pendingSimTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSimTimerTargetMs = 0;
  private needsControlReacquire = false;
  private lastControlReacquireMs = 0;
  private controlRetryNotBeforeMs = 0;
  private readonly boundControlPointHandler = (ev: Event) => {
    const target = ev.target as unknown as { value?: DataView };
    if (!target?.value) return;
    const resp = parseFtmsControlPointResponse(target.value);
    if (!resp) return;
    if (resp.resultCode === FTMS_RESULT_CONTROL_NOT_PERMITTED) {
      this.needsControlReacquire = true;
      this.lastSentGradeRaw = Number.NaN;
      this.lastSentCrr = Number.NaN;
      this.lastSentCwRaw = Number.NaN;
      if (
        !this.pendingSimCommand &&
        this.lastAttemptedSimCommand &&
        this.controlMode === 'sim'
      ) {
        this.pendingSimCommand = this.lastAttemptedSimCommand;
      }
      void this.drainControlWrites();
    }
  };

  public getState(): BluetoothTelemetryState {
    return { ...this.state, supported: isWebBluetoothSupported() };
  }

  public getControlMode(): 'sim' | 'erg' {
    return this.controlMode;
  }

  private resetSimTrackingState(): void {
    this.lastSentGradeRaw = Number.NaN;
    this.lastSentCrr = Number.NaN;
    this.lastSentCwRaw = Number.NaN;
    this.lastSimSentMs = 0;
    this.pendingSimCommand = null;
    this.lastAttemptedSimCommand = null;
    this.needsControlReacquire = false;
    this.controlRetryNotBeforeMs = 0;
    if (this.pendingSimTimer !== null) {
      clearTimeout(this.pendingSimTimer);
      this.pendingSimTimer = null;
      this.pendingSimTimerTargetMs = 0;
    }
  }

  private flushPriorityQueue(): void {
    while (this.priorityControlQueue.length > 0) {
      const cmd = this.priorityControlQueue.shift();
      cmd?.resolve();
    }
  }

  /**
   * Test hook for unit tests to inject a mock FTMS Control Point characteristic without Web Bluetooth.
   */
  public attachTestFtmsControl(char: BleCharacteristicLike | null): void {
    this.flushPriorityQueue();
    this.resetSimTrackingState();
    this.ftmsControlChar = char;
    this.controlMode = 'sim';
    this.lastSentErgWatts = null;
    this.lastControlReacquireMs = 0;
    if (char && typeof char.addEventListener === 'function') {
      char.addEventListener('characteristicvaluechanged', this.boundControlPointHandler);
    }
    this.emit({
      trainerStatus: char ? 'connected' : 'disconnected',
      supportsSimControl: Boolean(char),
      trainerControlMode: 'sim',
      ergTargetWatts: null,
    });
  }

  public subscribe(listener: (state: BluetoothTelemetryState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeControllerActions(listener: (action: BikeControlAction) => void): () => void {
    this.controllerActionListeners.add(listener);
    return () => {
      this.controllerActionListeners.delete(listener);
    };
  }

  private emitControllerAction(action: BikeControlAction): void {
    this.controllerActionListeners.forEach((fn) => fn(action));
  }

  private handleOpenBikeControlPayload(dataView: DataView, suppressActions = false): void {
    const entries = parseOpenBikeControlButtonState(dataView);
    if (entries.length === 0) return;

    const now = Date.now();
    const prevGear = this.state.bikeGear;
    const nextGear = applyOpenBikeControlGearUpdate(prevGear, entries, now);

    let steerLeftTriggered = false;
    let steerRightTriggered = false;
    let shiftUpTriggered = false;
    let shiftDownTriggered = false;

    for (const { buttonId, state } of entries) {
      const prevState = this.obcButtonStates.get(buttonId) ?? 0;
      this.obcButtonStates.set(buttonId, state);

      const isShiftBtn = buttonId === OBC_BTN_SHIFT_UP || buttonId === OBC_BTN_SHIFT_DOWN;
      const buttonTriggered =
        !suppressActions && state >= 1 && (prevState === 0 || (isShiftBtn && state > prevState));
      if (buttonTriggered) {
        if (buttonId === OBC_BTN_STEER_LEFT || buttonId === OBC_BTN_NAV_LEFT) {
          steerLeftTriggered = true;
        } else if (buttonId === OBC_BTN_STEER_RIGHT || buttonId === OBC_BTN_NAV_RIGHT) {
          steerRightTriggered = true;
        } else if (buttonId === OBC_BTN_SHIFT_UP) {
          shiftUpTriggered = true;
        } else if (buttonId === OBC_BTN_SHIFT_DOWN) {
          shiftDownTriggered = true;
        }
      }
    }

    if (!suppressActions && !shiftUpTriggered && !shiftDownTriggered) {
      const inferredShift = resolveOpenBikeControlGearShiftDirection(prevGear, nextGear);
      if (inferredShift === 'up') {
        shiftUpTriggered = true;
      } else if (inferredShift === 'down') {
        shiftDownTriggered = true;
      }
    }

    const patch: Partial<BluetoothTelemetryState> = {
      lastControllerPacketMs: now,
    };
    if (nextGear !== prevGear) {
      patch.bikeGear = nextGear;
    }
    this.emit(patch);

    if (steerLeftTriggered) {
      this.emitControllerAction({ type: 'steer', direction: 'left' });
    }
    if (steerRightTriggered) {
      this.emitControllerAction({ type: 'steer', direction: 'right' });
    }
    if (shiftUpTriggered) {
      this.emitControllerAction({ type: 'shift', direction: 'up' });
    }
    if (shiftDownTriggered) {
      this.emitControllerAction({ type: 'shift', direction: 'down' });
    }
  }

  private async attachOpenBikeControlService(
    server: BleServerLike,
    deviceName: string,
    source: 'trainer' | 'standalone'
  ): Promise<boolean> {
    try {
      const obcService = await server.getPrimaryService(BLE_OBC_SERVICE);
      const buttonStateChar = await obcService.getCharacteristic(BLE_OBC_BUTTON_STATE);
      this.obcButtonStates.clear();

      await buttonStateChar.startNotifications();
      buttonStateChar.addEventListener('characteristicvaluechanged', (ev: Event) => {
        const target = ev.target as unknown as { value?: DataView };
        if (!target?.value) return;
        this.handleOpenBikeControlPayload(target.value, false);
      });

      // Announce supported actions to OpenBikeControl hardware (non-fatal if unavailable)
      try {
        const appInfoChar = await obcService.getCharacteristic(BLE_OBC_APP_INFO);
        const appInfoPayload = encodeOpenBikeControlAppInfo();
        if (typeof appInfoChar.writeValueWithResponse === 'function') {
          await appInfoChar.writeValueWithResponse(appInfoPayload);
        } else if (typeof appInfoChar.writeValueWithoutResponse === 'function') {
          await appInfoChar.writeValueWithoutResponse(appInfoPayload);
        } else if (typeof appInfoChar.writeValue === 'function') {
          await appInfoChar.writeValue(appInfoPayload);
        }
      } catch {
        // Optional characteristic on some OpenBikeControl devices
      }

      // Seed initial gear state if the controller exposes a readable snapshot
      try {
        if (typeof buttonStateChar.readValue === 'function') {
          const initialValue = await buttonStateChar.readValue();
          if (initialValue && initialValue.byteLength >= 3) {
            this.handleOpenBikeControlPayload(initialValue, true);
          }
        }
      } catch {
        // Some controllers only notify on change
      }

      this.emit({
        controllerStatus: 'connected',
        controllerName: deviceName,
        controllerError: null,
        controllerSource: source,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Test hook for unit tests to inject a mock OpenBikeControl Button State characteristic.
   */
  public attachTestObcCharacteristic(
    char: BleCharacteristicLike | null,
    name = 'Stages SB200'
  ): void {
    this.obcButtonStates.clear();
    if (!char) {
      this.emit({
        controllerStatus: 'disconnected',
        controllerName: null,
        controllerError: null,
        controllerSource: null,
        bikeGear: null,
      });
      return;
    }
    char.addEventListener('characteristicvaluechanged', (ev: Event) => {
      const target = ev.target as unknown as { value?: DataView };
      if (!target?.value) return;
      this.handleOpenBikeControlPayload(target.value, false);
    });
    this.emit({
      controllerStatus: 'connected',
      controllerName: name,
      controllerError: null,
      controllerSource: 'trainer',
      bikeGear: null,
    });
  }

  private emit(patch: Partial<BluetoothTelemetryState>) {
    this.state = {
      ...this.state,
      ...patch,
      supported: isWebBluetoothSupported(),
    };
    const snapshot = this.getState();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  private async writeRawToControlPoint(bytes: Uint8Array): Promise<boolean> {
    const ch = this.ftmsControlChar;
    if (!ch) return false;
    try {
      if (ch.writeValueWithResponse) {
        await ch.writeValueWithResponse(bytes as unknown as BufferSource);
      } else if (ch.writeValue) {
        await ch.writeValue(bytes as unknown as BufferSource);
      } else {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private writeControlPoint(bytes: Uint8Array, settleAfterMs = 0): Promise<void> {
    if (!this.ftmsControlChar) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.priorityControlQueue.push({ bytes, settleAfterMs, resolve });
      void this.drainControlWrites();
    });
  }

  private schedulePendingSimDrain(delayMs: number): void {
    const waitMs = Math.max(10, Math.round(delayMs));
    const targetMs = Date.now() + waitMs;
    if (this.pendingSimTimer !== null) {
      if (targetMs >= this.pendingSimTimerTargetMs - 15) return;
      clearTimeout(this.pendingSimTimer);
      this.pendingSimTimer = null;
    }
    this.pendingSimTimerTargetMs = targetMs;
    this.pendingSimTimer = setTimeout(() => {
      this.pendingSimTimer = null;
      this.pendingSimTimerTargetMs = 0;
      void this.drainControlWrites();
    }, waitMs);
  }

  private async drainControlWrites(): Promise<void> {
    if (this.controlDrainActive) return;
    this.controlDrainActive = true;
    try {
      while (this.ftmsControlChar) {
        // 1. Auto-recover FTMS control if the trainer responded Control Not Permitted (0x05)
        if (this.needsControlReacquire) {
          const now = Date.now();
          if (now - this.lastControlReacquireMs >= CONTROL_REACQUIRE_COOLDOWN_MS) {
            this.needsControlReacquire = false;
            this.lastControlReacquireMs = now;
            await this.writeRawToControlPoint(new Uint8Array([0x00])); // Request Control
            await new Promise((r) => setTimeout(r, 60));
            if (!this.ftmsControlChar) break;
            await this.writeRawToControlPoint(new Uint8Array([0x07])); // Start or Resume
            this.lastSimSentMs = 0;
            continue;
          }
        }

        // 2. Drain lifecycle / ERG / mode-switch priority commands first
        if (this.priorityControlQueue.length > 0) {
          const cmd = this.priorityControlQueue.shift()!;
          await this.writeRawToControlPoint(cmd.bytes);
          if (cmd.settleAfterMs && cmd.settleAfterMs > 0) {
            await new Promise((r) => setTimeout(r, cmd.settleAfterMs));
          }
          cmd.resolve();
          continue;
        }

        // 3. Send at most the single latest pending SIM 0x11 frame, respecting BLE rate limits
        const simCmd = this.pendingSimCommand;
        if (!simCmd || this.controlMode !== 'sim') {
          this.pendingSimCommand = null;
          break;
        }

        const now = Date.now();
        const minIntervalMs = simCmd.urgent
          ? SIM_URGENT_GRADE_INTERVAL_MS
          : SIM_MIN_WRITE_INTERVAL_MS;
        const earliestMs = Math.max(
          this.lastSimSentMs > 0 ? this.lastSimSentMs + minIntervalMs : 0,
          this.controlRetryNotBeforeMs
        );
        if (now < earliestMs) {
          this.schedulePendingSimDrain(earliestMs - now);
          break;
        }

        // Clear slot before awaiting BLE round-trip so any newer update overwrites cleanly
        this.pendingSimCommand = null;
        this.lastAttemptedSimCommand = simCmd;
        const ok = await this.writeRawToControlPoint(simCmd.bytes);
        const doneMs = Date.now();
        if (ok) {
          this.lastSimSentMs = doneMs;
          this.lastSentGradeRaw = simCmd.gradeRaw;
          this.lastSentCrr = simCmd.crr;
          this.lastSentCwRaw = simCmd.cwRaw;
          this.controlRetryNotBeforeMs = 0;
        } else {
          // Write failed (e.g. transient GATT contention): invalidate lastSent so next tick retries
          this.lastSentGradeRaw = Number.NaN;
          this.lastSentCrr = Number.NaN;
          this.lastSentCwRaw = Number.NaN;
          this.controlRetryNotBeforeMs = doneMs + CONTROL_WRITE_ERROR_BACKOFF_MS;
          if (!this.pendingSimCommand && this.controlMode === 'sim') {
            this.pendingSimCommand = simCmd;
          }
          this.schedulePendingSimDrain(CONTROL_WRITE_ERROR_BACKOFF_MS);
          break;
        }
      }
    } finally {
      this.controlDrainActive = false;
    }
  }

  public async connectTrainer(): Promise<boolean> {
    if (!isWebBluetoothSupported()) {
      this.emit({
        trainerStatus: 'error',
        trainerError:
          'Web Bluetooth is unavailable in this browser. Use Chrome, Edge, or Opera over HTTPS/localhost, or use the Virtual Trainer slider.',
      });
      return false;
    }

    this.emit({ trainerStatus: 'connecting', trainerError: null });

    try {
      const ble = (navigator as unknown as {
        bluetooth: { requestDevice: (opts: unknown) => Promise<BleDeviceLike> };
      }).bluetooth;

      const device = await ble.requestDevice({
        filters: [{ services: [BLE_FTMS_SERVICE] }, { services: [BLE_CPS_SERVICE] }],
        optionalServices: [BLE_FTMS_SERVICE, BLE_CPS_SERVICE, BLE_HRS_SERVICE, BLE_OBC_SERVICE],
      });

      this.trainerDevice = device;
      this.prevCrank = undefined;

      device.addEventListener('gattserverdisconnected', () => {
        if (this.trainerDevice === device) {
          this.flushPriorityQueue();
          this.resetSimTrackingState();
          this.ftmsControlChar = null;
          this.trainerServer = null;
          this.controlMode = 'sim';
          this.lastSentErgWatts = null;
          const patch: Partial<BluetoothTelemetryState> = {
            trainerStatus: 'disconnected',
            trainerName: null,
            supportsSimControl: false,
            rawPowerWatts: 0,
            cadenceRpm: null,
            trainerSpeedKph: null,
            trainerControlMode: 'sim',
            ergTargetWatts: null,
          };
          if (this.state.controllerSource === 'trainer') {
            this.obcButtonStates.clear();
            patch.controllerStatus = 'disconnected';
            patch.controllerName = null;
            patch.controllerError = null;
            patch.controllerSource = null;
            patch.bikeGear = null;
          }
          this.emit(patch);
        }
      });

      if (!device.gatt) {
        throw new Error('Selected Bluetooth device does not expose a GATT server.');
      }

      const server = await device.gatt.connect();
      this.trainerServer = server;

      let subscribedAnyPower = false;
      let supportsSim = false;

      // 1. Try FTMS (0x1826)
      try {
        const ftmsService = await server.getPrimaryService(BLE_FTMS_SERVICE);
        const indoorBikeChar = await ftmsService.getCharacteristic(BLE_FTMS_INDOOR_BIKE_DATA);
        await indoorBikeChar.startNotifications();
        indoorBikeChar.addEventListener('characteristicvaluechanged', (ev: Event) => {
          const target = ev.target as unknown as { value?: DataView };
          if (!target?.value) return;
          const parsed = parseFtmsIndoorBikeData(target.value);
          const now = Date.now();
          const patch: Partial<BluetoothTelemetryState> = {
            lastPowerPacketMs: now,
          };
          if (parsed.powerWatts !== undefined) patch.rawPowerWatts = parsed.powerWatts;
          if (parsed.cadenceRpm !== undefined) patch.cadenceRpm = parsed.cadenceRpm;
          if (parsed.speedKph !== undefined) patch.trainerSpeedKph = parsed.speedKph;
          if (parsed.heartRateBpm !== undefined && this.state.hrStatus !== 'connected') {
            patch.heartRateBpm = parsed.heartRateBpm;
            patch.lastHrPacketMs = now;
          }
          this.emit(patch);
        });
        subscribedAnyPower = true;

        // Try FTMS Control Point (0x2AD9) for SIM grade resistance
        try {
          const ctrlChar = await ftmsService.getCharacteristic(BLE_FTMS_CONTROL_POINT);
          this.resetSimTrackingState();
          this.lastControlReacquireMs = 0;
          this.ftmsControlChar = ctrlChar;
          if (typeof ctrlChar.addEventListener === 'function') {
            ctrlChar.addEventListener('characteristicvaluechanged', this.boundControlPointHandler);
          }
          try {
            await ctrlChar.startNotifications();
          } catch {
            // Some trainers accept writes without explicit indication subscription
          }
          await this.writeControlPoint(new Uint8Array([0x00]), 60); // Request Control (+ settle)
          await this.writeControlPoint(new Uint8Array([0x07])); // Start or Resume
          supportsSim = true;
        } catch {
          this.ftmsControlChar = null;
        }
      } catch {
        // FTMS not present, fallback to Cycling Power Service below
      }

      // 2. Fallback or supplement with Cycling Power Service (0x1818) if FTMS wasn't present
      if (!subscribedAnyPower) {
        try {
          const cpsService = await server.getPrimaryService(BLE_CPS_SERVICE);
          const cpChar = await cpsService.getCharacteristic(BLE_CPS_MEASUREMENT);
          await cpChar.startNotifications();
          cpChar.addEventListener('characteristicvaluechanged', (ev: Event) => {
            const target = ev.target as unknown as { value?: DataView };
            if (!target?.value) return;
            const parsed = parseCyclingPowerMeasurement(target.value, this.prevCrank);
            this.prevCrank = parsed.nextCrank;
            const now = Date.now();
            const patch: Partial<BluetoothTelemetryState> = {
              rawPowerWatts: parsed.powerWatts,
              lastPowerPacketMs: now,
            };
            if (parsed.cadenceRpm !== undefined) {
              patch.cadenceRpm = parsed.cadenceRpm;
            }
            this.emit(patch);
          });
          subscribedAnyPower = true;
        } catch {
          // Neither FTMS nor CPS worked
        }
      }

      if (!subscribedAnyPower) {
        throw new Error('Device does not expose FTMS Indoor Bike Data or Cycling Power.');
      }

      // 3. Auto-attach OpenBikeControl (e.g. Stages SB200 gears & handlebar steering buttons) if exposed on the trainer
      const trainerDisplayName = device.name || 'Smart Trainer';
      if (this.state.controllerSource !== 'standalone') {
        await this.attachOpenBikeControlService(server, trainerDisplayName, 'trainer');
      }

      this.emit({
        trainerStatus: 'connected',
        trainerName: trainerDisplayName,
        trainerError: null,
        supportsSimControl: supportsSim,
      });
      return true;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Bluetooth pairing cancelled or failed.';
      const isCancelled = /cancel|chosen|abort/i.test(rawMsg);
      const isPolicyBlocked = /permissions policy|disallowed|securityerror|cross-origin|iframe/i.test(
        `${err instanceof Error ? err.name : ''} ${rawMsg}`
      );
      const friendlyMsg = isPolicyBlocked
        ? 'Bluetooth is blocked inside embedded preview iframes. Click "Open in Full Tab" above to pair real BLE hardware, or test scaling with Virtual Pedals.'
        : rawMsg;
      this.emit({
        trainerStatus: isCancelled ? 'disconnected' : 'error',
        trainerError: isCancelled ? null : friendlyMsg,
      });
      return false;
    }
  }

  public async connectHeartRateMonitor(): Promise<boolean> {
    if (!isWebBluetoothSupported()) {
      this.emit({
        hrStatus: 'error',
        hrError:
          'Web Bluetooth is unavailable in this browser. Use Chrome, Edge, or Opera over HTTPS/localhost.',
      });
      return false;
    }

    this.emit({ hrStatus: 'connecting', hrError: null });

    try {
      const ble = (navigator as unknown as {
        bluetooth: { requestDevice: (opts: unknown) => Promise<BleDeviceLike> };
      }).bluetooth;

      const device = await ble.requestDevice({
        filters: [{ services: [BLE_HRS_SERVICE] }],
      });

      this.hrDevice = device;

      device.addEventListener('gattserverdisconnected', () => {
        if (this.hrDevice === device) {
          this.hrServer = null;
          this.emit({
            hrStatus: 'disconnected',
            hrName: null,
            heartRateBpm: null,
          });
        }
      });

      if (!device.gatt) {
        throw new Error('Selected HR monitor does not expose a GATT server.');
      }

      const server = await device.gatt.connect();
      this.hrServer = server;
      const hrService = await server.getPrimaryService(BLE_HRS_SERVICE);
      const hrChar = await hrService.getCharacteristic(BLE_HRS_MEASUREMENT);
      await hrChar.startNotifications();
      hrChar.addEventListener('characteristicvaluechanged', (ev: Event) => {
        const target = ev.target as unknown as { value?: DataView };
        if (!target?.value) return;
        const parsed = parseHeartRateMeasurement(target.value);
        if (parsed.heartRateBpm > 0) {
          this.emit({
            heartRateBpm: parsed.heartRateBpm,
            lastHrPacketMs: Date.now(),
          });
        }
      });

      this.emit({
        hrStatus: 'connected',
        hrName: device.name || 'BLE Heart Rate Monitor',
        hrError: null,
      });
      return true;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Heart rate pairing cancelled or failed.';
      const isCancelled = /cancel|chosen|abort/i.test(rawMsg);
      const isPolicyBlocked = /permissions policy|disallowed|securityerror|cross-origin|iframe/i.test(
        `${err instanceof Error ? err.name : ''} ${rawMsg}`
      );
      const friendlyMsg = isPolicyBlocked
        ? 'Bluetooth is blocked inside embedded preview iframes. Open in a full browser tab to pair your BLE Heart Rate Monitor.'
        : rawMsg;
      this.emit({
        hrStatus: isCancelled ? 'disconnected' : 'error',
        hrError: isCancelled ? null : friendlyMsg,
      });
      return false;
    }
  }

  public async connectBikeController(): Promise<boolean> {
    if (!isWebBluetoothSupported()) {
      this.emit({
        controllerStatus: 'error',
        controllerError:
          'Web Bluetooth is unavailable in this browser. Use Chrome, Edge, or Opera over HTTPS/localhost.',
      });
      return false;
    }

    this.emit({ controllerStatus: 'connecting', controllerError: null });

    try {
      const ble = (navigator as unknown as {
        bluetooth: { requestDevice: (opts: unknown) => Promise<BleDeviceLike> };
      }).bluetooth;

      const device = await ble.requestDevice({
        filters: [{ services: [BLE_OBC_SERVICE] }],
        optionalServices: [BLE_OBC_SERVICE],
      });

      this.controllerDevice = device;

      device.addEventListener('gattserverdisconnected', () => {
        if (this.controllerDevice === device) {
          this.controllerServer = null;
          this.obcButtonStates.clear();
          this.emit({
            controllerStatus: 'disconnected',
            controllerName: null,
            controllerSource: null,
            bikeGear: null,
          });
        }
      });

      if (!device.gatt) {
        throw new Error('Selected bike controller does not expose a GATT server.');
      }

      const server = await device.gatt.connect();
      this.controllerServer = server;

      const attached = await this.attachOpenBikeControlService(
        server,
        device.name || 'OpenBikeControl Controller',
        'standalone'
      );
      if (!attached) {
        throw new Error('Device does not expose the OpenBikeControl button state service.');
      }
      return true;
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : 'Bike controller pairing cancelled or failed.';
      const isCancelled = /cancel|chosen|abort/i.test(rawMsg);
      const isPolicyBlocked = /permissions policy|disallowed|securityerror|cross-origin|iframe/i.test(
        `${err instanceof Error ? err.name : ''} ${rawMsg}`
      );
      const friendlyMsg = isPolicyBlocked
        ? 'Bluetooth is blocked inside embedded preview iframes. Open in a full browser tab to pair your bike controller.'
        : rawMsg;
      this.emit({
        controllerStatus: isCancelled ? 'disconnected' : 'error',
        controllerError: isCancelled ? null : friendlyMsg,
      });
      return false;
    }
  }

  public disconnectBikeController() {
    try {
      if (this.controllerServer?.connected) {
        this.controllerServer.disconnect();
      }
    } catch {}
    this.controllerDevice = null;
    this.controllerServer = null;
    this.obcButtonStates.clear();
    this.emit({
      controllerStatus: 'disconnected',
      controllerName: null,
      controllerError: null,
      controllerSource: null,
      bikeGear: null,
    });
  }

  public disconnectTrainer() {
    try {
      if (this.trainerServer?.connected) {
        this.trainerServer.disconnect();
      }
    } catch {}
    this.flushPriorityQueue();
    this.resetSimTrackingState();
    this.trainerDevice = null;
    this.trainerServer = null;
    this.ftmsControlChar = null;
    this.controlMode = 'sim';
    this.lastSentErgWatts = null;
    const patch: Partial<BluetoothTelemetryState> = {
      trainerStatus: 'disconnected',
      trainerName: null,
      trainerError: null,
      supportsSimControl: false,
      rawPowerWatts: 0,
      cadenceRpm: null,
      trainerSpeedKph: null,
      trainerControlMode: 'sim',
      ergTargetWatts: null,
    };
    if (this.state.controllerSource === 'trainer') {
      this.obcButtonStates.clear();
      patch.controllerStatus = 'disconnected';
      patch.controllerName = null;
      patch.controllerError = null;
      patch.controllerSource = null;
      patch.bikeGear = null;
    }
    this.emit(patch);
  }

  public disconnectHeartRateMonitor() {
    try {
      if (this.hrServer?.connected) {
        this.hrServer.disconnect();
      }
    } catch {}
    this.hrDevice = null;
    this.hrServer = null;
    this.emit({
      hrStatus: 'disconnected',
      hrName: null,
      hrError: null,
      heartRateBpm: null,
    });
  }

  /**
   * Sends FTMS Control Point opcode 0x05 (Set Target Power / ERG Mode).
   * Suppresses SIM grade packets (0x11) until exitErgMode() is called.
   */
  public async sendTargetPower(watts: number): Promise<boolean> {
    const safeRaw = Number.isFinite(watts) ? watts : ERG_MIN_WATTS;
    const clamped = Math.round(Math.max(ERG_MIN_WATTS, Math.min(ERG_MAX_WATTS, safeRaw)));
    this.controlMode = 'erg';
    this.lastSentErgWatts = clamped;
    this.pendingSimCommand = null;
    if (this.pendingSimTimer !== null) {
      clearTimeout(this.pendingSimTimer);
      this.pendingSimTimer = null;
    }
    this.emit({ trainerControlMode: 'erg', ergTargetWatts: clamped });

    if (
      this.state.trainerStatus !== 'connected' ||
      !this.state.supportsSimControl ||
      !this.ftmsControlChar
    ) {
      return false;
    }

    const payload = encodeFtmsTargetPower(clamped);
    await this.writeControlPoint(payload);
    return true;
  }

  /**
   * Exits FTMS ERG Mode back to SIM Mode and immediately sends a neutral 0% grade packet
   * so the smart trainer never stays locked at a fixed wattage after a workout or pause.
   */
  public exitErgMode(): void {
    const wasErg = this.controlMode === 'erg' || this.lastSentErgWatts !== null;
    this.controlMode = 'sim';
    this.lastSentErgWatts = null;
    this.resetSimTrackingState();

    if (wasErg || this.state.trainerControlMode === 'erg') {
      this.emit({ trainerControlMode: 'sim', ergTargetWatts: null });
    }

    if (
      wasErg &&
      this.state.trainerStatus === 'connected' &&
      this.state.supportsSimControl &&
      this.ftmsControlChar
    ) {
      const neutralPayload = encodeFtmsSimulationParameters({ gradeDecimal: 0 });
      void this.writeControlPoint(neutralPayload);
    }
  }

  /**
   * Computes and sends throttled Indoor Bike Simulation Parameters (FTMS 0x11 SIM Mode)
   * — Grade/Incline, Drafting-adjusted Wind Resistance (Cw), and Surface Rolling Resistance (Crr) —
   * to a connected FTMS smart trainer while keeping live SIM telemetry up to date for the HUD.
   */
  public sendSimulationUpdate(params: {
    gradeDecimal: number;
    crr?: number;
    cdaBase?: number;
    posture?: AeroPosture;
    altitudeMeters?: number;
    draftBenefit?: number;
    surface?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';
    windSpeedMps?: number;
    gradeScalePercent?: number;
    gearScaleFactor?: number;
    proGearingLabel?: string;
    userGearingLabel?: string;
  }) {
    const now = Date.now();
    const gradeScale = Math.max(0, Math.min(1, (params.gradeScalePercent ?? 100) / 100));
    const rawGradePercent = Math.round(params.gradeDecimal * 1000) / 10;
    const scaledGradePercent = Math.round(params.gradeDecimal * 100 * gradeScale * 10) / 10;
    const crr = params.crr ?? CRR_TARMAC;
    const draft = Math.max(0, Math.min(0.5, params.draftBenefit ?? 0));
    const windSpeedMps = params.windSpeedMps ?? 0; // Normal still air baseline
    const gearScaleFactor = Math.max(1.0, params.gearScaleFactor ?? 1.0);

    const cwKgPerM =
      params.cdaBase !== undefined
        ? calculateWindResistanceCoeff({
            cdaBase: params.cdaBase,
            draftReduction: draft,
            posture: params.posture ?? 'hoods',
            altitudeMeters: params.altitudeMeters ?? 150,
          })
        : Math.round(0.51 * (1 - draft) * 1000) / 1000;

    const gearCwMultiplier = computeEffectiveGearCwMultiplier(
      gearScaleFactor,
      params.gradeDecimal
    );
    const effectiveCwKgPerM = Math.round(cwKgPerM * gearCwMultiplier * 1000) / 1000;

    const nextSim: FtmsSimTelemetry = {
      gradePercent: scaledGradePercent,
      rawGradePercent,
      crr,
      cwKgPerM,
      effectiveCwKgPerM,
      gearScaleFactor,
      proGearingLabel: params.proGearingLabel,
      userGearingLabel: params.userGearingLabel,
      windSpeedMps,
      draftPercent: Math.round(draft * 100),
      surface: params.surface ?? 'tarmac',
    };

    const prevSim = this.state.simTelemetry;
    const uiChanged =
      !prevSim ||
      Math.abs(prevSim.gradePercent - nextSim.gradePercent) >= 0.1 ||
      Math.abs(prevSim.crr - nextSim.crr) >= 0.0001 ||
      Math.abs(prevSim.cwKgPerM - nextSim.cwKgPerM) >= 0.01 ||
      Math.abs((prevSim.effectiveCwKgPerM ?? prevSim.cwKgPerM) - effectiveCwKgPerM) >= 0.01 ||
      Math.abs((prevSim.gearScaleFactor ?? 1) - gearScaleFactor) >= 0.005 ||
      prevSim.proGearingLabel !== nextSim.proGearingLabel ||
      prevSim.surface !== nextSim.surface ||
      Math.abs(prevSim.draftPercent - nextSim.draftPercent) >= 2;

    if (uiChanged && now - this.lastSimUiEmitMs >= 200) {
      this.lastSimUiEmitMs = now;
      this.emit({ simTelemetry: nextSim });
    }

    // Never fight ERG target-power commands with SIM grade packets.
    if (this.controlMode === 'erg') return;
    if (this.state.trainerStatus !== 'connected' || !this.state.supportsSimControl) return;

    const gradeRaw = Math.max(
      -4000,
      Math.min(4000, Math.round(params.gradeDecimal * 100 * gradeScale * 100))
    );
    const cwRaw = Math.max(8, Math.min(255, Math.round(effectiveCwKgPerM * 100)));
    const gradeDeltaRaw = Number.isNaN(this.lastSentGradeRaw)
      ? Infinity
      : Math.abs(gradeRaw - this.lastSentGradeRaw);
    const gradeChanged = gradeDeltaRaw >= SIM_GRADE_HYSTERESIS_RAW;
    const crrChanged =
      Number.isNaN(this.lastSentCrr) || Math.abs(crr - this.lastSentCrr) >= 0.0002;
    const cwChanged =
      Number.isNaN(this.lastSentCwRaw) ||
      Math.abs(cwRaw - this.lastSentCwRaw) >= SIM_CW_HYSTERESIS_RAW;
    const heartbeatDue =
      this.lastSimSentMs === 0 || now - this.lastSimSentMs >= SIM_HEARTBEAT_MS;

    if (!gradeChanged && !crrChanged && !cwChanged && !heartbeatDue) return;

    const payload = encodeFtmsSimulationParameters({
      gradeDecimal: params.gradeDecimal,
      crr,
      cwKgPerM,
      draftBenefit: draft,
      windSpeedMps,
      gradeScalePercent: params.gradeScalePercent,
      gearScaleFactor,
    });

    // Latest-wins coalescing: always overwrite the single pending SIM slot instead of
    // stacking stale historical packets in a FIFO queue (prevents multi-second climb lag).
    this.pendingSimCommand = {
      bytes: payload,
      gradeRaw,
      crr,
      cwRaw,
      urgent: gradeDeltaRaw >= SIM_URGENT_GRADE_DELTA_RAW,
    };
    void this.drainControlWrites();
  }
}

export const bluetoothCyclingManager = new BluetoothCyclingManager();
