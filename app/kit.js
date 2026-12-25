import * as THREE from 'three';
import { Config } from './config.js';

export function getShirtModelConfig(modelKey) {
  return Config.shirtModels[modelKey] || Config.shirtModels.solid;
}

export function getShortsModelConfig(modelKey) {
  return Config.shortsModels[modelKey] || Config.shortsModels.long;
}

export function getSocksModelConfig(modelKey) {
  return Config.socksModels[modelKey] || Config.socksModels.long;
}

export function getShirtSleeveColor(shirtKit, side = 'right') {
  const model = getShirtModelConfig(shirtKit.model);
  const idx = side === 'left'
    ? (model.leftSleeveColorIndex ?? model.sleeveColorIndex ?? 0)
    : (model.rightSleeveColorIndex ?? model.sleeveColorIndex ?? 0);
  return shirtKit.colors[idx] ?? shirtKit.colors[0];
}

export function getShirtWaistColor(shirtKit) {
  const model = getShirtModelConfig(shirtKit.model);
  const idx = model.waistColorIndex ?? 0;
  return shirtKit.colors[idx] ?? shirtKit.colors[0];
}

export function resolveKitColorHex(colorIdOrHex) {
  if (typeof colorIdOrHex === 'number') return colorIdOrHex;
  const entry = (Config.kitPalette || []).find((c) => c.id === colorIdOrHex);
  return entry ? entry.hex : 0x2563eb;
}

function perceptualColorDist(hexA, hexB) {
  const r1 = (hexA >> 16) & 0xff;
  const g1 = (hexA >> 8) & 0xff;
  const b1 = hexA & 0xff;
  const r2 = (hexB >> 16) & 0xff;
  const g2 = (hexB >> 8) & 0xff;
  const b2 = hexB & 0xff;
  const rMean = 0.5 * (r1 + r2);
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  );
}

/**
 * Derives a solid-color goalkeeper kit (same color across shirt, shorts, and socks)
 * choosing the color from Config.kitPalette (excluding white and black) that is overall
 * most perceptually distinct from all colors used by the team's outfield kit.
 */
export function deriveGoalkeeperKit(outfieldKit) {
  const rawColors = [
    ...(outfieldKit?.shirt?.colors || []),
    outfieldKit?.shorts?.color,
    outfieldKit?.socks?.color
  ].filter((c) => c !== undefined && c !== null);

  const outfieldHexes = Array.from(new Set(rawColors.map(resolveKitColorHex)));
  const candidates = (Config.kitPalette || []).filter((c) => c.id !== 'white' && c.id !== 'black');

  let bestHex = 0x166534; // fallback green
  let bestMinDist = -1;
  let bestAvgDist = -1;

  for (const cand of candidates) {
    if (outfieldHexes.length === 0) {
      bestHex = cand.hex;
      break;
    }
    let minD = Infinity;
    let sumD = 0;
    for (const oh of outfieldHexes) {
      const d = perceptualColorDist(cand.hex, oh);
      if (d < minD) minD = d;
      sumD += d;
    }
    const avgD = sumD / outfieldHexes.length;
    if (minD > bestMinDist + 1e-6 || (Math.abs(minD - bestMinDist) <= 1e-6 && avgD > bestAvgDist)) {
      bestMinDist = minD;
      bestAvgDist = avgD;
      bestHex = cand.hex;
    }
  }

  return {
    shirt: {
      model: 'solid',
      colors: [bestHex, bestHex, bestHex]
    },
    shorts: {
      model: outfieldKit?.shorts?.model || 'long',
      color: bestHex
    },
    socks: {
      model: outfieldKit?.socks?.model || 'long',
      color: bestHex
    }
  };
}

/**
 * Converts a serialized dataset kit (with palette IDs or hex numbers) into a runtime
 * Mannequin kit object, automatically applying the solid contrasting goalkeeper kit if `isGoalkeeper`.
 */
