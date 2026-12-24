/**
 * Procedural trait generator for Bailon players:
 *  - Physical presets (totalHeight, hipRatio, shoulderWidth, pelvisWidth) + fake heightCm & weightKg
 *  - Country-conditioned aesthetics (skinColor, hairColor) + uniform head features (hair, beard, nose)
 *  - Sport characteristics (preferredFoot 75/25, weight-correlated strength & agility with 50% peak /
 *    10% farthest-star probability, and total 6-skill stars drawn from a Gaussian centered at 18).
 */

import { sampleWeightedMap, sampleNormal, sampleInt } from './csv.mjs';

// Precompute all 4-tuples in {1..5}^4 grouped by their sum R in [4..20] for exact uniform sampling
const QUADS_BY_SUM = (() => {
  const buckets = new Map();
  for (let a = 1; a <= 5; a++) {
    for (let b = 1; b <= 5; b++) {
      for (let c = 1; c <= 5; c++) {
        for (let d = 1; d <= 5; d++) {
          const sum = a + b + c + d;
          let arr = buckets.get(sum);
          if (!arr) {
            arr = [];
            buckets.set(sum, arr);
          }
          arr.push([a, b, c, d]);
        }
      }
    }
  }
  return buckets;
})();

/**
 * Builds the exact 5-star probability distribution centered at `targetStar` (1..5) such that:
 *   - P(targetStar) = peakProb (default 0.50)
 *   - P(farthest star(s)) = minProb (default 0.10, i.e. 5x lower than peak)
 *   - Intermediate stars decrease linearly with distance |k - targetStar|
 *   - Total probability sums to 1.00.
 *
 * Example for targetStar = 3: [0.10, 0.15, 0.50, 0.15, 0.10].
 */
export function buildWeightCorrelatedStarProbs(targetStar, peakProb = 0.50, minProb = 0.10) {
  const kStar = Math.max(1, Math.min(5, Math.round(targetStar)));
  const others = [1, 2, 3, 4, 5].filter((k) => k !== kStar);
  const maxDist = Math.max(...others.map((k) => Math.abs(k - kStar)));
  const remainingMass = Math.max(0, 1.0 - peakProb);
  const surplus = Math.max(0, remainingMass - others.length * minProb);

  // Linearly increasing closeness weights: 0 at maxDist, positive for closer stars
  const closeness = others.map((k) => maxDist - Math.abs(k - kStar));
  const closenessSum = closeness.reduce((acc, v) => acc + v, 0);

  const probs = {};
  probs[String(kStar)] = peakProb;
  for (let i = 0; i < others.length; i++) {
    const extra = closenessSum > 0 ? (surplus * closeness[i]) / closenessSum : surplus / others.length;
    probs[String(others[i])] = minProb + extra;
  }
  return probs;
}

/**
 * Resolves `totalHeightProbs` for a given normalized country average height `u in [0, 1]`
 * (0 = shortest country in countries.csv, 1 = tallest country):
 *   - Each non-M preset (`XS`, `S`, `L`, `XL`) supports either a `[pLow, pHigh]` linear range
 *     or a fixed scalar probability.
 *   - `M` is computed automatically to complete the sum to 1.0 (unless explicitly supplied as scalar).
 */
export function resolveTotalHeightProbs(totalHeightProbs, countryHeightU = 0.5) {
  const u = Math.max(0, Math.min(1, Number(countryHeightU) || 0));
  const resolved = {};
  let nonMSum = 0;

  for (const preset of ['XS', 'S', 'L', 'XL']) {
    const spec = totalHeightProbs?.[preset];
    let p = 0;
    if (Array.isArray(spec) && spec.length >= 2) {
      const pLow = Number(spec[0]) || 0;
      const pHigh = Number(spec[1]) || 0;
      p = Math.max(0, pLow + (pHigh - pLow) * u);
    } else if (typeof spec === 'number') {
      p = Math.max(0, spec);
    }
    resolved[preset] = p;
    nonMSum += p;
  }

  resolved.M = Math.max(0, 1.0 - nonMSum);
  return resolved;
}

/**
 * Generates all non-name traits (physique, fake heightCm/weightKg, aesthetics, sport skills)
 * for a single player given a country row from `countries.csv`, `traits-probs.json`, and
 * optional `{ minAvgHeightCm, maxAvgHeightCm }` computed across `countries.csv`.
 */
