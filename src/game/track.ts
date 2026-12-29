/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseSector, CourseRoute } from './types.ts';

export let TRACK_TOTAL_DISTANCE_METERS = 48500; // 48.5 km (default)
export let TRACK_TOTAL_DISTANCE_KM = 48.5;

export const DEFAULT_BASE_ELEVATION = 150.0; // meters

/**
 * Sector definitions for the original Classic 48.5km stage
 */
export const CLASSIC_SECTORS: CourseSector[] = [
  {
    id: 's1',
    name: 'Pancake Flat',
    startKm: 0.0,
    endKm: 15.0,
    category: undefined,
    description: '15km pancake flat valley boulevard. Perfect for pacelines, steady wheel-holding, and testing draft dynamics.',
    avgGradient: 0.0,
    maxGradient: 0.0,
    terrainStyle: 'steady',
  },
  {
    id: 's2',
    name: 'Rolling Meadows',
    startKm: 15.0,
    endKm: 25.0,
    category: undefined,
    description: '10km of rolling hills with gentle 2-4% undulations. Tests speed-matching and momentum over crests.',
    avgGradient: 0.015,
    maxGradient: 0.038,
    terrainStyle: 'undulated',
    undulationFrequency: 3.0,
    undulationAmplitude: 20.0,
  },
  {
    id: 's3',
    name: 'Col Climb (8%)',
    startKm: 25.0,
    endKm: 29.0,
    category: 'cat2',
    description: 'Cat 2 Mountain Climb: 4.0km sustained at an unforgiving 8.0% gradient (320m ascent). True test of climbing W/kg.',
    avgGradient: 0.08,
    maxGradient: 0.08,
    terrainStyle: 'steady',
  },
  {
    id: 's4',
    name: 'Alpine Descent (-8%)',
    startKm: 29.0,
    endKm: 33.0,
    category: undefined,
    description: 'Fast 4.0km technical alpine descent at -8.0% grade. Super-tuck to save energy and hold maximum aerodynamic velocity.',
    avgGradient: -0.08,
    maxGradient: -0.08,
    terrainStyle: 'steady',
  },
  {
    id: 's5',
    name: 'Valley Flat',
    startKm: 33.0,
    endKm: 43.0,
    category: undefined,
    description: '10km flat transition along the valley floor. High-speed pacelines reform to organize the run-in.',
    avgGradient: 0.0,
    maxGradient: 0.0,
    terrainStyle: 'steady',
  },
  {
    id: 's6',
    name: 'Finishing Approach',
    startKm: 43.0,
    endKm: 48.0,
    category: undefined,
    description: '5km fast flat lead-out into the town center. Positioning is vital before the final uphill kick.',
    avgGradient: 0.0,
    maxGradient: 0.0,
    terrainStyle: 'steady',
  },
  {
    id: 's7',
    name: 'Mur Sprint Finish (10%)',
    startKm: 48.0,
    endKm: 48.5,
    category: 'sprint',
    description: 'Brutal uphill sprint finish! 500m @ 10.0% ramp to the line. Launch your sprint with maximum explosive power!',
    avgGradient: 0.10,
    maxGradient: 0.10,
    terrainStyle: 'steady',
  },
];

/**
 * Built-in Preset 1: Classic Stage (48.5km)
 */
export const CLASSIC_ROUTE: CourseRoute = {
  id: 'classic-stage',
  name: 'Classic Stage (48.5km)',
  description: '15km Flat -> 10km Rollers -> 4km @ 8% Col -> 4km @ -8% Descent -> 10km Flat -> 500m @ 10% Mur Finish',
  totalDistanceKm: 48.5,
  totalAscentMeters: 490,
  maxGradient: 0.10,
  sectors: CLASSIC_SECTORS,
  isCustom: false,
  theme: 'classic',
};

/**
 * Built-in Preset 2: Ardennes Rolling Hills (42.0km)
 */
export const ARDENNES_SECTORS: CourseSector[] = [
  {
    id: 'ard-1',
    name: 'Meuse Valley Warmup',
    startKm: 0.0,
    endKm: 5.0,
    category: undefined,
    description: '5.0km flat valley run-out along the river. Early pace settles as teams prepare for the hills.',
    avgGradient: 0.0,
    maxGradient: 0.0,
    terrainStyle: 'steady',
  },
  {
    id: 'ard-2',
    name: 'Punchy Bergs',
    startKm: 5.0,
    endKm: 13.0,
    category: 'cat3',
    description: '8.0km of jagged Ardennes bergs (+3.5% avg grade with 6-8% pitch spikes). Tests punchy power over crests.',
    avgGradient: 0.035,
    maxGradient: 0.08,
    terrainStyle: 'undulated',
    undulationFrequency: 3.5,
    undulationAmplitude: 24.0,
  },
  {
    id: 'ard-3',
    name: 'Rolling Ardennes Plateau',
    startKm: 13.0,
    endKm: 25.0,
    category: undefined,
    description: '12.0km exposed windswept rolling plateau (+1.5% avg). Echelons and fast pacelines form here.',
    avgGradient: 0.015,
    maxGradient: 0.045,
    terrainStyle: 'undulated',
    undulationFrequency: 2.5,
    undulationAmplitude: 18.0,
  },
  {
    id: 'ard-4',
    name: 'Côte de Saint-Roch',
    startKm: 25.0,
    endKm: 28.0,
    category: 'cat2',
    description: 'Cat 2 Wall: 3.0km sustained at an intense 9.0% gradient (270m vertical). Decisive launching pad for puncheurs!',
    avgGradient: 0.09,
    maxGradient: 0.12,
    terrainStyle: 'steady',
  },
  {
    id: 'ard-5',
    name: 'Descent & Valley Run-In',
    startKm: 28.0,
    endKm: 38.0,
    category: undefined,
    description: '10.0km fast descent and false-flat valley chasing corridor (-2.2% net gradient).',
    avgGradient: -0.022,
    maxGradient: -0.06,
    terrainStyle: 'steady',
  },
  {
    id: 'ard-6',
    name: 'Mur de Huy Finish (7.5%)',
    startKm: 38.0,
    endKm: 42.0,
    category: 'cat2',
    description: '4.0km uphill summit ramp averaging 7.5% with ramps hitting 11%. Legendary uphill Ardennes classic finale!',
    avgGradient: 0.075,
    maxGradient: 0.11,
    terrainStyle: 'steady',
  },
];

