import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Config } from './config.js';
import { computeTvAutoFov } from './math.js';

let _cachedGrassMicroTexture = null;

/**
 * Generates a deterministic, seamlessly tileable 512x512 procedural grass micro-grain texture
 * (mipmapped + anisotropic) for Option C hybrid turf rendering. Cached once per page session.
 */
function getProceduralGrassMicroTexture(maxAnisotropy = 8) {
  if (_cachedGrassMicroTexture) return _cachedGrassMicroTexture;
  if (typeof document === 'undefined') return null;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Deterministic LCG PRNG for reproducible zero-asset turf grain
  let seed = 0x51a7c3d9;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Base neutral-warm luminance around ~0.92 (multiplied cleanly onto Config.colors.fieldSurface in GLSL)
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Coarse 32x32 toroidal value-noise field for organic grass tuft clusters
  const gridN = 32;
  const grid = new Float32Array(gridN * gridN);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const sampleGrid = (u, v) => {
    const gx = u * gridN;
    const gy = v * gridN;
    const x0 = Math.floor(gx) % gridN;
    const y0 = Math.floor(gy) % gridN;
    const x1 = (x0 + 1) % gridN;
    const y1 = (y0 + 1) % gridN;
    const fx = gx - Math.floor(gx);
    const fy = gy - Math.floor(gy);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = grid[y0 * gridN + x0];
    const b = grid[y0 * gridN + x1];
    const c = grid[y1 * gridN + x0];
    const d = grid[y1 * gridN + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const clump = sampleGrid(u, v) - 0.5;
      const fine = (rand() - 0.5) * 0.11;
      const lum = Math.max(0.76, Math.min(1.06, 0.96 + clump * 0.09 + fine));
      const warm = (sampleGrid((u + 0.37) % 1, (v + 0.61) % 1) - 0.5) * 0.035;
      const idx = (y * size + x) * 4;
      data[idx]     = Math.max(0, Math.min(255, Math.round((lum + warm) * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round((lum + 0.01) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round((lum - warm * 0.8) * 255)));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle toroidal micro-blades (wrapped at edges so tile seams never appear)
  ctx.lineWidth = 1.0;
  for (let i = 0; i < 4200; i++) {
    const bx = rand() * size;
    const by = rand() * size;
    const len = 3.0 + rand() * 5.0;
    const ang = (rand() - 0.5) * 1.1;
    const dx = Math.sin(ang) * len;
    const dy = Math.cos(ang) * len;
    const bright = rand() > 0.48;
    ctx.strokeStyle = bright ? 'rgba(255, 255, 240, 0.085)' : 'rgba(18, 42, 16, 0.095)';
    for (const ox of [-size, 0, size]) {
      const x0 = bx + ox;
      if (x0 < -10 || x0 > size + 10) continue;
      for (const oy of [-size, 0, size]) {
        const y0 = by + oy;
        if (y0 < -10 || y0 > size + 10) continue;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + dx, y0 + dy);
        ctx.stroke();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(16, maxAnisotropy || 8));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  _cachedGrassMicroTexture = tex;
  return tex;
}

/**
 * Creates a hybrid Option-C MeshStandardMaterial for the pitch slab:
 *   - Hardware mipmapped + anisotropic procedural grass micro-grain (zero TV-camera shimmering)
 *   - World-space GLSL mowing stripes, non-repeating 2-octave macro variation, subtle goal-mouth
 *     wear, and distinct perimeter apron, preserving full Three.js PBR lighting and shadows.
 */
function createHybridPitchMaterial({ length, width, apron, hasGoals, goalSides = [], maxAnisotropy = 8 }) {
  const grassTex = getProceduralGrassMicroTexture(maxAnisotropy);
  const material = new THREE.MeshStandardMaterial({
    color: Config.colors.fieldSurface,
    roughness: 0.88,
    metalness: 0.0
  });

  if (!grassTex) return material;

  const isFullPitch = length >= 60 && width >= 40;
  const stripeWidth = isFullPitch ? 5.25 : 5.0; // 20 exact balanced stripes on 105m full pitch
  const hasGoalNeg = hasGoals && goalSides.includes(-1) ? 1.0 : 0.0;
  const hasGoalPos = hasGoals && goalSides.includes(1) ? 1.0 : 0.0;

  const uniforms = {
    uGrassTex:    { value: grassTex },
    uHalfL:       { value: length * 0.5 },
    uHalfW:       { value: width * 0.5 },
    uApron:       { value: apron },
    uStripeWidth: { value: stripeWidth },
    uTileMeters:  { value: 4.5 },
    uHasGoalNeg:  { value: hasGoalNeg },
    uHasGoalPos:  { value: hasGoalPos }
  };

  material.userData.pitchUniforms = uniforms;
  material.customProgramCacheKey = () => 'bailon-pitch-turf-v1';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vPitchLocalPos;
varying vec3 vPitchLocalNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vPitchLocalPos = position;
vPitchLocalNormal = normal;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vPitchLocalPos;
varying vec3 vPitchLocalNormal;
uniform sampler2D uGrassTex;
uniform float uHalfL;
uniform float uHalfW;
uniform float uApron;
uniform float uStripeWidth;
uniform float uTileMeters;
uniform float uHasGoalNeg;
uniform float uHasGoalPos;

float pitchHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float pitchNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = pitchHash(i);
  float b = pitchHash(i + vec2(1.0, 0.0));
  float c = pitchHash(i + vec2(0.0, 1.0));
  float d = pitchHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if (vPitchLocalNormal.y > 0.5) {
  vec2 wp = vPitchLocalPos.xz;

  // 1. Hardware mipmapped + anisotropic procedural grass micro-grain (constant metric scale)
  vec3 microTex = texture2D(uGrassTex, wp / max(0.5, uTileMeters)).rgb;

  // 2. Crisp world-space mowing stripes aligned cleanly to halfway line (x = 0)
  float stripeCoord = wp.x / max(1.0, uStripeWidth);
  float stripeIdx = floor(stripeCoord);
  float stripeFrac = fract(stripeCoord);
  float stripeBand = mod(stripeIdx, 2.0);
  float edgeW = clamp(0.16 / max(1.0, uStripeWidth), 0.01, 0.08);
  float nextBand = 1.0 - stripeBand;
  float stripeMix = mix(stripeBand, nextBand, smoothstep(1.0 - edgeW, 1.0, stripeFrac));
  // Subtle light/dark mowed sheen difference (preserves clean readability of white lines & grid)
  vec3 stripeTint = mix(vec3(0.955, 0.972, 0.952), vec3(1.045, 1.032, 1.015), stripeMix);

  // 3. Non-repeating 2-octave world-space macro turf variation (eliminates visible tiling from Stadium cam)
  float macro1 = pitchNoise(wp * 0.11 + vec2(7.3, 13.1));
  float macro2 = pitchNoise(wp * 0.045 + vec2(31.7, 5.9));
  float macroVal = (macro1 * 0.6 + macro2 * 0.4) - 0.5;
  vec3 macroTint = vec3(1.0 + macroVal * 0.055, 1.0 + macroVal * 0.045, 1.0 - macroVal * 0.035);

  // 4. Perimeter apron: slightly deeper cooler turf with softened stripe contrast outside white lines
  float outX = max(0.0, abs(wp.x) - uHalfL);
  float outZ = max(0.0, abs(wp.y) - uHalfW);
  float inApron = uApron > 0.05 ? smoothstep(0.0, 0.28, max(outX, outZ)) : 0.0;
  vec3 effectiveStripe = mix(stripeTint, vec3(0.915, 0.940, 0.925), inApron * 0.85);

  // 5. Subtle goal-mouth wear right in front of active regulation goals
  float wear = 0.0;
  if (uHasGoalNeg > 0.5) {
    vec2 gNeg = vec2((wp.x + uHalfL - 2.0) / 3.8, wp.y / 4.2);
    wear = max(wear, exp(-dot(gNeg, gNeg) * 1.45));
  }
  if (uHasGoalPos > 0.5) {
    vec2 gPos = vec2((wp.x - uHalfL + 2.0) / 3.8, wp.y / 4.2);
    wear = max(wear, exp(-dot(gPos, gPos) * 1.45));
  }
  wear *= (1.0 - inApron) * (0.65 + 0.35 * macro1);

  diffuseColor.rgb *= microTex * effectiveStripe * macroTint;
  vec3 wornColor = diffuseColor.rgb * vec3(1.10, 0.98, 0.82);
  diffuseColor.rgb = mix(diffuseColor.rgb, wornColor, wear * 0.24);
}`
      );
  };

  return material;
}

function createRedGoalNetTexture(repeatU, repeatV) {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(220, 38, 38, 0.92)';
  ctx.lineWidth = 6;
  // Crisp square net mesh tile
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(size, 0);
  ctx.moveTo(0, 0);
  ctx.lineTo(0, size);
  ctx.stroke();

  // Subtle inner knot highlight
  ctx.fillStyle = 'rgba(248, 113, 113, 0.85)';
  ctx.fillRect(0, 0, 5, 5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(Math.max(1, repeatU), Math.max(1, repeatV));
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Creates a reusable solid continuous ground ring (default diameter 2.0 m -> radius 1.0 m,
 * thickness 0.20 m) with an inward-pointing 0.20 m heading triangle on its inner front rim,
 * highlighting the active player controlled by a human-gamer or cpu-gamer (Blue / Red by team).
 */
export function createActivePlayerRing({
  radius = 1.0,
  thickness = 0.20,
  color = 0x38bdf8,
  opacity = 0.85,
  segments = 64
} = {}) {
  const rIn = Math.max(0.15, radius - thickness * 0.5);
  const rOut = radius + thickness * 0.5;
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  const group = new THREE.Group();
  group.position.set(0, 0.032, 0);
  group.visible = false;

  const ringMesh = new THREE.Mesh(new THREE.RingGeometry(rIn, rOut, segments), mat);
  ringMesh.rotation.x = -Math.PI * 0.5;
  group.add(ringMesh);

  // Small inward-pointing heading triangle (height = thickness = 0.20 m):
  // base flush on the inner rim (+Z in local mannequin heading frame), tip pointing toward center
  const triHeight = thickness;
  const halfBase = thickness * 0.72;
  const zBase = rIn + 0.01; // 1 cm overlap into the ring for a watertight joint
  const zTip = Math.max(0.05, rIn - triHeight);
  const triGeom = new THREE.BufferGeometry();
  triGeom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([
      -halfBase, 0, zBase,
       halfBase, 0, zBase,
       0,        0, zTip
    ], 3)
  );
  const triMesh = new THREE.Mesh(triGeom, mat);
  group.add(triMesh);

  return {
    mesh: group,
    setColor(hex) { mat.color.setHex(hex); },
    setPosition(x, z, heading = 0, y = 0.032) {
      group.position.set(x, y, z);
      group.rotation.y = heading || 0;
    },
    setVisible(v) { group.visible = Boolean(v); }
  };
}

/**
 * Creates a reusable white dashed ground ring whose diameter scales linearly with ball height
 * (1.0 m diameter / 0.5 m radius on turf up to 2.0 m diameter / 1.0 m radius at >= 10.0 m)
 * while preserving constant stroke thickness (~0.20 m) at every height.
 */
export function createHeightScaledBallRing({
  minRadius = 0.5,
  maxRadius = 1.0,
  maxHeight = 10.0,
  thickness = 0.20,
  color = 0xffffff,
  opacity = 0.92,
  dashCount = 12,
  dashRatio = 0.55
} = {}) {
  const positions = new Float32Array(dashCount * 6 * 3);
  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  geom.setAttribute('position', posAttr);

  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.set(0, 0.038, 0);
  mesh.visible = false;

  let lastRadius = -1;
  const stepAngle = (Math.PI * 2) / dashCount;
  const dashAngle = stepAngle * dashRatio;

  const rebuildRadius = (radius) => {
    const rIn = Math.max(0.05, radius - thickness * 0.5);
    const rOut = radius + thickness * 0.5;
    let o = 0;
    for (let i = 0; i < dashCount; i++) {
      const a0 = i * stepAngle;
      const a1 = a0 + dashAngle;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      const ix0 = rIn * c0,  iz0 = rIn * s0;
      const ox0 = rOut * c0, oz0 = rOut * s0;
      const ix1 = rIn * c1,  iz1 = rIn * s1;
      const ox1 = rOut * c1, oz1 = rOut * s1;

      positions[o++] = ix0; positions[o++] = 0; positions[o++] = iz0;
      positions[o++] = ox0; positions[o++] = 0; positions[o++] = oz0;
      positions[o++] = ox1; positions[o++] = 0; positions[o++] = oz1;

      positions[o++] = ix0; positions[o++] = 0; positions[o++] = iz0;
      positions[o++] = ox1; positions[o++] = 0; positions[o++] = oz1;
      positions[o++] = ix1; positions[o++] = 0; positions[o++] = iz1;
    }
    posAttr.needsUpdate = true;
    geom.computeBoundingSphere();
    lastRadius = radius;
  };

  rebuildRadius(minRadius);

  return {
    mesh,
    update(x, y, z, ballRadius = Config.ball.radius) {
      const hSpan = Math.max(0.5, maxHeight - ballRadius);
      const t = Math.max(0, Math.min(1, ((y || 0) - ballRadius) / hSpan));
      const r = minRadius + t * (maxRadius - minRadius);
      if (Math.abs(r - lastRadius) > 0.004) {
        rebuildRadius(r);
      }
      mesh.position.set(x, 0.038, z);
    },
    setVisible(v) { mesh.visible = Boolean(v); }
  };
}

/**
 * Creates a reusable 8-triangle ground landing reticle (no ring — 8 inward-pointing triangles
 * spaced 45° apart around the same 2.0 m virtual diameter as the active player ring), oriented
 * so one axis aligns with the incoming ball's horizontal arrival direction.
 */
export function createBallLandingMarker({
  radius = 1.0,
  thickness = 0.22,
  triangleCount = 8,
  color = 0xffffff,
  opacity = 0.92
} = {}) {
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  const group = new THREE.Group();
  group.position.set(0, 0.036, 0);
  group.visible = false;

  const rBase = radius + thickness * 0.15;
  const rTip = Math.max(0.10, rBase - thickness * 1.15);
  const halfBase = thickness * 0.78;

  const verts = [];
  const count = Math.max(4, Math.round(triangleCount));
  const stepAngle = (Math.PI * 2) / count;
  for (let i = 0; i < count; i++) {
    const a = i * stepAngle;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Local triangle in (+Z radial, +X tangent) rotated by angle `a` around Y:
    // base at rBase, tip pointing inward at rTip
    const pts = [
      [-halfBase, rBase],
      [ halfBase, rBase],
      [ 0,        rTip]
    ];
    for (const [lx, lz] of pts) {
      const rx = lx * ca + lz * sa;
      const rz = -lx * sa + lz * ca;
      verts.push(rx, 0, rz);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const mesh = new THREE.Mesh(geom, mat);
  group.add(mesh);

  return {
    mesh: group,
    setColor(hex) { mat.color.setHex(hex); },
    setPosition(x, z, arrivalHeading = 0, y = 0.036) {
      group.position.set(x, y, z);
      group.rotation.y = arrivalHeading || 0;
    },
    setVisible(v) { group.visible = Boolean(v); }
  };
}

/**
 * Minimalist Three.js renderer with 20m x 12m field and ~45-degree full-pitch overhead view.
 */
export class SceneRenderer {
  constructor(container = document.body) {
    this.container = container || document.body;
    const { width, height } = this.#getViewportSize();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(Config.colors.background);
    this.scene.fog = new THREE.Fog(Config.colors.background, 32, 68);

    this.baseFov = Config.visual?.cameraFov ?? 42;
    this.camera = new THREE.PerspectiveCamera(this.baseFov, width / height, 0.1, 260);
    this.cameraMode = 'field'; // 'field' | 'broadcast' (stadium) | 'tvWide' | 'tvNarrow' | 'tvAuto' | 'follow'
    this.followTarget = false;
    this._followOffset = new THREE.Vector3(0, 3.6, 5.4);
    this._desiredCamPos = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this._tvSmoothedVel = { x: 0, z: 0 };
    this._tvPrevTarget = null;
    this._tvLastRenderMs = null;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 46.0;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    this.fieldLength = Config.field.length;
    this.fieldWidth = Config.field.width;
    this.fieldGoalSides = [];
    this.fieldGroup = null;
    this.measurementGrid = null;
    this.measurementGridVisible = true;
    this.dirLight = null;

    this.#setupLights();
    this.#setupField(this.fieldLength, this.fieldWidth);
    this.resetCameraView();
    window.addEventListener('resize', () => this.#onResize());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.#onResize());
      this.resizeObserver.observe(this.container);
    }
  }

  #setupLights() {
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.85);
    dirLight.position.set(8, 16, 11);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.near = 1;
    dirLight.shadow.camera.far = 45;
    const d = 13;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
    dirLight.shadow.bias = -0.0005;
    this.scene.add(dirLight);
    this.dirLight = dirLight;
  }

  #disposeFieldGroup() {
    if (!this.fieldGroup) return;
    this.fieldGroup.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    });
    this.scene.remove(this.fieldGroup);
    this.fieldGroup = null;
    this.measurementGrid = null;
  }

  setFieldLength(length) {
    this.setFieldDimensions(length || Config.field.length, Config.field.width);
  }

  setFieldDimensions(length = Config.field.length, width = Config.field.width, { goalSides = null } = {}) {
    const targetLength = length || Config.field.length;
    const targetWidth = width || Config.field.width;
    const resolvedGoals = Array.isArray(goalSides)
      ? [...goalSides]
      : (targetLength >= 60 && targetWidth >= 40 ? [-1, 1] : []);
    const sameGoals =
      resolvedGoals.length === this.fieldGoalSides.length &&
      resolvedGoals.every((s, idx) => s === this.fieldGoalSides[idx]);

    if (
      Math.abs(targetLength - this.fieldLength) < 0.001 &&
      Math.abs(targetWidth - this.fieldWidth) < 0.001 &&
      sameGoals
    ) {
      return;
    }

    this.fieldLength = targetLength;
    this.fieldWidth = targetWidth;
    this.fieldGoalSides = resolvedGoals;
    this.#disposeFieldGroup();
    this.#setupField(this.fieldLength, this.fieldWidth, this.fieldGoalSides);

    const maxSpan = Math.max(this.fieldLength, this.fieldWidth);
    this.camera.far = Math.max(120, maxSpan * 3.4);
    this.camera.updateProjectionMatrix();
    if (this.scene.fog) {
      this.scene.fog.near = Math.max(32, maxSpan * 1.25);
      this.scene.fog.far = Math.max(68, maxSpan * 2.75);
    }
    this.controls.maxDistance = Math.max(46.0, maxSpan * 1.65);

    if (this.dirLight) {
      const shadowHalf = Math.max(13, maxSpan * 0.58);
      const lightScale = Math.max(1.0, maxSpan / 28.0);
      this.dirLight.position.set(8 * lightScale, 16 * lightScale, 11 * lightScale);
      this.dirLight.shadow.camera.far = Math.max(45, maxSpan * 2.2);
      this.dirLight.shadow.camera.left = -shadowHalf;
      this.dirLight.shadow.camera.right = shadowHalf;
      this.dirLight.shadow.camera.top = shadowHalf;
      this.dirLight.shadow.camera.bottom = -shadowHalf;
      this.dirLight.shadow.camera.updateProjectionMatrix();
    }
    if (
      this.cameraMode === 'field' ||
      this.cameraMode === 'broadcast' ||
      this.cameraMode === 'tvWide' ||
      this.cameraMode === 'tvNarrow' ||
      this.cameraMode === 'tvAuto'
    ) {
      this.resetCameraView();
    }
  }

  #setupField(length = Config.field.length, width = Config.field.width, goalSides = []) {
    const { thickness } = Config.field;
    const isFullPitch = length >= 60 && width >= 40;
    const hasGoals = goalSides.length > 0;
    const isLargePitch = isFullPitch || length >= 40;
    const apron = hasGoals ? (Config.fullField?.apron ?? 3.5) : 0;
    const slabLength = length + apron * 2;
    const slabWidth = width + apron * 2;
    this.fieldGroup = new THREE.Group();

    const slabGeometry = new THREE.BoxGeometry(slabLength, thickness, slabWidth);
    const maxAniso = this.renderer?.capabilities?.getMaxAnisotropy?.() ?? 8;
    const slabMaterial = createHybridPitchMaterial({
      length,
      width,
      apron,
      hasGoals,
      goalSides,
      maxAnisotropy: maxAniso
    });
    const slabMesh = new THREE.Mesh(slabGeometry, slabMaterial);
    slabMesh.position.set(0, -thickness * 0.5, 0);
    slabMesh.receiveShadow = true;
    this.fieldGroup.add(slabMesh);

    const borderEdges = new THREE.EdgesGeometry(slabGeometry);
    const borderLines = new THREE.LineSegments(
      borderEdges,
      new THREE.LineBasicMaterial({ color: Config.colors.fieldBorder })
    );
    borderLines.position.copy(slabMesh.position);
    this.fieldGroup.add(borderLines);

    const lineMaterial = new THREE.MeshBasicMaterial({ color: Config.colors.fieldLine });
    const lineWidth = isLargePitch ? 0.14 : 0.05;
    const yLine = 0.004;

    const addRectLine = (cx, cz, w, h) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), lineMaterial);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.position.set(cx, yLine, cz);
      this.fieldGroup.add(mesh);
    };

    const halfL = length * 0.5;
    const halfW = width * 0.5;

    if (isFullPitch) {
      // Halfway line & center circle (regulation full pitch)
      addRectLine(0, 0, lineWidth, width);
      const circleMesh = new THREE.Mesh(
        new THREE.RingGeometry(9.15 - lineWidth, 9.15, 64),
        lineMaterial
      );
      circleMesh.rotation.x = -Math.PI * 0.5;
      circleMesh.position.y = yLine;
      this.fieldGroup.add(circleMesh);

      const spotMesh = new THREE.Mesh(new THREE.CircleGeometry(0.32, 20), lineMaterial);
      spotMesh.rotation.x = -Math.PI * 0.5;
      spotMesh.position.y = yLine;
      this.fieldGroup.add(spotMesh);
    } else if (!hasGoals) {
      // Compact test pitch center line & small 1 m reference circle
      addRectLine(0, 0, lineWidth, width);
      const circleMesh = new THREE.Mesh(
        new THREE.RingGeometry(1.0 - lineWidth, 1.0, 64),
        lineMaterial
      );
      circleMesh.rotation.x = -Math.PI * 0.5;
      circleMesh.position.y = yLine;
      this.fieldGroup.add(circleMesh);
    }

    if (hasGoals) {
      // Touchlines & endlines
      addRectLine(0, -halfW + lineWidth * 0.5, length, lineWidth);
      addRectLine(0,  halfW - lineWidth * 0.5, length, lineWidth);
      addRectLine(-halfL + lineWidth * 0.5, 0, lineWidth, width);
      addRectLine( halfL - lineWidth * 0.5, 0, lineWidth, width);

      // Penalty areas (clamped cleanly on narrower training half-pitches), 6-yard boxes & spots
      const penDepth = 16.5;
      const penHalfW = Math.min(20.16, Math.max(10.5, halfW - 2.0));
      const boxDepth = 5.5;
      const boxHalfW = Math.min(9.16, penHalfW - 2.5);

      for (const side of goalSides) {
        const goalX = side * halfL;
        const penInnerX = goalX - side * penDepth;
        const penMidX = goalX - side * (penDepth * 0.5);
        addRectLine(penInnerX, 0, lineWidth, penHalfW * 2);
        addRectLine(penMidX, -penHalfW, penDepth, lineWidth);
        addRectLine(penMidX,  penHalfW, penDepth, lineWidth);

        const boxInnerX = goalX - side * boxDepth;
        const boxMidX = goalX - side * (boxDepth * 0.5);
        addRectLine(boxInnerX, 0, lineWidth, boxHalfW * 2);
        addRectLine(boxMidX, -boxHalfW, boxDepth, lineWidth);
        addRectLine(boxMidX,  boxHalfW, boxDepth, lineWidth);

        const penSpotX = goalX - side * 11.0;
        const penSpot = new THREE.Mesh(new THREE.CircleGeometry(0.28, 16), lineMaterial);
        penSpot.rotation.x = -Math.PI * 0.5;
        penSpot.position.set(penSpotX, yLine, 0);
        this.fieldGroup.add(penSpot);

        // Regulation 9.15 m penalty arc ("lunetta") outside the 16.5 m penalty-box line
        const penArcR = 9.15;
        const spotToBoxLine = penDepth - 11.0; // 5.5 m
        if (spotToBoxLine > 0 && spotToBoxLine < penArcR) {
          const halfArcAngle = Math.acos(spotToBoxLine / penArcR);
          const thetaCenter = side > 0 ? Math.PI : 0;
          const penArcGeo = new THREE.RingGeometry(
            penArcR - lineWidth * 0.5,
            penArcR + lineWidth * 0.5,
            36,
            1,
            thetaCenter - halfArcAngle,
            halfArcAngle * 2
          );
          const penArc = new THREE.Mesh(penArcGeo, lineMaterial);
          penArc.rotation.x = -Math.PI * 0.5;
          penArc.position.set(penSpotX, yLine, 0);
          this.fieldGroup.add(penArc);
        }
      }

      this.#setupRegulationGoals(length, goalSides);
    }

    this.#setupMeasurementGrid(length, width, isLargePitch);
    this.scene.add(this.fieldGroup);
  }

  #setupRegulationGoals(length, goalSides = [-1, 1]) {
    const g = Config.goals || {};
    const innerW = g.innerWidth ?? 7.32;
    const halfW = innerW * 0.5;
    const innerH = g.innerHeight ?? 2.44;
    const depth = g.depth ?? 2.0;
    const postR = g.postRadius ?? 0.06;
    const postZ = halfW + postR;
    const barY = innerH + postR;
    const halfL = length * 0.5;
    const cellMeters = 0.14;

    const postMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.28,
      metalness: 0.12
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      roughness: 0.45,
      metalness: 0.2
    });

    const postGeom = new THREE.CylinderGeometry(postR, postR, barY, 16);
    const barGeom = new THREE.CylinderGeometry(postR, postR, postZ * 2, 16);
    const cornerGeom = new THREE.SphereGeometry(postR, 12, 10);
    const rearPostGeom = new THREE.CylinderGeometry(0.024, 0.024, innerH, 10);
    const depthBarGeom = new THREE.CylinderGeometry(0.024, 0.024, depth, 10);
    const backBarGeom = new THREE.CylinderGeometry(0.024, 0.024, innerW, 10);

    const makeNetPlane = (w, h) => {
      const tex = createRedGoalNetTexture(w / cellMeters, h / cellMeters);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        color: tex ? 0xffffff : 0xdc2626,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      return new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    };

    for (const side of goalSides) {
      const goalX = side * halfL;
      const backX = goalX + side * depth;
      const midX = goalX + side * (depth * 0.5);

      // Cylindrical vertical posts & crossbar + watertight corner joints
      for (const zSign of [-1, 1]) {
        const post = new THREE.Mesh(postGeom, postMat);
        post.position.set(goalX, barY * 0.5, zSign * postZ);
        post.castShadow = true;
        post.receiveShadow = true;
        this.fieldGroup.add(post);

        const corner = new THREE.Mesh(cornerGeom, postMat);
        corner.position.set(goalX, barY, zSign * postZ);
        corner.castShadow = true;
        this.fieldGroup.add(corner);

        // Rear stanchions & depth/ground support bars
        const rearPost = new THREE.Mesh(rearPostGeom, frameMat);
        rearPost.position.set(backX, innerH * 0.5, zSign * halfW);
        this.fieldGroup.add(rearPost);

        for (const yBar of [0.024, innerH]) {
          const dBar = new THREE.Mesh(depthBarGeom, frameMat);
          dBar.rotation.z = Math.PI * 0.5;
          dBar.position.set(midX, yBar, zSign * halfW);
          this.fieldGroup.add(dBar);
        }
      }

      const crossbar = new THREE.Mesh(barGeom, postMat);
      crossbar.rotation.x = Math.PI * 0.5;
      crossbar.position.set(goalX, barY, 0);
      crossbar.castShadow = true;
      crossbar.receiveShadow = true;
      this.fieldGroup.add(crossbar);

      for (const yBar of [0.024, innerH]) {
        const bBar = new THREE.Mesh(backBarGeom, frameMat);
        bBar.rotation.x = Math.PI * 0.5;
        bBar.position.set(backX, yBar, 0);
        this.fieldGroup.add(bBar);
      }

      // 4 zero-thickness flat red net planes (back, left side, right side, top roof)
      const backNet = makeNetPlane(innerW, innerH);
      backNet.rotation.y = Math.PI * 0.5;
      backNet.position.set(backX, innerH * 0.5, 0);
      this.fieldGroup.add(backNet);

      for (const zSign of [-1, 1]) {
        const sideNet = makeNetPlane(depth, innerH);
        sideNet.position.set(midX, innerH * 0.5, zSign * halfW);
        this.fieldGroup.add(sideNet);
      }

      const roofNet = makeNetPlane(depth, innerW);
      roofNet.rotation.x = Math.PI * 0.5;
      roofNet.position.set(midX, innerH, 0);
      this.fieldGroup.add(roofNet);
    }
  }

  #setupMeasurementGrid(length, width, isFullPitch = false) {
    const halfX = length * 0.5;
    const halfZ = width * 0.5;
    const subStep = isFullPitch ? 1.0 : 0.2;
    const subPerMajor = 5;
    const primaryVerts = [];
    const secondaryVerts = [];

    const maxIx = Math.round(halfX / subStep);
    for (let i = -maxIx; i <= maxIx; i++) {
      const x = i * subStep;
      const target = i % subPerMajor === 0 ? primaryVerts : secondaryVerts;
      target.push(x, 0, -halfZ, x, 0, halfZ);
    }

    const maxIz = Math.round(halfZ / subStep);
    for (let i = -maxIz; i <= maxIz; i++) {
      const z = i * subStep;
      const target = i % subPerMajor === 0 ? primaryVerts : secondaryVerts;
      target.push(-halfX, 0, z, halfX, 0, z);
    }

    const buildGridLines = (verts, color, opacity, yOffset) => {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false
      });
      const lines = new THREE.LineSegments(geom, mat);
      lines.position.y = yOffset;
      return lines;
    };

    this.measurementGrid = new THREE.Group();
    this.measurementGrid.add(
      buildGridLines(secondaryVerts, Config.colors.fieldGridSecondary, 0.16, 0.0010),
      buildGridLines(primaryVerts, Config.colors.fieldGridPrimary, 0.34, 0.0015)
    );
    this.measurementGrid.visible = this.measurementGridVisible;
    this.fieldGroup.add(this.measurementGrid);
  }

  setMeasurementGridVisible(visible) {
    this.measurementGridVisible = Boolean(visible);
    if (this.measurementGrid) {
      this.measurementGrid.visible = this.measurementGridVisible;
    }
  }

  setShadowQuality(mode) {
    const enabled = mode !== 'off';
    if (this.dirLight) {
      this.dirLight.castShadow = enabled;
    }
    if (this.renderer) {
      this.renderer.shadowMap.enabled = enabled;
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  setCameraFov(fovDeg) {
    this.baseFov = Math.max(20, Math.min(85, Number(fovDeg) || 42));
    this.syncActiveCameraFov();
  }

  syncActiveCameraFov(targetPosition = null, dt = 0) {
    let targetFov = this.baseFov;
    if (this.cameraMode === 'tvWide') {
      targetFov = Config.visual?.tvWideFov ?? 34;
    } else if (this.cameraMode === 'tvNarrow') {
      targetFov = Config.visual?.tvNarrowFov ?? 22;
    } else if (this.cameraMode === 'tvAuto') {
      const wideFov = Config.visual?.tvWideFov ?? 34;
      const narrowFov = Config.visual?.tvNarrowFov ?? 22;
      const bz = targetPosition && Number.isFinite(targetPosition.z) ? targetPosition.z : 0;
      targetFov = computeTvAutoFov(bz, this.fieldWidth, wideFov, narrowFov);
    }
    const clamped = Math.max(12, Math.min(85, Number(targetFov) || 42));
    if (this.camera) {
      const nextFov = (this.cameraMode === 'tvAuto' && dt > 0)
        ? (this.camera.fov + (clamped - this.camera.fov) * (1 - Math.exp(-dt * 4.5)))
        : clamped;
      if (Math.abs(this.camera.fov - nextFov) > 0.01) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }
  }

  setCameraMode(mode, targetPosition = null) {
    if (
      mode !== 'field' &&
      mode !== 'broadcast' &&
      mode !== 'tvWide' &&
      mode !== 'tvNarrow' &&
      mode !== 'tvAuto' &&
      mode !== 'follow'
    ) {
      return;
    }
    this.cameraMode = mode;
    this.followTarget = mode !== 'field';
    if (this.controls) {
      this.controls.enabled = mode === 'field';
    }
    this._tvSmoothedVel.x = 0;
    this._tvSmoothedVel.z = 0;
    this._tvPrevTarget = targetPosition ? { x: targetPosition.x || 0, z: targetPosition.z || 0 } : null;
    this._tvLastRenderMs = null;
    this.syncActiveCameraFov(targetPosition, 0);

    if (mode === 'field') {
      this.resetCameraView();
    } else if (mode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(targetPosition);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
    } else if (mode === 'tvWide' || mode === 'tvNarrow' || mode === 'tvAuto') {
      const { camPos, lookAt } = this.#computeTvDollyPose(targetPosition, 0);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
    } else if (mode === 'follow') {
      const tx = targetPosition ? targetPosition.x : 0;
      const tz = targetPosition ? targetPosition.z : 0;
      this.controls.target.set(tx, 0.95, tz);
      this.camera.position.set(
        tx + this._followOffset.x,
        this._followOffset.y,
        tz + this._followOffset.z
      );
      this.controls.update();
    }
  }

  #computeBroadcastPose(targetPosition) {
    // Fixed midfield sideline gantry at 30 deg elevation taking the entire pitch height in frame,
    // rotating smoothly left/right to follow the target along the pitch.
    const distZ = Math.max(13.0, this.fieldWidth * 1.12);
    const heightY = distZ * Math.tan((30 * Math.PI) / 180);
    this._desiredCamPos.set(0, heightY, distZ);

    const tx = targetPosition ? targetPosition.x : 0;
    const tz = targetPosition ? targetPosition.z : 0;
    const maxPanX = Math.max(4.0, this.fieldLength * 0.36);
    const clampedX = Math.max(-maxPanX, Math.min(maxPanX, tx * 0.72));
    this._desiredTarget.set(clampedX, 0.35, tz * 0.12);

    return { camPos: this._desiredCamPos, lookAt: this._desiredTarget };
  }

  #computeTvDollyPose(targetPosition, dt) {
    // Broadcast dolly camera constrained to a sideline-parallel rail terminating at both penalty-box lines
    // (x in [-railHalfLen, +railHalfLen]), positioned relatively close at medium height, dynamically panning,
    // tilting, and sliding along the rail while anticipating ball movement direction.
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    const isFullPitch = this.fieldLength >= 60;
    const railHalfLen = isFullPitch ? Math.max(4.0, halfL - 16.5) : Math.max(2.0, this.fieldLength * 0.34);
    const railZ = halfW + Math.max(8.0, this.fieldWidth * 0.24);
    const railY = Math.max(6.5, this.fieldWidth * 0.26);

    const tx = targetPosition ? (targetPosition.x || 0) : 0;
    const tz = targetPosition ? (targetPosition.z || 0) : 0;

    // Resolve velocity from explicit (vx, vz) when supplied, or smooth finite-difference fallback
    let rawVx = 0;
    let rawVz = 0;
    if (targetPosition && Number.isFinite(targetPosition.vx) && Number.isFinite(targetPosition.vz)) {
      rawVx = targetPosition.vx;
      rawVz = targetPosition.vz;
    } else if (dt > 1e-4 && this._tvPrevTarget) {
      rawVx = (tx - this._tvPrevTarget.x) / dt;
      rawVz = (tz - this._tvPrevTarget.z) / dt;
    }
    this._tvPrevTarget = { x: tx, z: tz };

    const velAlpha = dt > 0 ? (1 - Math.exp(-dt * 4.5)) : 1;
    this._tvSmoothedVel.x += (rawVx - this._tvSmoothedVel.x) * velAlpha;
    this._tvSmoothedVel.z += (rawVz - this._tvSmoothedVel.z) * velAlpha;

    const leadTime = Math.max(0, Config.visual?.tvLeadTime ?? 0.55);
    const maxLeadX = isFullPitch ? 10.0 : Math.min(4.0, this.fieldLength * 0.20);
    const maxLeadZ = isFullPitch ? 4.0 : Math.min(2.0, this.fieldWidth * 0.16);
    const leadDx = Math.max(-maxLeadX, Math.min(maxLeadX, this._tvSmoothedVel.x * leadTime));
    const leadDz = Math.max(-maxLeadZ, Math.min(maxLeadZ, this._tvSmoothedVel.z * leadTime));

    const aimX = Math.max(-halfL, Math.min(halfL, tx + leadDx));
    const aimZ = Math.max(-halfW, Math.min(halfW, tz + leadDz));
    const camX = Math.max(-railHalfLen, Math.min(railHalfLen, aimX * 0.92));

    this._desiredCamPos.set(camX, railY, railZ);
    this._desiredTarget.set(aimX, 0.5, aimZ * 0.85);
    return { camPos: this._desiredCamPos, lookAt: this._desiredTarget };
  }

  resetCameraView() {
    this.syncActiveCameraFov();
    if (this.cameraMode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(null);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
      return;
    }
    if (this.cameraMode === 'tvWide' || this.cameraMode === 'tvNarrow' || this.cameraMode === 'tvAuto') {
      this._tvSmoothedVel.x = 0;
      this._tvSmoothedVel.z = 0;
      this._tvPrevTarget = null;
      const { camPos, lookAt } = this.#computeTvDollyPose(null, 0);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
      return;
    }
    const lenScale = Math.max(1.0, this.fieldLength / Config.field.length);
    const widScale = Math.max(1.0, this.fieldWidth / Config.field.width);
    const scale = Math.max(lenScale, widScale);
    const dist = this.fieldLength >= 60
      ? Math.max(this.fieldLength * 0.72, this.fieldWidth * 1.08)
      : 16.2 * (1 + (scale - 1) * 0.72);
    this.camera.position.set(0, dist, dist);
    this.controls.target.set(0, 0.3, 0);
    this.controls.update();
  }

  render(targetPosition) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dt = this._tvLastRenderMs !== null
      ? Math.max(0, Math.min(0.05, (nowMs - this._tvLastRenderMs) / 1000))
      : 1 / 60;
    this._tvLastRenderMs = nowMs;

    if (this.cameraMode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(targetPosition);
      this.camera.position.lerp(camPos, 0.12);
      this.controls.target.lerp(lookAt, 0.10);
    } else if (this.cameraMode === 'tvWide' || this.cameraMode === 'tvNarrow' || this.cameraMode === 'tvAuto') {
      this.syncActiveCameraFov(targetPosition, dt);
      const { camPos, lookAt } = this.#computeTvDollyPose(targetPosition, dt);
      const posAlpha = 1 - Math.exp(-dt * 4.8);
      const lookAlpha = 1 - Math.exp(-dt * 6.0);
      this.camera.position.lerp(camPos, posAlpha);
      this.controls.target.lerp(lookAt, lookAlpha);
    } else if (this.cameraMode === 'follow' && targetPosition) {
      this._desiredTarget.set(targetPosition.x, 0.95, targetPosition.z);
      this._desiredCamPos.set(
        targetPosition.x + this._followOffset.x,
        this._followOffset.y,
        targetPosition.z + this._followOffset.z
      );
      this.controls.target.lerp(this._desiredTarget, 0.14);
      this.camera.position.lerp(this._desiredCamPos, 0.12);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    this.#onResize();
  }

  /**
   * Renders the scene from a locked fixed camera pose (disabling interactive orbit controls),
   * used by non-interactive portrait preview tabs such as Players.
   */
  renderFixedCamera(camPos, lookAt, fovDeg = null) {
    if (fovDeg !== null && this.camera && Math.abs(this.camera.fov - fovDeg) > 0.01) {
      this.camera.fov = fovDeg;
      this.camera.updateProjectionMatrix();
    }
    if (this.controls) {
      this.controls.enabled = false;
    }
    this.camera.position.set(camPos.x, camPos.y, camPos.z);
    this.camera.lookAt(lookAt.x, lookAt.y, lookAt.z);
    this.renderer.render(this.scene, this.camera);
  }

  #getViewportSize() {
    const width = this.container?.clientWidth || window.innerWidth;
    const height = this.container?.clientHeight || window.innerHeight;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }

  #onResize() {
    const { width, height } = this.#getViewportSize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  projectWorldToViewport(worldPos) {
    const projected = new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z).project(this.camera);
    const { width, height } = this.#getViewportSize();
    return {
      x: (projected.x * 0.5 + 0.5) * width,
      y: (-projected.y * 0.5 + 0.5) * height,
      visible: projected.z >= -1 && projected.z <= 1
    };
  }
}