export function resolveTeamKitToMannequinKit(teamKit, { isGoalkeeper = false } = {}) {
  if (isGoalkeeper) {
    return deriveGoalkeeperKit(teamKit);
  }
  const shirtModel = teamKit?.shirt?.model || 'solid';
  const rawShirtColors = Array.isArray(teamKit?.shirt?.colors) && teamKit.shirt.colors.length > 0
    ? teamKit.shirt.colors
    : ['blue', 'white'];
  const c0 = resolveKitColorHex(rawShirtColors[0]);
  const c1 = resolveKitColorHex(rawShirtColors[1] ?? rawShirtColors[0]);
  const c2 = resolveKitColorHex(rawShirtColors[2] ?? rawShirtColors[0]);

  return {
    shirt: {
      model: Config.shirtModels[shirtModel] ? shirtModel : 'solid',
      colors: [c0, c1, c2]
    },
    shorts: {
      model: teamKit?.shorts?.model || 'long',
      color: resolveKitColorHex(teamKit?.shorts?.color ?? 'black')
    },
    socks: {
      model: teamKit?.socks?.model || 'long',
      color: resolveKitColorHex(teamKit?.socks?.color ?? 'white')
    }
  };
}

function relativeLuminance(hex) {
  const r8 = ((hex >> 16) & 0xff) / 255;
  const g8 = ((hex >> 8) & 0xff) / 255;
  const b8 = (hex & 0xff) / 255;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8);
}

/**
 * Picks the color from Config.kitPalette with the highest WCAG contrast ratio against `bgHex`.
 */
export function getBestContrastKitColor(bgHex) {
  const bgLum = relativeLuminance(bgHex);
  let bestHex = 0xf8fafc;
  let bestRatio = -1;
  for (const entry of Config.kitPalette || []) {
    const lum = relativeLuminance(entry.hex);
    const ratio = (Math.max(bgLum, lum) + 0.05) / (Math.min(bgLum, lum) + 0.05);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestHex = entry.hex;
    }
  }
  return bestHex;
}

const JERSEY_NUMBER_TEX_CACHE = new Map();
let EMPTY_NUMBER_TEX = null;

function getEmptyNumberTexture() {
  if (!EMPTY_NUMBER_TEX) {
    EMPTY_NUMBER_TEX = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    EMPTY_NUMBER_TEX.needsUpdate = true;
  }
  return EMPTY_NUMBER_TEX;
}

/**
 * Procedurally renders a bold jersey number mask onto a cached 256x256 CanvasTexture
 * (white glyph on black background) sized so a wide 2-digit number like "88" fills the
 * back number box with a small inner margin, while single digits stay centered at matching scale.
 */
