#!/usr/bin/env node
/**
 * Bailon Offline Procedural Team Dataset Generator CLI
 *
 * Targets:
 *   fetch-clubs   Query Wikidata SPARQL per country -> tools/team-gen/raw/{CC}-clubs.csv
 *   fetch-places  Query Wikidata SPARQL per country -> tools/team-gen/raw/{CC}-places.csv
 *   train-names   Compile raw CSVs -> tools/team-gen/models/{CC}-club-ngrams.json
 *   generate      Generate clubs + national teams -> data/teams.json
 *   all           Run all 4 stages in sequence
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, serializeCsv, createRng } from '../player-gen/lib/csv.mjs';
import { extractCleanPieces } from '../player-gen/lib/markov.mjs';
import { trainCountryClubNameModel, generateClubName } from './lib/markov-clubs.mjs';
import { generateClubKits, generateClubCrest } from './lib/kits-crest.mjs';
import { computePlayerStars, composeClubRosters, composeNationalTeamRoster } from './lib/roster.mjs';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TOOL_DIR, '..', '..');
const COUNTRIES_CSV = path.join(ROOT_DIR, 'tools', 'player-gen', 'countries.csv');
const PLAYERS_JSON = path.join(ROOT_DIR, 'data', 'players.json');
const TEAM_CONFIG_JSON = path.join(TOOL_DIR, 'team-config.json');
const AFFIXES_JSON = path.join(TOOL_DIR, 'club_affixes.json');
const NATIONAL_TEAMS_JSON = path.join(TOOL_DIR, 'national_teams.json');
const RAW_DIR = path.join(TOOL_DIR, 'raw');
const MODELS_DIR = path.join(TOOL_DIR, 'models');
const DEFAULT_OUT = path.join(ROOT_DIR, 'data', 'teams.json');

const USER_AGENT = 'BailonTeamGen/1.0 (https://github.com/ericmedvet/bailon; offline dataset generator)';

// On Wikidata, P17 (country) for clubs & settlements uses Q55 (Netherlands) and Q35 (Denmark),
// whereas P27 (citizenship in countries.csv) uses the sovereign realms Q29999 and Q756617.
const P17_QID_OVERRIDES = {
  NL: 'Q55',
  DK: 'Q35'
};

// Languages using non-Latin scripts -> request English romanized labels first
const NON_LATIN_LANGS = new Set(['ar', 'ja', 'fa', 'ko']);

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

function getP17Qid(countryRow) {
  return P17_QID_OVERRIDES[countryRow.country_code] || countryRow.wikidata_qid;
}

function getLabelLanguageOrder(countryRow) {
  const lc = (countryRow.lang_code || 'en').toLowerCase();
  if (NON_LATIN_LANGS.has(lc)) return 'en,fr,de,es';
  return `${lc},en,es,fr,de,it,pt`;
}

async function fetchJsonWithRetry(url, headers = {}, retries = 4) {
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
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(1200 * attempt);
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

async function queryWikidataSparql(sparql) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  const data = await fetchJsonWithRetry(url, { Accept: 'application/sparql-results+json' }, 4);
  return data?.results?.bindings || [];
}

function isResolvedLabel(str) {
  return Boolean(str) && !/^Q\d+$/.test(str.trim());
}

// =============================================================================
// TARGET 1: fetch-clubs (Wikidata SPARQL -> raw/{CC}-clubs.csv)
// =============================================================================
async function fetchCountryClubs(country, limit = 100) {
  const qid = getP17Qid(country);
  const langs = getLabelLanguageOrder(country);
  const queryLimit = Math.ceil(limit * 2.2);

  const sparql = `
SELECT ?clubLabel WHERE {
  {
    SELECT DISTINCT ?club WHERE {
      ?club wdt:P31 wd:Q476028 ;
            wdt:P17 wd:${qid} .
    }
    LIMIT ${queryLimit}
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${langs}" . }
}`.trim();

  const bindings = await queryWikidataSparql(sparql);
  const seen = new Set();
  const rows = [];

  for (const b of bindings) {
    if (rows.length >= limit) break;
    const raw = (b.clubLabel?.value || '').trim();
    if (!isResolvedLabel(raw)) continue;
    // Strip trailing founding year or disambiguators when checking Latin validity
    const cleaned = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    const pieces = extractCleanPieces(cleaned.replace(/\b\d{2,4}\b/g, ' '));
    if (pieces.length === 0) continue;
    const key = cleaned.toLocaleLowerCase('en');
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ club_name: cleaned });
  }
  return rows;
}

async function runFetchClubs(flags) {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  const limit = Math.max(20, Number(flags.limit) || 100);
  const force = Boolean(flags.force);

  console.log(`[fetch-clubs] Fetching up to ${limit} real football clubs per country (${countries.length} countries)...`);
  for (let i = 0; i < countries.length; i++) {
    const c = countries[i];
    const outPath = path.join(RAW_DIR, `${c.country_code}-clubs.csv`);
    if (!force && fs.existsSync(outPath)) {
      console.log(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}) — skipped (already exists; use --force to re-fetch)`);
      continue;
    }

    process.stdout.write(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}, P17=${getP17Qid(c)})... `);
    try {
      const records = await fetchCountryClubs(c, limit);
      fs.writeFileSync(outPath, serializeCsv(['club_name'], records), 'utf8');
      console.log(`${records.length} clubs saved.`);
    } catch (err) {
      console.log(`FAILED (${err.message})`);
    }
    if (i < countries.length - 1) await sleep(1200);
  }
}

// =============================================================================
// TARGET 2: fetch-places (Wikidata SPARQL -> raw/{CC}-places.csv)
// =============================================================================
async function fetchCountryPlaces(country, limit = 1000) {
  const qid = getP17Qid(country);
  const langs = getLabelLanguageOrder(country);
  const queryLimit = Math.ceil(limit * 1.6);

  // Fast direct P31 lookup across villages, towns, municipalities & human settlements (no slow P279* traversal)
  const sparql = `
SELECT ?placeLabel WHERE {
  {
    SELECT DISTINCT ?place WHERE {
      VALUES ?cls { wd:Q532 wd:Q3957 wd:Q15284 wd:Q486972 wd:Q747074 wd:Q484170 wd:Q2074737 wd:Q262166 }
      ?place wdt:P31 ?cls ;
             wdt:P17 wd:${qid} .
    }
    LIMIT ${queryLimit}
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${langs}" . }
}`.trim();

  const bindings = await queryWikidataSparql(sparql);
  const seen = new Set();
  const rows = [];

  for (const b of bindings) {
    if (rows.length >= limit) break;
    const raw = (b.placeLabel?.value || '').trim();
    if (!isResolvedLabel(raw) || /\d/.test(raw)) continue;
    const cleaned = raw.replace(/\([^)]*\)/g, ' ').replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
    const pieces = extractCleanPieces(cleaned);
    if (pieces.length === 0 || pieces.length > 2) continue;
    const normalized = pieces.join(' ');
    const key = normalized.toLocaleLowerCase('en');
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ place_name: normalized });
  }
  return rows;
}

async function runFetchPlaces(flags) {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  const limit = Math.max(100, Number(flags.limit) || 1000);
  const force = Boolean(flags.force);

  console.log(`[fetch-places] Fetching up to ${limit} minor settlement names per country (${countries.length} countries)...`);
  for (let i = 0; i < countries.length; i++) {
    const c = countries[i];
    const outPath = path.join(RAW_DIR, `${c.country_code}-places.csv`);
    if (!force && fs.existsSync(outPath)) {
      console.log(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}) — skipped (already exists; use --force to re-fetch)`);
      continue;
    }

    process.stdout.write(`  [${i + 1}/${countries.length}] ${c.country_code} (${c.country_name}, P17=${getP17Qid(c)})... `);
    try {
      const records = await fetchCountryPlaces(c, limit);
      fs.writeFileSync(outPath, serializeCsv(['place_name'], records), 'utf8');
      console.log(`${records.length} places saved.`);
    } catch (err) {
      console.log(`FAILED (${err.message})`);
    }
    if (i < countries.length - 1) await sleep(1200);
  }
}

// =============================================================================
// TARGET 3: train-names (raw CSVs -> models/{CC}-club-ngrams.json)
// =============================================================================
function runTrainNames(flags) {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const countries = loadCountries(flags.country);
  const teamCfg = JSON.parse(fs.readFileSync(TEAM_CONFIG_JSON, 'utf8'));
  const affixes = JSON.parse(fs.readFileSync(AFFIXES_JSON, 'utf8'));

  const clubWeight = Number(flags['club-weight']) || teamCfg.nameGeneration?.clubWeight || 0.25;
  const placeWeight = Math.max(0, 1 - clubWeight);

  console.log(
    `[train-names] Training club-name Markov models for ${countries.length} countries ` +
    `(weights: ${Math.round(clubWeight * 100)}% cleaned clubs / ${Math.round(placeWeight * 100)}% places)...`
  );

  let trained = 0;
  for (const c of countries) {
    const clubsPath = path.join(RAW_DIR, `${c.country_code}-clubs.csv`);
    const placesPath = path.join(RAW_DIR, `${c.country_code}-places.csv`);
    if (!fs.existsSync(clubsPath) && !fs.existsSync(placesPath)) {
      console.warn(`  [SKIP] ${c.country_code}: missing raw clubs & places CSVs`);
      continue;
    }

    const clubRows = fs.existsSync(clubsPath) ? parseCsv(fs.readFileSync(clubsPath, 'utf8')) : [];
    const placeRows = fs.existsSync(placesPath) ? parseCsv(fs.readFileSync(placesPath, 'utf8')) : [];

    const model = trainCountryClubNameModel({
      countryCode: c.country_code,
      clubRows,
      placeRows,
      affixes,
      clubWeight,
      placeWeight
    });

    const outPath = path.join(MODELS_DIR, `${c.country_code}-club-ngrams.json`);
    fs.writeFileSync(outPath, `${JSON.stringify(model, null, 2)}\n`, 'utf8');
    console.log(
      `  [OK] ${c.country_code} (${c.country_name}): ` +
      `clubs=${model.clubPieceCount} pieces, places=${model.placePieceCount} pieces, ` +
      `${Object.keys(model.transitions).length} trigram contexts, len [${model.minLen}..${model.maxLen}]`
    );
    trained++;
  }

  console.log(`[train-names] Done: compiled ${trained}/${countries.length} models into ${path.relative(ROOT_DIR, MODELS_DIR)}/.`);
}

// =============================================================================
// TARGET 4: generate (players + config + affixes + national_teams + models -> data/teams.json)
// =============================================================================
function runGenerate(flags) {
  const seed = flags.seed !== undefined ? Number(flags.seed) : 42;
  const outPath = flags.out ? path.resolve(ROOT_DIR, flags.out) : DEFAULT_OUT;
  const playersPath = flags.players ? path.resolve(ROOT_DIR, flags.players) : PLAYERS_JSON;
  const availableOnly = Boolean(flags['available-only']);

  const teamCfg = JSON.parse(fs.readFileSync(TEAM_CONFIG_JSON, 'utf8'));
  const affixes = JSON.parse(fs.readFileSync(AFFIXES_JSON, 'utf8'));
  const nationalDefs = JSON.parse(fs.readFileSync(NATIONAL_TEAMS_JSON, 'utf8'));
  const nationalByCode = new Map(nationalDefs.map((n) => [n.country, n]));

  const playersPayload = JSON.parse(fs.readFileSync(playersPath, 'utf8'));
  const allPlayers = Array.isArray(playersPayload) ? playersPayload : (playersPayload.players || []);
  const playerById = new Map(allPlayers.map((p) => [p.id, p]));

  const requestedCountries = loadCountries(flags.country);
  const countries = [];
  const modelsByCountry = new Map();

  for (const c of requestedCountries) {
    const modelPath = path.join(MODELS_DIR, `${c.country_code}-club-ngrams.json`);
    if (!fs.existsSync(modelPath)) {
      if (availableOnly) continue;
      throw new Error(
        `Missing compiled club name model for ${c.country_code}. Run "fetch-clubs", "fetch-places", and "train-names" first (or pass --available-only).`
      );
    }
    modelsByCountry.set(c.country_code, JSON.parse(fs.readFileSync(modelPath, 'utf8')));
    countries.push(c);
  }

  if (countries.length === 0) {
    throw new Error('No countries with compiled club models available.');
  }

  const rng = createRng(seed);
  const countryCodes = countries.map((c) => c.country_code);
  const clubsPerCountry = teamCfg.clubsPerCountry ?? 10;
  const tierDist = Array.isArray(teamCfg.clubTierDistribution) && teamCfg.clubTierDistribution.length > 0
    ? teamCfg.clubTierDistribution
    : [1, 1, 2, 2, 3, 3, 4, 4, 5, 5];

  // 1. Build club identity stubs (keeping internal `_tier` only for roster generation, omitted from final output)
  const clubStubs = [];
  const usedBaseNames = new Set();

  for (const c of countries) {
    const model = modelsByCountry.get(c.country_code);
    for (let i = 0; i < clubsPerCountry; i++) {
      const internalTier = tierDist[i % tierDist.length];
      const { fullName, shortName } = generateClubName(
        c.country_code,
        model,
        affixes,
        teamCfg.nameGeneration,
        rng,
        usedBaseNames
      );
      const { kit1, kit2, clubPalette } = generateClubKits(teamCfg.kits, rng);
      const crest = generateClubCrest(shortName, clubPalette, teamCfg.crest, rng);

      clubStubs.push({
        id: `CLB_${c.country_code}_${String(i + 1).padStart(2, '0')}`,
        type: 'club',
        fullName,
        shortName,
        country: c.country_code,
        _tier: internalTier,
        kit1,
        kit2,
        crest,
        roster: []
      });
    }
  }

  // 2. Compose all club rosters from the global player pool (unique across clubs)
  const { fallbackCountryCount } = composeClubRosters(clubStubs, allPlayers, countryCodes, teamCfg, rng);

  // Strip internal `_tier` from club output objects
  const clubs = clubStubs.map(({ _tier, ...publicClub }) => publicClub);

  // 3. Build national teams (native romanized name, flag crest, real kits, top players by stars)
  const nationalTeams = [];
  for (const c of countries) {
    const def = nationalByCode.get(c.country_code);
    const nativeName = def?.nativeName || c.country_name;
    const kit1 = def?.kit1 || {
      shirt: { model: 'solid', colors: ['blue'] },
      shorts: { model: 'long', color: 'white' },
      socks: { model: 'long', color: 'blue' }
    };
    const kit2 = def?.kit2 || {
      shirt: { model: 'solid', colors: ['white'] },
      shorts: { model: 'long', color: 'black' },
      socks: { model: 'long', color: 'white' }
    };
    const roster = composeNationalTeamRoster(c.country_code, allPlayers, teamCfg, rng);

    nationalTeams.push({
      id: `NAT_${c.country_code}`,
      type: 'national_team',
      fullName: nativeName,
      shortName: nativeName,
      country: c.country_code,
      kit1,
      kit2,
      crest: {
        type: 'flag',
        country: c.country_code
      },
      roster
    });
  }

  const teams = [...clubs, ...nationalTeams];
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = {
    schemaVersion: 1,
    seed,
    count: teams.length,
    clubCount: clubs.length,
    nationalTeamCount: nationalTeams.length,
    countries: countryCodes,
    teams
  };
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  // Concise verification & statistics summary
  const avgRosterStars = (team) => {
    const sum = team.roster.reduce((acc, entry) => acc + computePlayerStars(playerById.get(entry.playerId)), 0);
    return sum / Math.max(1, team.roster.length);
  };
  const localShare = (team) => {
    const locals = team.roster.filter((entry) => playerById.get(entry.playerId)?.country === team.country).length;
    return locals / Math.max(1, team.roster.length);
  };

  console.log(
    `[generate] Wrote ${teams.length} teams (${clubs.length} clubs + ${nationalTeams.length} national teams, seed=${seed}) -> ${path.relative(ROOT_DIR, outPath)}`
  );
  console.log(`  Club country-fallback slots: ${fallbackCountryCount} / ${clubs.length * 16}`);
  for (let t = 1; t <= 5; t++) {
    const group = clubStubs.filter((s) => s._tier === t);
    if (group.length === 0) continue;
    const meanStars = group.reduce((a, c) => a + avgRosterStars(c), 0) / group.length;
    const meanLocal = (100 * group.reduce((a, c) => a + localShare(c), 0)) / group.length;
    console.log(`  Internal Tier ${t} (${group.length} clubs): avg player stars=${meanStars.toFixed(2)}, local players=${meanLocal.toFixed(1)}%`);
  }
  const natAvg = nationalTeams.reduce((a, nt) => a + avgRosterStars(nt), 0) / Math.max(1, nationalTeams.length);
  console.log(`  National teams (${nationalTeams.length}): avg player stars=${natAvg.toFixed(2)}`);

  console.log('  Sample clubs:');
  for (const club of clubs.slice(0, 8)) {
    const k1 = club.kit1;
    const k2 = club.kit2;
    console.log(
      `    ${club.id} | ${club.country} | "${club.fullName}" (${club.shortName}) | ` +
      `avgStars=${avgRosterStars(club).toFixed(1)} | ` +
      `kit1=${k1.shirt.model}(${k1.shirt.colors.join('/')})/${k1.shorts.color}/${k1.socks.color} | ` +
      `kit2=${k2.shirt.model}(${k2.shirt.colors.join('/')})/${k2.shorts.color}/${k2.socks.color} | ` +
      `crest=${club.crest.shape}/${club.crest.pattern}/${club.crest.charge.kind}`
    );
  }
}

function printHelp() {
  console.log(`Usage: node tools/team-gen/cli.mjs <target> [options]

Targets:
  fetch-clubs   Fetch ~100 real football club names per country (Wikidata SPARQL) -> raw/{CC}-clubs.csv
  fetch-places  Fetch ~1000 minor settlement names per country (Wikidata SPARQL) -> raw/{CC}-places.csv
  train-names   Compile club-name trigram Markov models -> models/{CC}-club-ngrams.json
  generate      Generate clubs + national teams from data/players.json -> data/teams.json
  all           Run fetch-clubs, fetch-places, train-names, and generate in sequence

Options:
  --country IT,AR     Comma-separated country codes to process (default: all 25)
  --limit 100         Max clubs (fetch-clubs) or places (fetch-places) per country
  --force             Re-fetch existing raw CSV files
  --seed 42           Deterministic PRNG seed (default: 42)
  --out data/teams.json  Output JSON file path
  --players data/players.json  Input player pool JSON file path
  --available-only    In generate, use only countries whose compiled models exist
`);
}

async function main() {
  const { target, flags } = parseCliArgs(process.argv.slice(2));
  if (!target || target === 'help' || flags.help) {
    printHelp();
    return;
  }

  switch (target) {
    case 'fetch-clubs':
      await runFetchClubs(flags);
      break;
    case 'fetch-places':
      await runFetchPlaces(flags);
      break;
    case 'train-names':
      runTrainNames(flags);
      break;
    case 'generate':
      runGenerate(flags);
      break;
    case 'all':
      await runFetchClubs(flags);
      await runFetchPlaces(flags);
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
