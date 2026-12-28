import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFtmsIndoorBikeData,
  parseCyclingPowerMeasurement,
  parseHeartRateMeasurement,
  encodeFtmsSimulationParameters,
  encodeFtmsTargetPower,
  parseOpenBikeControlButtonState,
  applyOpenBikeControlGearUpdate,
  formatBikeGearLabel,
  encodeOpenBikeControlAppInfo,
  OBC_MSG_BUTTON_STATE,
  OBC_MSG_APP_INFO,
  OBC_BTN_SHIFT_UP,
  OBC_BTN_SHIFT_DOWN,
  OBC_BTN_GEAR_SET,
  OBC_BTN_CHAINRING_SET,
  OBC_BTN_CASSETTE_SET,
  OBC_BTN_NAV_LEFT,
  OBC_BTN_NAV_RIGHT,
  OBC_BTN_STEER_LEFT,
  OBC_BTN_STEER_RIGHT,
  resolveOpenBikeControlGearShiftDirection,
} from './bluetooth.ts';
import { CRR_COBBLES, CRR_STERRATO, CRR_TARMAC, calculateWindResistanceCoeff } from './physics.ts';

test('parseFtmsIndoorBikeData decodes speed (bit0=0), cadence (bit2=1), power (bit6=1), and HR (bit9=1)', () => {
  // Flags: bit0=0 (speed present), bit2=1 (0x0004 cadence), bit6=1 (0x0040 power), bit9=1 (0x0200 hr)
  const flags = 0x0004 | 0x0040 | 0x0200; // 0x0244
  const buf = new ArrayBuffer(2 + 2 + 2 + 2 + 1);
  const view = new DataView(buf);
  view.setUint16(0, flags, true);
  view.setUint16(2, 3650, true); // 36.50 km/h
  view.setUint16(4, 184, true); // 92.0 rpm (0.5 rpm res)
  view.setInt16(6, 320, true); // 320 W
  view.setUint8(8, 158); // 158 bpm

  const parsed = parseFtmsIndoorBikeData(view);
  assert.equal(parsed.speedKph, 36.5);
  assert.equal(parsed.cadenceRpm, 92);
  assert.equal(parsed.powerWatts, 320);
  assert.equal(parsed.heartRateBpm, 158);
});

test('parseFtmsIndoorBikeData decodes payload when bit0=1 (no speed) and distance (bit4=1) is present', () => {
  // bit0=1 (no speed), bit2=1 (cadence), bit4=1 (3-byte total distance), bit6=1 (power)
  const flags = 0x0001 | 0x0004 | 0x0010 | 0x0040;
  const buf = new ArrayBuffer(2 + 2 + 3 + 2);
  const view = new DataView(buf);
  view.setUint16(0, flags, true);
  view.setUint16(2, 170, true); // 85 rpm
  view.setUint8(4, 100);
  view.setUint8(5, 0);
  view.setUint8(6, 0);
  view.setInt16(7, 425, true); // 425 W

  const parsed = parseFtmsIndoorBikeData(view);
  assert.equal(parsed.speedKph, undefined);
  assert.equal(parsed.cadenceRpm, 85);
  assert.equal(parsed.powerWatts, 425);
});

test('parseCyclingPowerMeasurement decodes power and crank revolution cadence with 16-bit rollover', () => {
  // Flags: bit5 (0x0020) crank rev data present
  const makePacket = (watts: number, revs: number, time1024: number) => {
    const buf = new ArrayBuffer(8);
    const v = new DataView(buf);
    v.setUint16(0, 0x0020, true);
    v.setInt16(2, watts, true);
    v.setUint16(4, revs, true);
    v.setUint16(6, time1024, true);
    return v;
  };

  const p1 = parseCyclingPowerMeasurement(makePacket(310, 65534, 65000));
  assert.equal(p1.powerWatts, 310);
  assert.equal(p1.cadenceRpm, undefined);

  // 3 revolutions in 2048 ticks (2.0 seconds) => 90 RPM, across uint16 rollover!
  const p2 = parseCyclingPowerMeasurement(makePacket(325, 1, 1512), p1.nextCrank);
  assert.equal(p2.powerWatts, 325);
  assert.equal(p2.cadenceRpm, 90);
});