export const ARDENNES_ROUTE: CourseRoute = {
  id: 'ardennes-stage',
  name: 'Ardennes Rolling Hills (42.0km)',
  description: '5km Flat -> 8km Punchy Bergs -> 12km Plateau -> 3km @ 9% Côte de Saint-Roch -> 10km Valley -> 4km @ 7.5% Mur de Huy',
  totalDistanceKm: 42.0,
  totalAscentMeters: 855,
  maxGradient: 0.12,
  sectors: ARDENNES_SECTORS,
  isCustom: false,
  theme: 'ardennes',
};

/**
 * Built-in Preset 3: Paris-Roubaix Hell of the North (48.0km)
 * Overcast Flemish sky, industrial brick chimneys, windmills, and brutal granite cobblestones (Crr = 0.0072).
 */
export const ROUBAIX_SECTORS: CourseSector[] = [
  {
    id: 'rbx-1',
    name: 'Troisvilles Departure',
    startKm: 0.0,
    endKm: 14.0,
    description: '14.0km flat tarmac rollout through Northern France. High-speed positioning before the pavé sectors.',
    avgGradient: 0.0,
    maxGradient: 0.01,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'rbx-2',
    name: "Forêt d'Arenberg (Sector 19)",
    startKm: 14.0,
    endKm: 20.0,
    category: 'cat3',
    description: '6.0km straight through the legendary trench. Brutal 5-star jagged granite cobblestones with high rolling resistance.',
    avgGradient: 0.005,
    maxGradient: 0.02,
    terrainStyle: 'undulated',
    undulationFrequency: 4.5,
    undulationAmplitude: 12.0,
    seed: 701,
    roadType: 'cobbles',
  },
  {
    id: 'rbx-3',
    name: 'Pont Gibus Crosswinds',
    startKm: 20.0,
    endKm: 29.0,
    description: '9.0km windswept flat open farmland. Rouleurs drill relentless 360W threshold pace in crosswind echelons.',
    avgGradient: 0.0,
    maxGradient: 0.015,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'rbx-4',
    name: 'Mons-en-Pévèle Pavé',
    startKm: 29.0,
    endKm: 36.0,
    category: 'cat3',
    description: '7.0km of muddy, irregular pavé blocks (+1.2% false-flat). True bone-jarring attrition shells the pack.',
    avgGradient: 0.012,
    maxGradient: 0.03,
    terrainStyle: 'undulated',
    undulationFrequency: 3.8,
    undulationAmplitude: 14.0,
    seed: 882,
    roadType: 'cobbles',
  },
  {
    id: 'rbx-5',
    name: "Carrefour de l'Arbre",
    startKm: 36.0,
    endKm: 44.0,
    category: 'cat2',
    description: '8.0km decisive sector: 90-degree corners and cratered cobbles (+0.8%). The launching pad for solo victory!',
    avgGradient: 0.008,
    maxGradient: 0.025,
    terrainStyle: 'undulated',
    undulationFrequency: 4.0,
    undulationAmplitude: 15.0,
    seed: 943,
    roadType: 'cobbles',
  },
  {
    id: 'rbx-6',
    name: 'Roubaix Vélodrome Sprint',
    startKm: 44.0,
    endKm: 48.0,
    category: 'sprint',
    description: '4.0km run-in and 1.5 laps around the iconic concrete banked track. All-out track dash for the cobblestone trophy!',
    avgGradient: 0.0,
    maxGradient: 0.01,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
];

export const ROUBAIX_ROUTE: CourseRoute = {
  id: 'roubaix-stage',
  name: 'Paris-Roubaix (48.0km)',
  description: '14km Flat -> 6km Arenberg Pavé -> 9km Echelons -> 7km Mons-en-Pévèle -> 8km Carrefour de l\'Arbre -> 4km Vélodrome',
  totalDistanceKm: 48.0,
  totalAscentMeters: 285,
  maxGradient: 0.03,
  sectors: ROUBAIX_SECTORS,
  isCustom: false,
  theme: 'roubaix',
};

/**
 * Built-in Preset 4: Strade Bianche Tuscan Gravel (38.0km)
 * Warm Tuscan peach sunset, tall pencil cypresses, rolling clay hills, and white unpaved sterrato gravel (Crr = 0.0055).
 */
export const STRADE_SECTORS: CourseSector[] = [
  {
    id: 'std-1',
    name: 'Chianti Hills Rollout',
    startKm: 0.0,
    endKm: 8.0,
    description: '8.0km smooth tarmac rolling through scenic vineyards (+1.5% avg). High pace as positioning battles begin.',
    avgGradient: 0.015,
    maxGradient: 0.04,
    terrainStyle: 'undulated',
    undulationFrequency: 2.8,
    undulationAmplitude: 16.0,
    seed: 312,
    roadType: 'tarmac',
  },
  {
    id: 'std-2',
    name: 'San Martino in Grania (Sterrato)',
    startKm: 8.0,
    endKm: 17.0,
    category: 'cat3',
    description: '9.0km of undulating white gravel (sterrato) through the Crete Senesi clay hills (+3.2% avg). Loose traction and dust plumes!',
    avgGradient: 0.032,
    maxGradient: 0.08,
    terrainStyle: 'undulated',
    undulationFrequency: 3.5,
    undulationAmplitude: 22.0,
    seed: 456,
    roadType: 'sterrato',
  },
  {
    id: 'std-3',
    name: 'Arbia Valley Transition',
    startKm: 17.0,
    endKm: 23.0,
    description: '6.0km fast false-flat tarmac valley (-1.2%). Groups regroup before the brutal gravel ridge ahead.',
    avgGradient: -0.012,
    maxGradient: -0.03,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'std-4',
    name: 'Monte Sante Marie (Sterrato)',
    startKm: 23.0,
    endKm: 31.0,
    category: 'cat2',
    description: '8.0km legendary white gravel ridge climb (+4.6% avg with 14% gravel kicks). The ultimate test of punch and bike handling!',
    avgGradient: 0.046,
    maxGradient: 0.14,
    terrainStyle: 'undulated',
    undulationFrequency: 4.2,
    undulationAmplitude: 26.0,
    seed: 589,
    roadType: 'sterrato',
  },
  {
    id: 'std-5',
    name: 'Colle Pinzuto Kicker',
    startKm: 31.0,
    endKm: 36.0,
    category: 'cat3',
    description: '5.0km steep gravel pitch (+4.0% avg). Puncheurs launch decisive split moves over the crest.',
    avgGradient: 0.04,
    maxGradient: 0.11,
    terrainStyle: 'undulated',
    undulationFrequency: 3.0,
    undulationAmplitude: 18.0,
    seed: 622,
    roadType: 'sterrato',
  },
  {
    id: 'std-6',
    name: 'Via Santa Caterina to Siena',
    startKm: 36.0,
    endKm: 38.0,
    category: 'sprint',
    description: '2.0km historic finish: narrow medieval stone alley climbing at a brutal 12.0% (peaking at 16%) into Piazza del Campo!',
    avgGradient: 0.12,
    maxGradient: 0.16,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
];

export const STRADE_ROUTE: CourseRoute = {
  id: 'strade-stage',
  name: 'Strade Bianche (38.0km)',
  description: '8km Tarmac -> 9km Sterrato 1 -> 6km Valley -> 8km Monte Sante Marie -> 5km Colle Pinzuto -> 2km @ 12% Siena Finish',
  totalDistanceKm: 38.0,
  totalAscentMeters: 890,
  maxGradient: 0.16,
  sectors: STRADE_SECTORS,
  isCustom: false,
  theme: 'strade',
};

/**
 * Built-in Preset 5: Alpe d'Huez HC Summit (44.0km)
 * Crisp alpine blue sky, towering snow-capped peaks, alpine pine forests, chalets, and 21 hairpin switchbacks up to HC summit finish.
 */
export const ALPINE_SECTORS: CourseSector[] = [
  {
    id: 'alp-1',
    name: "Bourg d'Oisans Valley",
    startKm: 0.0,
    endKm: 12.0,
    description: '12.0km flat valley run along the Romanche river (+0.4%). Climbers tuck into the wheels to save every Joule of W\'.',
    avgGradient: 0.004,
    maxGradient: 0.015,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'alp-2',
    name: 'Lower Hairpins 21 to 14',
    startKm: 12.0,
    endKm: 20.0,
    category: 'hc',
    description: '8.0km HC mountain climb through dense pine forest. The steepest ramps of the Alpe: 8.8% sustained gradient!',
    avgGradient: 0.088,
    maxGradient: 0.115,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'alp-3',
    name: 'Huez Alpine Pastures (Turns 13 to 7)',
    startKm: 20.0,
    endKm: 28.0,
    category: 'hc',
    description: '8.0km sustained climbing past timber chalets (+8.1% avg). Pure climbing power-to-weight separates the leaders.',
    avgGradient: 0.081,
    maxGradient: 0.10,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'alp-4',
    name: 'Upper Switchbacks (Turns 6 to 1)',
    startKm: 28.0,
    endKm: 36.0,
    category: 'hc',
    description: '8.0km above the tree line among rocky crags and snow patches (+8.4% avg). Thin air and lactic burn!',
    avgGradient: 0.084,
    maxGradient: 0.11,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'alp-5',
    name: 'Alpe d\'Huez Resort Boulevard',
    startKm: 36.0,
    endKm: 40.0,
    description: '4.0km ski resort false-flat (+3.5% avg). Surviving climbers recover briefly and prepare for the final summit ramp.',
    avgGradient: 0.035,
    maxGradient: 0.06,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'alp-6',
    name: 'HC Summit Finish Ramp',
    startKm: 40.0,
    endKm: 44.0,
    category: 'hc',
    description: '4.0km summit finale climbing at 9.2% directly into the ski station finish arch (1,860m altitude)!',
    avgGradient: 0.092,
    maxGradient: 0.12,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
];

export const ALPINE_ROUTE: CourseRoute = {
  id: 'alpine-stage',
  name: 'Alpe d\'Huez HC Summit (44.0km)',
  description: '12km Valley -> 8km @ 8.8% Lower Hairpins -> 8km @ 8.1% Pastures -> 8km @ 8.4% Upper Crags -> 4km Resort -> 4km @ 9.2% Summit',
  totalDistanceKm: 44.0,
  totalAscentMeters: 2280,
  maxGradient: 0.12,
  sectors: ALPINE_SECTORS,
  isCustom: false,
  theme: 'alpine',
};

/**
 * Built-in Preset 6: Milan-Sanremo Classicissima (46.0km)
 * Mediterranean azure sky, sparkling blue ocean, seaside palm trees, cliff villas, and decisive Cipressa & Poggio attack ramps.
 */
export const COASTAL_SECTORS: CourseSector[] = [
  {
    id: 'cst-1',
    name: 'Riviera Coastal Highway',
    startKm: 0.0,
    endKm: 16.0,
    description: '16.0km fast, sun-drenched coastal highway along the azure Mediterranean. Smooth sea breeze and high speed pacelines.',
    avgGradient: 0.0,
    maxGradient: 0.015,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'cst-2',
    name: 'Capo Berta Rolling Headlands',
    startKm: 16.0,
    endKm: 24.0,
    category: 'cat4',
    description: '8.0km rolling headlands rising above coastal cliffs (+2.4% avg). Rolling undulations test group harmony.',
    avgGradient: 0.024,
    maxGradient: 0.05,
    terrainStyle: 'undulated',
    undulationFrequency: 3.2,
    undulationAmplitude: 18.0,
    seed: 198,
    roadType: 'tarmac',
  },
  {
    id: 'cst-3',
    name: 'Cipressa Ascent',
    startKm: 24.0,
    endKm: 30.0,
    category: 'cat2',
    description: '6.0km sustained climb past olive terraces (+4.8% avg with 9% ramp). Puncheurs and rouleurs turn the screw!',
    avgGradient: 0.048,
    maxGradient: 0.09,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'cst-4',
    name: 'Cipressa Descent & Sea Road',
    startKm: 30.0,
    endKm: 37.0,
    description: '7.0km technical cliffside descent (-4.8%) down to the seaside boulevard. Super-tuck and aerodynamic bravado!',
    avgGradient: -0.048,
    maxGradient: -0.08,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'cst-5',
    name: 'Il Poggio di Sanremo',
    startKm: 37.0,
    endKm: 41.5,
    category: 'cat3',
    description: '4.5km explosive launchpad (+5.2% avg, max 8% at the phone booth crest). The most famous attack spot in cycling history!',
    avgGradient: 0.052,
    maxGradient: 0.08,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
  {
    id: 'cst-6',
    name: 'Poggio Plunge & Via Roma Sprint',
    startKm: 41.5,
    endKm: 46.0,
    category: 'sprint',
    description: '4.5km daredevil descent into Sanremo and 1.5km screaming flat sprint down Via Roma to the historic finish banner!',
    avgGradient: -0.038,
    maxGradient: -0.07,
    terrainStyle: 'steady',
    roadType: 'tarmac',
  },
];

export const COASTAL_ROUTE: CourseRoute = {
  id: 'coastal-stage',
  name: 'Milan-Sanremo (46.0km)',
  description: '16km Riviera -> 8km Headlands -> 6km @ 4.8% Cipressa -> 7km Descent -> 4.5km @ 5.2% Il Poggio -> 4.5km Via Roma Sprint',
  totalDistanceKm: 46.0,
  totalAscentMeters: 675,
  maxGradient: 0.09,
  sectors: COASTAL_SECTORS,
  isCustom: false,
  theme: 'coastal',
};

/**
 * Legacy arcade demo presets are removed from the live game UI.
 * Individual route objects above remain exported solely as deterministic physics unit-test fixtures.
 */
export const PRESET_ROUTES: CourseRoute[] = [];

// Global active route (defaults to CLASSIC_ROUTE for deterministic unit tests; App.tsx sets DEFAULT_GPX_ROUTES[0] on UI mount)
let currentActiveRoute: CourseRoute = CLASSIC_ROUTE;
export let COURSE_SECTORS: CourseSector[] = currentActiveRoute.sectors;
TRACK_TOTAL_DISTANCE_KM = currentActiveRoute.totalDistanceKm;
TRACK_TOTAL_DISTANCE_METERS = currentActiveRoute.totalDistanceKm * 1000;


export function getActiveRoute(): CourseRoute {
  return currentActiveRoute;
}

export function isValidCourseRoute(route: unknown): route is CourseRoute {
  if (!route || typeof route !== 'object') return false;
  const candidate = route as Partial<CourseRoute>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) return false;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return false;
  if (
    typeof candidate.totalDistanceKm !== 'number' ||
    !Number.isFinite(candidate.totalDistanceKm) ||
    candidate.totalDistanceKm <= 0
  ) {
    return false;
  }
  if (!Array.isArray(candidate.sectors) || candidate.sectors.length === 0) {
    return false;
  }
  return candidate.sectors.every(
    (s) =>
      Boolean(s) &&
      typeof s.id === 'string' &&
      typeof s.startKm === 'number' &&
      Number.isFinite(s.startKm) &&
      typeof s.endKm === 'number' &&
      Number.isFinite(s.endKm) &&
      typeof s.avgGradient === 'number' &&
      Number.isFinite(s.avgGradient)
  );
}

export function setActiveRoute(route: CourseRoute): void {
  const safeRoute = isValidCourseRoute(route) ? route : CLASSIC_ROUTE;
  currentActiveRoute = safeRoute;
  COURSE_SECTORS = safeRoute.sectors;
  TRACK_TOTAL_DISTANCE_KM = safeRoute.totalDistanceKm;
  TRACK_TOTAL_DISTANCE_METERS = safeRoute.totalDistanceKm * 1000;
}

/**
 * Re-computes cumulative start/end distances and total metrics for any custom sectors
 */
export function buildRouteFromSectors(
  id: string,
  name: string,
  descriptionOrSectors: string | Array<any>,
  maybeSectors?: Array<any>
): CourseRoute {
  const description = typeof descriptionOrSectors === 'string' ? descriptionOrSectors : 'Custom user-designed course';
  const rawSectors: Array<any> = Array.isArray(descriptionOrSectors) ? descriptionOrSectors : (maybeSectors || []);
  let accumKm = 0.0;
  const sectors: CourseSector[] = [];
  let totalAscent = 0;
  let maxGrade = 0;

  for (let i = 0; i < rawSectors.length; i++) {
    const raw = rawSectors[i];
    const lenKm = raw.lengthKm ?? (raw.distanceMeters ? raw.distanceMeters / 1000 : (raw.endKm !== undefined && raw.startKm !== undefined) ? raw.endKm - raw.startKm : 5.0);
    const len = Math.max(0.5, Math.round(lenKm * 10) / 10);
    const startKm = Math.round(accumKm * 10) / 10;
    const endKm = Math.round((accumKm + len) * 10) / 10;
    accumKm = endKm;

    const rawGrade = raw.avgGradient ?? raw.averageGradient ?? 0.0;
    const grade = Math.max(-0.14, Math.min(0.16, Math.round(rawGrade * 1000) / 1000));
    const isUndulated = raw.terrainStyle === 'undulated';
    const maxG = raw.maxGradient !== undefined ? raw.maxGradient : isUndulated ? Math.abs(grade) + 0.03 : Math.abs(grade);

    if (maxG > maxGrade) maxGrade = maxG;

    // Estimate ascent: baseline elevation gain + positive ripples
    const verticalMeters = len * 1000 * grade;
    if (verticalMeters > 0) totalAscent += verticalMeters;
    if (isUndulated) {
      const ripples = (raw.undulationFrequency || 3.0) * len;
      totalAscent += ripples * (raw.undulationAmplitude || 18.0) * 0.45;
    }

    // Auto-categorize if not provided
    let cat = raw.category;
    if (!cat) {
      if (i === rawSectors.length - 1 && grade >= 0.05) {
        cat = 'sprint';
      } else if (grade >= 0.08 && len >= 6.0) {
        cat = 'hc';
      } else if (grade >= 0.07 && len >= 4.0) {
        cat = 'cat1';
      } else if (grade >= 0.06 && len >= 2.5) {
        cat = 'cat2';
      } else if (grade >= 0.04 && len >= 1.5) {
        cat = 'cat3';
      } else if (grade >= 0.03 && len >= 1.0) {
        cat = 'cat4';
      }
    }

    sectors.push({
      id: raw.id || `sector-${i + 1}`,
      name: raw.name || `Sector ${i + 1}`,
      startKm,
      endKm,
      avgGradient: grade,
      maxGradient: Math.round(maxG * 1000) / 1000,
      terrainStyle: raw.terrainStyle || 'undulated', // Default to procedural undulated hills
      undulationFrequency: raw.undulationFrequency || 3.0,
      undulationAmplitude: raw.undulationAmplitude || 18.0,
      seed: raw.seed !== undefined ? raw.seed : Math.floor(Math.random() * 10000),
      roadType: raw.roadType || 'tarmac',
      theme: raw.theme,
      description: raw.description || `${len}km segment @ ${(grade * 100).toFixed(1)}% grade`,
      category: cat,
    });
  }

  // Derive default theme from sectors if not provided
  const dominantTheme = sectors.find((s) => s.theme)?.theme;

  return {
    id,
    name,
    description,
    totalDistanceKm: Math.round(accumKm * 10) / 10,
    totalAscentMeters: Math.round(totalAscent),
    maxGradient: Math.round(maxGrade * 1000) / 1000,
    sectors,
    isCustom: true,
    theme: dominantTheme,
  };
}

/**
 * Calculates precomputed base entry elevations for all sectors in a route
 * to guarantee continuous 0-step profile transitions.
 */
function getSectorEntryElevations(route: CourseRoute): number[] {
  const entryElevations: number[] = [DEFAULT_BASE_ELEVATION];
  let curEle = DEFAULT_BASE_ELEVATION;
  const sectors = Array.isArray(route?.sectors) ? route.sectors : [];

  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const sectorLengthMeters = ((s.endKm ?? 0) - (s.startKm ?? 0)) * 1000;
    curEle += sectorLengthMeters * (s.avgGradient ?? 0);
    entryElevations.push(curEle);
  }

  return entryElevations;
}

/**
 * Continuous spline elevation formula supporting dynamic routes & procedural noise hills
 */
function wrapPostFinishLoopDistanceM(distanceMeters: number, active: CourseRoute): number {
  const totalMeters = active.totalDistanceKm * 1000;
  if (!active.isLoop || totalMeters <= 1 || distanceMeters <= totalMeters) {
    return distanceMeters;
  }
  const lapMeters =
    typeof active.singleLapDistanceKm === 'number' && active.singleLapDistanceKm > 0
      ? Math.min(totalMeters, active.singleLapDistanceKm * 1000)
      : totalMeters;
  const excess = distanceMeters - totalMeters;
  return ((excess % lapMeters) + lapMeters) % lapMeters;
}

export function getElevationAtDistance(distanceMeters: number, route?: CourseRoute): number {
  const active = isValidCourseRoute(route) ? route : currentActiveRoute;
  const effDistM = wrapPostFinishLoopDistanceM(distanceMeters, active);
  const km = Math.max(0, Math.min(active.totalDistanceKm, effDistM / 1000));

  // If active route is GPX-backed with direct smoothed profile points, evaluate C1 Cubic Hermite smoothed elevation!
  if (active.gpxProfile?.points && active.gpxProfile.points.length > 1) {
    const pts = active.gpxProfile.points;
    const n = pts.length;
    const totalKm = pts[n - 1].distanceKm;
    if (km <= pts[0].distanceKm) return pts[0].smoothedElevationM;
    if (km >= totalKm) return pts[n - 1].smoothedElevationM;

    // Fast indexed lookup + binary search refinement
    let low = 0;
    let high = n - 1;
    const guess = Math.floor((km / (totalKm || 1)) * (n - 1));
    if (guess > 0 && guess < n - 1) {
      if (pts[guess].distanceKm <= km && pts[guess + 1].distanceKm >= km) {
        low = guess;
        high = guess + 1;
      }
    }
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (pts[mid].distanceKm <= km) {
        low = mid;
      } else {
        high = mid;
      }
    }
    const p0 = pts[low];
    const p1 = pts[high];
    const spanKm = p1.distanceKm - p0.distanceKm;
    if (spanKm <= 0.00001) return p0.smoothedElevationM;

    const t = Math.max(0, Math.min(1, (km - p0.distanceKm) / spanKm));
    const y0 = p0.smoothedElevationM;
    const y1 = p1.smoothedElevationM;
    const spanM = spanKm * 1000;
    const secantSlope = (y1 - y0) / spanM;

    // C1 central-difference slopes at knots low and high (m/m)
    let m0 = secantSlope;
    if (low > 0) {
      const pPrev = pts[low - 1];
      const dSpanM = (p1.distanceKm - pPrev.distanceKm) * 1000;
      if (dSpanM > 1e-3) {
        m0 = (y1 - pPrev.smoothedElevationM) / dSpanM;
      }
    }
    let m1 = secantSlope;
    if (high < n - 1) {
      const pNext = pts[high + 1];
      const dSpanM = (pNext.distanceKm - p0.distanceKm) * 1000;
      if (dSpanM > 1e-3) {
        m1 = (pNext.smoothedElevationM - y0) / dSpanM;
      }
    }

    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    return h00 * y0 + h10 * (m0 * spanM) + h01 * y1 + h11 * (m1 * spanM);
  }

  // If classic route, continuous analytical profile with parabolic vertical curves at grade transitions
  if (active.id === 'classic-stage') {
    const baseEle = 150.0;
    const distM = km * 1000;
    if (distM <= 15000.0) return baseEle;

    // Sector 2: Rolling Meadows (15 to 25km) with sinusoidal waves starting and ending at baseEle
    if (distM <= 25000.0) {
      const progress = (distM - 15000.0) / 10000.0;
      const roller = 20.0 * Math.sin(progress * Math.PI * 6);
      return baseEle + roller;
    }

    // Sector 3: Cat 2 Col Climb (25 to 29km) with smooth vertical crest curve at summit (apex 470.0m)
    if (distM <= 29000.0) {
      if (distM >= 28950.0) {
        // Parabolic summit crest curve within 50m of apex (apex strictly at 470.0m)
        const d = 29000.0 - distM;
        return 470.0 - (0.08 / 100.0) * (d * d);
      }
      // Straight climb matching curve elevation and slope at 28950m
      const climbSlope = 318.0 / 3950.0; // ~0.0805
      return 150.0 + (distM - 25000.0) * climbSlope;
    }

    // Sector 4: Alpine Descent (29 to 33km) with smooth summit crest and bottom sag curve
    if (distM <= 33000.0) {
      if (distM <= 29050.0) {
        // Initial descent crest curve matching summit apex
        const d = distM - 29000.0;
        return 470.0 - (0.08 / 100.0) * (d * d);
      }
      if (distM >= 32950.0) {
        // Sag curve smoothly transitioning into flat valley floor (150.0m)
        const d = 33000.0 - distM;
        return baseEle + (0.08 / 100.0) * (d * d);
      }
      // Main descent slope
      const descentSlope = 316.0 / 3900.0; // ~0.0810
      return 468.0 - (distM - 29050.0) * descentSlope;
    }

    // Sector 5 & 6: Valley Flat & Finishing Approach (33 to 48km)
    if (distM <= 48000.0) return baseEle;

    // Sector 7: Mur Sprint Finish (48 to 48.5km) with smooth vertical sag curve entry
    if (distM <= 48040.0) {
      const d = distM - 48000.0;
      return baseEle + (0.10 / 80.0) * (d * d);
    }
    return 152.0 + (distM - 48040.0) * 0.10;
  }

  // Dynamic continuous sector spline
  const entryElevations = getSectorEntryElevations(active);
  const sectors = active.sectors;

  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const isLast = i === sectors.length - 1;

    if (km >= s.startKm && (km < s.endKm || (isLast && km <= s.endKm))) {
      const sectorBaseEntry = entryElevations[i];
      const distInSectorMeters = (km - s.startKm) * 1000;
      const sectorLengthKm = Math.max(0.1, s.endKm - s.startKm);
      let ele = sectorBaseEntry + distInSectorMeters * s.avgGradient;

      if (s.terrainStyle === 'undulated') {
        const progress = Math.max(0, Math.min(1.0, (km - s.startKm) / sectorLengthKm));
        // Boundary windowing (smooth zero at both ends)
        const window = Math.sin(progress * Math.PI);
        const freq = s.undulationFrequency || 3.0;
        const amp = s.undulationAmplitude || 18.0;

        // Procedural multi-harmonic sinusoidal noise hills with seed support
        let wave1: number;
        let wave2: number;
        let wave3: number;

        if (s.seed !== undefined && s.seed !== 0) {
          const seed = s.seed;
          const phase1 = ((seed * 1.6180339887) % 1) * Math.PI * 2;
          const phase2 = (((seed + 7) * 2.718281828) % 1) * Math.PI * 2 + 1.1;
          const phase3 = (((seed + 19) * 3.14159265) % 1) * Math.PI * 2 + 2.4;
          const harm2 = 2.1 + (((seed + 3) * 0.432) % 0.6);
          const harm3 = 4.5 + (((seed + 11) * 0.781) % 0.8);
          wave1 = 0.68 * Math.sin(progress * freq * Math.PI * 2 + phase1);
          wave2 = 0.24 * Math.sin(progress * freq * harm2 * Math.PI * 2 + phase2);
          wave3 = 0.08 * Math.sin(progress * freq * harm3 * Math.PI * 2 + phase3);
        } else {
          // Standard baseline harmonic wave
          wave1 = 0.70 * Math.sin(progress * freq * Math.PI * 2);
          wave2 = 0.22 * Math.sin(progress * freq * 2.3 * Math.PI * 2 + 1.1);
          wave3 = 0.08 * Math.sin(progress * freq * 4.9 * Math.PI * 2 + 2.4);
        }

        const undulationM = amp * window * (wave1 + wave2 + wave3);
        ele += undulationM;
      }

      return ele;
    }
  }

  return entryElevations[entryElevations.length - 1];
}

