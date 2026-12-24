/**
 * First-name empirical model & trigram Markov surname model trainer + sampler.
 *
 * Follows the offline-training + generation pipeline:
 *  - `{country_code}-first-names.json`: empirical piece-count distribution + piece frequency map.
 *  - `{country_code}-ngrams-probs.json`: empirical surname piece-count distribution, surname-only
 *    min/max piece length bounds, and weighted trigram Markov transitions (70% surnames / 30% nouns).
 */

import { sampleWeightedMap } from './csv.mjs';

const LATIN_WORD_RE = /^[\p{Script=Latin}][\p{Script=Latin}'-]*[\p{Script=Latin}]$/u;

/**
 * Normalizes and cleans a raw name or noun string into valid Latin-script letter pieces.
 */
export function extractCleanPieces(rawText, { allowHyphen = true } = {}) {
  if (!rawText) return [];
  const trimmed = String(rawText)
    .normalize('NFC')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[.,;:!?/\\"]/g, ' ')
    .trim();
  if (!trimmed || /\d/.test(trimmed)) return [];

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const out = [];
  for (const tok of tokens) {
    const cleaned = tok.replace(/^['-]+|['-]+$/g, '');
    if (cleaned.length < 2 || cleaned.length > 22) continue;
    if (!allowHyphen && cleaned.includes('-')) continue;
    if (!LATIN_WORD_RE.test(cleaned)) continue;
    out.push(cleaned);
  }
  return out;
}

/**
 * Capitalizes a generated piece properly, preserving hyphenated or apostrophe segments
 * (e.g. "d'ambrosio" -> "D'Ambrosio", "heung-min" -> "Heung-Min").
 */
export function capitalizePiece(piece) {
  if (!piece) return '';
  const lower = piece.toLocaleLowerCase('en');
  return lower.replace(/(^|[-'])(\p{Script=Latin})/gu, (_, sep, ch) => `${sep}${ch.toLocaleUpperCase('en')}`);
}

function normalizeCountsToProbs(countMap, decimals = 6) {
  let total = 0;
  for (const v of Object.values(countMap)) total += v;
  if (total <= 0) return {};
  const out = {};
  const factor = 10 ** decimals;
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
  // Returns Map<context2, Map<nextChar, count>> + total transitions
  const ctxMap = new Map();
  let totalTransitions = 0;

  for (const word of words) {
    const chars = Array.from(word.toLocaleLowerCase('en'));
    if (chars.length < 2) continue;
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
 * Trains `{countryCode}-first-names.json` and `{countryCode}-ngrams-probs.json` from raw rows.
 */
export function trainCountryNameModels({
  countryCode,
  langCode,
  nameRows,
  nounWords,
  surnameWeight = 0.70,
  nounWeight = 0.30
}) {
  // 1. First-name model
  const firstPieceCountHist = {};
  const firstPieceFreqs = {};

  // 2. Surname pieces & stats (minLen / maxLen computed ONLY from surnames)
  const familyPieceCountHist = {};
  const surnamePieces = [];
  const surnameLengths = [];

  for (const row of nameRows) {
    const fPieces = extractCleanPieces(row.first_name);
    if (fPieces.length >= 1 && fPieces.length <= 3) {
      const k = String(fPieces.length);
      firstPieceCountHist[k] = (firstPieceCountHist[k] || 0) + 1;
      for (const p of fPieces) {
        const cap = capitalizePiece(p);
        firstPieceFreqs[cap] = (firstPieceFreqs[cap] || 0) + 1;
      }
    }

    const sPieces = extractCleanPieces(row.family_name);
    if (sPieces.length >= 1 && sPieces.length <= 3) {
      const k = String(sPieces.length);
      familyPieceCountHist[k] = (familyPieceCountHist[k] || 0) + 1;
      for (const p of sPieces) {
        const lower = p.toLocaleLowerCase('en');
        surnamePieces.push(lower);
        surnameLengths.push(Array.from(lower).length);
      }
    }
  }

  if (Object.keys(firstPieceFreqs).length === 0) {
    throw new Error(`[${countryCode}] No valid first names found in raw names dataset`);
  }
  if (surnamePieces.length === 0) {
    throw new Error(`[${countryCode}] No valid family names found in raw names dataset`);
  }

  // Clean nouns into single Latin tokens
  const cleanNouns = [];
  for (const w of nounWords || []) {
    const pieces = extractCleanPieces(w, { allowHyphen: false });
    if (pieces.length === 1) {
      cleanNouns.push(pieces[0].toLocaleLowerCase('en'));
    }
  }

  // Compute surname-only length bounds (robust 5th..95th percentile clamped to sensible limits)
  surnameLengths.sort((a, b) => a - b);
  const rawMin = computePercentile(surnameLengths, 0.05);
  const rawMax = computePercentile(surnameLengths, 0.95);
  const minLen = Math.max(3, Math.min(rawMin, 8));
  const maxLen = Math.max(minLen + 2, Math.min(16, rawMax));

  // Build weighted trigram transition table (effective 70% surnames / 30% nouns by normalizing corpus totals)
  const sTrigrams = accumulateTrigramCounts(surnamePieces);
  const nTrigrams = accumulateTrigramCounts(cleanNouns);
  const hasNouns = nTrigrams.totalTransitions > 0;
  const effSurnameW = hasNouns ? surnameWeight : 1.0;
  const effNounW = hasNouns ? nounWeight : 0.0;

  const allContexts = new Set([...sTrigrams.ctxMap.keys(), ...nTrigrams.ctxMap.keys()]);
  const transitions = {};

  for (const ctx of Array.from(allContexts).sort()) {
    const sNext = sTrigrams.ctxMap.get(ctx);
    const nNext = nTrigrams.ctxMap.get(ctx);
    const merged = {};

    if (sNext && sTrigrams.totalTransitions > 0) {
      const scale = effSurnameW / sTrigrams.totalTransitions;
      for (const [ch, cnt] of sNext.entries()) {
        merged[ch] = (merged[ch] || 0) + cnt * scale;
      }
    }
    if (nNext && nTrigrams.totalTransitions > 0 && effNounW > 0) {
      const scale = effNounW / nTrigrams.totalTransitions;
      for (const [ch, cnt] of nNext.entries()) {
        merged[ch] = (merged[ch] || 0) + cnt * scale;
      }
    }

    const probs = normalizeCountsToProbs(merged, 5);
    if (Object.keys(probs).length > 0) {
      transitions[ctx] = probs;
    }
  }

  // Sort first-name pieces by descending frequency for readability
  const sortedFirstPieces = {};
  for (const [k, v] of Object.entries(firstPieceFreqs).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))) {
    sortedFirstPieces[k] = v;
  }

  const firstNamesModel = {
    countryCode,
    sampleCount: nameRows.length,
    pieceCountProbs: normalizeCountsToProbs(firstPieceCountHist, 5),
    pieces: sortedFirstPieces
  };

  const ngramsModel = {
    countryCode,
    langCode,
    order: 3,
    surnameWeight: effSurnameW,
    nounWeight: effNounW,
    surnamePieceCount: surnamePieces.length,
    nounCount: cleanNouns.length,
    pieceCountProbs: normalizeCountsToProbs(familyPieceCountHist, 5),
    minLen,
    maxLen,
    transitions
  };

  return { firstNamesModel, ngramsModel };
}

/**
 * Generates a realistic firstName from `{country_code}-first-names.json`.
 */
export function generateFirstName(firstNamesModel, rng) {
  const count = Math.max(1, Number(sampleWeightedMap(firstNamesModel.pieceCountProbs, rng)) || 1);
  const chosen = [];
  const used = new Set();

  for (let i = 0; i < count; i++) {
    let pick = null;
    for (let attempt = 0; attempt < 25; attempt++) {
      const candidate = sampleWeightedMap(firstNamesModel.pieces, rng);
      if (!used.has(candidate)) {
        pick = candidate;
        break;
      }
    }
    if (!pick) pick = sampleWeightedMap(firstNamesModel.pieces, rng);
    used.add(pick);
    chosen.push(pick);
  }
  return chosen.join(' ');
}

function generateSingleMarkovPiece(ngramsModel, rng) {
  const { transitions, minLen, maxLen } = ngramsModel;
  const maxAttempts = 80;
  let fallback = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let c0 = '^';
    let c1 = '^';
    const chars = [];
    let aborted = false;

    for (let step = 0; step < maxLen + 4; step++) {
      const ctx = c0 + c1;
      const dist = transitions[ctx];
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
    if (!fallback && chars.length >= 2 && LATIN_WORD_RE.test(raw)) {
      fallback = capitalizePiece(raw);
    }
  }

  return fallback || 'Rossi';
}

/**
 * Generates a realistic lastName from `{country_code}-ngrams-probs.json`.
 */
export function generateLastName(ngramsModel, rng) {
  const count = Math.max(1, Number(sampleWeightedMap(ngramsModel.pieceCountProbs, rng)) || 1);
  const chosen = [];
  const used = new Set();

  for (let i = 0; i < count; i++) {
    let piece = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const cand = generateSingleMarkovPiece(ngramsModel, rng);
      if (!used.has(cand)) {
        piece = cand;
        break;
      }
    }
    if (!piece) piece = generateSingleMarkovPiece(ngramsModel, rng);
    used.add(piece);
    chosen.push(piece);
  }

  return chosen.join(' ');
}
