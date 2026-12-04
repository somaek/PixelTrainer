/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BUILDING_PLINTH_DEPTH_PX,
  buildCourseBuildings,
  drawCourseBuildings,
  getBiomeBuildingVariantCount,
  lowerBoundBuildingSlot,
  resolveArchitectureBiome,
} from './buildingRenderer.ts';
import { CourseRoute, SceneryBiomeId } from './types.ts';

const ALL_TEN_BIOMES: readonly SceneryBiomeId[] = [
  'alpine',
  'arid',
  'city',
  'desert',
  'east-asia',
  'french-countryside',
  'mediterranean',
  'nordic',
  'northern-classics',
  'tuscany',
];

function makeTestCourse(overrides: Partial<CourseRoute> = {}): CourseRoute {
  return {
    id: 'building-test-course',
    name: 'Test Town Stage',
    description: 'Unit test route for building layout',
    totalDistanceKm: 10,
    totalAscentMeters: 220,
    maxGradient: 0.08,
    theme: 'french-countryside',
    sectors: [
      {
        id: 'sec-1',
        name: 'Valley Road',
        description: 'Rolling countryside',
        startKm: 0,
        endKm: 10,
        lengthKm: 10,
        avgGradient: 0.01,
        maxGradient: 0.08,
        roadType: 'tarmac',
        theme: 'french-countryside',
      },
    ],
    urbanZones: [
      { startM: 2000, endM: 3200, density: 'town', name: 'Saint-Rémy' },
      { startM: 6000, endM: 6800, density: 'village', name: 'Le Hameau' },
    ],
    ...overrides,
  };
}

test('all 10 biomes expose 6-8 distinct building variants with balanced height budgets', () => {
  for (const biome of ALL_TEN_BIOMES) {
    const count = getBiomeBuildingVariantCount(biome);
    assert.ok(count >= 6 && count <= 8, `Expected 6-8 variants for ${biome}, got ${count}`);

    const course = makeTestCourse({
      id: `biome-check-${biome}`,
      theme: biome,
      sectors: [
        {
          id: 's1',
          name: 'S1',
          description: '',
          startKm: 0,
          endKm: 6,
          lengthKm: 6,
          avgGradient: 0,
          maxGradient: 0,
          roadType: 'tarmac',
          theme: biome,
        },
      ],
      urbanZones: [{ startM: 0, endM: 6000, density: biome === 'city' ? 'city' : 'town' }],
    });

    const layout = buildCourseBuildings(course, biome, 1.0);
    assert.ok(layout.slots.length > 20, `Expected populated building slots for ${biome}`);

    for (const slot of layout.slots) {
      assert.equal(slot.biome, biome);
      if (biome === 'city') {
        assert.ok(
          slot.heightPx >= 55 && slot.heightPx <= 75,
          `City building height ${slot.heightPx}px outside compact [55, 75]px`
        );
      } else {
        assert.ok(
          slot.heightPx >= 65 && slot.heightPx <= 105,
          `${biome} building height ${slot.heightPx}px outside balanced [65, 105]px`
        );
      }
    }
  }
});

test('2x Trainer vs 1x AI scroll multiplier scales zone spans while keeping fixed sprite widths and exact course kilometer bounds', () => {
  const course = makeTestCourse({
    id: 'scroll-sync-course',
    urbanZones: [{ startM: 2000, endM: 3000, density: 'town', name: 'Carpentras' }],
  });

  const layout1x = buildCourseBuildings(course, 'french-countryside', 1.0);
  const layout2x = buildCourseBuildings(course, 'french-countryside', 2.0);

  assert.equal(layout1x.scrollMultiplier, 1.0);
  assert.equal(layout2x.scrollMultiplier, 2.0);

  // 2x Trainer covers twice the scroll distance with unstretched sprite widths -> ~2x buildings
  const ratio = layout2x.slots.length / layout1x.slots.length;
  assert.ok(
    ratio > 1.75 && ratio < 2.25,
    `Expected ~2x building slots at 2x scroll multiplier, got ratio=${ratio.toFixed(2)}`
  );

  // Every building stays inside the true course [2000m, 3000m] span in both modes
  for (const slot of layout1x.slots) {
    assert.ok(slot.courseMeters >= 1998 && slot.courseMeters <= 3002);
    assert.ok(Math.abs(slot.scrollMeters - slot.courseMeters * 1.0) < 1e-6);
  }
  for (const slot of layout2x.slots) {
    assert.ok(slot.courseMeters >= 1998 && slot.courseMeters <= 3002);
    assert.ok(Math.abs(slot.scrollMeters - slot.courseMeters * 2.0) < 1e-6);
  }

  // Average logical sprite width must remain unstretched (~identical between 1x and 2x)
  const avgW1 = layout1x.slots.reduce((s, b) => s + b.widthPx, 0) / layout1x.slots.length;
  const avgW2 = layout2x.slots.reduce((s, b) => s + b.widthPx, 0) / layout2x.slots.length;
  assert.ok(
    Math.abs(avgW1 - avgW2) < 8,
    `Sprite widths should stay unstretched between 1x (${avgW1.toFixed(1)}) and 2x (${avgW2.toFixed(1)})`
  );
});