/**
 * Calculates road gradient (rise over run) at distance.
 * Returns decimal grade (e.g. 0.08 = 8% incline, -0.08 = -8% decline).
 * For GPX tracks, evaluates a centered 40m tangent on the C1-smooth, grade-rate-clamped profile.
 */
export function getGradientAtDistance(distanceMeters: number, route?: CourseRoute): number {
  const active = route || currentActiveRoute;
  const totalMeters = active.totalDistanceKm * 1000;
  const effDistM = wrapPostFinishLoopDistanceM(distanceMeters, active);

  if (active.gpxProfile?.points && active.gpxProfile.points.length > 1) {
    const halfWin = 20;
    const d1 = Math.max(0, effDistM - halfWin);
    const d2 = Math.min(totalMeters, effDistM + halfWin);
    const delta = d2 - d1;
    if (delta > 2) {
      const e1 = getElevationAtDistance(d1, active);
      const e2 = getElevationAtDistance(d2, active);
      const grade = (e2 - e1) / delta;
      return Math.max(-0.20, Math.min(0.22, Math.round(grade * 10000) / 10000));
    }
  }

  const delta = 20; // 40-meter baseline for smooth gradient transitions
  const e1 = getElevationAtDistance(Math.max(0, effDistM - delta), active);
  const e2 = getElevationAtDistance(Math.min(totalMeters, effDistM + delta), active);
  const grade = (e2 - e1) / (2 * delta);
  // Clamp realistic road gradient between -0.14 (-14%) and +0.16 (+16%)
  return Math.max(-0.14, Math.min(0.16, grade));
}

