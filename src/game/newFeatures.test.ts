import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfileGradientStops,
  getGradientSpectrumColor,
} from './gradientColors.ts';
import {
  buildCourseRouteFromGpxXml,
  createTourLockedRosterFromTeamSelection,
  getNextMilestoneInfo,
  resolveDefaultThemeForRouteContext,
} from './stageRace.ts';
import {
  buildDefaultStageRaceTeamSelection,
  clampTeamRaceCount,
  createCustomTeamPeloton,
  createRiderStateFromPro,
  getEffectiveSquadSizeForSelection,
  getMaxEligibleTeamCount,
  getTeamCountPresets,
  resizeStageRaceTeamSelection,
} from './roster.ts';
import { PRO_ROSTER } from './rosterData.ts';
import { WOMENS_PRO_ROSTER } from './womensRosterData.ts';
import {
  isLegacyCartoonSkinTone,
  REALISTIC_SKIN_PALETTE,
  resolveRealisticRiderSkinTone,
  resolveRiderSkinToneForRender,
} from './riderSkinTones.ts';
import { resolveSceneBlend } from './pixelRenderer.ts';
import { CourseRoute } from './types.ts';

test('gradientColors maps descents->blue, flat->green, moderate->yellow, steep->red along continuous spectrum', () => {
  assert.equal(getGradientSpectrumColor(-0.12), '#2563eb');
  assert.equal(getGradientSpectrumColor(-0.08), '#2563eb');
  assert.equal(getGradientSpectrumColor(-0.025), '#38bdf8');
  assert.equal(getGradientSpectrumColor(0), '#22c55e');
  assert.equal(getGradientSpectrumColor(0.025), '#a3e635');
  assert.equal(getGradientSpectrumColor(0.05), '#facc15');
  assert.equal(getGradientSpectrumColor(0.075), '#f97316');
  assert.equal(getGradientSpectrumColor(0.10), '#ef4444');
  assert.equal(getGradientSpectrumColor(0.18), '#ef4444');

  // Intermediate blends return valid hex and stay distinct between stops
  const gentleClimb = getGradientSpectrumColor(0.015);
  assert.match(gentleClimb, /^#[0-9a-f]{6}$/);
  assert.notEqual(gentleClimb, '#22c55e');
  assert.notEqual(gentleClimb, '#facc15');

  const stops = buildProfileGradientStops(
    [
      { distanceKm: 0, gradient: -0.05 },
      { distanceKm: 5, gradient: 0 },
      { distanceKm: 10, gradient: 0.05 },
      { distanceKm: 15, gradient: 0.11 },
    ],
    15
  );
  assert.equal(stops.length, 4);
  assert.equal(stops[0].offsetPercent, 0);
  assert.equal(stops[3].offsetPercent, 100);
  assert.equal(stops[1].color, '#22c55e');
  assert.equal(stops[2].color, '#facc15');
  assert.equal(stops[3].color, '#ef4444');
});

test('getNextMilestoneInfo reports max available points for KOM, Sprint, Finish Sprint/KOM, and Finish No Pts', () => {
  const sprintFinishRoute: CourseRoute = {
    id: 'r-sprint',
    name: 'Flat Classic',
    description: 'Flat route',
    totalDistanceKm: 100,
    totalAscentMeters: 300,
    maxGradient: 0.03,
    sectors: [
      {
        id: 's1',
        name: 'Flat',
        description: 'Flat sector',
        startKm: 0,
        endKm: 100,
        avgGradient: 0,
        maxGradient: 0.03,
      },
    ],
    finishPointsType: 'sprint',
  };
  const komFinishRoute: CourseRoute = {
    ...sprintFinishRoute,
    id: 'r-kom',
    finishPointsType: 'kom',
    finishKomCategory: 'hc',
  };
  const noPtsFinishRoute: CourseRoute = {
    ...sprintFinishRoute,
    id: 'r-none',
    finishPointsType: 'neither',
  };

  const komBannerInfo = getNextMilestoneInfo({
    nextBanner: { id: 'b1', type: 'kom', name: 'Mt. Aso', distanceKm: 42, category: 'cat1' },
    route: sprintFinishRoute,
    playerDistanceMeters: 30_000,
  });
  assert.equal(komBannerInfo.maxPoints, 10);
  assert.equal(komBannerInfo.pointsCategory, 'kom');
  assert.equal(komBannerInfo.pointsBadgeText, '10 pts KOM');
  assert.equal(komBannerInfo.remainingMeters, 12_000);

  const sprBannerInfo = getNextMilestoneInfo({
    nextBanner: { id: 'b2', type: 'sprint', name: 'Kumamoto', distanceKm: 20 },
    route: sprintFinishRoute,
    playerDistanceMeters: 15_000,
  });
  assert.equal(sprBannerInfo.maxPoints, 10);
  assert.equal(sprBannerInfo.pointsCategory, 'sprint');
  assert.equal(sprBannerInfo.pointsBadgeText, '10 pts SPR');

  const finSpr = getNextMilestoneInfo({
    nextBanner: undefined,
    route: sprintFinishRoute,
    playerDistanceMeters: 95_000,
  });
  assert.equal(finSpr.pointsBadgeText, '15 pts SPR');
  assert.equal(finSpr.maxPoints, 15);

  const finKom = getNextMilestoneInfo({
    nextBanner: undefined,
    route: komFinishRoute,
    playerDistanceMeters: 95_000,
  });
  assert.equal(finKom.pointsBadgeText, '20 pts KOM');
  assert.equal(finKom.maxPoints, 20);

  const finNone = getNextMilestoneInfo({
    nextBanner: undefined,
    route: noPtsFinishRoute,
    playerDistanceMeters: 95_000,
  });
  assert.equal(finNone.pointsCategory, 'none');
  assert.equal(finNone.maxPoints, 0);
  assert.equal(finNone.pointsBadgeText, 'No Pts');

  const finished = getNextMilestoneInfo({
    nextBanner: undefined,
    route: sprintFinishRoute,
    playerDistanceMeters: 100_000,
    hasFinished: true,
  });
  assert.equal(finished.kind, 'finished');
  assert.equal(finished.pointsBadgeText, '');
});

test('Team Race and Stage Race support user-selectable team counts (default 4 riders/team, custom squad sizes) across Men and Women divisions', () => {
  const mensMax = getMaxEligibleTeamCount('mens');
  const womensMax = getMaxEligibleTeamCount('womens');
  assert.equal(mensMax, 34);
  assert.equal(womensMax, 26);
  assert.equal(getMaxEligibleTeamCount('mens', 8), 30);
  assert.equal(getMaxEligibleTeamCount('womens', 7), 22);

  assert.equal(clampTeamRaceCount(undefined, 'mens'), 6);
  assert.equal(clampTeamRaceCount(1, 'mens'), 2);
  assert.equal(clampTeamRaceCount(99, 'mens'), 34);
  assert.equal(clampTeamRaceCount(20, 'womens'), 20);
  assert.equal(clampTeamRaceCount(99, 'womens'), 26);

  const mensPresets = getTeamCountPresets('mens');
  assert.deepEqual(mensPresets, [6, 8, 12, 16, 18, 34]);
  const womensPresets = getTeamCountPresets('womens');
  assert.deepEqual(womensPresets, [6, 8, 12, 16, 18, 26]);

  // Men's 10 teams with default 4 riders/team = 40 riders (4 per team)
  const mensSel10 = {
    ...buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens'),
    teamCount: 10,
  };
  const peloton10 = createCustomTeamPeloton(mensSel10, 'mens');
  assert.equal(peloton10.length, 40);
  const byTeam10 = new Map<string, number>();
  for (const r of peloton10) {
    byTeam10.set(r.team || '', (byTeam10.get(r.team || '') || 0) + 1);
  }
  assert.equal(byTeam10.size, 10);
  for (const cnt of byTeam10.values()) {
    assert.equal(cnt, 4);
  }

  // Stage race locked roster honors teamCount: 12 => 48 riders (12 * 4)
  const mensSel12 = { ...mensSel10, teamCount: 12 };
  const { lockedRoster } = createTourLockedRosterFromTeamSelection(mensSel12, 'mens');
  assert.equal(lockedRoster.length, 48);

  // Women's max 22 teams with default 4 riders/team => 88 riders (4 per team)
  const womensSelMax = {
    ...buildDefaultStageRaceTeamSelection(undefined, 'womens'),
    teamCount: 22,
  };
  const womensPelotonMax = createCustomTeamPeloton(womensSelMax, 'womens');
  assert.equal(womensPelotonMax.length, 88);
});

test('Tour de Kyushu routes resolve kyushu fall theme automatically and feed pixelRenderer blend', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({ id: 'kyushu-s1', name: 'Tour de Kyushu Stage 1' }),
    'kyushu'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ id: 'mont-amateur', name: 'Classic' }),
    undefined
  );

  const minimalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>Tour de Kyushu Stage 2 Aso</name><trkseg>
  <trkpt lat="32.880" lon="131.080"><ele>520</ele></trkpt>
  <trkpt lat="32.890" lon="131.110"><ele>640</ele></trkpt>
  <trkpt lat="32.905" lon="131.140"><ele>790</ele></trkpt>