test('layout is deterministic, sorted for binary search, and tapers spacing at outer 150m town edges', () => {
  const course = makeTestCourse({
    id: 'taper-determinism-test',
    urbanZones: [{ startM: 2000, endM: 3200, density: 'town', name: 'Bédoin' }],
  });

  const a = buildCourseBuildings(course, 'french-countryside', 1.0);
  const b = buildCourseBuildings(course, 'french-countryside', 1.0);
  assert.deepEqual(a.slots, b.slots);

  // Strictly sorted ascending for binary search
  for (let i = 1; i < a.slots.length; i++) {
    assert.ok(a.slots[i].scrollMeters > a.slots[i - 1].scrollMeters);
  }

  const idx = lowerBoundBuildingSlot(a.slots, 2500);
  assert.ok(idx > 0 && idx < a.slots.length);
  assert.ok(a.slots[idx].scrollMeters >= 2500);
  assert.ok(a.slots[idx - 1].scrollMeters < 2500);

  // Measure average center-to-center spacing in outer 150m edges vs town core (2250..2950m)
  const edgeSpacings: number[] = [];
  const coreSpacings: number[] = [];
  for (let i = 1; i < a.slots.length; i++) {
    const prev = a.slots[i - 1];
    const cur = a.slots[i];
    const mid = (prev.courseMeters + cur.courseMeters) * 0.5;
    const spacing = cur.scrollMeters - prev.scrollMeters;
    if (mid < 2150 || mid > 3050) {
      edgeSpacings.push(spacing);
    } else if (mid > 2300 && mid < 2900) {
      coreSpacings.push(spacing);
    }
  }
  assert.ok(edgeSpacings.length > 0 && coreSpacings.length > 0);
  const avgEdge = edgeSpacings.reduce((s, v) => s + v, 0) / edgeSpacings.length;
  const avgCore = coreSpacings.reduce((s, v) => s + v, 0) / coreSpacings.length;
  assert.ok(
    avgEdge > avgCore * 1.25,
    `Expected sparser outer-150m town edges (${avgEdge.toFixed(2)}m) than town core (${avgCore.toFixed(2)}m)`
  );
});

test('density hierarchy produces tighter spacing from village -> town -> city and resolves regional presets cleanly', () => {
  const mk = (density: 'village' | 'town' | 'city', biome: SceneryBiomeId) =>
    buildCourseBuildings(
      makeTestCourse({
        id: `density-${density}-${biome}`,
        theme: biome,
        sectors: [
          {
            id: 's1',
            name: 'S1',
            description: '',
            startKm: 0,
            endKm: 10,
            lengthKm: 10,
            avgGradient: 0,
            maxGradient: 0,
            roadType: 'tarmac',
            theme: biome,
          },
        ],
        urbanZones: [{ startM: 2000, endM: 3500, density }],
      }),
      biome,
      1.0
    ).slots.length;

  const villageCount = mk('village', 'french-countryside');
  const townCount = mk('town', 'french-countryside');
  const cityCount = mk('city', 'city');
  assert.ok(
    villageCount < townCount && townCount < cityCount,
    `Expected village (${villageCount}) < town (${townCount}) < city (${cityCount})`
  );

  // Regional presets & midLayerOverride resolve cleanly into the 10 biomes
  assert.equal(resolveArchitectureBiome(null, 'front-range'), 'arid');
  assert.equal(resolveArchitectureBiome(null, 'alpine-foothills'), 'french-countryside');
  assert.equal(resolveArchitectureBiome(null, 'ardennes'), 'northern-classics');
  assert.equal(
    resolveArchitectureBiome(
      makeTestCourse({ midLayerOverride: '/assets/mid-east-asia.png' }),
      'french-countryside'
    ),
    'east-asia'
  );
});