test('parseHeartRateMeasurement decodes both 8-bit and 16-bit HR formats', () => {
  const buf8 = new ArrayBuffer(2);
  const v8 = new DataView(buf8);
  v8.setUint8(0, 0x00);
  v8.setUint8(1, 164);
  assert.equal(parseHeartRateMeasurement(v8).heartRateBpm, 164);

  const buf16 = new ArrayBuffer(3);
  const v16 = new DataView(buf16);
  v16.setUint8(0, 0x01);
  v16.setUint16(1, 201, true);
  assert.equal(parseHeartRateMeasurement(v16).heartRateBpm, 201);
});

test('encodeFtmsSimulationParameters encodes climb & descent grade, surface Crr, still-air wind=0, and dynamic drafting Cw', () => {
  const bytesClimb = encodeFtmsSimulationParameters({
    gradeDecimal: 0.08, // +8.0%
    crr: CRR_COBBLES, // 0.0095 -> 95
    draftBenefit: 0.3,
    gradeScalePercent: 50, // 50% difficulty => +4.0% sent (400)
  });
  const viewClimb = new DataView(bytesClimb.buffer);
  assert.equal(viewClimb.getUint8(0), 0x11);
  assert.equal(viewClimb.getInt16(1, true), 0); // normal still air (0 m/s)
  assert.equal(viewClimb.getInt16(3, true), 400); // +4.00%
  assert.equal(viewClimb.getUint8(5), 95); // Cobbles Crr 0.0095
  assert.equal(viewClimb.getUint8(6), Math.round(0.51 * 0.7 * 100)); // 36

  // Verify realistic physics-derived Cw reduction when drafting behind wheels vs riding solo in the wind
  const soloBytes = encodeFtmsSimulationParameters({
    gradeDecimal: -0.045, // -4.5% descent
    crr: CRR_TARMAC, // 0.0045 -> 45
    cdaBase: 0.31,
    posture: 'hoods',
    altitudeMeters: 150,
    draftBenefit: 0,
    gradeScalePercent: 100,
  });
  const draftedBytes = encodeFtmsSimulationParameters({
    gradeDecimal: -0.045,
    crr: CRR_STERRATO, // 0.0070 -> 70
    cdaBase: 0.31,
    posture: 'hoods',
    altitudeMeters: 150,
    draftBenefit: 0.4, // 40% peloton draft benefit
    gradeScalePercent: 100,
  });

  const soloView = new DataView(soloBytes.buffer);
  const draftedView = new DataView(draftedBytes.buffer);

  assert.equal(soloView.getInt16(1, true), 0); // still air
  assert.equal(soloView.getInt16(3, true), -450); // -4.50% descent
  assert.equal(soloView.getUint8(5), 45); // Tarmac 0.0045
  assert.equal(draftedView.getUint8(5), 70); // Sterrato 0.0070

  const soloCw = soloView.getUint8(6);
  const draftedCw = draftedView.getUint8(6);
  const expectedSoloCw = Math.round(
    calculateWindResistanceCoeff({ cdaBase: 0.31, draftReduction: 0, posture: 'hoods', altitudeMeters: 150 }) * 100
  );
  const expectedDraftCw = Math.round(
    calculateWindResistanceCoeff({ cdaBase: 0.31, draftReduction: 0.4, posture: 'hoods', altitudeMeters: 150 }) * 100
  );

  assert.equal(soloCw, expectedSoloCw);
  assert.equal(draftedCw, expectedDraftCw);
  assert.ok(draftedCw < soloCw, 'Drafting must dynamically reduce FTMS wind resistance Cw');
});

test('encodeFtmsTargetPower encodes opcode 0x05 and target wattage', () => {
  const bytes = encodeFtmsTargetPower(320);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint8(0), 0x05);
  assert.equal(view.getInt16(1, true), 320);
});

test('encodeFtmsSimulationParameters scales Cw by gearScaleFactor^2 on flat/descent while leaving >=2% climbs untouched', () => {
  const baseCw = 0.51;
  const gearScale = 1.232; // e.g. 56-10 pro vs 50-11 user

  const flatBytes = encodeFtmsSimulationParameters({
    gradeDecimal: 0.0,
    crr: CRR_TARMAC,
    cwKgPerM: baseCw,
    gradeScalePercent: 100,
    gearScaleFactor: gearScale,
  });
  const flatView = new DataView(flatBytes.buffer);
  assert.equal(flatView.getInt16(3, true), 0);
  assert.equal(flatView.getUint8(6), Math.round(baseCw * Math.pow(gearScale, 2) * 100));

  const climbBytes = encodeFtmsSimulationParameters({
    gradeDecimal: 0.08, // +8% climb
    crr: CRR_TARMAC,
    cwKgPerM: baseCw,
    gradeScalePercent: 100,
    gearScaleFactor: gearScale,
  });
  const climbView = new DataView(climbBytes.buffer);
  assert.equal(climbView.getInt16(3, true), 800); // +8.00% untouched
  assert.equal(climbView.getUint8(6), Math.round(baseCw * 100)); // base Cw untouched on steep climbs
});