/**
 * Returns current sector for distance
 */
export function getSectorAtDistance(distanceMeters: number, route?: CourseRoute): CourseSector {
  const active = route || currentActiveRoute;
  const sectors =
    Array.isArray(active?.sectors) && active.sectors.length > 0
      ? active.sectors
      : CLASSIC_SECTORS;
  const effDistM = wrapPostFinishLoopDistanceM(distanceMeters, active);
  const km = effDistM / 1000;
  for (const sector of sectors) {
    if (km >= sector.startKm && km <= sector.endKm) {
      return sector;
    }
  }
  return sectors[sectors.length - 1] || CLASSIC_SECTORS[0];
}

/**
 * Pre-computes smooth elevation profile array for SVG rendering and scrubbing
 */
export function generateElevationProfile(
  routeOrSamples?: CourseRoute | number,
  samplesCount = 240
): Array<{
  distanceKm: number;
  elevationM: number;
  gradient: number;
  sectorId: string;
}> {
  let route: CourseRoute = currentActiveRoute;
  let samples = samplesCount;

  if (typeof routeOrSamples === 'object' && routeOrSamples !== null) {
    route = routeOrSamples;
  } else if (typeof routeOrSamples === 'number') {
    samples = routeOrSamples;
  }

  const totalDistMeters = route.totalDistanceKm * 1000;
  const points = [];
  const step = totalDistMeters / samples;

  for (let i = 0; i <= samples; i++) {
    const d = i * step;
    const distanceKm = d / 1000;
    const elevationM = getElevationAtDistance(d, route);
    const gradient = getGradientAtDistance(d, route);
    const sector = getSectorAtDistance(d, route);

    points.push({
      distanceKm: Math.round(distanceKm * 100) / 100,
      elevationM,
      gradient: Math.round(gradient * 1000) / 1000,
      sectorId: sector.id,
    });
  }

  return points;
}