</trkseg></trk></gpx>`;

  const kyushuRoute = buildCourseRouteFromGpxXml(
    minimalGpx,
    'Stage 2 - Tour de Kyushu - Minamiaso-Mt. Aso',
    'kyushu-s2',
    'https://example.com/Tour_de_Kyushu_2.gpx',
    { rawName: 'Tour de Kyushu Stage 2', stageNumberHint: 2 }
  );

  assert.equal(kyushuRoute.theme, 'kyushu');
  assert.ok(kyushuRoute.sectors.length > 0);
  assert.ok(kyushuRoute.sectors.every((s) => s.theme === 'kyushu'));

  const blend = resolveSceneBlend(1000, kyushuRoute);
  assert.equal(blend.fromTheme, 'kyushu');
  assert.equal(blend.toTheme, 'kyushu');
});

test('CRO Race 2026 routes resolve croatia biome automatically and feed pixelRenderer blend', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({ id: 'cro-race-s1', name: 'Stage 1 - CRO Race - Trogir' }),
    'croatia'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'custom-gpx',
      name: 'Coastal Stage',
      gpxUrl: 'https://example.com/CRO%20Race%20S4%202026.gpx',
    }),
    'croatia'
  );

  const minimalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>CRO Race S1 2026</name><trkseg>
  <trkpt lat="43.518" lon="16.236"><ele>8</ele></trkpt>
  <trkpt lat="43.528" lon="16.256"><ele>62</ele></trkpt>
  <trkpt lat="43.538" lon="16.276"><ele>12</ele></trkpt>
</trkseg></trk></gpx>`;

  const croRoute = buildCourseRouteFromGpxXml(
    minimalGpx,
    'Stage 1 - CRO Race - Trogir',
    'cro-race-s1',
    'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S1%202026%20Circuit.gpx',
    { rawName: 'CRO Race S1 2026 Circuit', stageNumberHint: 1 }
  );

  assert.equal(croRoute.theme, 'croatia');
  assert.ok(croRoute.sectors.length > 0);
  assert.ok(croRoute.sectors.every((s) => s.theme === 'croatia'));

  const blend = resolveSceneBlend(800, croRoute);
  assert.equal(blend.fromTheme, 'croatia');
  assert.equal(blend.toTheme, 'croatia');
});