test('BluetoothCyclingManager ERG mode clamps target watts, suppresses SIM 0x11 writes, and resets on exitErgMode()', async () => {
  const { BluetoothCyclingManager, ERG_MAX_WATTS, ERG_MIN_WATTS } = await import('./bluetooth.ts');

  const writes: Uint8Array[] = [];
  const mockChar = {
    writeValueWithResponse: async (data: BufferSource) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      writes.push(view.slice());
    },
  };

  const mgr = new BluetoothCyclingManager();
  mgr.attachTestFtmsControl(mockChar as unknown as Parameters<typeof mgr.attachTestFtmsControl>[0]);
  assert.equal(mgr.getControlMode(), 'sim');

  // Clamp low
  const sentLow = await mgr.sendTargetPower(5);
  assert.equal(sentLow, true);
  assert.equal(mgr.getControlMode(), 'erg');
  assert.equal(mgr.getState().trainerControlMode, 'erg');
  assert.equal(mgr.getState().ergTargetWatts, ERG_MIN_WATTS);
  assert.equal(writes.at(-1)?.[0], 0x05);
  assert.equal(new DataView(writes.at(-1)!.buffer).getInt16(1, true), ERG_MIN_WATTS);

  // Clamp high
  await mgr.sendTargetPower(2500);
  assert.equal(mgr.getState().ergTargetWatts, ERG_MAX_WATTS);
  assert.equal(writes.at(-1)?.[0], 0x05);
  assert.equal(new DataView(writes.at(-1)!.buffer).getInt16(1, true), ERG_MAX_WATTS);

  // Normal watts
  await mgr.sendTargetPower(265);
  assert.equal(writes.at(-1)?.[0], 0x05);
  assert.equal(new DataView(writes.at(-1)!.buffer).getInt16(1, true), 265);

  const countBeforeSim = writes.length;
  // While in ERG mode, SIM 0x11 updates must be suppressed
  mgr.sendSimulationUpdate({
    gradeDecimal: 0.08,
    crr: CRR_COBBLES,
    draftBenefit: 0.1,
    gradeScalePercent: 100,
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(writes.length, countBeforeSim, 'SIM 0x11 packets must be suppressed while in ERG mode');

  // exitErgMode() switches back to SIM and sends neutral 0% grade 0x11 packet
  mgr.exitErgMode();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(mgr.getControlMode(), 'sim');
  assert.equal(mgr.getState().trainerControlMode, 'sim');
  assert.equal(mgr.getState().ergTargetWatts, null);
  assert.equal(writes.length, countBeforeSim + 1);
  const neutralPacket = writes.at(-1)!;
  assert.equal(neutralPacket[0], 0x11);
  assert.equal(new DataView(neutralPacket.buffer).getInt16(3, true), 0);

  // Subsequent SIM updates flow again
  mgr.sendSimulationUpdate({
    gradeDecimal: 0.05,
    crr: CRR_TARMAC,
    draftBenefit: 0,
    gradeScalePercent: 100,
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(writes.length, countBeforeSim + 2);
  assert.equal(writes.at(-1)?.[0], 0x11);
  assert.equal(new DataView(writes.at(-1)!.buffer).getInt16(3, true), 500);
});

test('BluetoothCyclingManager coalesces rapid Cw/grade ramp into latest 10% climb packet without FIFO backlog', async () => {
  const { BluetoothCyclingManager } = await import('./bluetooth.ts');

  const writes: Uint8Array[] = [];
  let releaseFirstWrite: (() => void) | null = null;
  let writeIdx = 0;
  const mockChar = {
    writeValueWithResponse: async (data: BufferSource) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      writes.push(view.slice());
      writeIdx += 1;
      if (writeIdx === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstWrite = resolve;
        });
      }
    },
  };

  const mgr = new BluetoothCyclingManager();
  mgr.attachTestFtmsControl(mockChar as unknown as Parameters<typeof mgr.attachTestFtmsControl>[0]);

  // Simulate entering a 10% climb on a 46-11 (gearScaleFactor ~ 1.174) with 30 rapid ticks
  // where both Cw (gearing + drafting) and grade ramp from 0% -> 10% while first BLE write is in flight.
  for (let step = 0; step <= 30; step++) {
    mgr.sendSimulationUpdate({
      gradeDecimal: (step / 30) * 0.10,
      crr: CRR_TARMAC,
      draftBenefit: (step % 5) * 0.08,
      gradeScalePercent: 100,
      gearScaleFactor: 1.174,
    });
  }

  // First write is still in flight; queue must NOT have stacked 30 packets
  assert.equal(writes.length, 1);
  assert.equal(new DataView(writes[0].buffer).getInt16(3, true), 0);

  // Release first write and wait past the 200ms urgent grade floor
  releaseFirstWrite!();
  await new Promise((r) => setTimeout(r, 260));

  // Should have transmitted ONLY 1 coalesced latest packet at +10.00% (1000), not 30 stale intermediates
  assert.equal(writes.length, 2, `expected 2 total writes (initial + latest 10%), got ${writes.length}`);
  assert.equal(new DataView(writes[1].buffer).getInt16(3, true), 1000);
});