export interface SectorZoomRange {
  startKm: number;
  endKm: number;
  prevSector: CourseSector | null;
  currentSector: CourseSector | null;
  nextSector: CourseSector | null;
}

/**
 * Computes the km range spanning the previous sector, current sector, and next sector
 * for the zoomed elevation profile view.
 */
export function computeSectorZoomRange(
  sectors: CourseSector[],
  activeSectorId: string,
  totalDistanceKm: number
): SectorZoomRange {
  const safeTotalKm = Math.max(0.2, totalDistanceKm);
  if (!sectors || sectors.length === 0) {
    return {
      startKm: 0,
      endKm: safeTotalKm,
      prevSector: null,
      currentSector: null,
      nextSector: null,
    };
  }

  const matchedIdx = sectors.findIndex((s) => s.id === activeSectorId);
  const idx = matchedIdx >= 0 ? matchedIdx : 0;
  const prevSector = idx > 0 ? sectors[idx - 1] : null;
  const currentSector = sectors[idx];
  const nextSector = idx < sectors.length - 1 ? sectors[idx + 1] : null;

  const startKm = Math.max(0, (prevSector ?? currentSector).startKm);
  const endKm = Math.min(safeTotalKm, (nextSector ?? currentSector).endKm);

  if (endKm - startKm < 0.2) {
    return {
      startKm: 0,
      endKm: safeTotalKm,
      prevSector,
      currentSector,
      nextSector,
    };
  }

  return {
    startKm,
    endKm,
    prevSector,
    currentSector,
    nextSector,
  };
}

