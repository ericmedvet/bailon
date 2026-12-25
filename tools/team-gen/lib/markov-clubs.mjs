/**
 * Club-name cleaner, trigram Markov trainer, and fullName/shortName generator
 * with country-compatible affixes and non-redundancy constraints (is_club_type).
 */

import { sampleWeightedMap } from '../../player-gen/lib/csv.mjs';
import { extractCleanPieces, capitalizePiece } from '../../player-gen/lib/markov.mjs';

const LATIN_WORD_RE = /^[\p{Script=Latin}][\p{Script=Latin}'-]*[\p{Script=Latin}]$/u;

// Common football club stopwords/acronyms stripped from real club names before Markov training
const EXTRA_CLUB_STOPWORDS = new Set([
  'fc', 'cf', 'ac', 'sc', 'us', 'ss', 'as', 'cd', 'ca', 'ud', 'rc', 'sv', 'tsv', 'vfl', 'vfb',
  'vv', 'nk', 'hnk', 'bk', 'if', 'fk', 'aik', 'ec', 'afc', 'rfc', 'sk', 'fsv', 'spvgg', 'bsv',
  'club', 'clube', 'football', 'futbol', 'fútbol', 'futebol', 'calcio', 'sport', 'sporting',
  'sportiva', 'sportive', 'sportivo', 'sportverein', 'sportclub', 'athletic', 'atletico',
  'atlético', 'deportivo', 'deportiva', 'united', 'utd', 'city', 'town', 'rovers', 'wanderers',
  'real', 'olympique', 'stade', 'racing', 'unione', 'union', 'unión', 'união', 'associazione',
  'association', 'societa', 'società', 'esporte', 'verein', 'nogometni', 'hrvatski', 'klub',
  'boldklub', 'fotboll', 'fotbollklubb', 'juniors', 'central', 'dinamo', 'rapid', 'sturm',
  'eintracht', 'virtus', 'audace', 'etoile', 'étoile', 'koninklijke', 'raja', 'wydad', 'ittihad',
  'foolad', 'sanat', 'esteghlal', 'jaraaf', 'frontale', 'antlers', 'grampus', 'hyundai', 'steelers',
  'dragons', 'albion', 'ii', 'iii', 'iv', 'b', 'c', 'u19', 'u21', 'u23', 'women', 'ladies', 'fc.'
]);

function buildAffixStopwordSet(affixes) {
  const stop = new Set(EXTRA_CLUB_STOPWORDS);
  for (const af of affixes || []) {
    if (af.acronym) {
      stop.add(af.acronym.replace(/\.$/, '').toLocaleLowerCase('en'));
    }
    for (const tok of String(af.name || '').split(/\s+/)) {
      const clean = tok.replace(/[.,-]/g, '').toLocaleLowerCase('en');
      if (clean.length >= 2) stop.add(clean);
    }
  }
  return stop;
}

/**
 * Strips founding years, digits, and known club affixes from a real club name,
 * keeping only the clean local base-name pieces for Markov training.
 */
export function cleanClubNamePieces(rawClubName, stopwordSet) {
  if (!rawClubName) return [];
  const noYears = String(rawClubName)
    .normalize('NFC')
    .replace(/\b\d{2,4}\b/g, ' ')
    .replace(/\([^)]*\)/g, ' ');
  const pieces = extractCleanPieces(noYears);
  const kept = [];
  for (const p of pieces) {
    const low = p.toLocaleLowerCase('en');
    if (stopwordSet.has(low)) continue;
    if (low.length < 3) continue;
    kept.push(low);
  }
  return kept;
}

function normalizeCountsToProbs(countMap, decimals = 5) {
  let total = 0;
  for (const v of Object.values(countMap)) total += v;
  if (total <= 0) return {};
  const factor = 10 ** decimals;
  const out = {};
  for (const [k, v] of Object.entries(countMap)) {
    if (v <= 0) continue;
    out[k] = Math.round((v / total) * factor) / factor;
  }
  return out;
}

function computePercentile(sortedNums, p) {
  if (sortedNums.length === 0) return 0;
  const idx = Math.max(0, Math.min(sortedNums.length - 1, Math.floor(p * (sortedNums.length - 1))));
  return sortedNums[idx];
}