test('BluetoothCyclingManager retries grade after transient GATT error and recovers from Control Not Permitted (0x05)', async () => {
  const { BluetoothCyclingManager, FTMS_RESPONSE_CODE, FTMS_RESULT_CONTROL_NOT_PERMITTED } = await import(
    './bluetooth.ts'
  );

  const writes: Uint8Array[] = [];
  let failOnce = true;
  const ctrlListeners: Array<(ev: Event) => void> = [];

  const mockChar = {
    addEventListener: (_type: string, fn: (ev: Event) => void) => {
      ctrlListeners.push(fn);
    },
    writeValueWithResponse: async (data: BufferSource) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (failOnce && view[0] === 0x11) {
        failOnce = false;
        throw new Error('GATT operation already in progress');
      }
      writes.push(view.slice());
    },
  };

  const mgr = new BluetoothCyclingManager();
  mgr.attachTestFtmsControl(mockChar as unknown as Parameters<typeof mgr.attachTestFtmsControl>[0]);

  // 1. First 10% write throws transient GATT error -> must automatically retry and succeed
  mgr.sendSimulationUpdate({
    gradeDecimal: 0.10,
    crr: CRR_TARMAC,
    draftBenefit: 0,
    gradeScalePercent: 100,
  });

  await new Promise((r) => setTimeout(r, 220));
  assert.equal(writes.length, 1, 'failed write should auto-retry and deliver 10% grade');
  assert.equal(writes[0][0], 0x11);
  assert.equal(new DataView(writes[0].buffer).getInt16(3, true), 1000);

  // 2. Trainer indicates Control Not Permitted (0x05) -> must send 0x00, 0x07, and replay 0x11 (10%)
  assert.ok(ctrlListeners.length > 0, 'control point indication listener must be registered');
  const respBuf = new Uint8Array([FTMS_RESPONSE_CODE, 0x11, FTMS_RESULT_CONTROL_NOT_PERMITTED]);
  ctrlListeners[0]({ target: { value: new DataView(respBuf.buffer) } } as unknown as Event);

  await new Promise((r) => setTimeout(r, 150));
  const opcodesAfterRecover = writes.slice(1).map((w) => w[0]);
  assert.deepEqual(
    opcodesAfterRecover,
    [0x00, 0x07, 0x11],
    `expected Request Control (0x00), Start (0x07), and replayed SIM (0x11), got ${opcodesAfterRecover}`
  );
  assert.equal(new DataView(writes.at(-1)!.buffer).getInt16(3, true), 1000);
});

