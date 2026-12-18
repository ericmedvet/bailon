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

export function getShirtSleeveColor(shirtKit) {
  const model = getShirtModelConfig(shirtKit.model);
  return shirtKit.colors[model.sleeveColorIndex] ?? shirtKit.colors[0];
}

/**
 * Creates a PBR material for the chest prism using procedural vector patterns in GLSL.
 * Includes a solid primary-color central box on the back face for future jersey numbers.
 */
export function createShirtChestMaterial(shirtKit, dimensions) {
  const model = getShirtModelConfig(shirtKit.model);
  const uniforms = {
    uKitColor1: { value: new THREE.Color(shirtKit.colors[0]) },
    uKitColor2: { value: new THREE.Color(shirtKit.colors[1]) },
    uKitColor3: { value: new THREE.Color(shirtKit.colors[2]) },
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
  material.customProgramCacheKey = () => 'bailon-shirt-chest-v2';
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
    }
  }

  // Solid primary-color central box on the back face (reserved for squad number)
  if (vKitLocalNormal.z < -0.5) {
    float aaX = max(fwidth(xNorm), 0.002);
    float aaY = max(fwidth(yNorm), 0.002);
    float inX = 1.0 - smoothstep(0.58 - aaX, 0.58 + aaX, abs(xNorm));
    float inY = smoothstep(0.22 - aaY, 0.22 + aaY, yNorm) * (1.0 - smoothstep(0.80 - aaY, 0.80 + aaY, yNorm));
    kitColor = mix(kitColor, uKitColor1, inX * inY);
  }

  diffuseColor.rgb = kitColor;
}`
      );
  };

  return material;
}

/**
 * Creates a PBR material for upper arms where the sleeve always ends at mid-length (local y = 0).
 */
export function createShirtSleeveMaterial(shirtKit) {
  const uniforms = {
    uSleeveColor: { value: new THREE.Color(getShirtSleeveColor(shirtKit)) },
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

export function syncKitMaterials(materials, kit, dimensions, skinColor = Config.colors.skin) {
  const shirtModel = getShirtModelConfig(kit.shirt.model);
  const chestUniforms = materials.shirt?.userData?.kitUniforms;
  if (chestUniforms) {
    chestUniforms.uKitColor1.value.setHex(kit.shirt.colors[0]);
    chestUniforms.uKitColor2.value.setHex(kit.shirt.colors[1]);
    chestUniforms.uKitColor3.value.setHex(kit.shirt.colors[2]);
    chestUniforms.uKitPattern.value = shirtModel.patternId;
    if (dimensions) {
      chestUniforms.uChestBottomW.value = dimensions.chestBottomWidth;
      chestUniforms.uChestTopW.value = dimensions.chestTopWidth;
      chestUniforms.uChestHeight.value = dimensions.chestHeight;
    }
  }

  const sleeveUniforms = materials.sleeve?.userData?.kitUniforms;
  if (sleeveUniforms) {
    sleeveUniforms.uSleeveColor.value.setHex(getShirtSleeveColor(kit.shirt));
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