export interface RollingProfileZoomRange {
  startKm: number;
  endKm: number;
}

/**
 * Computes a rolling elevation profile window centered around the player with
 * `lookbackKm` behind (default 2 km) and `lookaheadKm` ahead (default 3 km).
 * Near the start or finish, the window clamps to `[0, totalDistanceKm]` while
 * preserving the full 5 km span (or the entire course on routes <= 5 km).
 */
export function computeRollingProfileZoomRange(
  playerKm: number,
  totalDistanceKm: number,
  lookbackKm = 2,
  lookaheadKm = 3
): RollingProfileZoomRange {
  const safeTotalKm = Math.max(0.2, Number.isFinite(totalDistanceKm) ? totalDistanceKm : 0.2);
  const safeLookback = Math.max(0, Number.isFinite(lookbackKm) ? lookbackKm : 2);
  const safeLookahead = Math.max(0, Number.isFinite(lookaheadKm) ? lookaheadKm : 3);
  const targetSpanKm = Math.max(0.2, safeLookback + safeLookahead);

  if (safeTotalKm <= targetSpanKm) {
    return { startKm: 0, endKm: safeTotalKm };
  }

  const clampedPlayerKm = Math.max(0, Math.min(safeTotalKm, Number.isFinite(playerKm) ? playerKm : 0));
  let startKm = clampedPlayerKm - safeLookback;
  let endKm = clampedPlayerKm + safeLookahead;

  if (startKm < 0) {
    startKm = 0;
    endKm = targetSpanKm;
  } else if (endKm > safeTotalKm) {
    endKm = safeTotalKm;
    startKm = safeTotalKm - targetSpanKm;
  }

  return { startKm, endKm };
}