test('OpenBikeControl parser decodes 2x chainring/cassette gears, flat Dream Drive gears, and ignores invalid frames', () => {
  // Invalid message type should return []
  const badBytes = new Uint8Array([0x03, 0x04, 0x03]);
  assert.deepEqual(parseOpenBikeControlButtonState(new DataView(badBytes.buffer)), []);

  // Combined 2x drivetrain packet: Chainring 2 (0x03), Cassette 7 (0x08), plus optional flat index 18 (0x13)
  const twoByBytes = new Uint8Array([
    OBC_MSG_BUTTON_STATE,
    OBC_BTN_CHAINRING_SET,
    0x03, // 2 + 1
    OBC_BTN_CASSETTE_SET,
    0x08, // 7 + 1
    OBC_BTN_GEAR_SET,
    0x13, // 18 + 1
  ]);
  const entries = parseOpenBikeControlButtonState(new DataView(twoByBytes.buffer));
  assert.equal(entries.length, 3);

  const g1 = applyOpenBikeControlGearUpdate(null, entries, 1000);
  assert.equal(g1?.mode, 'chainring-cassette');
  assert.equal(g1?.frontGear, 2);
  assert.equal(g1?.rearGear, 7);
  assert.equal(g1?.flatGear, 18);
  assert.equal(formatBikeGearLabel(g1), '2-7');

  // State 0x00 (released) and 0x01 (pressed no-op for gear) should not clobber gear state
  const noopEntries = parseOpenBikeControlButtonState(
    new DataView(
      new Uint8Array([
        OBC_MSG_BUTTON_STATE,
        OBC_BTN_CASSETTE_SET,
        0x00,
        OBC_BTN_CHAINRING_SET,
        0x01,
      ]).buffer
    )
  );
  const gNoop = applyOpenBikeControlGearUpdate(g1, noopEntries, 1500);
  assert.equal(formatBikeGearLabel(gNoop), '2-7');

  // Switching to flat/Dream Drive virtual gear (only 0x03 sent with a new value)
  const flatEntries = parseOpenBikeControlButtonState(
    new DataView(new Uint8Array([OBC_MSG_BUTTON_STATE, OBC_BTN_GEAR_SET, 15]).buffer) // gear 14
  );
  const gFlat = applyOpenBikeControlGearUpdate(g1, flatEntries, 2000);
  assert.equal(gFlat?.mode, 'flat');
  assert.equal(gFlat?.flatGear, 14);
  assert.equal(formatBikeGearLabel(gFlat), '14');
});

test('encodeOpenBikeControlAppInfo builds spec-compliant 0x04 App Info packet', () => {
  const bytes = encodeOpenBikeControlAppInfo('peloton-pro', '1.0.0', [
    OBC_BTN_CHAINRING_SET,
    OBC_BTN_CASSETTE_SET,
    OBC_BTN_STEER_LEFT,
    OBC_BTN_STEER_RIGHT,
  ]);
  assert.equal(bytes[0], OBC_MSG_APP_INFO);
  assert.equal(bytes[1], 0x01); // format version 1
  const idLen = bytes[2];
  assert.equal(idLen, 'peloton-pro'.length);
  const idStr = new TextDecoder().decode(bytes.slice(3, 3 + idLen));
  assert.equal(idStr, 'peloton-pro');
  const verLenIdx = 3 + idLen;
  const verLen = bytes[verLenIdx];
  const verStr = new TextDecoder().decode(bytes.slice(verLenIdx + 1, verLenIdx + 1 + verLen));
  assert.equal(verStr, '1.0.0');
  const btnCountIdx = verLenIdx + 1 + verLen;
  assert.equal(bytes[btnCountIdx], 4);
  assert.deepEqual(
    Array.from(bytes.slice(btnCountIdx + 1)),
    [OBC_BTN_CHAINRING_SET, OBC_BTN_CASSETTE_SET, OBC_BTN_STEER_LEFT, OBC_BTN_STEER_RIGHT]
  );
});

test('BluetoothCyclingManager dispatches rising-edge L/R steering actions and updates live bikeGear from OpenBikeControl notifications', async () => {
  const { BluetoothCyclingManager } = await import('./bluetooth.ts');
  const listeners: Array<(e: Event) => void> = [];
  const mockObcChar = {
    startNotifications: async () => {},
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (type === 'characteristicvaluechanged') listeners.push(fn);
    },
  };

  const mgr = new BluetoothCyclingManager();
  mgr.attachTestObcCharacteristic(
    mockObcChar as unknown as Parameters<typeof mgr.attachTestObcCharacteristic>[0],
    'Stages SB200'
  );

  const actions: Array<{ type: string; direction: string }> = [];
  const unsub = mgr.subscribeControllerActions((a) => actions.push(a));

  const sendPacket = (bytes: number[]) => {
    const arr = new Uint8Array(bytes);
    listeners[0]({ target: { value: new DataView(arr.buffer) } } as unknown as Event);
  };

  // Shift to 2-9
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_CHAINRING_SET, 3, OBC_BTN_CASSETTE_SET, 10]);
  assert.equal(formatBikeGearLabel(mgr.getState().bikeGear), '2-9');
  assert.equal(actions.length, 0);

  // Press Steer Left (0x18), hold (repeated 0x01 should NOT re-trigger), release (0x00), then press again
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_STEER_LEFT, 0x01]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_STEER_LEFT, 0x01]);
  assert.deepEqual(actions, [{ type: 'steer', direction: 'left' }]);

  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_STEER_LEFT, 0x00]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_STEER_LEFT, 0x01]);
  assert.deepEqual(actions, [
    { type: 'steer', direction: 'left' },
    { type: 'steer', direction: 'left' },
  ]);

  // Steer Right (0x19) and Navigation Left/Right (0x12 / 0x13) also map to lane steps
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_STEER_RIGHT, 0x01]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_NAV_LEFT, 0x01]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_NAV_RIGHT, 0x01]);
  assert.deepEqual(actions, [
    { type: 'steer', direction: 'left' },
    { type: 'steer', direction: 'left' },
    { type: 'steer', direction: 'right' },
    { type: 'steer', direction: 'left' },
    { type: 'steer', direction: 'right' },
  ]);

  unsub();
});

