import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scaleRealWattsToPro,
  unscaleProWattsToReal,
  buildPowerCurveComparison,
  samplePowerCurvePoints,
  computeSmoothedPower,
  sanitizeUserPowerProfile,
} from './powerScaling.ts';

test('scaleRealWattsToPro matches Tadej Pogacar endpoints and W\'-matched curve above CP', () => {
  const user = { userCpWatts: 320, userMaxSprintWatts: 950 }; // default W' = 20,000 J
  const pogacar = { criticalPower: 425, maxSprintPower: 1275, wPrimeMax: 22000 };

  // Zero watts = zero watts
  assert.equal(scaleRealWattsToPro(0, user, pogacar), 0);
  assert.equal(scaleRealWattsToPro(-15, user, pogacar), 0);

  // Exact CP anchor: 320W -> 425W
  assert.equal(scaleRealWattsToPro(320, user, pogacar), 425);

  // Exact Max Sprint anchor: 950W -> 1275W
  assert.equal(scaleRealWattsToPro(950, user, pogacar), 1275);

  // Sub-threshold proportional scaling: 50% user CP (160W) -> 50% Pogacar CP (213W)
  assert.equal(scaleRealWattsToPro(160, user, pogacar), 213);

  // Above CP uses W'-matched duration curve rather than naive straight-line midpoint (850W):
  // User at 635W (+315W over CP) is ~31.7s effort -> Pogacar ~795-820W (concave W' curve, < 850W linear)
  const midEffort = scaleRealWattsToPro(635, user, pogacar);
  assert.ok(midEffort > 760 && midEffort < 850, `Expected W'-matched ~805W (<850W linear), got ${midEffort}W`);

  // Above Max Sprint PR extrapolates gently and caps at 1.20x Pro Max Sprint (1530W)
  const overMax = scaleRealWattsToPro(1050, user, pogacar);
  assert.ok(overMax > 1275 && overMax <= Math.round(1275 * 1.2));
  assert.equal(scaleRealWattsToPro(5000, user, pogacar), Math.round(1275 * 1.2));
});

test('Sprinter high max sprint (380W CP, 1700W sprint) does NOT inflate user VO2/anaerobic watts linearly', () => {
  const user = { userCpWatts: 320, userMaxSprintWatts: 950, userWPrimeJoules: 20000 };
  const sprinter = { criticalPower: 380, maxSprintPower: 1700, wPrimeMax: 22000 };

  // Naive linear interpolation at 420W real (+100W over CP) would give 590W (+210W over pro CP!),
  // which burns 37,800 J in 3 minutes (almost double the sprinter's 22,000 J W'!).
  const naiveLinear420 = Math.round(380 + ((420 - 320) / (950 - 320)) * (1700 - 380)); // 590W
  const scaled420 = scaleRealWattsToPro(420, user, sprinter);
  assert.equal(naiveLinear420, 590);
  assert.ok(
    scaled420 >= 490 && scaled420 <= 530,
    `Expected realistic ~500-520W for 3m effort (far below linear ${naiveLinear420}W), got ${scaled420}W`
  );

  // User holding 5-min VO2max effort (~380W real -> ~302s to exhaustion) maps to sprinter ~5-min effort (~449W, NOT 506W linear)
  const scaled380 = scaleRealWattsToPro(380, user, sprinter);
  assert.ok(
    scaled380 >= 440 && scaled380 <= 460,
    `Expected 5-min VO2 effort ~449W (not 506W linear), got ${scaled380}W`
  );

  // Exhaustion duration parity check: fraction of W' burned per second matches pro's W' curve
  const userTimeSec = 20000 / (380 - 320); // 333s linear W' time
  const proTimeSec = 22000 / (scaled380 - 380); // ~319s
  assert.ok(
    Math.abs(userTimeSec - proTimeSec) / userTimeSec < 0.1,
    `Expected aligned W' exhaustion times: user=${userTimeSec.toFixed(0)}s, pro=${proTimeSec.toFixed(0)}s`
  );

  // Peak sprint still reaches exact 1700W
  assert.equal(scaleRealWattsToPro(950, user, sprinter), 1700);
});

test('Rouleur vs Sprinter with identical CP scales according to each pro\'s W\' and sprint ceiling', () => {
  const user = { userCpWatts: 320, userMaxSprintWatts: 950, userWPrimeJoules: 20000 };
  const sprinterLowWPrime = { criticalPower: 380, maxSprintPower: 1520, wPrimeMax: 18000 };
  const rouleurHighWPrime = { criticalPower: 380, maxSprintPower: 840, wPrimeMax: 24000 };

  // At a sustained 5-min VO2 effort (380W real), the rider with higher W' (24 kJ) puts out more sustained power above CP
  const sprinter5m = scaleRealWattsToPro(380, user, sprinterLowWPrime);
  const rouleur5m = scaleRealWattsToPro(380, user, rouleurHighWPrime);
  assert.ok(
    rouleur5m > sprinter5m,
    `At 5m sustained threshold+ effort, higher-W' rouleur (${rouleur5m}W) > lower-W' sprinter (${sprinter5m}W)`
  );

  // At a 10s sprint kick (820W real), the sprinter's much higher peak ceiling dominates
  const sprinter10s = scaleRealWattsToPro(820, user, sprinterLowWPrime);
  const rouleur10s = scaleRealWattsToPro(820, user, rouleurHighWPrime);
  assert.ok(sprinter10s > rouleur10s, `At peak sprint effort, sprinter (${sprinter10s}W) > rouleur (${rouleur10s}W)`);
});