export function getJerseyNumberMaskTexture(shirtNumber) {
  const label = shirtNumber !== null && shirtNumber !== undefined && String(shirtNumber).trim() !== ''
    ? String(shirtNumber).trim()
    : '';
  if (!label) return getEmptyNumberTexture();

  if (JERSEY_NUMBER_TEX_CACHE.has(label)) {
    return JERSEY_NUMBER_TEX_CACHE.get(label);
  }

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return getEmptyNumberTexture();
  }

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return getEmptyNumberTexture();

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const fontSize = 188;
  ctx.font = `900 ${fontSize}px "Arial Black", "Impact", "Inter", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const padX = size * 0.08;
  const maxInnerW = size - padX * 2;
  const refWidth88 = Math.max(1, ctx.measureText('88').width);
  const labelWidth = Math.max(1, ctx.measureText(label).width);

  // Calibrate horizontal scale against "88" so 2-digit wide numbers fill the box cleanly
  // and single-digit numbers preserve the exact same crisp glyph proportion, centered.
  const baseScaleX = Math.min(1.0, maxInnerW / refWidth88);
  const scaleX = Math.min(baseScaleX, maxInnerW / labelWidth);

  const metrics = ctx.measureText(label);
  const ascent = metrics.actualBoundingBoxAscent || fontSize * 0.72;
  const descent = metrics.actualBoundingBoxDescent || fontSize * 0.04;
  const glyphH = Math.max(1, ascent + descent);
  const maxInnerH = size * 0.84;
  const scaleY = Math.min(1.0, maxInnerH / glyphH);
  const baselineY = (ascent - descent) * 0.5;

  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);
  ctx.scale(scaleX, scaleY);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 7;
  ctx.strokeText(label, 0, baselineY);
  ctx.fillText(label, 0, baselineY);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;

  JERSEY_NUMBER_TEX_CACHE.set(label, tex);
  return tex;
}

/**
 * Creates a PBR material for the chest prism using procedural vector patterns in GLSL.
 * Includes a solid primary-color central box on the back face displaying a high-contrast jersey number.
 */
export function createShirtChestMaterial(shirtKit, dimensions, shirtNumber = null) {
  const model = getShirtModelConfig(shirtKit.model);
  const hasNum = shirtNumber !== null && shirtNumber !== undefined && String(shirtNumber).trim() !== '';
  const uniforms = {
    uKitColor1: { value: new THREE.Color(shirtKit.colors[0]) },
    uKitColor2: { value: new THREE.Color(shirtKit.colors[1]) },
    uKitColor3: { value: new THREE.Color(shirtKit.colors[2] ?? shirtKit.colors[0]) },
    uNumberColor: { value: new THREE.Color(getBestContrastKitColor(shirtKit.colors[0])) },
    uNumberTex: { value: getJerseyNumberMaskTexture(shirtNumber) },
    uHasNumber: { value: hasNum ? 1.0 : 0.0 },
    uKitPattern: { value: model.patternId },
    uChestBottomW: { value: dimensions.chestBottomWidth },
    uChestTopW: { value: dimensions.chestTopWidth },
    uChestHeight: { value: dimensions.chestHeight }
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.6
  });

  material.userData.kitUniforms = uniforms;
  material.customProgramCacheKey = () => 'bailon-shirt-chest-v4';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;
varying vec3 vKitLocalNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vKitLocalPos = position;
vKitLocalNormal = normal;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;
varying vec3 vKitLocalNormal;
uniform vec3 uKitColor1;
uniform vec3 uKitColor2;
uniform vec3 uKitColor3;
uniform vec3 uNumberColor;
uniform sampler2D uNumberTex;
uniform float uHasNumber;
uniform int uKitPattern;
uniform float uChestBottomW;
uniform float uChestTopW;
uniform float uChestHeight;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 kitColor = uKitColor1;
  float yNorm = clamp(vKitLocalPos.y / max(uChestHeight, 0.001) + 0.5, 0.0, 1.0);
  float halfW = 0.5 * mix(uChestBottomW, uChestTopW, yNorm);
  float xNorm = vKitLocalPos.x / max(halfW, 0.001);

  if (abs(vKitLocalNormal.z) > 0.5) {
    if (uKitPattern == 1) {
      float wave = cos(3.14159265 * 4.5 * xNorm);
      float aa = max(fwidth(wave), 0.001);
      float blend = smoothstep(-aa, aa, -wave);
      kitColor = mix(uKitColor1, uKitColor2, blend);
    } else if (uKitPattern == 2) {
      float wave = sin(3.14159265 * 5.0 * yNorm);
      float aa = max(fwidth(wave), 0.001);
      float blend = smoothstep(-aa, aa, -wave);
      kitColor = mix(uKitColor1, uKitColor2, blend);
    } else if (uKitPattern == 6) {
      // 2-color checkers with square size matching H-Bands height (uChestHeight / 5)
      float cellSize = max(uChestHeight / 5.0, 0.01);
      float sy = sin(3.14159265 * (vKitLocalPos.y + 0.5 * uChestHeight) / cellSize);
      float sx = cos(3.14159265 * vKitLocalPos.x / cellSize);
      float checker = sy * sx;
      float aa = max(fwidth(checker), 0.002);
      float blend = smoothstep(-aa, aa, -checker);
      kitColor = mix(uKitColor1, uKitColor2, blend);
    }
  }

  // Wrap-around two-color splits (Diagonal, Horizontal Split, Vertical Split)
  if (uKitPattern == 3) {
    // Diagonal split centered on chest: right (-X) shoulder in color1, left (+X) shoulder in color2
    float diag = xNorm - 0.55 * (2.0 * yNorm - 1.0);
    float aa = max(fwidth(diag), 0.002);
    float blend = smoothstep(-aa, aa, diag);
    kitColor = mix(uKitColor1, uKitColor2, blend);
  } else if (uKitPattern == 4) {
    // 2 horizontal bands: upper half color1 (matching sleeves), lower half color2
    float aa = max(fwidth(yNorm), 0.002);
    float blend = 1.0 - smoothstep(0.5 - aa, 0.5 + aa, yNorm);
    kitColor = mix(uKitColor1, uKitColor2, blend);
  } else if (uKitPattern == 5) {
    // 2 vertical bands: right (-X) half color1, left (+X) half color2
    float aa = max(fwidth(xNorm), 0.002);
    float blend = smoothstep(-aa, aa, xNorm);
    kitColor = mix(uKitColor1, uKitColor2, blend);
  }

  // Solid primary-color central box on the back face + high-contrast jersey number
  if (vKitLocalNormal.z < -0.5) {
    float aaX = max(fwidth(xNorm), 0.002);
    float aaY = max(fwidth(yNorm), 0.002);
    float inX = 1.0 - smoothstep(0.58 - aaX, 0.58 + aaX, abs(xNorm));
    float inY = smoothstep(0.22 - aaY, 0.22 + aaY, yNorm) * (1.0 - smoothstep(0.80 - aaY, 0.80 + aaY, yNorm));
    float inBox = inX * inY;
    kitColor = mix(kitColor, uKitColor1, inBox);

    if (uHasNumber > 0.5 && inBox > 0.01) {
      // Looking at the back (-Z), mannequin +X (left arm) is on the viewer's left -> boxU goes from +0.58 to -0.58
      vec2 numUv = vec2((0.58 - xNorm) / 1.16, (yNorm - 0.22) / 0.58);
      float insideUv = step(0.0, numUv.x) * step(numUv.x, 1.0) * step(0.0, numUv.y) * step(numUv.y, 1.0);
      float numMask = texture2D(uNumberTex, clamp(numUv, 0.0, 1.0)).r * insideUv;
      kitColor = mix(kitColor, uNumberColor, numMask * inBox);
    }
  }

  diffuseColor.rgb = kitColor;
}`
      );
  };

  return material;
}