test('Tour of Poyang 2026 routes resolve poyang biome automatically and feed pixelRenderer blend', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({ id: 'poyang-s1', name: 'Stage 1 - Tour of Poyang - Chongyi' }),
    'poyang'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'custom-gpx',
      name: 'Mountain Stage',
      gpxUrl: 'https://example.com/Tour%20of%20Poyang%20S2%202026.gpx',
    }),
    'poyang'
  );

  const minimalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>Tour of Poyang S2 2026</name><trkseg>
  <trkpt lat="25.117" lon="115.397"><ele>300</ele></trkpt>
  <trkpt lat="25.065" lon="115.420"><ele>560</ele></trkpt>
  <trkpt lat="25.013" lon="115.447"><ele>881</ele></trkpt>
</trkseg></trk></gpx>`;

  const poyangRoute = buildCourseRouteFromGpxXml(
    minimalGpx,
    'Stage 2 - Tour of Poyang - Anyuan-Sanbaishan',
    'poyang-s2',
    'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S2%202026.gpx',
    { rawName: 'Tour of Poyang S2 2026', stageNumberHint: 2 }
  );

  assert.equal(poyangRoute.theme, 'poyang');
  assert.ok(poyangRoute.sectors.length > 0);
  assert.ok(poyangRoute.sectors.every((s) => s.theme === 'poyang'));

  const blend = resolveSceneBlend(800, poyangRoute);
  assert.equal(blend.fromTheme, 'poyang');
  assert.equal(blend.toTheme, 'poyang');
});

test('Tour of Poland routes resolve poland biome automatically and feed pixelRenderer blend', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'poland-s1',
      name: 'Stage 1 - Tour of Poland - Polanów-Koszalin',
    }),
    'poland'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'custom-gpx',
      name: 'Tatra Mountain Stage',
      gpxUrl: 'https://example.com/Tour%20of%20Poland%20S6.gpx',
    }),
    'poland'
  );

  const minimalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>Tour of Poland S6</name><trkseg>
  <trkpt lat="49.286" lon="19.889"><ele>875</ele></trkpt>
  <trkpt lat="49.305" lon="19.915"><ele>910</ele></trkpt>
  <trkpt lat="49.336" lon="19.953"><ele>959</ele></trkpt>
</trkseg></trk></gpx>`;

  const polandRoute = buildCourseRouteFromGpxXml(
    minimalGpx,
    'Stage 6 - Tour of Poland - Kościelisko-Sierockie',
    'poland-s6',
    'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S6.gpx',
    { rawName: 'Tour of Poland S6', stageNumberHint: 6 }
  );

  assert.equal(polandRoute.theme, 'poland');
  assert.ok(polandRoute.sectors.length > 0);
  assert.ok(polandRoute.sectors.every((s) => s.theme === 'poland'));

  const blend = resolveSceneBlend(800, polandRoute);
  assert.equal(blend.fromTheme, 'poland');
  assert.equal(blend.toTheme, 'poland');
});