test('scaleRealWattsToPro handles distinct sprinter vs climber curves monotonically', () => {
  const user = { userCpWatts: 250, userMaxSprintWatts: 1100 };
  const philipsen = { criticalPower: 390, maxSprintPower: 1560, wPrimeMax: 22000 };

  let prev = -1;
  for (let w = 0; w <= 1200; w += 25) {
    const scaled = scaleRealWattsToPro(w, user, philipsen);
    assert.ok(scaled >= prev, `Expected monotonic increase at ${w}W: ${scaled} >= ${prev}`);
    prev = scaled;
  }
  assert.equal(scaleRealWattsToPro(250, user, philipsen), 390);
  assert.equal(scaleRealWattsToPro(1100, user, philipsen), 1560);
});

test('unscaleProWattsToReal round-trips key anchors cleanly across W\' curve', () => {
  const user = { userCpWatts: 320, userMaxSprintWatts: 950, userWPrimeJoules: 20000 };
  const sprinter = { criticalPower: 380, maxSprintPower: 1700, wPrimeMax: 22000 };

  assert.equal(unscaleProWattsToReal(0, user, sprinter), 0);
  assert.equal(unscaleProWattsToReal(380, user, sprinter), 320);
  assert.equal(unscaleProWattsToReal(1700, user, sprinter), 950);

  for (const sampleReal of [350, 380, 420, 500, 650, 820]) {
    const proW = scaleRealWattsToPro(sampleReal, user, sprinter);
    const backToReal = unscaleProWattsToReal(proW, user, sprinter);
    assert.ok(
      Math.abs(backToReal - sampleReal) <= 2,
      `Expected round-trip within 2W for ${sampleReal}W -> ${proW}W -> ${backToReal}W`
    );
  }
});

test('buildPowerCurveComparison emits ordered aerobic & W\'-duration anchor steps plus smooth SVG samples', () => {
  const user = { userCpWatts: 320, userMaxSprintWatts: 950 };
  const pogacar = { criticalPower: 425, maxSprintPower: 1275, wPrimeMax: 22000 };

  const table = buildPowerCurveComparison(user, pogacar);
  assert.equal(table.length, 9);
  const cpRow = table.find((r) => r.id === 'cp');
  const fiveMinRow = table.find((r) => r.id === 'vo2_5m');
  const sprintRow = table.find((r) => r.id === 'sprint');
  assert.equal(cpRow?.realWatts, 320);
  assert.equal(cpRow?.proWatts, 425);
  assert.ok(fiveMinRow && fiveMinRow.proWatts > 425 && fiveMinRow.proWatts < 520);
  assert.equal(sprintRow?.realWatts, 950);
  assert.equal(sprintRow?.proWatts, 1275);

  const pts = samplePowerCurvePoints(user, pogacar, 20);
  assert.equal(pts.length, 22);
  assert.equal(pts[0].proWatts, 0);
  assert.equal(pts[pts.length - 1].proWatts, 1275);
});

test('computeSmoothedPower averages samples within the trailing window', () => {
  const samples = [
    { timestampMs: 1000, watts: 200 },
    { timestampMs: 2500, watts: 300 },
    { timestampMs: 3000, watts: 340 },
    { timestampMs: 3500, watts: 320 },
  ];
  assert.equal(computeSmoothedPower(samples, 3600, 1), 330);
  assert.equal(computeSmoothedPower(samples, 3600, 3), 290);
  assert.equal(computeSmoothedPower(samples, 10000, 1), 0);
});

test('sanitizeUserPowerProfile clamps invalid CP, sprint, optional W\', and drivetrain gears', () => {
  const s = sanitizeUserPowerProfile({
    enabled: true,
    userCpWatts: 320,
    userMaxSprintWatts: 300, // invalid < CP + 50
    userWPrimeJoules: 24000,
    trainerDifficultyPercent: 140,
    powerSmoothingSeconds: 3,
    maxChainringTeeth: 70, // clamped to 60
    minCogTeeth: 7, // clamped to 9
  });
  assert.equal(s.enabled, true);
  assert.equal(s.userCpWatts, 320);
  assert.equal(s.userMaxSprintWatts, 370);
  assert.equal(s.userWPrimeJoules, 24000);
  assert.equal(s.trainerDifficultyPercent, 100);
  assert.equal(s.powerSmoothingSeconds, 1);
  assert.equal(s.maxChainringTeeth, 60);
  assert.equal(s.minCogTeeth, 9);

  const defaults = sanitizeUserPowerProfile({});
  assert.equal(defaults.maxChainringTeeth, 50);
  assert.equal(defaults.minCogTeeth, 11);
});
