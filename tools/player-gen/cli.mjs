#!/usr/bin/env node
/**
 * Bailon Offline Procedural Player Dataset Generator CLI
 *
 * Targets:
 *   fetch-names  Query Wikidata SPARQL per country -> tools/player-gen/raw/{CC}-names.csv
 *   fetch-nouns  Query en.wiktionary.org per language -> tools/player-gen/raw/{lang}-nouns.csv
 *   train-names  Compile raw CSVs -> tools/player-gen/models/{CC}-first-names.json & {CC}-ngrams-probs.json
 *   generate     Generate tabular player dataset -> data/players.json
 *   all          Run all 4 stages in sequence
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, serializeCsv, createRng } from './lib/csv.mjs';
import {
  extractCleanPieces,
  trainCountryNameModels,
  generateFirstName,
  generateLastName
} from './lib/markov.mjs';
import { generatePlayerTraits } from './lib/traits.mjs';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TOOL_DIR, '..', '..');
const COUNTRIES_CSV = path.join(TOOL_DIR, 'countries.csv');
const TRAITS_JSON = path.join(TOOL_DIR, 'traits-probs.json');
const RAW_DIR = path.join(TOOL_DIR, 'raw');
const MODELS_DIR = path.join(TOOL_DIR, 'models');
const DEFAULT_OUT = path.join(ROOT_DIR, 'data', 'players.json');

const USER_AGENT = 'BailonPlayerGen/1.0 (https://github.com/ericmedvet/bailon; offline dataset generator)';

// Map each lang_code to its Wiktionary category yielding clean Latin-script lemmas
const WIKTIONARY_NOUN_CATEGORIES = {
  es: 'Category:Spanish_nouns',
  fr: 'Category:French_nouns',
  en: 'Category:English_nouns',
  pt: 'Category:Portuguese_nouns',
  nl: 'Category:Dutch_nouns',
  it: 'Category:Italian_nouns',
  de: 'Category:German_nouns',
  hr: 'Category:Serbo-Croatian_nouns',
  da: 'Category:Danish_nouns',
  sv: 'Category:Swedish_nouns',
  // Non-Latin scripts: fetch official Latin-script romanizations directly from Wiktionary
  ar: 'Category:Arabic_romanizations',
  ja: 'Category:Japanese_romanizations',
  fa: 'Category:Persian_romanizations',
  ko: 'Category:Korean_romanizations'
};

const ALPHABET_SLICES = ['a', 'b', 'c', 'd', 'f', 'g', 'k', 'l', 'm', 'p', 'r', 's', 't', 'v'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv) {
  const args = { target: null, flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--') && !args.target) {
      args.target = tok;
    } else if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args.flags[key] = next;
        i++;
      } else {
        args.flags[key] = true;
      }
    }
  }
  return args;
}

function loadCountries(countryFilter = null) {
  const all = parseCsv(fs.readFileSync(COUNTRIES_CSV, 'utf8'));
  if (!countryFilter) return all;
  const wanted = new Set(String(countryFilter).toUpperCase().split(',').map((s) => s.trim()).filter(Boolean));
  return all.filter((c) => wanted.has(c.country_code.toUpperCase()));
}

async function fetchJsonWithRetry(url, headers = {}, retries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, ...headers }
      });
      if (res.status === 429 || res.status >= 500) {
        const waitMs = 1500 * attempt;
        console.warn(`  [HTTP ${res.status}] retrying in ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(1200 * attempt);
      }
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

// =============================================================================
// TARGET 1: fetch-names (Wikidata SPARQL -> raw/{CC}-names.csv)
// =============================================================================
async function queryWikidataSparql(sparql) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  const data = await fetchJsonWithRetry(url, { Accept: 'application/sparql-results+json' }, 4);
  return data?.results?.bindings || [];
}

function isResolvedLabel(str) {
  return Boolean(str) && !/^Q\d+$/.test(str.trim());
}

async function fetchCountryNames(country, limit = 1000) {
  const qid = country.wikidata_qid;
  const seen = new Set();
  const records = [];

  const pushPair = (firstRaw, familyRaw) => {
    if (!isResolvedLabel(firstRaw) || !isResolvedLabel(familyRaw)) return;
    const fPieces = extractCleanPieces(firstRaw);
    const sPieces = extractCleanPieces(familyRaw);
    if (fPieces.length === 0 || sPieces.length === 0) return;
    const first_name = fPieces.join(' ');
    const family_name = sPieces.join(' ');
    const key = `${first_name.toLowerCase()}|${family_name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    records.push({ first_name, family_name });
  };

  // Pass 1: Structured P735 (given name) + P734 (family name)
  const structuredLimit = Math.ceil(limit * 1.4);
  const sparql1 = `
SELECT ?givenLabel ?familyLabel WHERE {
  {
    SELECT DISTINCT ?person ?given ?family WHERE {
      ?person wdt:P106 wd:Q937857 ;
              wdt:P21 wd:Q6581097 ;
              wdt:P27 wd:${qid} ;
              wdt:P735 ?given ;
              wdt:P734 ?family .
    }
    LIMIT ${structuredLimit}
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es,fr,de,it,pt,nl" . }
}`.trim();

  const bindings1 = await queryWikidataSparql(sparql1);
  for (const b of bindings1) {
    if (records.length >= limit) break;
    pushPair(b.givenLabel?.value, b.familyLabel?.value);
  }

  // Pass 2 (fallback if structured properties had < limit entries): split full English label on space
  if (records.length < limit) {
    await sleep(900);
    const fallbackLimit = Math.ceil((limit - records.length) * 1.8) + 200;
    const sparql2 = `
SELECT ?personLabel WHERE {
  {
    SELECT DISTINCT ?person WHERE {
      ?person wdt:P106 wd:Q937857 ;
              wdt:P21 wd:Q6581097 ;
              wdt:P27 wd:${qid} .
    }
    LIMIT ${fallbackLimit}
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es,fr,de,it,pt,nl" . }
}`.trim();

    const bindings2 = await queryWikidataSparql(sparql2);
    for (const b of bindings2) {
      if (records.length >= limit) break;
      const full = b.personLabel?.value || '';
      if (!isResolvedLabel(full)) continue;
      const pieces = extractCleanPieces(full);
      if (pieces.length < 2) continue;
      pushPair(pieces[0], pieces.slice(1).join(' '));
    }
  }

  return records.slice(0, limit);
}

async function runFetchNames(flags) {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  const limit = Math.max(50, Number(flags.limit) || 1000);
  const force = Boolean(flags.force);

  console.log(`[fetch-names] Fetching up to ${limit} male footballers per country (${countries.length} countries)...`);
  for (let i = 0; i < countries.length; i++) {
    const c = countries[i];
    const outPath = path.join(RAW_DIR, `${c.country_code}-names.csv`);
    if (!force && fs.existsSync(outPath)) {
      console.log(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}) — skipped (already exists; use --force to re-fetch)`);
      continue;
    }

    process.stdout.write(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}, ${c.wikidata_qid})... `);
    try {
      const records = await fetchCountryNames(c, limit);
      fs.writeFileSync(outPath, serializeCsv(['first_name', 'family_name'], records), 'utf8');
      console.log(`${records.length} names saved.`);
    } catch (err) {
      console.log(`FAILED (${err.message})`);
    }
    if (i < countries.length - 1) await sleep(1200);
  }
}

// =============================================================================
// TARGET 2: fetch-nouns (en.wiktionary.org API -> raw/{lang}-nouns.csv)
// =============================================================================
async function fetchLanguageNouns(langCode, limit = 1000) {
  const category = WIKTIONARY_NOUN_CATEGORIES[langCode];
  if (!category) {
    throw new Error(`No Wiktionary category configured for lang_code "${langCode}"`);
  }

  const seen = new Set();
  const nouns = [];
  const perSliceTarget = Math.ceil(limit / ALPHABET_SLICES.length) + 12;

  for (const prefix of ALPHABET_SLICES) {
    if (nouns.length >= limit) break;
    const url =
      `https://en.wiktionary.org/w/api.php?action=query&list=categorymembers` +
      `&cmtitle=${encodeURIComponent(category)}` +
      `&cmtype=page&cmnamespace=0&cmlimit=${Math.min(250, perSliceTarget * 2)}` +
      `&cmstartsortkeyprefix=${encodeURIComponent(prefix)}&format=json`;

    const data = await fetchJsonWithRetry(url, {}, 3);
    const members = data?.query?.categorymembers || [];
    let addedHere = 0;

    for (const m of members) {
      if (nouns.length >= limit || addedHere >= perSliceTarget) break;
      const title = (m.title || '').trim();
      if (!title || title.includes(' ') || title.includes(':')) continue;
      const pieces = extractCleanPieces(title, { allowHyphen: false });
      if (pieces.length !== 1) continue;
      const word = pieces[0].toLocaleLowerCase('en');
      if (word.length < 3 || word.length > 14 || seen.has(word)) continue;
      seen.add(word);
      nouns.push({ noun: word });
      addedHere++;
    }
    await sleep(180);
  }

  return nouns.slice(0, limit);
}

async function runFetchNouns(flags) {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  let langs = Array.from(new Set(countries.map((c) => c.lang_code)));
  if (flags.lang) {
    const wanted = new Set(String(flags.lang).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
    langs = langs.filter((l) => wanted.has(l));
  }
  const limit = Math.max(100, Number(flags.limit) || 1000);
  const force = Boolean(flags.force);

  console.log(`[fetch-nouns] Fetching up to ${limit} nouns per language (${langs.length} languages)...`);
  for (let i = 0; i < langs.length; i++) {
    const lang = langs[i];
    const outPath = path.join(RAW_DIR, `${lang}-nouns.csv`);
    if (!force && fs.existsSync(outPath)) {
      console.log(`  [${i + 1}/${langs.length}] ${lang} — skipped (already exists; use --force to re-fetch)`);
      continue;
    }

    process.stdout.write(`  [${i + 1}/${langs.length}] ${lang} (${WIKTIONARY_NOUN_CATEGORIES[lang]})... `);
    try {
      const records = await fetchLanguageNouns(lang, limit);
      fs.writeFileSync(outPath, serializeCsv(['noun'], records), 'utf8');
      console.log(`${records.length} nouns saved.`);
    } catch (err) {
      console.log(`FAILED (${err.message})`);
    }
    if (i < langs.length - 1) await sleep(500);
  }
}

// =============================================================================
// TARGET 3: train-names (raw CSVs -> models/{CC}-first-names.json & {CC}-ngrams-probs.json)
// =============================================================================
function runTrainNames(flags) {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  const surnameWeight = Number(flags['surname-weight']) || 0.70;
  const nounWeight = Math.max(0, 1 - surnameWeight);

  console.log(`[train-names] Training name models for ${countries.length} countries (weights: ${Math.round(surnameWeight * 100)}% surnames / ${Math.round(nounWeight * 100)}% nouns)...`);

  let trained = 0;
  for (const c of countries) {
    const namesPath = path.join(RAW_DIR, `${c.country_code}-names.csv`);
    const nounsPath = path.join(RAW_DIR, `${c.lang_code}-nouns.csv`);

    if (!fs.existsSync(namesPath)) {
      console.warn(`  [SKIP] ${c.country_code}: missing ${path.relative(ROOT_DIR, namesPath)}`);
      continue;
    }

    const nameRows = parseCsv(fs.readFileSync(namesPath, 'utf8'));
    const nounWords = fs.existsSync(nounsPath)
      ? parseCsv(fs.readFileSync(nounsPath, 'utf8')).map((r) => r.noun).filter(Boolean)
      : [];

    const { firstNamesModel, ngramsModel } = trainCountryNameModels({
      countryCode: c.country_code,
      langCode: c.lang_code,
      nameRows,
      nounWords,
      surnameWeight,
      nounWeight
    });

    const firstOut = path.join(MODELS_DIR, `${c.country_code}-first-names.json`);
    const ngramOut = path.join(MODELS_DIR, `${c.country_code}-ngrams-probs.json`);
    fs.writeFileSync(firstOut, `${JSON.stringify(firstNamesModel, null, 2)}\n`, 'utf8');
    fs.writeFileSync(ngramOut, `${JSON.stringify(ngramsModel, null, 2)}\n`, 'utf8');

    console.log(
      `  [OK] ${c.country_code} (${c.country_name}): ` +
      `${Object.keys(firstNamesModel.pieces).length} first-name pieces, ` +
      `${Object.keys(ngramsModel.transitions).length} trigram contexts, ` +
      `len [${ngramsModel.minLen}..${ngramsModel.maxLen}], nouns=${ngramsModel.nounCount}`
    );
    trained++;
  }

  console.log(`[train-names] Done: compiled ${trained}/${countries.length} country model pairs into ${path.relative(ROOT_DIR, MODELS_DIR)}/.`);
}

// =============================================================================
// TARGET 4: generate (countries + traits-probs + models -> data/players.json)
// =============================================================================
function pearsonCorr(xs, ys) {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  return dx2 > 0 && dy2 > 0 ? num / Math.sqrt(dx2 * dy2) : 0;
}

function runGenerate(flags) {
  const count = Math.max(1, Number(flags.count) || 2000);
  const seed = flags.seed !== undefined ? Number(flags.seed) : 42;
  const outPath = flags.out ? path.resolve(ROOT_DIR, flags.out) : DEFAULT_OUT;
  const availableOnly = Boolean(flags['available-only']);

  const traitsCfg = JSON.parse(fs.readFileSync(TRAITS_JSON, 'utf8'));
  // Compute min/max male average height across the full master countries.csv so normalization is invariant to --country
  const masterCountries = loadCountries(null);
  const avgHeights = masterCountries.map((c) => Number(c.avg_height_cm)).filter(Number.isFinite);
  const countryHeightBounds = avgHeights.length > 0
    ? { min: Math.min(...avgHeights), max: Math.max(...avgHeights) }
    : null;

  const allCountries = loadCountries(flags.country);
  const countries = [];
  const modelsByCountry = new Map();

  for (const c of allCountries) {
    const firstPath = path.join(MODELS_DIR, `${c.country_code}-first-names.json`);
    const ngramPath = path.join(MODELS_DIR, `${c.country_code}-ngrams-probs.json`);
    if (!fs.existsSync(firstPath) || !fs.existsSync(ngramPath)) {
      if (availableOnly) continue;
      throw new Error(
        `Missing compiled name models for ${c.country_code}. Run "fetch-names", "fetch-nouns", and "train-names" first (or pass --available-only).`
      );
    }
    modelsByCountry.set(c.country_code, {
      firstNames: JSON.parse(fs.readFileSync(firstPath, 'utf8')),
      ngrams: JSON.parse(fs.readFileSync(ngramPath, 'utf8'))
    });
    countries.push(c);
  }

  if (countries.length === 0) {
    throw new Error('No countries with compiled name models available to generate players.');
  }

  const rng = createRng(seed);
  const players = [];

  for (let i = 0; i < count; i++) {
    const country = countries[Math.floor(rng() * countries.length)];
    const { firstNames, ngrams } = modelsByCountry.get(country.country_code);
    const firstName = generateFirstName(firstNames, rng);
    const lastName = generateLastName(ngrams, rng);
    const traits = generatePlayerTraits(country, traitsCfg, rng, countryHeightBounds);

    players.push({
      id: `PLR_${String(i + 1).padStart(5, '0')}`,
      firstName,
      lastName,
      country: country.country_code,
      ...traits
    });
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = {
    schemaVersion: 1,
    seed,
    count: players.length,
    countries: countries.map((c) => c.country_code),
    players
  };
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  // Print concise statistical summary + 10 sample players
  const totals = players.map((p) => p.strength + p.technique + p.speed + p.stamina + p.agility + p.intelligence);
  const meanTotal = totals.reduce((a, b) => a + b, 0) / totals.length;
  const stdTotal = Math.sqrt(totals.reduce((a, b) => a + (b - meanTotal) ** 2, 0) / totals.length);
  const leftPct = (100 * players.filter((p) => p.preferredFoot === 'left').length) / players.length;
  const roleCounts = { GK: 0, B: 0, M: 0, F: 0 };
  for (const p of players) {
    if (p.role in roleCounts) roleCounts[p.role]++;
  }
  const roleSummary = Object.entries(roleCounts)
    .map(([r, c]) => `${r}=${((100 * c) / players.length).toFixed(1)}%`)
    .join(', ');
  const weights = players.map((p) => p.weightKg);
  const rWeightStr = pearsonCorr(weights, players.map((p) => p.strength));
  const rWeightAgi = pearsonCorr(weights, players.map((p) => p.agility));

  console.log(`[generate] Wrote ${players.length} players (${countries.length} countries, seed=${seed}) -> ${path.relative(ROOT_DIR, outPath)}`);
  console.log(`  Total stars: mean=${meanTotal.toFixed(2)}, std=${stdTotal.toFixed(2)} (range ${Math.min(...totals)}..${Math.max(...totals)})`);
  console.log(`  Roles: ${roleSummary} | Preferred foot: left=${leftPct.toFixed(1)}%, right=${(100 - leftPct).toFixed(1)}%`);
  console.log(`  Correlations: r(weightKg, strength)=${rWeightStr.toFixed(3)}, r(weightKg, agility)=${rWeightAgi.toFixed(3)}`);
  console.log('  Sample players:');
  for (const p of players.slice(0, 10)) {
    const sum = p.strength + p.technique + p.speed + p.stamina + p.agility + p.intelligence;
    console.log(
      `    ${p.id} | ${p.country} | ${p.role.padEnd(2)} | ${p.firstName} ${p.lastName} | ` +
      `${p.totalHeight}/${p.hipRatio}/${p.shoulderWidth}/${p.pelvisWidth} (${p.heightCm}cm, ${p.weightKg}kg) | ` +
      `skin=${p.skinColor} hair=${p.hairColor}/${p.hair} beard=${p.beard} | ` +
      `foot=${p.preferredFoot[0].toUpperCase()} S${p.strength} T${p.technique} Sp${p.speed} St${p.stamina} A${p.agility} I${p.intelligence} (sum=${sum})`
    );
  }
}

function printHelp() {
  console.log(`Usage: node tools/player-gen/cli.mjs <target> [options]

Targets:
  fetch-names   Fetch male footballer names from Wikidata SPARQL -> raw/{CC}-names.csv
  fetch-nouns   Fetch Latin-script language nouns from Wiktionary -> raw/{lang}-nouns.csv
  train-names   Train Markov + first-name JSON models -> models/{CC}-*.json
  generate      Generate player dataset JSON -> data/players.json
  all           Run fetch-names, fetch-nouns, train-names, and generate in order

Options:
  --country IT,FR     Comma-separated country codes to process (default: all 25)
  --lang it,fr        Comma-separated language codes (fetch-nouns only)
  --limit 1000        Max names/nouns to fetch per country/language (default: 1000)
  --force             Re-fetch existing raw CSV files
  --count 2000        Number of players to generate (default: 2000)
  --seed 42           Deterministic PRNG seed (default: 42)
  --out data/players.json  Output JSON file path
  --available-only    In generate, use only countries whose models already exist
`);
}

async function main() {
  const { target, flags } = parseCliArgs(process.argv.slice(2));
  if (!target || target === 'help' || flags.help) {
    printHelp();
    return;
  }

  switch (target) {
    case 'fetch-names':
      await runFetchNames(flags);
      break;
    case 'fetch-nouns':
      await runFetchNouns(flags);
      break;
    case 'train-names':
      runTrainNames(flags);
      break;
    case 'generate':
      runGenerate(flags);
      break;
    case 'all':
      await runFetchNames(flags);
      await runFetchNouns(flags);
      runTrainNames(flags);
      runGenerate(flags);
      break;
    default:
      console.error(`Unknown target "${target}".`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exitCode = 1;
});
