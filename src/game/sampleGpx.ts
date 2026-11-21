/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Generates an array of GPX trackpoints following a realistic profile with winding curves
 */
function generateWindingTrack(
  startLat: number,
  startLon: number,
  totalDistanceKm: number,
  elevationProfileFn: (km: number) => number,
  pointsCount = 180
): string {
  const points: string[] = [];
  const stepKm = totalDistanceKm / pointsCount;
  let curLat = startLat;
  let curLon = startLon;

  for (let i = 0; i <= pointsCount; i++) {
    const km = i * stepKm;
    const ele = Math.round(elevationProfileFn(km) * 10) / 10;

    // Realistic switchback and winding path
    // 1 deg lat ~ 111km, 1 deg lon ~ 78km
    const headingAngle = Math.PI / 4 + Math.sin(km * 2.2) * 0.75 + Math.cos(km * 0.8) * 0.35;
    const dLat = (Math.cos(headingAngle) * stepKm) / 111;
    const dLon = (Math.sin(headingAngle) * stepKm) / 78;

    curLat += dLat;
    curLon += dLon;

    points.push(
      `      <trkpt lat="${curLat.toFixed(6)}" lon="${curLon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`
    );
  }

  return points.join('\n');
}

/**
 * Sample 1: Mont Ventoux (Bédoin to Summit)
 * 21.5 km, 1610m D+, famous mythical HC climb from Provence into the limestone summit.
 */
export const SAMPLE_GPX_VENTOUX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="VeloPixel Route Builder" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Mont Ventoux (Bédoin HC Summit)</name>
    <desc>Legendary 21.5km HC climb from Bédoin through Saint-Estève forest to Chalet Reynard and the lunar summit observatory.</desc>
  </metadata>
  <wpt lat="44.124500" lon="5.179500">
    <ele>300</ele>
    <name>Bédoin Start</name>
  </wpt>
  <wpt lat="44.150000" lon="5.220000">
    <ele>540</ele>
    <name>Saint-Estève Bend</name>
  </wpt>
  <wpt lat="44.170000" lon="5.260000">
    <ele>1430</ele>
    <name>Chalet Reynard</name>
  </wpt>
  <wpt lat="44.173600" lon="5.278900">
    <ele>1910</ele>
    <name>Ventoux Observatory Summit</name>
  </wpt>
  <trk>
    <name>Mont Ventoux HC Summit</name>
    <trkseg>
${generateWindingTrack(44.1245, 5.1795, 21.5, (km) => {
  if (km <= 5.5) {
    // Bédoin to Saint-Estève: 4.4% warmup
    return 300 + (km / 5.5) * 240;
  } else if (km <= 15.0) {
    // Saint-Estève to Chalet Reynard: brutal 9.4% forest gradient
    const progress = (km - 5.5) / 9.5;
    return 540 + progress * 890 + Math.sin(km * 2.5) * 8;
  } else {
    // Chalet Reynard to Summit: exposed 7.8% limestone ramps
    const progress = (km - 15.0) / 6.5;
    return 1430 + progress * 480 + Math.sin(km * 3.1) * 6;
  }
}, 160)}
    </trkseg>
  </trk>
</gpx>`;

/**
 * Sample 2: Passo dello Stelvio (Cima Coppi HC)
 * 24.8 km, 1840m D+, 48 numbered switchbacks ascending from Prato to the legendary 2758m pass.
 */
export const SAMPLE_GPX_STELVIO = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="VeloPixel Route Builder" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Passo dello Stelvio (Cima Coppi HC)</name>
    <desc>Queen stage of the Giro d'Italia: 24.8km at 7.4% average across 48 hairpin turns up to 2758m Cima Coppi.</desc>
  </metadata>
  <wpt lat="46.618000" lon="10.590000">
    <ele>918</ele>
    <name>Prato allo Stelvio Start</name>
  </wpt>
  <wpt lat="46.570000" lon="10.510000">
    <ele>1870</ele>
    <name>Tornante 48 (Switchbacks Begin)</name>
  </wpt>
  <wpt lat="46.529000" lon="10.453000">
    <ele>2758</ele>
    <name>Cima Coppi Stelvio Summit</name>
  </wpt>
  <trk>
    <name>Stelvio Cima Coppi</name>
    <trkseg>
${generateWindingTrack(46.618, 10.59, 24.8, (km) => {
  if (km <= 6.0) {
    // Valley approach: ~4.5%
    return 918 + (km / 6.0) * 272;
  } else if (km <= 14.0) {
    // Lower pine forest: ~7.8%
    const progress = (km - 6.0) / 8.0;
    return 1190 + progress * 680 + Math.sin(km * 1.8) * 10;
  } else {
    // 48 Switchbacks into the high snowfields: ~8.6%
    const progress = (km - 14.0) / 10.8;
    return 1870 + progress * 888 + Math.sin(km * 3.2) * 12;
  }
}, 180)}
    </trkseg>
  </trk>
</gpx>`;

/**
 * Sample 3: Ronde van Vlaanderen Bergs & Pavé
 * 28.0 km, punchy Flemish bergs with steep cobbles (Oude Kwaremont, Paterberg, Koppenberg).
 */