export function generatePlayerTraits(countryRow, traitsCfg, rng, countryHeightBounds = null) {
  const phys = traitsCfg.physique;
  const aes = traitsCfg.aesthetics;
  const sport = traitsCfg.sport;

  // 1. Physical mannequin presets (totalHeight conditioned on country avg_height_cm; others uniform)
  let countryHeightU = 0.5;
  const avgH = Number(countryRow?.avg_height_cm);
  if (
    Number.isFinite(avgH) &&
    countryHeightBounds &&
    Number.isFinite(countryHeightBounds.min) &&
    Number.isFinite(countryHeightBounds.max) &&
    countryHeightBounds.max > countryHeightBounds.min
  ) {
    countryHeightU = (avgH - countryHeightBounds.min) / (countryHeightBounds.max - countryHeightBounds.min);
  }
  const heightProbs = resolveTotalHeightProbs(phys.totalHeightProbs, countryHeightU);
  const totalHeight = sampleWeightedMap(heightProbs, rng);
  const hipRatio = sampleWeightedMap(phys.hipRatioProbs, rng);
  const shoulderWidth = sampleWeightedMap(phys.shoulderWidthProbs, rng);
  const pelvisWidth = sampleWeightedMap(phys.pelvisWidthProbs, rng);

  // 2. Fake heightCm (mannequin min..max scale + small noise)
  const hCfg = phys.heightCm;
  const baseHeightCm = hCfg.baseByPreset[totalHeight] ?? 180;
  const hNoise = sampleInt(-(hCfg.noiseRange ?? 4), hCfg.noiseRange ?? 4, rng);
  const heightCm = Math.max(hCfg.min ?? 148, Math.min(hCfg.max ?? 215, Math.round(baseHeightCm + hNoise)));

  // 3. Fake weightKg (linear combination of height, shoulderWidth, pelvisWidth; hipRatio excluded)
  const wCfg = phys.weightKg;
  const hNorm = wCfg.heightNormByPreset[totalHeight] ?? 0.5;
  const sNorm = wCfg.widthNormByPreset[shoulderWidth] ?? 0.5;
  const pNorm = wCfg.widthNormByPreset[pelvisWidth] ?? 0.5;
  const lw = wCfg.linearWeights;
  const linearIndex =
    (lw.totalHeight ?? 0.50) * hNorm +
    (lw.shoulderWidth ?? 0.25) * sNorm +
    (lw.pelvisWidth ?? 0.25) * pNorm;
  const wMin = wCfg.min ?? 55;
  const wMax = wCfg.max ?? 120;
  const baseWeightKg = wMin + (wMax - wMin) * linearIndex;
  const wNoise = sampleInt(-(wCfg.noiseRange ?? 3), wCfg.noiseRange ?? 3, rng);
  const weightKg = Math.max(wMin, Math.min(wMax, Math.round(baseWeightKg + wNoise)));

  // 4. Aesthetics: country-specific skinColor (4 tones) & hairColor (shared for hair & beard), uniform features
  const skinColor = sampleWeightedMap(
    {
      veryLight: Number(countryRow.skin_veryLight) || 0,
      light: Number(countryRow.skin_light) || 0,
      medium: Number(countryRow.skin_medium) || 0,
      dark: Number(countryRow.skin_dark) || 0
    },
    rng
  );
  const hairColor = sampleWeightedMap(
    {
      gray: Number(countryRow.hair_gray) || 0,
      blonde: Number(countryRow.hair_blonde) || 0,
      lightBrown: Number(countryRow.hair_lightBrown) || 0,
      darkBrown: Number(countryRow.hair_darkBrown) || 0
    },
    rng
  );
  const hair = sampleWeightedMap(aes.hairProbs, rng);
  const beard = sampleWeightedMap(aes.beardProbs, rng);
  const nose = sampleWeightedMap(aes.noseProbs, rng);

  // 5. Sport characteristics
  const role = sampleWeightedMap(
    sport.roleProbs || { GK: 0.03, B: 0.37, M: 0.35, F: 0.25 },
    rng
  );
  const preferredFoot = sampleWeightedMap(sport.preferredFootProbs, rng);

  // Target total star budget S ~ N(18, 3.0) clamped to [6, 30]
  const tsCfg = sport.totalStars;
  const rawTotal = (tsCfg.mean ?? 18) + (tsCfg.stdDev ?? 3.0) * sampleNormal(rng);
  const targetTotalStars = Math.max(
    tsCfg.min ?? 6,
    Math.min(tsCfg.max ?? 30, Math.round(rawTotal))
  );

  // Strength (direct) & Agility (inverse) conditioned linearly on weightKg in [55, 120]
  const wNorm = (weightKg - wMin) / Math.max(1, wMax - wMin);
  const peakProb = sport.weightCorrelatedSkills?.peakProb ?? 0.50;
  const minProb = sport.weightCorrelatedSkills?.minProb ?? 0.10;

  const strengthTargetStar = Math.round(1 + 4 * wNorm);
  const agilityTargetStar = Math.round(5 - 4 * wNorm);

  let strength = Number(sampleWeightedMap(buildWeightCorrelatedStarProbs(strengthTargetStar, peakProb, minProb), rng));
  let agility = Number(sampleWeightedMap(buildWeightCorrelatedStarProbs(agilityTargetStar, peakProb, minProb), rng));

  // Ensure remaining budget for the other 4 skills fits cleanly inside [4, 20]
  let remaining = targetTotalStars - (strength + agility);
  let toggle = 0;
  while (remaining < 4 && (strength > 1 || agility > 1)) {
    if (toggle % 2 === 0 && strength > 1) strength--;
    else if (agility > 1) agility--;
    else if (strength > 1) strength--;
    remaining = targetTotalStars - (strength + agility);
    toggle++;
  }
  while (remaining > 20 && (strength < 5 || agility < 5)) {
    if (toggle % 2 === 0 && strength < 5) strength++;
    else if (agility < 5) agility++;
    else if (strength < 5) strength++;
    remaining = targetTotalStars - (strength + agility);
    toggle++;
  }

  // Uniformly sample one of all 4-tuples in {1..5}^4 summing to `remaining`
  const clampedRem = Math.max(4, Math.min(20, remaining));
  const candidates = QUADS_BY_SUM.get(clampedRem);
  const quad = candidates[Math.floor(rng() * candidates.length)];
  const [technique, speed, stamina, intelligence] = quad;

  return {
    totalHeight,
    hipRatio,
    shoulderWidth,
    pelvisWidth,
    heightCm,
    weightKg,
    skinColor,
    hairColor,
    hair,
    beard,
    nose,
    role,
    preferredFoot,
    strength,
    technique,
    speed,
    stamina,
    agility,
    intelligence
  };
}