/**
 * Creates a PBR material for an upper arm where the sleeve always ends at mid-length (local y = 0).
 */
export function createShirtSleeveMaterial(shirtKit, side = 'right') {
  const uniforms = {
    uSleeveColor: { value: new THREE.Color(getShirtSleeveColor(shirtKit, side)) },
    uSkinColor: { value: new THREE.Color(Config.colors.skin) }
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.58
  });

  material.userData.kitUniforms = uniforms;
  material.customProgramCacheKey = () => 'bailon-shirt-sleeve-v1';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vKitLocalPos = position;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;
uniform vec3 uSleeveColor;
uniform vec3 uSkinColor;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float aa = max(fwidth(vKitLocalPos.y), 0.0005);
  float isSleeve = smoothstep(-aa, aa, vKitLocalPos.y);
  diffuseColor.rgb = mix(uSkinColor, uSleeveColor, isSleeve);
}`
      );
  };

  return material;
}

/**
 * Creates a PBR material for thighs where shorts cover the upper fraction (1/3 or 2/3) from the hip.
 */
export function createShortsThighMaterial(shortsKit, dimensions) {
  const model = getShortsModelConfig(shortsKit.model);
  const uniforms = {
    uShortsColor: { value: new THREE.Color(shortsKit.color) },
    uSkinColor: { value: new THREE.Color(Config.colors.skin) },
    uThighLength: { value: dimensions.thighLength },
    uShortsCoverage: { value: model.coverage }
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.62
  });

  material.userData.kitUniforms = uniforms;
  material.customProgramCacheKey = () => 'bailon-shorts-thigh-v1';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vKitLocalPos = position;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;
uniform vec3 uShortsColor;
uniform vec3 uSkinColor;
uniform float uThighLength;
uniform float uShortsCoverage;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float tFromTop = 0.5 - (vKitLocalPos.y / max(uThighLength, 0.001));
  float aa = max(fwidth(tFromTop), 0.002);
  float isShorts = 1.0 - smoothstep(uShortsCoverage - aa, uShortsCoverage + aa, tFromTop);
  diffuseColor.rgb = mix(uSkinColor, uShortsColor, isShorts);
}`
      );
  };

  return material;
}

/**
 * Creates a PBR material for shins where socks cover the lower fraction (1/4 or 3/4) from the foot.
 */
export function createSocksShinMaterial(socksKit, dimensions) {
  const model = getSocksModelConfig(socksKit.model);
  const uniforms = {
    uSocksColor: { value: new THREE.Color(socksKit.color) },
    uSkinColor: { value: new THREE.Color(Config.colors.skin) },
    uShinLength: { value: dimensions.shinLength },
    uSocksCoverage: { value: model.coverage }
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.64
  });

  material.userData.kitUniforms = uniforms;
  material.customProgramCacheKey = () => 'bailon-socks-shin-v1';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vKitLocalPos = position;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKitLocalPos;
