#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ROSTER_FILES = [
  {
    label: "Men's WorldTour (src/game/rosterData.ts)",
    relPath: 'src/game/rosterData.ts',
    absPath: path.join(ROOT_DIR, 'src/game/rosterData.ts'),
  },
  {
    label: "Women's WorldTour (src/game/womensRosterData.ts)",
    relPath: 'src/game/womensRosterData.ts',
    absPath: path.join(ROOT_DIR, 'src/game/womensRosterData.ts'),
  },
];

const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const USER_AGENT =
  'VeloPixelRiderHeightLookup/1.0 (https://aistudio.google.com; pro-cycling-roster-height-lookup)';
const BATCH_SIZE = 40;
const BATCH_DELAY_MS = 500;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAccents(str) {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/ø/g, 'o')
    .replace(/Ø/g, 'O')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/ß/g, 'ss')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Mirrors estimateRiderHeightCm in src/game/riderPhysique.ts:
 * - climber / kom -> target BMI 19.6
 * - sprinter / classics / tt -> target BMI 22.6
 * - gc / puncheur / allrounder -> target BMI 20.9
 * Clamped to [160, 200].
 */
function estimateRiderHeightCm(weightKg, archetypeOrRole = '') {
  const safeWeightKg =
    typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg > 0
      ? weightKg
      : 68;

  const rawRole = String(archetypeOrRole || '').trim().toLowerCase();
  const primaryRole = rawRole.split(/[\/,|]+/)[0]?.trim() ?? rawRole;

  let targetBmi = 20.9;
  if (
    primaryRole.includes('climber') ||
    primaryRole === 'kom' ||
    rawRole === 'climber' ||
    rawRole === 'kom'
  ) {
    targetBmi = 19.6;
  } else if (
    primaryRole.includes('sprinter') ||
    primaryRole.includes('classics') ||
    primaryRole === 'tt' ||
    primaryRole.includes('time-trial') ||
    primaryRole.includes('time trial') ||
    primaryRole.includes('rouleur')
  ) {
    targetBmi = 22.6;
  } else if (
    primaryRole.includes('gc') ||
    primaryRole.includes('puncheur') ||
    primaryRole.includes('allrounder') ||
    primaryRole.includes('all-rounder')
  ) {
    targetBmi = 20.9;
  } else if (rawRole.includes('climber') || rawRole.includes('kom')) {
    targetBmi = 19.6;
  } else if (
    rawRole.includes('sprinter') ||
    rawRole.includes('classics') ||
    rawRole.includes('time-trial') ||
    rawRole.includes('rouleur')
  ) {
    targetBmi = 22.6;
  }

  const estimatedCm = Math.round(Math.sqrt(safeWeightKg / targetBmi) * 100);
  return Math.max(160, Math.min(200, estimatedCm));
}

function normalizeHeightValue(rawVal) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return null;
  const cm = num < 3 ? Math.round(num * 100) : Math.round(num);
  if (cm >= 150 && cm <= 215) {
    return cm;
  }
  return null;
}

/**
 * Extracts all rider object blocks from a roster TypeScript file.
 */
function parseRidersFromSource(sourceText) {
  const riderBlockRegex =
    /\{\s*"id":\s*"([^"]+)",\s*"name":\s*"([^"]+)",\s*"team":\s*"([^"]+)",\s*"nationality":\s*"([^"]+)",\s*"dob":\s*"([^"]+)",\s*"age":\s*(\d+),\s*"phenotype":\s*"([^"]+)",\s*"criticalPower":\s*(\d+(?:\.\d+)?),\s*"weightKg":\s*(\d+(?:\.\d+)?)(?:,\s*"heightCm":\s*(\d+(?:\.\d+)?))?\s*\}/g;

  const riders = [];
  let match;
  while ((match = riderBlockRegex.exec(sourceText)) !== null) {
    riders.push({
      id: match[1],
      name: match[2],
      team: match[3],
      nationality: match[4],
      dob: match[5],
      age: Number(match[6]),
      phenotype: match[7],
      criticalPower: Number(match[8]),
      weightKg: Number(match[9]),
    });
  }
  return riders;
}