test('drawCourseBuildings renders strictly vertical buildings with foundation plinths and exact scroll sync', () => {
  const course = makeTestCourse({
    id: 'draw-vertical-test',
    urbanZones: [{ startM: 1000, endM: 1600, density: 'town' }],
  });

  const drawnRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  let rotateCalls = 0;

  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {
      rotateCalls += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    closePath() {},
    fill() {},
    stroke() {},
    strokeRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      drawnRects.push({ x, y, w, h });
    },
  } as unknown as CanvasRenderingContext2D;

  // Steep 10% climb road profile
  const getRoadCenterY = (dist: number) => 500 - (dist - 1200) * 5.2;

  drawCourseBuildings({
    ctx: mockCtx,
    width: 1280,
    cameraDistance: 1200,
    cameraX: 480,
    pixelsPerMeter: 24,
    zoom: 1.0,
    roadThickness: 52,
    upperVergeHeight: 30,
    getRoadCenterY,
    course,
    activeTheme: 'french-countryside',
    sceneryScrollMultiplier: 2.0,
  });

  const buildingRects = drawnRects.filter((r) => r.w >= 50);
  assert.ok(buildingRects.length > 0, 'Expected visible buildings to be drawn');
  assert.equal(rotateCalls, 0, 'Building walls must remain strictly vertical (0 deg, never rotated)');
  for (const r of buildingRects) {
    assert.ok(
      r.h >= 65 + BUILDING_PLINTH_DEPTH_PX,
      `Expected building + plinth height >= ${65 + BUILDING_PLINTH_DEPTH_PX}, got ${r.h}`
    );
  }
});