test('BluetoothCyclingManager dispatches shift up/down actions from digital shift buttons and gear deltas without double-firing', async () => {
  const { BluetoothCyclingManager } = await import('./bluetooth.ts');
  const listeners: Array<(e: Event) => void> = [];
  const mockObcChar = {
    startNotifications: async () => {},
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (type === 'characteristicvaluechanged') listeners.push(fn);
    },
  };

  const mgr = new BluetoothCyclingManager();
  mgr.attachTestObcCharacteristic(
    mockObcChar as unknown as Parameters<typeof mgr.attachTestObcCharacteristic>[0],
    'Stages SB200'
  );

  const actions: Array<{ type: string; direction: string }> = [];
  const unsub = mgr.subscribeControllerActions((a) => actions.push(a));
  const sendPacket = (bytes: number[]) => {
    const arr = new Uint8Array(bytes);
    listeners[0]({ target: { value: new DataView(arr.buffer) } } as unknown as Event);
  };

  // Seed initial gear 2-7 -> should NOT emit a spurious shift from null
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_CHAINRING_SET, 3, OBC_BTN_CASSETTE_SET, 8]);
  assert.equal(actions.length, 0);

  // SB200 cassette shift up (2-7 -> 2-8) and shift down (2-8 -> 2-7)
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_CASSETTE_SET, 9]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_CASSETTE_SET, 8]);
  assert.deepEqual(actions, [
    { type: 'shift', direction: 'up' },
    { type: 'shift', direction: 'down' },
  ]);

  // Flat/Dream Drive gear updates (10 -> 11 -> 10)
  actions.length = 0;
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_GEAR_SET, 11]); // seed flat=10
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_GEAR_SET, 12]); // 11 (up)
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_GEAR_SET, 11]); // 10 (down)
  assert.deepEqual(actions, [
    { type: 'shift', direction: 'up' },
    { type: 'shift', direction: 'down' },
  ]);

  // Explicit OBC_BTN_SHIFT_UP / OBC_BTN_SHIFT_DOWN paired with a gear update in one packet fires only ONCE
  actions.length = 0;
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x01, OBC_BTN_GEAR_SET, 12]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x01]); // held button does not repeat
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x00]); // release
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_DOWN, 0x01, OBC_BTN_GEAR_SET, 11]);
  assert.deepEqual(actions, [
    { type: 'shift', direction: 'up' },
    { type: 'shift', direction: 'down' },
  ]);

  assert.equal(resolveOpenBikeControlGearShiftDirection(null, mgr.getState().bikeGear), null);

  // Press-counter style shift buttons (0 -> 1 -> 2 -> 3) emit on each increment, ignore repeats
  actions.length = 0;
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x01]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x01]); // duplicate counter ignored
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_UP, 0x02]);
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_DOWN, 0x01]); // still 1 from earlier packet -> ignored
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_DOWN, 0x02]); // 1 -> 2 emits down
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_DOWN, 0x03]); // 2 -> 3 emits down
  sendPacket([OBC_MSG_BUTTON_STATE, OBC_BTN_SHIFT_DOWN, 0x03]); // duplicate counter ignored
  assert.deepEqual(actions, [
    { type: 'shift', direction: 'up' },
    { type: 'shift', direction: 'up' },
    { type: 'shift', direction: 'down' },
    { type: 'shift', direction: 'down' },
  ]);

  unsub();
});




