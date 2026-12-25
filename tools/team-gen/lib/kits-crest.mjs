/**
 * Club kit (kit1 + disjoint-color kit2) & structured 4-layer crest parameter generator.
 *
 * Rules:
 *  - Uses the exact 7 shirt models, 2 shorts models (75% long / 25% short), 2 socks models
 *    (75% long / 25% short), and 8 kitPalette color IDs from app/config.js.
 *  - Anti-harlequin constraint: at most 3 distinct textile colors per kit.
 *  - No explicit col_num stored (computed automatically at render time for max WCAG contrast).
 *  - kit2 is randomly generated with the exact same rules using ONLY colors disjoint from kit1.
 *  - Crest stores ONLY structured 4-layer parameters (no redundant SVG string).
 */

import { sampleWeightedMap } from '../../player-gen/lib/csv.mjs';

const DEFAULT_PALETTE = ['blue', 'red', 'white', 'black', 'yellow', 'sky', 'orange', 'green'];

function pickUniform(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

function sampleDistinctColors(pool, count, rng) {
  const copy = [...pool];
  const chosen = [];
  const k = Math.min(count, copy.length);
  for (let i = 0; i < k; i++) {
    const idx = Math.floor(rng() * copy.length);
    chosen.push(copy[idx]);
    copy.splice(idx, 1);
  }
  return chosen;
}

/**
 * Generates a single kit from `allowedPalette` with at most `maxDistinct` textile colors.
 */
function generateSingleKit(allowedPalette, kitsCfg, rng) {
  const shirtModel = sampleWeightedMap(kitsCfg.shirtModelProbs, rng);
  const shortsModel = sampleWeightedMap(kitsCfg.shortsModelProbs, rng);
  const socksModel = sampleWeightedMap(kitsCfg.socksModelProbs, rng);
  const isTwoColorShirt = shirtModel !== 'solid';

  const maxDistinct = Math.max(2, Math.min(kitsCfg.maxDistinctTextileColors ?? 3, allowedPalette.length));
  // Choose 2 or 3 club textile colors for this kit (weighted slightly toward 2-3 coherent colors)
  const paletteSize = isTwoColorShirt
    ? (maxDistinct >= 3 && rng() < 0.45 ? 3 : 2)
    : (maxDistinct >= 3 && rng() < 0.35 ? 3 : (rng() < 0.80 ? 2 : 1));

  const kitColors = sampleDistinctColors(allowedPalette, paletteSize, rng);
  const shirtColors = isTwoColorShirt ? [kitColors[0], kitColors[1]] : [kitColors[0]];

  // Pick shorts & socks colors strictly from `kitColors` (guarantees |distinct textile colors| <= 3)
  let shortsColor;
  let socksColor;
  if (kitColors.length === 1) {
    shortsColor = kitColors[0];
    socksColor = kitColors[0];
  } else if (kitColors.length === 2) {
    shortsColor = rng() < 0.72 ? kitColors[1] : kitColors[0];
    socksColor = rng() < 0.55 ? kitColors[0] : kitColors[1];
  } else {
    // 3 colors: use 3rd color on shorts or socks so all 3 are meaningfully present
    if (rng() < 0.55) {
      shortsColor = kitColors[2];
      socksColor = rng() < 0.5 ? kitColors[0] : kitColors[1];
    } else {
      shortsColor = rng() < 0.5 ? kitColors[1] : kitColors[0];
      socksColor = kitColors[2];
    }
  }

  return {
    kit: {
      shirt: { model: shirtModel, colors: shirtColors },
      shorts: { model: shortsModel, color: shortsColor },
      socks: { model: socksModel, color: socksColor }
    },
    usedColors: Array.from(new Set([...shirtColors, shortsColor, socksColor]))
  };
}

/**
 * Generates `{ kit1, kit2, clubPalette }` for a club such that:
 *  - kit1 has <= 3 distinct textile colors
 *  - kit2 has <= 3 distinct textile colors and ZERO colors in common with kit1
 *  - clubPalette is a 3-color tuple [c1, c2, c3] derived from kit1 for the crest.
 */
export function generateClubKits(kitsCfg, rng) {
  const fullPalette = Array.isArray(kitsCfg?.palette) && kitsCfg.palette.length >= 6
    ? kitsCfg.palette
    : DEFAULT_PALETTE;

  const first = generateSingleKit(fullPalette, kitsCfg, rng);
  const usedInKit1 = new Set(first.usedColors);
  const disjointPalette = fullPalette.filter((c) => !usedInKit1.has(c));

  const second = generateSingleKit(disjointPalette, kitsCfg, rng);

  // Build 3-color crest palette [c1, c2, c3] inherited from kit1
  const clubPalette = [...first.usedColors];
  if (clubPalette.length < 3) {
    const neutrals = ['white', 'black', 'yellow'].filter((c) => !clubPalette.includes(c));
    const extras = [...neutrals, ...fullPalette.filter((c) => !clubPalette.includes(c))];
    while (clubPalette.length < 3 && extras.length > 0) {
      clubPalette.push(extras.shift());
    }
  }

  return {
    kit1: first.kit,
    kit2: second.kit,
    clubPalette: clubPalette.slice(0, 3)
  };
}

/**
 * Derives a compact 2-3 character monogram from a club's shortName (e.g. "AC Veronti" -> "ACV").
 */
export function deriveClubMonogram(shortName) {
  const tokens = String(shortName || '')
    .replace(/[^A-Za-zÀ-ÖØ-öø-ÿ\s-]/g, ' ')
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean);

  if (tokens.length === 0) return 'FC';
  if (tokens.length === 1) {
    return tokens[0].slice(0, 3).toLocaleUpperCase('en');
  }
  // If first token is already a 2-3 letter uppercase acronym (e.g. "AC", "FC", "SV"), combine with base initial
  if (tokens[0].length <= 3 && tokens[0] === tokens[0].toLocaleUpperCase('en')) {
    return (tokens[0] + tokens[1][0]).slice(0, 3).toLocaleUpperCase('en');
  }
  const initials = tokens.map((t) => t[0]).join('');
  return initials.slice(0, 3).toLocaleUpperCase('en');
}

const HIGH_CONTRAST_PATTERNS = new Set([
  'vertical_stripes',
  'horizontal_stripes',
  'half_vertical',
  'half_horizontal',
  'quarters',
  'diagonal_sash',
  'cross'
]);

/**
 * Generates structured 4-layer crest parameters (no SVG string) inheriting the 3 club colors.
 */
export function generateClubCrest(shortName, clubPalette, crestCfg, rng) {
  const shape = pickUniform(crestCfg.shapes, rng);
  const pattern = pickUniform(crestCfg.patterns, rng);
  const border = pickUniform(crestCfg.borders, rng);
  const chargeKind = sampleWeightedMap(crestCfg.chargeKinds, rng);
  const monogram = deriveClubMonogram(shortName);
  const icon = chargeKind === 'monogram' ? null : pickUniform(crestCfg.icons, rng);

  // Place charge on a small solid badge/medallion on busy multi-color patterns for crisp readability
  const needsBadge = HIGH_CONTRAST_PATTERNS.has(pattern);

  return {
    type: 'procedural',
    shape,
    pattern,
    border,
    colors: [...clubPalette],
    charge: {
      kind: chargeKind,
      text: chargeKind === 'icon' ? null : monogram,
      icon,
      badge: needsBadge
    }
  };
}
