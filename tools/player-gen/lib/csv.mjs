/**
 * Minimal zero-dependency RFC-4180 CSV parser/serializer & deterministic PRNG helpers.
 */

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      if (row.length > 1 || row[0].trim() !== '') {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0].trim() !== '') {
      rows.push(row);
    }
  }

  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const rec = {};
    for (let j = 0; j < header.length; j++) {
      rec[header[j]] = (rows[i][j] ?? '').trim();
    }
    records.push(rec);
  }
  return records;
}

function escapeCsvField(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeCsv(columns, records) {
  const lines = [columns.map(escapeCsvField).join(',')];
  for (const rec of records) {
    lines.push(columns.map((c) => escapeCsvField(rec[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function createRng(seed = 42) {
  let state = (Number(seed) >>> 0) || 1;
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Box-Muller standard normal sample N(0, 1).
 */
export function sampleNormal(rng) {
  let u = 0;
  let v = 0;
  while (u <= 1e-12) u = rng();
  while (v <= 1e-12) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Samples a key from a `{ key: weight }` map (weights need not sum to 1).
 */
export function sampleWeightedMap(weightMap, rng) {
  const entries = Object.entries(weightMap).filter(([, w]) => Number(w) > 0);
  if (entries.length === 0) {
    throw new Error('Cannot sample from empty weight map');
  }
  let total = 0;
  for (const [, w] of entries) total += Number(w);
  let r = rng() * total;
  for (const [k, w] of entries) {
    r -= Number(w);
    if (r <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

/**
 * Samples a uniform integer in [minInt, maxInt] inclusive.
 */
export function sampleInt(minInt, maxInt, rng) {
  const lo = Math.ceil(minInt);
  const hi = Math.floor(maxInt);
  return lo + Math.floor(rng() * (hi - lo + 1));
}