function escapeSparqlString(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function runSparqlQuery(query, attempt = 1) {
  const url = `${SPARQL_ENDPOINT}?query=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/sparql-results+json',
      'User-Agent': USER_AGENT,
    },
  });

  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(1200 * attempt);
      return runSparqlQuery(query, attempt + 1);
    }
    throw new Error(`Wikidata SPARQL HTTP ${res.status}: ${await res.text()}`);
  }

  return res.json();
}

/**
 * Queries Wikidata for a batch of ~40 riders using VALUES on rdfs:label (plus skos:altLabel)
 * in @en and @mul for both original and accent-stripped names where wdt:P106 wd:Q2309784.
 */
async function queryWikidataBatch(riderBatch, langTags = ['en', 'mul']) {
  const candidateMap = new Map(); // normalized lower name -> Set of rider names
  const valuesLiterals = new Set();

  for (const r of riderBatch) {
    const rawName = r.name.trim();
    const asciiName = stripAccents(rawName);
    const variants = new Set([rawName, asciiName]);

    for (const v of variants) {
      const key = stripAccents(v).toLowerCase();
      if (!candidateMap.has(key)) candidateMap.set(key, new Set());
      candidateMap.get(key).add(rawName);

      for (const lang of langTags) {
        valuesLiterals.add(`"${escapeSparqlString(v)}"@${lang}`);
      }
    }
  }

  const valuesClause = Array.from(valuesLiterals).join(' ');
  const sparql = `
SELECT DISTINCT ?label ?height WHERE {
  VALUES ?label { ${valuesClause} }
  ?item (rdfs:label|skos:altLabel) ?label ;
        wdt:P106 wd:Q2309784 ;
        wdt:P2048 ?height .
}`;

  const data = await runSparqlQuery(sparql);
  const bindings = data?.results?.bindings ?? [];
  const foundHeightsByRiderName = new Map();

  for (const b of bindings) {
    const labelStr = b?.label?.value;
    const rawHeight = b?.height?.value;
    if (!labelStr || rawHeight === undefined) continue;

    const cm = normalizeHeightValue(rawHeight);
    if (cm === null) continue;

    const key = stripAccents(labelStr).toLowerCase();
    const matchedRiderNames = candidateMap.get(key);
    if (matchedRiderNames) {
      for (const rName of matchedRiderNames) {
        if (!foundHeightsByRiderName.has(rName)) {
          foundHeightsByRiderName.set(rName, cm);
        }
      }
    }
  }

  return foundHeightsByRiderName;
}

/**
 * Secondary fallback pass for riders whose Wikidata labels use native European language tags
 * or have middle/hyphenated name variations (via wikibase:mwapi EntitySearch).
 */
async function queryWikidataFallbackPass(unmatchedRiders) {
  const found = new Map();

  // First try extended European language tags in batches of 25
  const extendedLangs = ['fr', 'nl', 'es', 'it', 'de', 'da', 'sl', 'no', 'pl', 'pt', 'cs', 'sv'];
  const EXT_BATCH = 25;
  for (let i = 0; i < unmatchedRiders.length; i += EXT_BATCH) {
    const batch = unmatchedRiders.slice(i, i + EXT_BATCH);
    try {
      const batchFound = await queryWikidataBatch(batch, extendedLangs);
      for (const [name, cm] of batchFound.entries()) {
        found.set(name, cm);
      }
    } catch (err) {
      console.warn(`Extended lang batch failed: ${err.message}`);
    }
    await sleep(BATCH_DELAY_MS);
  }

  return found;
}

function updateRosterFileContent(sourceText, heightLookupByRiderName) {
  const riderBlockRegex =
    /(\{\s*"id":\s*"([^"]+)",\s*"name":\s*"([^"]+)",\s*"team":\s*"([^"]+)",\s*"nationality":\s*"([^"]+)",\s*"dob":\s*"([^"]+)",\s*"age":\s*(\d+),\s*"phenotype":\s*"([^"]+)",\s*"criticalPower":\s*(\d+(?:\.\d+)?),\s*"weightKg":\s*(\d+(?:\.\d+)?))(?:,\s*"heightCm":\s*\d+(?:\.\d+)?)?(\s*\})/g;

  return sourceText.replace(
    riderBlockRegex,
    (fullMatch, prefix, id, name, team, nat, dob, age, phenotype, cp, weightKg, suffix) => {
      const entry = heightLookupByRiderName.get(name);
      const heightCm =
        entry?.heightCm ?? estimateRiderHeightCm(Number(weightKg), phenotype);
      return `${prefix},\n    "heightCm": ${heightCm}${suffix}`;
    }
  );
}

async function main() {
  console.log('=== VeloPixel Wikidata Pro Cyclist Height Lookup ===');

  const fileParsed = [];
  const allUniqueRidersByName = new Map();

  for (const fileInfo of ROSTER_FILES) {
    const text = fs.readFileSync(fileInfo.absPath, 'utf8');
    const riders = parseRidersFromSource(text);
    fileParsed.push({ ...fileInfo, text, riders });
    for (const r of riders) {
      if (!allUniqueRidersByName.has(r.name)) {
        allUniqueRidersByName.set(r.name, r);
      }
    }
  }

  const uniqueRiders = Array.from(allUniqueRidersByName.values());
  console.log(
    `Parsed ${uniqueRiders.length} unique riders across ${ROSTER_FILES.length} roster files.`
  );

  const wikidataHeights = new Map();
  const totalBatches = Math.ceil(uniqueRiders.length / BATCH_SIZE);

  for (let i = 0; i < uniqueRiders.length; i += BATCH_SIZE) {
    const batchIdx = Math.floor(i / BATCH_SIZE) + 1;
    const batch = uniqueRiders.slice(i, i + BATCH_SIZE);
    process.stdout.write(
      `Querying Wikidata SPARQL batch ${batchIdx}/${totalBatches} (${batch.length} riders)... `
    );
    try {
      const batchFound = await queryWikidataBatch(batch, ['en', 'mul']);
      for (const [name, cm] of batchFound.entries()) {
        wikidataHeights.set(name, cm);
      }
      console.log(`matched ${batchFound.size}/${batch.length}`);
    } catch (err) {
      console.log(`error: ${err.message}`);
    }
    if (i + BATCH_SIZE < uniqueRiders.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  const unmatchedAfterPass1 = uniqueRiders.filter(
    (r) => !wikidataHeights.has(r.name)
  );
  if (unmatchedAfterPass1.length > 0) {
    console.log(
      `\nRunning extended native-language label pass for ${unmatchedAfterPass1.length} remaining riders...`
    );
    const pass2Found = await queryWikidataFallbackPass(unmatchedAfterPass1);
    for (const [name, cm] of pass2Found.entries()) {
      wikidataHeights.set(name, cm);
    }
    console.log(`Extended pass matched ${pass2Found.size} additional riders.`);
  }

  for (const fileData of fileParsed) {
    const lookupForFile = new Map();
    const wikidataMatched = [];
    const estimatedList = [];

    for (const r of fileData.riders) {
      const wdHeight = wikidataHeights.get(r.name);
      if (wdHeight !== undefined) {
        lookupForFile.set(r.name, { heightCm: wdHeight, source: 'wikidata' });
        wikidataMatched.push({ ...r, heightCm: wdHeight });
      } else {
        const estCm = estimateRiderHeightCm(r.weightKg, r.phenotype);
        lookupForFile.set(r.name, { heightCm: estCm, source: 'estimated' });
        estimatedList.push({ ...r, heightCm: estCm });
      }
    }

    const updatedText = updateRosterFileContent(fileData.text, lookupForFile);
    fs.writeFileSync(fileData.absPath, updatedText, 'utf8');

    console.log(`\n------------------------------------------------------------`);
    console.log(`Summary for ${fileData.label}:`);
    console.log(`  Total riders:              ${fileData.riders.length}`);
    console.log(`  Updated from Wikidata:     ${wikidataMatched.length}`);
    console.log(`  Estimated from weight/BMI: ${estimatedList.length}`);
    console.log(`------------------------------------------------------------`);

    if (estimatedList.length > 0) {
      console.log(`Riders falling back to estimation in ${fileData.relPath}:`);
      for (const r of estimatedList) {
        console.log(
          `  - ${r.name.padEnd(28)} | ${r.team.padEnd(28)} | ${String(r.weightKg + ' kg').padEnd(8)} | ${r.phenotype.padEnd(22)} -> ${r.heightCm} cm`
        );
      }
    }
  }
}

main().catch((err) => {
  console.error('Fatal error in fetch-rider-heights.mjs:', err);
  process.exit(1);
});