test('Tour de France Femmes 2026 routes resolve france biome automatically and feed pixelRenderer blend', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'tdff26-s7',
      name: 'Stage 7 - Tour de France Femmes - Mont Ventoux',
    }),
    'france'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({
      id: 'custom-gpx',
      name: 'Stage 1',
      gpxUrl: 'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%201.gpx',
    }),
    'france'
  );

  const minimalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>TDFF26 Stage 7</name><trkseg>
  <trkpt lat="44.123" lon="5.180"><ele>305</ele></trkpt>
  <trkpt lat="44.155" lon="5.235"><ele>1180</ele></trkpt>
  <trkpt lat="44.174" lon="5.278"><ele>1909</ele></trkpt>
</trkseg></trk></gpx>`;

  const tdffRoute = buildCourseRouteFromGpxXml(
    minimalGpx,
    'Stage 7 - Tour de France Femmes - Mont Ventoux',
    'tdff26-s7',
    'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%207.gpx',
    { rawName: 'TDFF26 Stage 7', stageNumberHint: 7 }
  );

  assert.equal(tdffRoute.theme, 'france');
  assert.ok(tdffRoute.sectors.length > 0);
  assert.ok(tdffRoute.sectors.every((s) => s.theme === 'france'));

  const blend = resolveSceneBlend(800, tdffRoute);
  assert.equal(blend.fromTheme, 'france');
  assert.equal(blend.toTheme, 'france');
});

test('Single Race, Stage Race, and Season Mode default to 4 riders/team and support user-selectable riders per team (3..8)', () => {
  const mensDefault = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  assert.equal(mensDefault.ridersPerTeam, 4);
  assert.equal(mensDefault.riderIds.length, 4);

  // Resize Men's squad to 5 riders/team across 10 teams => 50 riders (5 per team)
  const mens5 = resizeStageRaceTeamSelection({ ...mensDefault, teamCount: 10 }, 5, 'mens');
  assert.equal(mens5.ridersPerTeam, 5);
  assert.equal(mens5.riderIds.length, 5);
  const peloton5 = createCustomTeamPeloton(mens5, 'mens');
  assert.equal(peloton5.length, 50);
  const counts5 = new Map<string, number>();
  for (const r of peloton5) {
    counts5.set(r.team || '', (counts5.get(r.team || '') || 0) + 1);
  }
  assert.equal(counts5.size, 10);
  for (const cnt of counts5.values()) {
    assert.equal(cnt, 5);
  }

  // Stage race locked roster respects custom ridersPerTeam (e.g. Women's 4 riders/team x 6 teams = 24)
  const womensDefault = buildDefaultStageRaceTeamSelection(undefined, 'womens');
  assert.equal(womensDefault.ridersPerTeam, 4);
  const womens4 = resizeStageRaceTeamSelection({ ...womensDefault, teamCount: 6 }, 4, 'womens');
  assert.equal(womens4.riderIds.length, 4);
  const { lockedRoster } = createTourLockedRosterFromTeamSelection(womens4, 'womens');
  assert.equal(lockedRoster.length, 24);

  // Smaller squad size unlocks more eligible teams (Women's 5 riders/team => 26 teams vs 22 at 7)
  assert.equal(getMaxEligibleTeamCount('womens', 7), 22);
  assert.equal(getMaxEligibleTeamCount('womens', 5), 26);

  // Season Mode respects custom ridersPerTeam (defaulting to 4 when unspecified, or using 3..8 when configured)
  const fakeSeasonCtx = {
    eventIndex: 0,
    calendar: [],
    fatiguedRiderIds: {},
    aiRoleProfilesByRiderId: {},
  };
  assert.equal(
    getEffectiveSquadSizeForSelection(
      { division: 'mens', seasonContext: fakeSeasonCtx },
      'mens'
    ),
    4
  );
  assert.equal(
    getEffectiveSquadSizeForSelection(
      { division: 'mens', ridersPerTeam: 6, seasonContext: fakeSeasonCtx },
      'mens'
    ),
    6
  );
  assert.equal(
    getEffectiveSquadSizeForSelection(
      { division: 'womens', ridersPerTeam: 3, seasonContext: { ...fakeSeasonCtx, ridersPerTeam: 3 } },
      'womens'
    ),
    3
  );
  const resizedSeason = resizeStageRaceTeamSelection(
    { ...mensDefault, seasonContext: fakeSeasonCtx, teamCount: 18 },
    6,
    'mens'
  );
  assert.equal(resizedSeason.ridersPerTeam, 6);
  assert.equal(resizedSeason.riderIds.length, 6);
  assert.equal(resizedSeason.seasonContext?.ridersPerTeam, 6);
});

test('Realistic per-rider skin tones cover all 927 Men & Women roster riders with zero cartoon hexes and upgrade legacy saves', () => {
  const validPalette = new Set<string>(Object.values(REALISTIC_SKIN_PALETTE));
  const allRiders = [...PRO_ROSTER, ...WOMENS_PRO_ROSTER];
  assert.equal(allRiders.length, 927);

  for (const pro of allRiders) {
    const resolved = resolveRealisticRiderSkinTone(pro);
    assert.ok(validPalette.has(resolved), `Unexpected skin tone ${resolved} for ${pro.id}`);
    assert.equal(isLegacyCartoonSkinTone(resolved), false);
    // Deterministic across repeated calls
    assert.equal(resolveRealisticRiderSkinTone(pro), resolved);
  }

  // Spot-check realistic real-world rider complexions
  assert.equal(
    resolveRealisticRiderSkinTone({ id: 'pro-biniam-girmay', nationality: 'ERI' }),
    REALISTIC_SKIN_PALETTE.DEEP_BROWN
  );
  assert.equal(
    resolveRealisticRiderSkinTone({ id: 'pro-richard-carapaz', nationality: 'ECU' }),
    REALISTIC_SKIN_PALETTE.ANDEAN_BRONZE
  );
  assert.equal(
    resolveRealisticRiderSkinTone({ id: 'wpro-ceylin-del-carmen-alvarado', nationality: 'NED' }),
    REALISTIC_SKIN_PALETTE.MEDIUM_BROWN
  );
  assert.equal(
    resolveRealisticRiderSkinTone({ id: 'pro-su-haoyu', nationality: 'CHN' }),
    REALISTIC_SKIN_PALETTE.EAST_ASIAN_LIGHT
  );
  assert.equal(
    resolveRealisticRiderSkinTone({ id: 'pro-jonas-vingegaard', nationality: 'DEN' }),
    REALISTIC_SKIN_PALETTE.FAIR_COOL
  );

  // createRiderStateFromPro assigns realistic skinTone regardless of bib number
  const girmay = PRO_ROSTER.find((r) => r.id === 'pro-biniam-girmay')!;
  const stateBib1 = createRiderStateFromPro(girmay, false, 1);
  const stateBib42 = createRiderStateFromPro(girmay, false, 42);
  assert.equal(stateBib1.skinTone, REALISTIC_SKIN_PALETTE.DEEP_BROWN);
  assert.equal(stateBib42.skinTone, REALISTIC_SKIN_PALETTE.DEEP_BROWN);

  // Legacy cartoonish skin tones saved in older tours are automatically upgraded on render
  assert.equal(
    resolveRiderSkinToneForRender({
      id: 'pro-biniam-girmay',
      nationality: 'ERI',
      skinTone: '#fcd34d',
    }),
    REALISTIC_SKIN_PALETTE.DEEP_BROWN
  );
  assert.equal(
    resolveRiderSkinToneForRender({
      id: 'pro-jonas-vingegaard',
      nationality: 'DEN',
      skinTone: '#fbcfe8',
    }),
    REALISTIC_SKIN_PALETTE.FAIR_COOL
  );
});