export const SAMPLE_GPX_FLANDERS = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="VeloPixel Route Builder" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Tour of Flanders (Bergs & Pavé Finale)</name>
    <desc>28.0km Flemish classic featuring rolling farm lanes, Oude Kwaremont cobbles, brutal 22% Koppenberg, and Paterberg wall.</desc>
  </metadata>
  <wpt lat="50.780000" lon="3.520000"><name>Oudenaarde Flat Approach</name></wpt>
  <wpt lat="50.760000" lon="3.535000"><name>Oude Kwaremont Pavé</name></wpt>
  <wpt lat="50.772000" lon="3.580000"><name>Koppenberg 22% Wall</name></wpt>
  <wpt lat="50.785000" lon="3.548000"><name>Paterberg Crest</name></wpt>
  <trk>
    <name>Flanders Bergs</name>
    <trkseg>
${generateWindingTrack(50.78, 3.52, 28.0, (km) => {
  if (km <= 6.0) {
    // Flat valley
    return 20 + Math.sin(km * 1.2) * 3;
  } else if (km <= 9.0) {
    // Oude Kwaremont climb
    const p = (km - 6.0) / 3.0;
    return 22 + p * 90 + Math.sin(km * 4.0) * 8;
  } else if (km <= 16.0) {
    // Rolling Flemish farmland with bergs
    return 55 + Math.sin(km * 2.8) * 28 + Math.cos(km * 1.5) * 12;
  } else if (km <= 17.5) {
    // Koppenberg wall
    const p = (km - 16.0) / 1.5;
    return 35 + p * 85;
  } else if (km <= 23.0) {
    // Rolling plateau
    return 50 + Math.sin(km * 3.2) * 24;
  } else if (km <= 24.2) {
    // Paterberg wall
    const p = (km - 23.0) / 1.2;
    return 38 + p * 60;
  } else {
    // Fast flat run-in to finish line
    return 22 - ((km - 24.2) / 3.8) * 6;
  }
}, 180)}
    </trkseg>
  </trk>
</gpx>`;

/**
 * Sample 4: Sa Calobra, Mallorca (Coll dels Reis -> Port Descent & Switchback Climb)
 * 22.0 km, dramatic Mediterranean coastal canyon descent followed by sustained 7.1% switchback climb.
 */
export const SAMPLE_GPX_SA_CALOBRA = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="VeloPixel Route Builder" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Sa Calobra (Coll dels Reis -> Port & Climb)</name>
    <desc>22.0km Mallorcan cycling holy grail: Technical descent through limestone gorge to the sea, then 9.5km @ 7.1% climb back up.</desc>
  </metadata>
  <wpt lat="39.828000" lon="2.825000"><name>Coll dels Reis Crest</name></wpt>
  <wpt lat="39.852000" lon="2.798000"><name>Port de Sa Calobra (Sea Level)</name></wpt>
  <trk>
    <name>Sa Calobra</name>
    <trkseg>
${generateWindingTrack(39.828, 2.825, 22.0, (km) => {
  if (km <= 9.5) {
    // Technical descent to the Port
    const p = km / 9.5;
    return 682 - p * 672 + Math.sin(km * 2.1) * 12;
  } else if (km <= 12.0) {
    // Port flat turn-around
    return 10 + Math.sin((km - 9.5) * 1.5) * 4;
  } else {
    // Sa Calobra 7.1% climb back up to Coll dels Reis
    const p = (km - 12.0) / 10.0;
    return 10 + p * 672 + Math.sin(km * 2.7) * 10;
  }
}, 160)}
    </trkseg>
  </trk>
</gpx>`;

export const SAMPLE_GPX_ROUTES = [
  {
    id: 'ventoux',
    name: 'Classic - Bédoin-Mont Ventoux',
    startLocation: 'Bédoin',
    finishLocation: 'Mont Ventoux',
    finishFeature: 'Mont Ventoux',
    finishElevationM: 1910,
    isSummitFinish: true,
    distance: '21.5 km',
    ascent: '+1610m',
    theme: 'alpine' as const,
    xml: SAMPLE_GPX_VENTOUX,
  },
  {
    id: 'stelvio',
    name: 'Classic - Prato allo Stelvio-Passo dello Stelvio',
    startLocation: 'Prato allo Stelvio',
    finishLocation: 'Passo dello Stelvio',
    finishFeature: 'Passo dello Stelvio',
    finishElevationM: 2758,
    isSummitFinish: true,
    distance: '24.8 km',
    ascent: '+1840m',
    theme: 'alpine' as const,
    xml: SAMPLE_GPX_STELVIO,
  },
  {
    id: 'flanders',
    name: 'Classic - Oudenaarde-Paterberg',
    startLocation: 'Oudenaarde',
    finishLocation: 'Paterberg',
    finishElevationM: 16,
    isSummitFinish: false,
    distance: '28.0 km',
    ascent: '+480m',
    theme: 'ardennes' as const,
    xml: SAMPLE_GPX_FLANDERS,
  },
  {
    id: 'sacalobra',
    name: 'Classic - Coll dels Reis-Coll dels Reis',
    startLocation: 'Coll dels Reis',
    finishLocation: 'Coll dels Reis',
    finishFeature: 'Coll dels Reis',
    finishElevationM: 682,
    isSummitFinish: true,
    distance: '22.0 km',
    ascent: '+680m',
    theme: 'coastal' as const,
    xml: SAMPLE_GPX_SA_CALOBRA,
  },
];
