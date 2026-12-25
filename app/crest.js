import { getBestContrastKitColor, resolveKitColorHex } from './kit.js';

let crestClipCounter = 0;

export function countryCodeToFlag(code) {
  const cc = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return cc || '—';
  const base = 0x1f1e6;
  return String.fromCodePoint(
    base + (cc.charCodeAt(0) - 65),
    base + (cc.charCodeAt(1) - 65)
  );
}

export const ROLE_ORDER = { GK: 0, B: 1, M: 2, F: 3 };

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function roleBadgeClass(role) {
  switch (role) {
    case 'GK': return 'bg-amber-100 text-amber-800 border-amber-200';
    case 'B':  return 'bg-sky-100 text-sky-800 border-sky-200';
    case 'M':  return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    case 'F':  return 'bg-rose-100 text-rose-800 border-rose-200';
    default:   return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export function renderSkillStarsHtml(val) {
  const n = Math.max(0, Math.min(5, Math.round(Number(val) || 0)));
  const filledColor =
    n <= 1 ? 'text-rose-600'
      : n >= 5 ? 'text-emerald-600'
        : 'text-amber-500';
  const filled = n > 0 ? `<span class="${filledColor}">${'★'.repeat(n)}</span>` : '';
  const empty = n < 5 ? `<span class="text-slate-300">${'★'.repeat(5 - n)}</span>` : '';
  return `<span class="inline-flex items-center tracking-[-1.5px] text-[11px] leading-none whitespace-nowrap" title="${n}★">${filled}${empty}</span>`;
}

function hexToCss(hex) {
  return `#${(Number(hex) >>> 0).toString(16).padStart(6, '0')}`;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getShapePath(shape) {
  switch (shape) {
    case 'heater':
      return 'M 14 10 L 86 10 L 86 48 C 86 74 68 88 50 94 C 32 88 14 74 14 48 Z';
    case 'circle':
      return 'M 50 8 A 42 42 0 1 0 50 92 A 42 42 0 1 0 50 8 Z';
    case 'oval':
      return 'M 50 6 C 74 6 88 26 88 50 C 88 74 74 94 50 94 C 26 94 12 74 12 50 C 12 26 26 6 50 6 Z';
    case 'diamond':
      return 'M 50 6 L 92 50 L 50 94 L 8 50 Z';
    case 'hex':
      return 'M 50 6 L 88 26 L 88 74 L 50 94 L 12 74 L 12 26 Z';
    case 'shield':
    default:
      return 'M 14 12 Q 50 4 86 12 L 86 52 Q 86 78 50 94 Q 14 78 14 52 Z';
  }
}

function buildPatternMarkup(pattern, c1Css, c2Css, c3Css) {
  switch (pattern) {
    case 'vertical_stripes':
      return (
        `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>` +
        `<rect x="15" y="0" width="14" height="100" fill="${c2Css}"/>` +
        `<rect x="43" y="0" width="14" height="100" fill="${c2Css}"/>` +
        `<rect x="71" y="0" width="14" height="100" fill="${c2Css}"/>`
      );
    case 'horizontal_stripes':
      return (
        `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>` +
        `<rect x="0" y="16" width="100" height="14" fill="${c2Css}"/>` +
        `<rect x="0" y="44" width="100" height="14" fill="${c2Css}"/>` +
        `<rect x="0" y="72" width="100" height="14" fill="${c2Css}"/>`
      );
    case 'half_vertical':
      return (
        `<rect x="0" y="0" width="50" height="100" fill="${c1Css}"/>` +
        `<rect x="50" y="0" width="50" height="100" fill="${c2Css}"/>`
      );
    case 'half_horizontal':
      return (
        `<rect x="0" y="0" width="100" height="50" fill="${c1Css}"/>` +
        `<rect x="0" y="50" width="100" height="50" fill="${c2Css}"/>`
      );
    case 'quarters':
      return (
        `<rect x="0" y="0" width="50" height="50" fill="${c1Css}"/>` +
        `<rect x="50" y="0" width="50" height="50" fill="${c2Css}"/>` +
        `<rect x="0" y="50" width="50" height="50" fill="${c2Css}"/>` +
        `<rect x="50" y="50" width="50" height="50" fill="${c1Css}"/>`
      );
    case 'diagonal_sash':
      return (
        `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>` +
        `<polygon points="-10,22 22,-10 110,78 78,110" fill="${c2Css}"/>`
      );
    case 'chevron':
      return (
        `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>` +
        `<polygon points="0,34 50,62 100,34 100,56 50,84 0,56" fill="${c2Css}"/>`
      );
    case 'cross':
      return (
        `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>` +
        `<rect x="41" y="0" width="18" height="100" fill="${c2Css}"/>` +
        `<rect x="0" y="41" width="100" height="18" fill="${c2Css}"/>` +
        `<rect x="46" y="0" width="8" height="100" fill="${c3Css}" opacity="0.35"/>`
      );
    case 'solid':
    default:
      return `<rect x="0" y="0" width="100" height="100" fill="${c1Css}"/>`;
  }
}

function buildChargeIconMarkup(icon, colorCss, cy = 50, scale = 1.0) {
  let inner = '';
  switch (icon) {
    case 'star':
      inner = `<polygon points="0,-16 4.5,-5 16,-5 7,2 10,14 0,7 -10,14 -7,2 -16,-5 -4.5,-5" fill="${colorCss}"/>`;
      break;
    case 'crown':
      inner = `<path d="M -15 8 L -17 -6 L -7 1 L 0 -11 L 7 1 L 17 -6 L 15 8 Z M -15 11 L 15 11 L 15 14 L -15 14 Z" fill="${colorCss}"/>`;
      break;
    case 'tower':
      inner = `<path d="M -11 14 L -11 -8 L -14 -8 L -14 -14 L -8 -14 L -8 -10 L -3 -10 L -3 -14 L 3 -14 L 3 -10 L 8 -10 L 8 -14 L 14 -14 L 14 -8 L 11 -8 L 11 14 Z" fill="${colorCss}"/>`;
      break;
    case 'eagle':
      inner = `<path d="M 0 -13 L 4 -6 L 17 -9 L 11 1 L 15 7 L 4 5 L 0 14 L -4 5 L -15 7 L -11 1 L -17 -9 L -4 -6 Z" fill="${colorCss}"/>`;
      break;
    case 'lion':
      inner = `<circle cx="0" cy="-2" r="12" fill="${colorCss}"/><circle cx="-8" cy="-11" r="4.5" fill="${colorCss}"/><circle cx="8" cy="-11" r="4.5" fill="${colorCss}"/>`;
      break;
    case 'anchor':
      inner = `<path d="M -2 -14 L 2 -14 L 2 8 C 8 8 12 4 13 -1 L 17 0 C 15 9 9 14 0 14 C -9 14 -15 9 -17 0 L -13 -1 C -12 4 -8 8 -2 8 Z M -9 -7 L 9 -7 L 9 -3 L -9 -3 Z" fill="${colorCss}"/>`;
      break;
    case 'bolt':
      inner = `<polygon points="3,-16 -11,2 -1,2 -4,16 11,-2 1,-2" fill="${colorCss}"/>`;
      break;
    case 'ball':
    default:
      inner =
        `<circle cx="0" cy="0" r="13" fill="none" stroke="${colorCss}" stroke-width="3.2"/>` +
        `<polygon points="0,-6 5.7,-1.9 3.5,4.9 -3.5,4.9 -5.7,-1.9" fill="${colorCss}"/>`;
      break;
  }
  return `<g transform="translate(50 ${cy}) scale(${scale})">${inner}</g>`;
}

/**
 * Renders a team's structured `crest` object into compact HTML:
 *  - National team (`type === 'flag'`): country flag emoji sized cleanly to `size` px.
 *  - Club (`type === 'procedural'`): 4-layer native inline SVG on viewBox="0 0 100 100".
 */
export function renderCrestHtml(crest, { size = 16 } = {}) {
  if (!crest || crest.type === 'flag') {
    const flag = countryCodeToFlag(crest?.country);
    const fontSize = Math.max(12, Math.round(size * 0.92));
    return `<span class="inline-flex items-center justify-center leading-none select-none" style="width:${size}px;height:${size}px;font-size:${fontSize}px" title="${escapeXml(crest?.country || '')}">${flag}</span>`;
  }

  const clipId = `bailon-crest-${++crestClipCounter}`;
  const cols = Array.isArray(crest.colors) && crest.colors.length >= 3
    ? crest.colors
    : ['blue', 'white', 'black'];
  const c1Hex = resolveKitColorHex(cols[0]);
  const c2Hex = resolveKitColorHex(cols[1]);
  const c3Hex = resolveKitColorHex(cols[2]);
  const c1Css = hexToCss(c1Hex);
  const c2Css = hexToCss(c2Hex);
  const c3Css = hexToCss(c3Hex);

  const shapePath = getShapePath(crest.shape);
  const patternMarkup = buildPatternMarkup(crest.pattern, c1Css, c2Css, c3Css);

  // Border uses c3 (or highest contrast against c1 if c3 matches c1)
  const borderHex = c3Hex !== c1Hex ? c3Hex : getBestContrastKitColor(c1Hex);
  const borderCss = hexToCss(borderHex);
  const borderMarkup = crest.border === 'double'
    ? `<path d="${shapePath}" fill="none" stroke="${borderCss}" stroke-width="7.5"/>` +
      `<path d="${shapePath}" fill="none" stroke="${hexToCss(getBestContrastKitColor(borderHex))}" stroke-width="2.2"/>`
    : `<path d="${shapePath}" fill="none" stroke="${borderCss}" stroke-width="6.5"/>`;

  // Charge layer (monogram / icon / combo) with optional solid readability medallion on busy patterns
  const ch = crest.charge || {};
  const badgeBgHex = ch.badge ? c1Hex : c1Hex;
  const fgCss = hexToCss(getBestContrastKitColor(badgeBgHex));
  let chargeMarkup = '';
  if (ch.badge) {
    chargeMarkup += `<circle cx="50" cy="50" r="24" fill="${c1Css}" stroke="${borderCss}" stroke-width="2.5"/>`;
  }
  if (ch.kind === 'icon' && ch.icon) {
    chargeMarkup += buildChargeIconMarkup(ch.icon, fgCss, 50, ch.badge ? 0.92 : 1.15);
  } else if (ch.kind === 'combo') {
    if (ch.icon) chargeMarkup += buildChargeIconMarkup(ch.icon, fgCss, 40, 0.65);
    if (ch.text) {
      chargeMarkup += `<text x="50" y="66" text-anchor="middle" fill="${fgCss}" font-family="Arial Black, Inter, sans-serif" font-weight="900" font-size="18">${escapeXml(ch.text)}</text>`;
    }
  } else if (ch.text) {
    chargeMarkup += `<text x="50" y="57" text-anchor="middle" fill="${fgCss}" font-family="Arial Black, Inter, sans-serif" font-weight="900" font-size="22">${escapeXml(ch.text)}</text>`;
  }

  return (
    `<svg class="inline-block shrink-0 align-middle" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">` +
    `<defs><clipPath id="${clipId}"><path d="${shapePath}"/></clipPath></defs>` +
    `<g clip-path="url(#${clipId})">${patternMarkup}</g>` +
    `${borderMarkup}${chargeMarkup}</svg>`
  );
}