function accumulateTrigramCounts(words) {
  const ctxMap = new Map();
  let totalTransitions = 0;
  for (const word of words) {
    const chars = Array.from(word.toLocaleLowerCase('en'));
    if (chars.length < 3) continue;
    const seq = ['^', '^', ...chars, '$'];
    for (let i = 2; i < seq.length; i++) {
      const ctx = seq[i - 2] + seq[i - 1];
      const next = seq[i];
      let nextMap = ctxMap.get(ctx);
      if (!nextMap) {
        nextMap = new Map();
        ctxMap.set(ctx, nextMap);
      }
      nextMap.set(next, (nextMap.get(next) || 0) + 1);
      totalTransitions++;
    }
  }
  return { ctxMap, totalTransitions };
}

/**
 * Trains `{countryCode}-club-ngrams.json` combining cleaned real club base names
 * and minor settlement names (default 25% clubs / 75% places).
 */
export function trainCountryClubNameModel({
  countryCode,
  clubRows,
  placeRows,
  affixes,
  clubWeight = 0.25,
  placeWeight = 0.75
}) {
  const stopwordSet = buildAffixStopwordSet(affixes);

  const clubPieces = [];
  const pieceCountHist = {};
  const allLengths = [];

  for (const row of clubRows || []) {
    const pieces = cleanClubNamePieces(row.club_name || row.name, stopwordSet);
    if (pieces.length === 0) continue;
    const k = String(Math.min(2, pieces.length));
    pieceCountHist[k] = (pieceCountHist[k] || 0) + 1;
    for (const p of pieces) {
      clubPieces.push(p);
      allLengths.push(Array.from(p).length);
    }
  }

  const placePieces = [];
  for (const row of placeRows || []) {
    const pieces = extractCleanPieces(row.place_name || row.name);
    if (pieces.length === 0 || pieces.length > 2) continue;
    for (const p of pieces) {
      const low = p.toLocaleLowerCase('en');
      if (low.length < 3) continue;
      placePieces.push(low);
      allLengths.push(Array.from(low).length);
    }
  }

  if (clubPieces.length === 0 && placePieces.length === 0) {
    throw new Error(`[${countryCode}] Neither club names nor place names found for training`);
  }

  allLengths.sort((a, b) => a - b);
  const minLen = Math.max(4, Math.min(7, computePercentile(allLengths, 0.08)));
  const maxLen = Math.max(minLen + 3, Math.min(13, computePercentile(allLengths, 0.90)));

  const cTri = accumulateTrigramCounts(clubPieces);
  const pTri = accumulateTrigramCounts(placePieces);
  const hasClubs = cTri.totalTransitions > 0;
  const hasPlaces = pTri.totalTransitions > 0;
  const effClubW = hasClubs && hasPlaces ? clubWeight : (hasClubs ? 1.0 : 0.0);
  const effPlaceW = hasClubs && hasPlaces ? placeWeight : (hasPlaces ? 1.0 : 0.0);

  const allContexts = new Set([...cTri.ctxMap.keys(), ...pTri.ctxMap.keys()]);
  const transitions = {};

  for (const ctx of Array.from(allContexts).sort()) {
    const cNext = cTri.ctxMap.get(ctx);
    const pNext = pTri.ctxMap.get(ctx);
    const merged = {};

    if (cNext && effClubW > 0) {
      const scale = effClubW / cTri.totalTransitions;
      for (const [ch, cnt] of cNext.entries()) {
        merged[ch] = (merged[ch] || 0) + cnt * scale;
      }
    }
    if (pNext && effPlaceW > 0) {
      const scale = effPlaceW / pTri.totalTransitions;
      for (const [ch, cnt] of pNext.entries()) {
        merged[ch] = (merged[ch] || 0) + cnt * scale;
      }
    }

    const probs = normalizeCountsToProbs(merged, 5);
    if (Object.keys(probs).length > 0) {
      transitions[ctx] = probs;
    }
  }

  // Keep multi-word base names occasional (<= 18%) so club names remain punchy
  const rawOne = pieceCountHist['1'] || 85;
  const rawTwo = pieceCountHist['2'] || 15;
  const twoShare = Math.min(0.18, rawTwo / Math.max(1, rawOne + rawTwo));
  const pieceCountProbs = {
    '1': Math.round((1 - twoShare) * 10000) / 10000,
    '2': Math.round(twoShare * 10000) / 10000
  };

  return {
    countryCode,
    order: 3,
    clubWeight: effClubW,
    placeWeight: effPlaceW,
    clubPieceCount: clubPieces.length,
    placePieceCount: placePieces.length,
    pieceCountProbs,
    minLen,
    maxLen,
    transitions
  };
}