/**
 * Pre-computes smooth elevation profile points within a specific [startKm, endKm] window
 * so zoomed-in sector views retain crisp terrain resolution.
 */
export function generateElevationProfileRange(
  route: CourseRoute,
  startKm: number,
  endKm: number,
  samplesCount = 180
): Array<{
  distanceKm: number;
  elevationM: number;
  gradient: number;
  sectorId: string;
}> {
  const maxRouteKm = Math.max(0.2, route.totalDistanceKm || TRACK_TOTAL_DISTANCE_KM);
  const clampedStartKm = Math.max(0, Math.min(maxRouteKm, startKm));
  const clampedEndKm = Math.max(clampedStartKm + 0.05, Math.min(maxRouteKm, endKm));
  const startMeters = clampedStartKm * 1000;
  const spanMeters = (clampedEndKm - clampedStartKm) * 1000;
  const safeSamples = Math.max(10, samplesCount);
  const step = spanMeters / safeSamples;
  const points = [];

  for (let i = 0; i <= safeSamples; i++) {
    const d = startMeters + i * step;
    const distanceKm = d / 1000;
    const elevationM = getElevationAtDistance(d, route);
    const gradient = getGradientAtDistance(d, route);
    const sector = getSectorAtDistance(d, route);

    points.push({
      distanceKm: Math.round(distanceKm * 1000) / 1000,
      elevationM,
      gradient: Math.round(gradient * 1000) / 1000,
      sectorId: sector.id,
    });
  }

  return points;
}