uniform vec3 uSocksColor;
uniform vec3 uSkinColor;
uniform float uShinLength;
uniform float uSocksCoverage;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float tFromBottom = (vKitLocalPos.y / max(uShinLength, 0.001)) + 0.5;
  float aa = max(fwidth(tFromBottom), 0.002);
  float isSocks = 1.0 - smoothstep(uSocksCoverage - aa, uSocksCoverage + aa, tFromBottom);
  diffuseColor.rgb = mix(uSkinColor, uSocksColor, isSocks);
}`
      );
  };

  return material;
}

export function syncKitMaterials(materials, kit, dimensions, skinColor = Config.colors.skin, shirtNumber = null) {
  const shirtModel = getShirtModelConfig(kit.shirt.model);
  const chestUniforms = materials.shirt?.userData?.kitUniforms;
  if (chestUniforms) {
    chestUniforms.uKitColor1.value.setHex(kit.shirt.colors[0]);
    chestUniforms.uKitColor2.value.setHex(kit.shirt.colors[1]);
    chestUniforms.uKitColor3.value.setHex(kit.shirt.colors[2] ?? kit.shirt.colors[0]);
    chestUniforms.uNumberColor.value.setHex(getBestContrastKitColor(kit.shirt.colors[0]));
    if (shirtNumber !== undefined) {
      const hasNum = shirtNumber !== null && String(shirtNumber).trim() !== '';
      chestUniforms.uHasNumber.value = hasNum ? 1.0 : 0.0;
      chestUniforms.uNumberTex.value = getJerseyNumberMaskTexture(shirtNumber);
    }
    chestUniforms.uKitPattern.value = shirtModel.patternId;
    if (dimensions) {
      chestUniforms.uChestBottomW.value = dimensions.chestBottomWidth;
      chestUniforms.uChestTopW.value = dimensions.chestTopWidth;
      chestUniforms.uChestHeight.value = dimensions.chestHeight;
    }
  }

  const sleeveLeftUniforms = materials.sleeveLeft?.userData?.kitUniforms;
  if (sleeveLeftUniforms) {
    sleeveLeftUniforms.uSleeveColor.value.setHex(getShirtSleeveColor(kit.shirt, 'left'));
    sleeveLeftUniforms.uSkinColor.value.setHex(skinColor);
  }
  const sleeveRightUniforms = materials.sleeveRight?.userData?.kitUniforms;
  if (sleeveRightUniforms) {
    sleeveRightUniforms.uSleeveColor.value.setHex(getShirtSleeveColor(kit.shirt, 'right'));
    sleeveRightUniforms.uSkinColor.value.setHex(skinColor);
  }
  const sleeveUniforms = materials.sleeve?.userData?.kitUniforms;
  if (sleeveUniforms) {
    sleeveUniforms.uSleeveColor.value.setHex(getShirtSleeveColor(kit.shirt, 'right'));
    sleeveUniforms.uSkinColor.value.setHex(skinColor);
  }

  if (materials.short) {
    materials.short.color.setHex(kit.shorts.color);
  }

  const shortsModel = getShortsModelConfig(kit.shorts.model);
  const thighUniforms = materials.shortsThigh?.userData?.kitUniforms;
  if (thighUniforms) {
    thighUniforms.uShortsColor.value.setHex(kit.shorts.color);
    thighUniforms.uSkinColor.value.setHex(skinColor);
    thighUniforms.uShortsCoverage.value = shortsModel.coverage;
    if (dimensions) {
      thighUniforms.uThighLength.value = dimensions.thighLength;
    }
  }

  const socksModel = getSocksModelConfig(kit.socks.model);
  const shinUniforms = materials.socksShin?.userData?.kitUniforms;
  if (shinUniforms) {
    shinUniforms.uSocksColor.value.setHex(kit.socks.color);
    shinUniforms.uSkinColor.value.setHex(skinColor);
    shinUniforms.uSocksCoverage.value = socksModel.coverage;
    if (dimensions) {
      shinUniforms.uShinLength.value = dimensions.shinLength;
    }
  }
}