test('buildCourseBuildings generates town entry/exit signs, biome street props, and overhead pennants near finish/city', async () => {
  const { drawUrbanSidewalkAndSigns } = await import('./buildingRenderer.ts');
  const { buildCourseCrowd } = await import('./crowdRenderer.ts');

  const course = makeTestCourse({
    id: 'town-furniture-test',
    totalDistanceKm: 10,
    urbanZones: [
      { startM: 2000, endM: 3200, density: 'town', name: 'Saint-Rémy' },
      { startM: 9100, endM: 10000, density: 'city', name: 'Avignon' },
    ],
  });

  const layout = buildCourseBuildings(course, 'french-countryside', 1.0);

  // Entry and exit signs at exact zone startM and endM for named zones
  assert.equal(layout.signs.length, 4);
  assert.deepEqual(
    layout.signs.map((s) => ({ kind: s.kind, courseMeters: s.courseMeters, name: s.name })),
    [
      { kind: 'entry', courseMeters: 2000, name: 'Saint-Rémy' },
      { kind: 'exit', courseMeters: 3200, name: 'Saint-Rémy' },
      { kind: 'entry', courseMeters: 9100, name: 'Avignon' },
      { kind: 'exit', courseMeters: 10000, name: 'Avignon' },
    ]
  );

  // Street props include lampposts, garden walls, and street trees
  const propKinds = new Set(layout.props.map((p) => p.kind));
  assert.ok(propKinds.has('lamppost'), 'Expected slim lampposts along urban zones');
  assert.ok(propKinds.has('garden-wall'), 'Expected low garden walls in village/town gaps');
  assert.ok(propKinds.has('street-tree'), 'Expected street trees in urban zones');

  // Overhead race pennants appear near the finish / inside the city zone
  assert.ok(layout.pennants.length > 0, 'Expected festive overhead race pennants near finish/city');

  // Verify drawUrbanSidewalkAndSigns draws sidewalk polygon and town sign text without tilting
  const filledTexts: string[] = [];
  let sidewalkFills = 0;
  let signRotations = 0;
  const mockSignCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {
      signRotations += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      sidewalkFills += 1;
    },
    stroke() {},
    fillRect() {},
    strokeRect() {},
    fillText(text: string) {
      filledTexts.push(text);
    },
  } as unknown as CanvasRenderingContext2D;

  drawUrbanSidewalkAndSigns({
    ctx: mockSignCtx,
    width: 1280,
    cameraDistance: 2000,
    cameraX: 480,
    pixelsPerMeter: 24,
    zoom: 1.0,
    roadThickness: 52,
    upperVergeHeight: 30,
    getRoadCenterY: () => 500,
    course,
    activeTheme: 'french-countryside',
    sceneryScrollMultiplier: 1.0,
  });

  assert.ok(sidewalkFills > 0, 'Expected urban sidewalk polygon fill along active urbanZone');
  assert.ok(
    filledTexts.some((t) => t.includes('SAINT-RÉMY')),
    `Expected SAINT-RÉMY town entry sign text, got ${JSON.stringify(filledTexts)}`
  );
  assert.equal(signRotations, 0, 'Town signs must remain strictly vertical');

  // Verify urban crowd boost: open-road stretches inside village/town/city have higher baseline density than rural open road, while staying well below finish-chute density
  const countInSpan = (spectators: ReadonlyArray<{ distanceMeters: number }>, a: number, b: number) =>
    spectators.filter((s) => s.distanceMeters >= a && s.distanceMeters <= b).length;

  const flatCourseBase = makeTestCourse({
    id: 'crowd-urban-boost-test',
    totalDistanceKm: 12,
    banners: [],
    sectors: [
      {
        id: 'flat-1',
        name: 'Flat',
        description: '',
        startKm: 0,
        endKm: 12,
        lengthKm: 12,
        avgGradient: 0,
        maxGradient: 0.01,
        roadType: 'tarmac',
        theme: 'french-countryside',
      },
    ],
  });

  const crowdLayout = buildCourseCrowd(
    {
      ...flatCourseBase,
      urbanZones: [
        { startM: 2000, endM: 3500, density: 'village' },
        { startM: 4500, endM: 6000, density: 'town' },
        { startM: 7000, endM: 8500, density: 'city' },
      ],
    },
    false
  );

  // Compare equal 1200m non-KOM, non-finish windows:
  const ruralSpecs = countInSpan(crowdLayout.spectators, 9200, 10400);
  const villageSpecs = countInSpan(crowdLayout.spectators, 2150, 3350);
  const townSpecs = countInSpan(crowdLayout.spectators, 4650, 5850);
  const citySpecs = countInSpan(crowdLayout.spectators, 7150, 8350);
  // Final 200m finish chute density (scaled to 1200m equivalent for peak comparison)
  const finishChuteSpecsPer1200m = countInSpan(crowdLayout.spectators, 11800, 12000) * 6;

  assert.ok(
    ruralSpecs < villageSpecs && villageSpecs < townSpecs && townSpecs < citySpecs,
    `Expected open-road crowd progression rural (${ruralSpecs}) < village (${villageSpecs}) < town (${townSpecs}) < city (${citySpecs})`
  );
  assert.ok(
    citySpecs < finishChuteSpecsPer1200m * 0.55,
    `Expected city baseline density (${citySpecs}/1.2km) to stay well below finish-chute peak (${finishChuteSpecsPer1200m}/1.2km)`
  );
});