export interface CourseElevationBounds {
  minElev: number;
  maxElev: number;
  rawMinElev: number;
  rawMaxElev: number;
  elevSpan: number;
}

export const MIN_COURSE_ELEVATION_RANGE_M = 100;

const courseElevationBoundsCache = new WeakMap<CourseRoute, CourseElevationBounds>();

/**
 * Calculates normalized course elevation bounds [minElev, maxElev] from the loaded course/GPX data,
 * enforcing a fallback minimum range of 100m so flat courses do not over-react vertically.
 */
export function getCourseElevationBounds(route?: CourseRoute): CourseElevationBounds {
  const active = route || currentActiveRoute;
  if (active && courseElevationBoundsCache.has(active)) {
    return courseElevationBoundsCache.get(active)!;
  }

  let rawMin = Infinity;
  let rawMax = -Infinity;

  const gpxPoints = active?.gpxProfile?.points;
  if (Array.isArray(gpxPoints) && gpxPoints.length >= 2) {
    for (const pt of gpxPoints) {
      const elev = Number.isFinite(pt.smoothedElevationM) ? pt.smoothedElevationM : pt.rawElevationM;
      if (Number.isFinite(elev)) {
        if (elev < rawMin) rawMin = elev;
        if (elev > rawMax) rawMax = elev;
      }
    }
  }

  // Also sample getElevationAtDistance across the route (handles sector-based presets & any GPX edge points)
  const totalMeters = Math.max(100, (active?.totalDistanceKm || TRACK_TOTAL_DISTANCE_KM) * 1000);
  const sampleCount = 240;
  for (let i = 0; i <= sampleCount; i++) {
    const d = (i / sampleCount) * totalMeters;
    const elev = getElevationAtDistance(d, active);
    if (Number.isFinite(elev)) {
      if (elev < rawMin) rawMin = elev;
      if (elev > rawMax) rawMax = elev;
    }
  }

  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    rawMin = 0;
    rawMax = MIN_COURSE_ELEVATION_RANGE_M;
  }

  const rawSpan = Math.max(0, rawMax - rawMin);
  const elevSpan = Math.max(MIN_COURSE_ELEVATION_RANGE_M, rawSpan);
  const minElev = rawMin;
  const maxElev = rawMin + elevSpan;

  const bounds: CourseElevationBounds = {
    minElev,
    maxElev,
    rawMinElev: rawMin,
    rawMaxElev: rawMax,
    elevSpan,
  };

  if (active) {
    courseElevationBoundsCache.set(active, bounds);
  }
  return bounds;
}

/**
 * Computes the normalized target elevation ratio in [0.0, 1.0] (0.0 at lowest point, 1.0 at highest point),
 * respecting the 100m minimum elevation range fallback.
 */
export function computeTargetElevRatio(
  currentElevationM: number,
  routeOrBounds?: CourseRoute | Pick<CourseElevationBounds, 'minElev' | 'maxElev'>
): number {
  if (!Number.isFinite(currentElevationM)) return 0;
  const bounds =
    routeOrBounds && 'minElev' in routeOrBounds && 'maxElev' in routeOrBounds
      ? routeOrBounds
      : getCourseElevationBounds(routeOrBounds as CourseRoute | undefined);
  const span = Math.max(MIN_COURSE_ELEVATION_RANGE_M, bounds.maxElev - bounds.minElev);
  const raw = (currentElevationM - bounds.minElev) / span;
  return Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0));
}

/**
 * Locks camera distance at the finish line once the active/viewed rider finishes
 * so the viewport remains stationary to watch the rest of the field cross the line.
 */
export function computeRaceCameraDistance(
  activeRider: { distance: number; hasFinished?: boolean } | undefined,
  finishLineDistanceMeters: number
): number {
  if (!activeRider) return 0;
  if (activeRider.hasFinished || activeRider.distance >= finishLineDistanceMeters) {
    return finishLineDistanceMeters;
  }
  return activeRider.distance;
}