function generateSingleBasePiece(model, rng) {
  const { transitions, minLen, maxLen } = model;
  let fallback = null;

  for (let attempt = 0; attempt < 90; attempt++) {
    let c0 = '^';
    let c1 = '^';
    const chars = [];
    let aborted = false;

    for (let step = 0; step < maxLen + 4; step++) {
      const dist = transitions[c0 + c1];
      if (!dist) {
        aborted = true;
        break;
      }
      const next = sampleWeightedMap(dist, rng);
      if (next === '$') break;
      chars.push(next);
      c0 = c1;
      c1 = next;
    }

    if (aborted || chars.length === 0) continue;
    const raw = chars.join('');
    if (chars.length >= minLen && chars.length <= maxLen && LATIN_WORD_RE.test(raw)) {
      return capitalizePiece(raw);
    }
    if (!fallback && chars.length >= 3 && LATIN_WORD_RE.test(raw)) {
      fallback = capitalizePiece(raw);
    }
  }

  return fallback || 'Valoria';
}

/**
 * Generates `{ fullName, shortName, baseName }` for a club of `countryCode` using its
 * Markov model and compatible affixes from `club_affixes.json`, strictly enforcing
 * the `is_club_type` non-redundancy constraint between prefix and suffix.
 */
export function generateClubName(countryCode, clubModel, affixes, nameCfg, rng, usedBaseNames = null) {
  const pieceCount = Math.max(1, Number(sampleWeightedMap(clubModel.pieceCountProbs, rng)) || 1);

  let baseName = '';
  for (let tries = 0; tries < 25; tries++) {
    const pieces = [];
    const seen = new Set();
    for (let i = 0; i < pieceCount; i++) {
      let piece = generateSingleBasePiece(clubModel, rng);
      for (let k = 0; k < 10 && seen.has(piece); k++) {
        piece = generateSingleBasePiece(clubModel, rng);
      }
      seen.add(piece);
      pieces.push(piece);
    }
    baseName = pieces.join(' ');
    if (!usedBaseNames || !usedBaseNames.has(baseName.toLowerCase())) {
      usedBaseNames?.add(baseName.toLowerCase());
      break;
    }
  }

  const compatible = (affixes || []).filter((af) =>
    Array.isArray(af.countries) && af.countries.includes(countryCode)
  );
  const prefixes = compatible.filter((af) => af.is_prefix);
  const suffixes = compatible.filter((af) => af.is_suffix);

  const prefixProb = nameCfg?.prefixProb ?? 0.55;
  const suffixProb = nameCfg?.suffixProb ?? 0.45;
  const ensureOneProb = nameCfg?.ensureAtLeastOneAffixProb ?? 0.85;

  let chosenPrefix = null;
  let chosenSuffix = null;

  if (prefixes.length > 0 && rng() < prefixProb) {
    chosenPrefix = prefixes[Math.floor(rng() * prefixes.length)];
  }

  // Non-redundancy constraint: if prefix has is_club_type=true, only suffixes with is_club_type=false are allowed
  const eligibleSuffixes = chosenPrefix?.is_club_type
    ? suffixes.filter((s) => !s.is_club_type)
    : suffixes;

  if (eligibleSuffixes.length > 0 && rng() < suffixProb) {
    chosenSuffix = eligibleSuffixes[Math.floor(rng() * eligibleSuffixes.length)];
  }

  // Avoid bare locality names most of the time so clubs sound like real clubs
  if (!chosenPrefix && !chosenSuffix && rng() < ensureOneProb) {
    if (prefixes.length > 0 && (suffixes.length === 0 || rng() < 0.6)) {
      chosenPrefix = prefixes[Math.floor(rng() * prefixes.length)];
    } else if (suffixes.length > 0) {
      chosenSuffix = suffixes[Math.floor(rng() * suffixes.length)];
    }
  }

  const fullParts = [];
  const shortParts = [];

  if (chosenPrefix) {
    fullParts.push(chosenPrefix.name);
    shortParts.push(chosenPrefix.acronym || chosenPrefix.name);
  }
  fullParts.push(baseName);
  shortParts.push(baseName);
  if (chosenSuffix) {
    fullParts.push(chosenSuffix.name);
    shortParts.push(chosenSuffix.acronym || chosenSuffix.name);
  }

  return {
    fullName: fullParts.join(' '),
    shortName: shortParts.join(' '),
    baseName
  };
}