test('buildings anchor strictly to floating-point rendered road-verge line with zero vertical snapping or jitter across climbs, zooms, and 1x/2x scroll', async () => {
  const { computeRenderedRoadVergeY } = await import('./buildingRenderer.ts');

  const course = makeTestCourse({
    id: 'subpixel-lockstep-test',
    urbanZones: [{ startM: 1000, endM: 1800, density: 'town', name: 'Gordes' }],
  });

  const configs = [
    { zoom: 0.82, scrollMultiplier: 1.0, grade: 0.095 },
    { zoom: 1.0, scrollMultiplier: 2.0, grade: 0.11 },
    { zoom: 1.28, scrollMultiplier: 2.0, grade: -0.075 },
  ];

  for (const cfg of configs) {
    const pixelsPerMeter = 24 * cfg.zoom;
    const roadThickness = Math.round(52 * Math.max(0.72, Math.min(1.3, cfg.zoom)));
    const upperVergeHeight = Math.round(30 * Math.max(0.82, Math.min(1.14, cfg.zoom)));
    const cameraX = 486.4; // Non-integer cameraX like width * 0.38
    const baseRoadY = 524.52;
    const verticalScale = 2.2 * pixelsPerMeter;

    const captureFrame = (cameraDistance: number) => {
      const anchors: Array<{ x: number; y: number; w: number; h: number }> = [];
      let tx = 0;
      let ty = 0;
      const stack: Array<{ x: number; y: number }> = [];
      let rotateCalls = 0;
      let smoothingDuringBuildingDraw: boolean | null = null;

      const getRoadCenterY = (dist: number) =>
        baseRoadY - (dist - cameraDistance) * cfg.grade * verticalScale;
      const getRoadVergeY = (screenX: number) =>
        computeRenderedRoadVergeY(
          screenX,
          cameraDistance,
          cameraX,
          pixelsPerMeter,
          roadThickness,
          upperVergeHeight,
          getRoadCenterY
        );

      const mockCtx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low' as ImageSmoothingQuality,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save() {
          stack.push({ x: tx, y: ty });
        },
        restore() {
          const prev = stack.pop();
          if (prev) {
            tx = prev.x;
            ty = prev.y;
          }
        },
        translate(x: number, y: number) {
          tx += x;
          ty += y;
        },
        scale() {},
        rotate() {
          rotateCalls += 1;
        },
        beginPath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc() {},
        closePath() {},
        fill() {},
        stroke() {},
        strokeRect() {},
        fillRect(_x: number, _y: number, w: number, h: number) {
          if (w >= 40 * cfg.zoom && h >= 60 * cfg.zoom) {
            smoothingDuringBuildingDraw = mockCtx.imageSmoothingEnabled;
            anchors.push({ x: tx, y: ty, w, h });
          }
        },
      };

      drawCourseBuildings({
        ctx: mockCtx as unknown as CanvasRenderingContext2D,
        width: 1280,
        cameraDistance,
        cameraX,
        pixelsPerMeter,
        zoom: cfg.zoom,
        roadThickness,
        upperVergeHeight,
        getRoadCenterY,
        getRoadVergeY,
        course,
        activeTheme: 'french-countryside',
        sceneryScrollMultiplier: cfg.scrollMultiplier,
      });

      assert.equal(rotateCalls, 0, 'Building walls must stay strictly vertical (0 deg)');
      assert.equal(
        smoothingDuringBuildingDraw,
        true,
        'Sub-pixel smoothing must be enabled during building draw to prevent nearest-neighbor 1-2px vertical hopping'
      );
      assert.equal(
        mockCtx.imageSmoothingEnabled,
        false,
        'Previous canvas imageSmoothingEnabled state must be restored after drawCourseBuildings'
      );
      return { anchors, getRoadVergeY };
    };

    const d0 = 1200.0;
    const stepM = 0.037; // Sub-pixel fractional meter increment
    const frame0 = captureFrame(d0);
    const frame1 = captureFrame(d0 + stepM);

    assert.ok(frame0.anchors.length >= 4, 'Expected multiple visible buildings on screen');

    // Every single building must lie mathematically ON the exact floating-point rendered road-verge line
    let hasFractionalY = false;
    for (const a of frame0.anchors) {
      const expectedY = frame0.getRoadVergeY(a.x);
      assert.ok(
        Math.abs(a.y - expectedY) < 1e-9,
        `Building anchorY (${a.y}) diverged from exact rendered verge line (${expectedY})`
      );
      if (Math.abs(a.y - Math.round(a.y)) > 1e-4) {
        hasFractionalY = true;
      }
    }
    assert.ok(
      hasFractionalY,
      'Building anchorY must preserve sub-pixel floating-point precision (no Math.round/Math.floor snapping)'
    );

    // Track lockstep motion of the middle building across consecutive sub-pixel frames
    const expectedDx = -stepM * cfg.scrollMultiplier * pixelsPerMeter;
    const mid0 = frame0.anchors[Math.floor(frame0.anchors.length / 2)];
    const mid1 = frame1.anchors.find((a) => Math.abs(a.x - (mid0.x + expectedDx)) < 1e-6);
    assert.ok(
      mid1,
      `Expected building to scroll smoothly by exact lockstep delta ${expectedDx.toFixed(4)}px`
    );

    const expectedDy = -cfg.grade * 2.2 * expectedDx;
    assert.ok(
      Math.abs((mid1.y - mid0.y) - expectedDy) < 1e-9,
      `Expected smooth slope-locked vertical delta ${expectedDy.toFixed(6)}px, got ${(mid1.y - mid0.y).toFixed(6)}px`
    );
  }
});


