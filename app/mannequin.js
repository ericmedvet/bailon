import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { TWO_PI, smoothstep } from './math.js';
import { Config, computeBodyDimensions } from './config.js';
import { DynamicPoseController } from './poses.js';
import {
  createShirtChestMaterial,
  createShirtSleeveMaterial,
  createShortsThighMaterial,
  createSocksShinMaterial,
  getShirtSleeveColor,
  getShirtWaistColor,
  syncKitMaterials
} from './kit.js';

/**
 * Builds a flat-faced frustum (truncated rectangular pyramid) for both Three.js and cannon-es.
 */
function createTruncatedPyramidShapes({
  bottomW,
  topW,
  height,
  bottomD,
  topD = bottomD,
  bottomZOffset = 0,
  topZOffset = 0
}) {
  const bw = bottomW * 0.5;
  const tw = topW * 0.5;
  const hh = height * 0.5;
  const bd = bottomD * 0.5;
  const td = topD * 0.5;

  const v = [
    [-bw, -hh, bottomZOffset + bd], // 0: bottom-left-front
    [ bw, -hh, bottomZOffset + bd], // 1: bottom-right-front
    [ bw, -hh, bottomZOffset - bd], // 2: bottom-right-back
    [-bw, -hh, bottomZOffset - bd], // 3: bottom-left-back
    [-tw,  hh, topZOffset + td],    // 4: top-left-front
    [ tw,  hh, topZOffset + td],    // 5: top-right-front
    [ tw,  hh, topZOffset - td],    // 6: top-right-back
    [-tw,  hh, topZOffset - td]     // 7: top-left-back
  ];

  const faces = [
    [0, 3, 2, 1], // bottom (-Y)
    [4, 5, 6, 7], // top (+Y)
    [0, 1, 5, 4], // front (+Z)
    [2, 3, 7, 6], // back (-Z)
    [3, 0, 4, 7], // left (-X)
    [1, 2, 6, 5]  // right (+X)
  ];

  const positions = [];
  for (const face of faces) {
    const [a, b, c, d] = face;
    const triIndices = [a, b, c, a, c, d];
    for (const idx of triIndices) {
      positions.push(v[idx][0], v[idx][1], v[idx][2]);
    }
  }
  const threeGeometry = new THREE.BufferGeometry();
  threeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  threeGeometry.computeVertexNormals();

  const cannonVertices = v.map((pt) => new CANNON.Vec3(pt[0], pt[1], pt[2]));
  const cannonShape = new CANNON.ConvexPolyhedron({
    vertices: cannonVertices,
    faces
  });

  return { threeGeometry, cannonShape };
}

/**
 * Builds a watertight 2-tier convex polyhedron (lower frustum + upper beveled crown frustum)
 * for both Three.js and cannon-es, keeping a single rigid body.
 */
function createDoubleFrustumShapes({
  bottomW,
  midW,
  topW,
  height,
  splitRatio = 0.80,
  bottomD,
  midD,
  topD,
  bottomZOffset = 0,
  midZOffset = 0,
  topZOffset = 0
}) {
  const bw = bottomW * 0.5;
  const mw = midW * 0.5;
  const tw = topW * 0.5;
  const hh = height * 0.5;
  const midY = -hh + height * splitRatio;
  const bd = bottomD * 0.5;
  const md = midD * 0.5;
  const td = topD * 0.5;

  const v = [
    // Lower ring (y = -hh)
    [-bw, -hh,  bottomZOffset + bd], // 0: bottom-left-front
    [ bw, -hh,  bottomZOffset + bd], // 1: bottom-right-front
    [ bw, -hh,  bottomZOffset - bd], // 2: bottom-right-back
    [-bw, -hh,  bottomZOffset - bd], // 3: bottom-left-back
    // Middle seam ring (y = midY)
    [-mw, midY, midZOffset + md],    // 4: mid-left-front
    [ mw, midY, midZOffset + md],    // 5: mid-right-front
    [ mw, midY, midZOffset - md],    // 6: mid-right-back
    [-mw, midY, midZOffset - md],    // 7: mid-left-back
    // Upper crown ring (y = +hh)
    [-tw,  hh,  topZOffset + td],    // 8: top-left-front
    [ tw,  hh,  topZOffset + td],    // 9: top-right-front
    [ tw,  hh,  topZOffset - td],    // 10: top-right-back
    [-tw,  hh,  topZOffset - td]     // 11: top-left-back
  ];

  const faces = [
    [0, 3, 2, 1],    // bottom (-Y)
    [8, 9, 10, 11],  // top (+Y)
    // Lower frustum sides
    [0, 1, 5, 4],    // front (+Z)
    [2, 3, 7, 6],    // back (-Z)
    [3, 0, 4, 7],    // left (-X)
    [1, 2, 6, 5],    // right (+X)
    // Upper crown bevel sides
    [4, 5, 9, 8],    // front (+Z)
    [6, 7, 11, 10],  // back (-Z)
    [7, 4, 8, 11],   // left (-X)
    [5, 6, 10, 9]    // right (+X)
  ];

  const positions = [];
  for (const face of faces) {
    const [a, b, c, d] = face;
    const triIndices = [a, b, c, a, c, d];
    for (const idx of triIndices) {
      positions.push(v[idx][0], v[idx][1], v[idx][2]);
    }
  }
  const threeGeometry = new THREE.BufferGeometry();
  threeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  threeGeometry.computeVertexNormals();

  const cannonVertices = v.map((pt) => new CANNON.Vec3(pt[0], pt[1], pt[2]));
  const cannonShape = new CANNON.ConvexPolyhedron({
    vertices: cannonVertices,
    faces
  });

  return { threeGeometry, cannonShape };
}

/**
 * 13-rigid-body parametric mannequin driven by DynamicPoseController.
 */
export class Mannequin {
  static instances = new Set();

  static refreshAllDimensions() {
    for (const m of Mannequin.instances) {
      m.refreshDimensions();
    }
  }

  constructor(scene, physicsWorld, spawnConfig, onPoseStateChange = null) {
    Mannequin.instances.add(this);
    this.scene = scene;
    this.physicsWorld = physicsWorld;
    this.spawnConfig = spawnConfig;
    this.isGk = Boolean(spawnConfig.isGk);
    this.preferredFoot = spawnConfig.preferredFoot || 'right';
    this.strength = this.#clampSportRating(
      spawnConfig.strength ?? Config.sport.defaultStrength,
      Config.sport.minStrength,
      Config.sport.maxStrength,
      Config.sport.defaultStrength
    );
    this.technique = this.#clampSportRating(
      spawnConfig.technique ?? Config.sport.defaultTechnique,
      Config.sport.minTechnique,
      Config.sport.maxTechnique,
      Config.sport.defaultTechnique
    );
    this.speed = this.#clampSportRating(
      spawnConfig.speed ?? Config.sport.defaultSpeed,
      Config.sport.minSpeed,
      Config.sport.maxSpeed,
      Config.sport.defaultSpeed
    );
    this.stamina = this.#clampSportRating(
      spawnConfig.stamina ?? Config.sport.defaultStamina,
      Config.sport.minStamina,
      Config.sport.maxStamina,
      Config.sport.defaultStamina
    );
    this.agility = this.#clampSportRating(
      spawnConfig.agility ?? Config.sport.defaultAgility,
      Config.sport.minAgility,
      Config.sport.maxAgility,
      Config.sport.defaultAgility
    );
    this.intelligence = this.#clampSportRating(
      spawnConfig.intelligence ?? Config.sport.defaultIntelligence,
      Config.sport.minIntelligence,
      Config.sport.maxIntelligence,
      Config.sport.defaultIntelligence
    );
    this.parts = {};

    this.physique = { ...Config.defaultPhysique };
    this.headFeatures = { ...Config.defaultHeadFeatures, ...(spawnConfig.headFeatures || {}) };
    this.appearance = this.#createInitialAppearance();
    this.kit = this.#createInitialKit();
    this.shirtNumber = spawnConfig.shirtNumber !== undefined ? spawnConfig.shirtNumber : 1;
    this.dimensions = computeBodyDimensions(this.physique);

    this.rootPosition = new THREE.Vector3(spawnConfig.x, 0, spawnConfig.z);
    this.facing = spawnConfig.facing ?? spawnConfig.heading ?? 0;
    this.knockbackVelocity = new THREE.Vector3(0, 0, 0);
    this.pendingHeadingDelta = 0;
    this.lastTranslationalSpeed = 0;
    this.lastLateralSpeed = 0;
    this.moveAngleOffset = 0;
    this.autoTurnAtBounds = spawnConfig.autoTurnAtBounds !== false;
    this.fieldLength = spawnConfig.fieldLength ?? Config.field.length;
    this.fieldWidth = spawnConfig.fieldWidth ?? Config.field.width;
    this.apronMargin = Number.isFinite(spawnConfig.apronMargin) ? spawnConfig.apronMargin : -0.35;
    this.visible = true;
    this.hasAssistantFlag = Boolean(spawnConfig.hasAssistantFlag);
    this.assistantFlagGroup = null;
    this.assistantFlagClothPivot = null;
    this.assistantFlagClothAngle = 0;
    this._flagGravScratch = new THREE.Vector3();
    this._flagInvQuatScratch = new THREE.Quaternion();
    this.poseController = new DynamicPoseController(spawnConfig.pose || 'standing', onPoseStateChange);
    this.poseController.setBodyDimensions(this.dimensions);
    this.poseController.setPreferredFoot(this.preferredFoot);
    this.poseController.setSportRatings?.(this.strength, this.agility);
    this.onSoundEvent = null;
    this.#syncRunSpeedMultiplier();

    this.materials = {
      shirt: createShirtChestMaterial(this.kit.shirt, this.dimensions, this.shirtNumber),
      sleeveLeft: createShirtSleeveMaterial(this.kit.shirt, 'left'),
      sleeveRight: createShirtSleeveMaterial(this.kit.shirt, 'right'),
      short: new THREE.MeshStandardMaterial({ color: this.kit.shorts.color, roughness: 0.65 }),
      shortsThigh: createShortsThighMaterial(this.kit.shorts, this.dimensions),
      socksShin: createSocksShinMaterial(this.kit.socks, this.dimensions),
      skin: new THREE.MeshStandardMaterial({ color: this.appearance.skinColor, roughness: 0.55 }),
      hair: new THREE.MeshStandardMaterial({ color: this.appearance.hairColor, roughness: 0.78 }),
      beard: new THREE.MeshStandardMaterial({ color: this.appearance.hairColor, roughness: 0.80 }),
      joint: new THREE.MeshStandardMaterial({ color: Config.colors.joint, roughness: 0.5 }),
      shoe: new THREE.MeshStandardMaterial({ color: Config.colors.shoe, roughness: 0.45 }),
      bridge: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.58 }),
      flagPole: new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.50, metalness: 0.12 }),
      flagCloth: new THREE.MeshStandardMaterial({ color: 0xdfff00, emissive: 0x3b4800, emissiveIntensity: 0.28, roughness: 0.52 })
    };

    this.jointBridges = [];
    this.jointBridgeGeometry = null;
    this.jointBridgeMesh = null;
    this._bridgeScratchA = Array.from({ length: 4 }, () => new THREE.Vector3());
    this._bridgeScratchB = Array.from({ length: 4 }, () => new THREE.Vector3());

    this.#buildSegments();
    this.reset();
  }

  setPreferredFoot(foot) {
    if (foot !== 'left' && foot !== 'right') return;
    this.preferredFoot = foot;
    this.poseController.setPreferredFoot(foot);
  }

  /**
   * Toggles the rigid assistant referee (linesman) flag attached to the right forearm:
   * 50 cm square-base prism staff + rigid 30 x 30 cm fluorescent-yellow cloth.
   */
  setAssistantFlag(enabled) {
    const next = Boolean(enabled);
    if (this.hasAssistantFlag === next && Boolean(this.assistantFlagGroup) === next) return;
    this.hasAssistantFlag = next;
    this.#rebuildAssistantFlag();
  }

  #disposeAssistantFlag() {
    if (!this.assistantFlagGroup) return;
    if (this.assistantFlagGroup.parent) {
      this.assistantFlagGroup.parent.remove(this.assistantFlagGroup);
    }
    this.assistantFlagGroup.traverse((obj) => {
      if (obj.isMesh && obj.geometry) {
        obj.geometry.dispose();
      }
    });
    this.assistantFlagGroup = null;
    this.assistantFlagClothPivot = null;
    this.assistantFlagClothAngle = 0;
  }

  #rebuildAssistantFlag() {
    this.#disposeAssistantFlag();
    if (!this.hasAssistantFlag || !this.parts?.rightForearm?.mesh) return;

    const d = this.dimensions;
    const group = new THREE.Group();
    // Rigidly attached at the right wrist/hand end (-Y of rightForearm)
    group.position.set(0, -d.forearmLength * 0.5, 0);

    // 50 cm black square-base prism staff extending along -Y (continuing the forearm axis)
    const poleHeight = 0.50;
    const poleThickness = 0.018;
    const gripOffset = 0.06; // 6 cm behind wrist center, 44 cm extending forward past hand
    const poleGeo = new THREE.BoxGeometry(poleThickness, poleHeight, poleThickness);
    const poleMesh = new THREE.Mesh(poleGeo, this.materials.flagPole);
    poleMesh.position.set(0, gripOffset - poleHeight * 0.5, 0);
    poleMesh.castShadow = true;
    poleMesh.receiveShadow = false;
    group.add(poleMesh);

    // Hinged cloth pivot around the staff Y-axis so gravity smoothly drapes the rigid 30 x 30 cm
    // fluorescent-yellow cloth downward whenever the staff tilts horizontally (e.g. RPR, RP, PT, FC),
    // while settling cleanly along -Z when the staff is vertical (RS, FU).
    const clothSize = 0.30;
    const clothThickness = 0.008;
    const tipY = gripOffset - poleHeight;
    const clothPivot = new THREE.Group();
    clothPivot.position.set(0, tipY + clothSize * 0.5, 0);

    const clothGeo = new THREE.BoxGeometry(clothThickness, clothSize, clothSize);
    const clothMesh = new THREE.Mesh(clothGeo, this.materials.flagCloth);
    clothMesh.position.set(0, 0, -(poleThickness * 0.5 + clothSize * 0.5));
    clothMesh.castShadow = true;
    clothMesh.receiveShadow = false;
    clothPivot.add(clothMesh);
    group.add(clothPivot);

    this.parts.rightForearm.mesh.add(group);
    this.assistantFlagGroup = group;
    this.assistantFlagClothPivot = clothPivot;
    this.assistantFlagClothAngle = 0;
    this.#updateAssistantFlagCloth(0);
  }

  /**
   * Smoothly rotates the rigid flag cloth around the staff's longitudinal Y-axis toward the
   * world gravity vector projected perpendicular to the staff (so in RPR/RP/PT/FC the cloth
   * naturally hangs downward and animates smoothly down/up during pose transitions).
   */
  #updateAssistantFlagCloth(dt) {
    if (!this.assistantFlagClothPivot || !this.parts?.rightForearm?.mesh) return;
    const invQuat = this._flagInvQuatScratch.copy(this.parts.rightForearm.mesh.quaternion).invert();
    const gLocal = this._flagGravScratch.set(0, -1, 0).applyQuaternion(invQuat);
    const horizLen = Math.hypot(gLocal.x, gLocal.z);

    // Smoothly blend between rest orientation (0 -> along -Z) when staff is near vertical
    // and gravity-downward angle atan2(-gx, -gz) when staff tilts away from vertical.
    const gravWeight = smoothstep(Math.max(0, Math.min(1, (horizLen - 0.16) / 0.28)));
    const gravAngle = horizLen > 1e-4 ? Math.atan2(-gLocal.x, -gLocal.z) : 0;
    const targetAngle = gravAngle * gravWeight;

    if (dt <= 0) {
      this.assistantFlagClothAngle = targetAngle;
    } else {
      const diff = Math.atan2(
        Math.sin(targetAngle - this.assistantFlagClothAngle),
        Math.cos(targetAngle - this.assistantFlagClothAngle)
      );
      const alpha = 1 - Math.exp(-11.0 * dt);
      this.assistantFlagClothAngle = Math.atan2(
        Math.sin(this.assistantFlagClothAngle + diff * alpha),
        Math.cos(this.assistantFlagClothAngle + diff * alpha)
      );
    }
    this.assistantFlagClothPivot.rotation.y = this.assistantFlagClothAngle;
  }

  #clampSportRating(value, min = 1, max = 5, fallback = 3) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, num));
  }

  setStrength(value) {
    this.strength = this.#clampSportRating(
      value,
      Config.sport.minStrength,
      Config.sport.maxStrength,
      Config.sport.defaultStrength
    );
    this.poseController?.setSportRatings?.(this.strength, this.agility);
  }

  setTechnique(value) {
    this.technique = this.#clampSportRating(
      value,
      Config.sport.minTechnique,
      Config.sport.maxTechnique,
      Config.sport.defaultTechnique
    );
  }

  setSpeed(value) {
    this.speed = this.#clampSportRating(
      value,
      Config.sport.minSpeed,
      Config.sport.maxSpeed,
      Config.sport.defaultSpeed
    );
    this.#syncRunSpeedMultiplier();
  }

  setStamina(value) {
    this.stamina = this.#clampSportRating(
      value,
      Config.sport.minStamina,
      Config.sport.maxStamina,
      Config.sport.defaultStamina
    );
  }

  setAgility(value) {
    this.agility = this.#clampSportRating(
      value,
      Config.sport.minAgility,
      Config.sport.maxAgility,
      Config.sport.defaultAgility
    );
    this.poseController?.setSportRatings?.(this.strength, this.agility);
  }

  setIntelligence(value) {
    this.intelligence = this.#clampSportRating(
      value,
      Config.sport.minIntelligence,
      Config.sport.maxIntelligence,
      Config.sport.defaultIntelligence
    );
  }

  #syncRunSpeedMultiplier() {
    const mults = Config.player?.runSpeedMultipliers || [0.82, 0.91, 1.0, 1.09, 1.18];
    const mult = mults[Math.max(0, Math.min(mults.length - 1, this.speed - 1))] ?? 1.0;
    this.poseController?.setRunSpeedMultiplier(mult);
  }

  applyCollisionImpulse(dvx, dvz, headingDelta = 0) {
    this.knockbackVelocity.x += dvx;
    this.knockbackVelocity.z += dvz;
    this.pendingHeadingDelta += headingDelta;
  }

  clearCollisionMotion() {
    this.knockbackVelocity.set(0, 0, 0);
    this.pendingHeadingDelta = 0;
  }

  /**
   * World-space travel direction (heading = facing + static/live pose moveAngleOffset).
   * For all forward/standing poses, moveAngleOffset === 0 so heading === facing.
   */
  get heading() {
    let a = this.facing + (this.moveAngleOffset || 0);
    while (a > Math.PI) a -= TWO_PI;
    while (a < -Math.PI) a += TWO_PI;
    return a;
  }

  set heading(val) {
    const num = Number(val) || 0;
    let a = num - (this.moveAngleOffset || 0);
    while (a > Math.PI) a -= TWO_PI;
    while (a < -Math.PI) a += TWO_PI;
    this.facing = a;
  }

  getLocomotionSpeed() {
    return Math.hypot(this.lastTranslationalSpeed || 0, this.lastLateralSpeed || 0);
  }

  getHorizontalVelocity(out = { x: 0, y: 0, z: 0 }) {
    const fwd = this.lastTranslationalSpeed || 0;
    const lat = this.lastLateralSpeed || 0;
    const sinF = Math.sin(this.facing);
    const cosF = Math.cos(this.facing);
    out.x = sinF * fwd + cosF * lat + this.knockbackVelocity.x;
    out.y = 0;
    out.z = cosF * fwd - sinF * lat + this.knockbackVelocity.z;
    return out;
  }

  getCollisionProxy() {
    const d = this.dimensions;
    const radius = Math.max(d.chestTopWidth * 0.50, d.pelvisWidth * 0.70, 0.24);
    const pelvisPart = this.parts.pelvis;
    const headPart = this.parts.head;
    const x = pelvisPart ? pelvisPart.mesh.position.x : this.rootPosition.x;
    const z = pelvisPart ? pelvisPart.mesh.position.z : this.rootPosition.z;
    const yMin = 0;
    let yMax = d.totalHeight;
    if (headPart && pelvisPart) {
      yMax = Math.max(
        headPart.mesh.position.y + d.headRadius,
        pelvisPart.mesh.position.y + d.torsoDepth * 0.6,
        0.35
      );
    }

    // Compute live horizontal bounding disk covering all 13 rigid body parts (arms, legs, feet, torso)
    // so settled mannequins never interpenetrate in steady state.
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let hasParts = false;

    for (const part of Object.values(this.parts)) {
      const b = part.bounds;
      if (!b) continue;
      hasParts = true;
      const q = part.mesh.quaternion;
      const px = part.mesh.position.x;
      const pz = part.mesh.position.z;

      // Rotation matrix rows 0 (X) and 2 (Z) from quaternion
      const m00 = 1 - 2 * (q.y * q.y + q.z * q.z);
      const m01 = 2 * (q.x * q.y - q.w * q.z);
      const m02 = 2 * (q.x * q.z + q.w * q.y);

      const m20 = 2 * (q.x * q.z - q.w * q.y);
      const m21 = 2 * (q.y * q.z + q.w * q.x);
      const m22 = 1 - 2 * (q.x * q.x + q.y * q.y);

      const abs00 = Math.abs(m00), abs02 = Math.abs(m02);
      const abs20 = Math.abs(m20), abs22 = Math.abs(m22);

      const botX = px - m01 * b.hh + m02 * b.bz;
      const topX = px + m01 * b.hh + m02 * b.tz;
      const botRX = abs00 * b.bw + abs02 * b.bd;
      const topRX = abs00 * b.tw + abs02 * b.td;

      const botZ = pz - m21 * b.hh + m22 * b.bz;
      const topZ = pz + m21 * b.hh + m22 * b.tz;
      const botRZ = abs20 * b.bw + abs22 * b.bd;
      const topRZ = abs20 * b.tw + abs22 * b.td;

      const pMinX = Math.min(botX - botRX, topX - topRX);
      const pMaxX = Math.max(botX + botRX, topX + topRX);
      const pMinZ = Math.min(botZ - botRZ, topZ - topRZ);
      const pMaxZ = Math.max(botZ + botRZ, topZ + topRZ);

      if (pMinX < minX) minX = pMinX;
      if (pMaxX > maxX) maxX = pMaxX;
      if (pMinZ < minZ) minZ = pMinZ;
      if (pMaxZ > maxZ) maxZ = pMaxZ;
    }

    const margin = Config.collisions.clearanceMargin ?? 0.04;
    let clearX = x;
    let clearZ = z;
    let clearanceRadius = Math.max(
      radius + 0.14,
      d.shoulderOffset + d.upperArmLength * 0.42 + d.forearmRadius + margin
    );
    if (hasParts) {
      clearX = (minX + maxX) * 0.5;
      clearZ = (minZ + maxZ) * 0.5;
      const halfSpanX = (maxX - minX) * 0.5;
      const halfSpanZ = (maxZ - minZ) * 0.5;
      // Use the larger axis half-extent + margin (tighter than corner hypot while guaranteeing limb clearance)
      clearanceRadius = Math.max(radius + 0.12, Math.max(halfSpanX, halfSpanZ) + margin);
    }

    return {
      x,
      z,
      yMin,
      yMax,
      radius,
      clearX,
      clearZ,
      clearanceRadius,
      aabb: hasParts ? { minX, maxX, minZ, maxZ } : null
    };
  }

  /**
   * Live Forward-Kinematics 9-capsule collision proxy for goalkeepers:
   *   1. `torso`:         elliptical capsule pelvis bottom -> head crown (wide laterally, slim front-to-back)
   *   2. `leftUpperArm`:  left shoulder -> left elbow
   *   3. `leftForearm`:   left elbow -> left glove tip (+9cm glove reach)
   *   4. `rightUpperArm`: right shoulder -> right elbow
   *   5. `rightForearm`:  right elbow -> right glove tip (+9cm glove reach)
   *   6. `leftThigh`:     left hip -> left knee
   *   7. `leftShin`:      left knee -> left foot
   *   8. `rightThigh`:    right hip -> right knee
   *   9. `rightShin`:     right knee -> right foot
   * Also returns exact live 3D glove positions (`leftHand`, `rightHand`, `handsMid`) for GK catch scoring.
   */
  getGoalkeeperCollisionCapsules() {
    const d = this.dimensions;
    const p = this.parts;
    if (
      !p?.pelvis || !p?.chest || !p?.head ||
      !p?.leftUpperArm || !p?.leftForearm || !p?.rightUpperArm || !p?.rightForearm ||
      !p?.leftThigh || !p?.leftShin || !p?.leftFoot || !p?.rightThigh || !p?.rightShin || !p?.rightFoot
    ) {
      return null;
    }

    const pt = (partName, lx, ly, lz) => {
      const mesh = p[partName].mesh;
      const v = new THREE.Vector3(lx, ly, lz).applyQuaternion(mesh.quaternion).add(mesh.position);
      return { x: v.x, y: v.y, z: v.z };
    };

    const pelvisBot = pt('pelvis', 0, -d.pelvisHeight * 0.5, 0);
    const headTop = pt('head', 0, d.headRadius * 0.95, 0);

    // Orthonormal basis for elliptical torso capsule aligned with torso axis (a->b) and chest facing
    const upV = new THREE.Vector3(
      headTop.x - pelvisBot.x,
      headTop.y - pelvisBot.y,
      headTop.z - pelvisBot.z
    );
    const torsoLen = Math.max(0.2, upV.length());
    upV.divideScalar(torsoLen);
    const chestFwdRaw = new THREE.Vector3(0, 0, 1).applyQuaternion(p.chest.mesh.quaternion);
    const rightV = new THREE.Vector3().crossVectors(upV, chestFwdRaw);
    if (rightV.lengthSq() < 1e-6) {
      rightV.set(1, 0, 0).applyQuaternion(p.chest.mesh.quaternion);
    }
    rightV.normalize();
    const fwdV = new THREE.Vector3().crossVectors(rightV, upV).normalize();

    const torsoMid = {
      x: 0.5 * (pelvisBot.x + headTop.x),
      y: 0.5 * (pelvisBot.y + headTop.y),
      z: 0.5 * (pelvisBot.z + headTop.z)
    };
    const torsoRx = Math.max(d.pelvisWidth * 0.50, d.chestBottomWidth * 0.48, 0.19);
    const torsoRz = Math.max(d.torsoDepth * 0.58, 0.105);

    const leftShoulder = pt('leftUpperArm', 0, d.upperArmLength * 0.5, 0);
    const leftElbow = pt('leftUpperArm', 0, -d.upperArmLength * 0.5, 0);
    const leftHand = pt('leftForearm', 0, -(d.forearmLength * 0.5 + 0.09), 0);

    const rightShoulder = pt('rightUpperArm', 0, d.upperArmLength * 0.5, 0);
    const rightElbow = pt('rightUpperArm', 0, -d.upperArmLength * 0.5, 0);
    const rightHand = pt('rightForearm', 0, -(d.forearmLength * 0.5 + 0.09), 0);

    const leftHip = pt('leftThigh', 0, d.thighLength * 0.5, 0);
    const leftKnee = pt('leftThigh', 0, -d.thighLength * 0.5, 0);
    const leftFoot = pt('leftFoot', 0, -d.footHeight * 0.35, d.footLength * 0.25);

    const rightHip = pt('rightThigh', 0, d.thighLength * 0.5, 0);
    const rightKnee = pt('rightThigh', 0, -d.thighLength * 0.5, 0);
    const rightFoot = pt('rightFoot', 0, -d.footHeight * 0.35, d.footLength * 0.25);

    const uArmR = Math.max(d.upperArmRadius * 1.38, 0.072);
    const fArmR = Math.max(d.forearmRadius * 1.55, 0.074);
    const thighR = Math.max(d.thighRadius * 1.22, 0.090);
    const shinR = Math.max(d.shinRadius * 1.32, 0.076);

    const handsMid = {
      x: 0.5 * (leftHand.x + rightHand.x),
      y: 0.5 * (leftHand.y + rightHand.y),
      z: 0.5 * (leftHand.z + rightHand.z)
    };

    return {
      capsules: [
        {
          part: 'torso',
          a: pelvisBot,
          b: headTop,
          mid: torsoMid,
          halfLen: torsoLen * 0.5,
          elliptical: true,
          radius: torsoRx,
          radiusX: torsoRx,
          radiusZ: torsoRz,
          rightAxis: { x: rightV.x, y: rightV.y, z: rightV.z },
          upAxis: { x: upV.x, y: upV.y, z: upV.z },
          fwdAxis: { x: fwdV.x, y: fwdV.y, z: fwdV.z },
          isArm: false,
          isForearm: false,
          isLeg: false
        },
        { part: 'leftUpperArm',  a: leftShoulder,  b: leftElbow,  radius: uArmR,  isArm: true,  isForearm: false, isLeg: false },
        { part: 'leftForearm',   a: leftElbow,     b: leftHand,   radius: fArmR,  isArm: true,  isForearm: true,  isLeg: false },
        { part: 'rightUpperArm', a: rightShoulder, b: rightElbow, radius: uArmR,  isArm: true,  isForearm: false, isLeg: false },
        { part: 'rightForearm',  a: rightElbow,    b: rightHand,  radius: fArmR,  isArm: true,  isForearm: true,  isLeg: false },
        { part: 'leftThigh',     a: leftHip,       b: leftKnee,   radius: thighR, isArm: false, isForearm: false, isLeg: true },
        { part: 'leftShin',      a: leftKnee,      b: leftFoot,   radius: shinR,  isArm: false, isForearm: false, isLeg: true },
        { part: 'rightThigh',    a: rightHip,      b: rightKnee,  radius: thighR, isArm: false, isForearm: false, isLeg: true },
        { part: 'rightShin',     a: rightKnee,     b: rightFoot,  radius: shinR,  isArm: false, isForearm: false, isLeg: true }
      ],
      leftHand,
      rightHand,
      handsMid
    };
  }

  refreshDimensions() {
    this.dimensions = computeBodyDimensions(this.physique);
    this.poseController.setBodyDimensions(this.dimensions);

    this.#disposeSegments();
    this.#buildSegments();
    this.setVisible(this.visible);
    this.update(0);
  }

  setPhysiqueParameter(paramKey, sizeValue) {
    if (!Config.physiquePresets[paramKey] || !Config.physiquePresets[paramKey][sizeValue]) return;
    this.physique[paramKey] = sizeValue;
    this.refreshDimensions();
  }

  setHeadFeature(featureKey, value) {
    const allowed = Config.headFeaturePresets[featureKey];
    if (!allowed || !allowed.includes(value)) return;
    this.headFeatures[featureKey] = value;
    this.#rebuildHeadFeatures();
  }

  setSkinColor(hex) {
    this.appearance.skinColor = hex;
    this.#syncAppearanceVisuals();
  }

  setHairColor(hex) {
    this.appearance.hairColor = hex;
    this.#syncAppearanceVisuals();
  }

  setShirtModel(modelKey) {
    if (!Config.shirtModels[modelKey]) return;
    this.kit.shirt.model = modelKey;
    this.#syncKitVisuals();
  }

  setShirtColor(colorIndex, hex) {
    if (colorIndex < 0 || colorIndex >= 3) return;
    this.kit.shirt.colors[colorIndex] = hex;
    this.#syncKitVisuals();
  }

  setShirtNumber(number) {
    this.shirtNumber = number;
    this.#syncKitVisuals();
  }

  setShortsModel(modelKey) {
    if (!Config.shortsModels[modelKey]) return;
    this.kit.shorts.model = modelKey;
    this.#syncKitVisuals();
  }

  setShortsColor(hex) {
    this.kit.shorts.color = hex;
    this.#syncKitVisuals();
  }

  setSocksModel(modelKey) {
    if (!Config.socksModels[modelKey]) return;
    this.kit.socks.model = modelKey;
    this.#syncKitVisuals();
  }

  setSocksColor(hex) {
    this.kit.socks.color = hex;
    this.#syncKitVisuals();
  }

  setVisible(visible) {
    this.visible = Boolean(visible);
    for (const part of Object.values(this.parts)) {
      part.mesh.visible = this.visible;
      part.body.collisionResponse = this.visible;
    }
    if (this.jointBridgeMesh) {
      this.jointBridgeMesh.visible = this.visible;
    }
  }

  syncAestheticsFrom(source, { physical = true, sport = true, kit = true } = {}) {
    if (!source) return;
    let physiqueChanged = false;
    if (physical) {
      if (source.physique) {
        for (const key of Object.keys(this.physique)) {
          if (source.physique[key] && this.physique[key] !== source.physique[key]) {
            this.physique[key] = source.physique[key];
            physiqueChanged = true;
          }
        }
      }
      if (source.headFeatures) {
        this.headFeatures = { ...source.headFeatures };
      }
      if (source.appearance) {
        this.appearance = { ...source.appearance };
      }
    }

    if (kit && source.kit) {
      this.kit = {
        shirt: { model: source.kit.shirt.model, colors: [...source.kit.shirt.colors] },
        shorts: { ...source.kit.shorts },
        socks: { ...source.kit.socks }
      };
    }

    if (sport) {
      if (source.preferredFoot) {
        this.setPreferredFoot(source.preferredFoot);
      }
      if (typeof source.strength === 'number') {
        this.setStrength(source.strength);
      }
      if (typeof source.technique === 'number') {
        this.setTechnique(source.technique);
      }
      if (typeof source.speed === 'number') {
        this.setSpeed(source.speed);
      }
      if (typeof source.stamina === 'number') {
        this.setStamina(source.stamina);
      }
      if (typeof source.agility === 'number') {
        this.setAgility(source.agility);
      }
      if (typeof source.intelligence === 'number') {
        this.setIntelligence(source.intelligence);
      }
    }

    if (physiqueChanged) {
      this.dimensions = computeBodyDimensions(this.physique);
      this.poseController.setBodyDimensions(this.dimensions);
      this.#disposeSegments();
      this.#buildSegments();
      this.setVisible(this.visible);
    } else if (physical) {
      this.#rebuildHeadFeatures();
    }

    if (physical || kit) {
      this.#syncAppearanceVisuals();
      this.#syncKitVisuals();
    }
    this.update(0);
  }

  reset() {
    this.rootPosition.set(this.spawnConfig.x, 0, this.spawnConfig.z);
    this.facing = this.spawnConfig.facing ?? this.spawnConfig.heading ?? 0;
    this.clearCollisionMotion();
    this.lastTranslationalSpeed = 0;
    this.lastLateralSpeed = 0;
    this.moveAngleOffset = Config.poses[this.spawnConfig.pose || 'standing']?.headingOffset || 0;
    this.preferredFoot = this.spawnConfig.preferredFoot || 'right';
    this.strength = this.#clampSportRating(
      this.spawnConfig.strength ?? Config.sport.defaultStrength,
      Config.sport.minStrength,
      Config.sport.maxStrength,
      Config.sport.defaultStrength
    );
    this.technique = this.#clampSportRating(
      this.spawnConfig.technique ?? Config.sport.defaultTechnique,
      Config.sport.minTechnique,
      Config.sport.maxTechnique,
      Config.sport.defaultTechnique
    );
    this.speed = this.#clampSportRating(
      this.spawnConfig.speed ?? Config.sport.defaultSpeed,
      Config.sport.minSpeed,
      Config.sport.maxSpeed,
      Config.sport.defaultSpeed
    );
    this.stamina = this.#clampSportRating(
      this.spawnConfig.stamina ?? Config.sport.defaultStamina,
      Config.sport.minStamina,
      Config.sport.maxStamina,
      Config.sport.defaultStamina
    );
    this.agility = this.#clampSportRating(
      this.spawnConfig.agility ?? Config.sport.defaultAgility,
      Config.sport.minAgility,
      Config.sport.maxAgility,
      Config.sport.defaultAgility
    );
    this.intelligence = this.#clampSportRating(
      this.spawnConfig.intelligence ?? Config.sport.defaultIntelligence,
      Config.sport.minIntelligence,
      Config.sport.maxIntelligence,
      Config.sport.defaultIntelligence
    );
    this.poseController.setPreferredFoot(this.preferredFoot);
    this.poseController.setSportRatings?.(this.strength, this.agility);
    this.#syncRunSpeedMultiplier();
    this.headFeatures = { ...Config.defaultHeadFeatures, ...(this.spawnConfig.headFeatures || {}) };
    this.appearance = this.#createInitialAppearance();
    this.kit = this.#createInitialKit();
    this.#rebuildHeadFeatures();
    this.#syncAppearanceVisuals();
    this.poseController.reset(this.spawnConfig.pose || 'standing');
    this.update(0);
  }

  #createInitialAppearance() {
    return {
      skinColor: typeof this.spawnConfig.skinColor === 'number'
        ? this.spawnConfig.skinColor
        : Config.defaultAppearance.skinColor,
      hairColor: typeof this.spawnConfig.hairColor === 'number'
        ? this.spawnConfig.hairColor
        : Config.defaultAppearance.hairColor
    };
  }

  #syncAppearanceVisuals() {
    this.materials.skin.color.setHex(this.appearance.skinColor);
    this.materials.hair.color.setHex(this.appearance.hairColor);
    this.materials.beard.color.setHex(this.appearance.hairColor);
    this.#syncKitVisuals();
  }

  #createInitialKit() {
    const defaultShirt = Config.defaultKit.shirt;
    const defaultShorts = Config.defaultKit.shorts;
    const defaultSocks = Config.defaultKit.socks;
    const colors = [...defaultShirt.colors];
    if (typeof this.spawnConfig.shirtColor === 'number') {
      colors[0] = this.spawnConfig.shirtColor;
    }
    return {
      shirt: {
        model: this.spawnConfig.shirtModel || defaultShirt.model,
        colors
      },
      shorts: {
        model: this.spawnConfig.shortsModel || defaultShorts.model,
        color: typeof this.spawnConfig.shortsColor === 'number' ? this.spawnConfig.shortsColor : defaultShorts.color
      },
      socks: {
        model: this.spawnConfig.socksModel || defaultSocks.model,
        color: typeof this.spawnConfig.socksColor === 'number' ? this.spawnConfig.socksColor : defaultSocks.color
      }
    };
  }

  #syncKitVisuals() {
    syncKitMaterials(this.materials, this.kit, this.dimensions, this.appearance.skinColor, this.shirtNumber);
    this.#updateBridgeColors();
  }

  /**
   * Returns the forward toe contact anchor of the preferred foot in mannequin local space.
   */
  getPreferredFootLocalAnchor() {
    const d = this.dimensions;
    const sign = this.preferredFoot === 'left' ? 1 : -1;
    return new THREE.Vector3(
      sign * d.hipOffset,
      0,
      d.footLength * 0.72
    );
  }

  #disposeSegments() {
    this.#disposeAssistantFlag();
    this.#disposeHeadFeatures();
    for (const part of Object.values(this.parts)) {
      this.scene.remove(part.mesh);
      part.mesh.geometry.dispose();
      this.physicsWorld.world.removeBody(part.body);
    }
    this.parts = {};

    if (this.jointBridgeMesh) {
      this.scene.remove(this.jointBridgeMesh);
      this.jointBridgeGeometry.dispose();
      this.jointBridgeMesh = null;
      this.jointBridgeGeometry = null;
    }
    this.jointBridges = [];
  }

  #buildSegments() {
    const d = this.dimensions;
    const m = this.materials;

    // 1. Pelvis (box)
    this.#createBoxPart('pelvis', [d.pelvisWidth, d.pelvisHeight, d.torsoDepth], m.short);

    // 2. Chest (inverted truncated pyramid)
    this.#createPrismPart('chest', {
      bottomW: d.chestBottomWidth,
      topW: d.chestTopWidth,
      height: d.chestHeight,
      bottomD: d.torsoDepth
    }, m.shirt);

    // 3. Head (2-tier flat-faced cranium: lower 80% brow taper + upper 20% beveled crown)
    this.#createDoublePrismPart('head', {
      bottomW: d.headRadius * 1.15,
      midW: d.headRadius * 1.526,
      topW: d.headRadius * 1.15,
      height: d.headRadius * 2.0,
      splitRatio: 0.80,
      bottomD: d.headRadius * 1.30,
      midD: d.headRadius * 1.684,
      topD: d.headRadius * 1.30,
      bottomZOffset: d.headRadius * 0.05,
      midZOffset: d.headRadius * 0.122,
      topZOffset: d.headRadius * 0.05
    }, m.skin);
    this.#rebuildHeadFeatures();

    // 4-7. Left & Right Arms (athletic tapered prisms; sleeves end at mid-upperArm)
    for (const side of ['left', 'right']) {
      this.#createPrismPart(`${side}UpperArm`, {
        bottomW: d.upperArmRadius * 1.45,
        topW: d.upperArmRadius * 2.25,
        height: d.upperArmLength,
        bottomD: d.upperArmRadius * 1.55,
        topD: d.upperArmRadius * 2.35
      }, side === 'left' ? m.sleeveLeft : m.sleeveRight);
      this.#createPrismPart(`${side}Forearm`, {
        bottomW: d.forearmRadius * 1.25,
        topW: d.forearmRadius * 2.05,
        height: d.forearmLength,
        bottomD: d.forearmRadius * 1.35,
        topD: d.forearmRadius * 2.15
      }, m.skin);
    }

    // 8-13. Left & Right Legs (athletic tapered prisms + box foot)
    for (const side of ['left', 'right']) {
      this.#createPrismPart(`${side}Thigh`, {
        bottomW: d.thighRadius * 1.48,
        topW: d.thighRadius * 2.20,
        height: d.thighLength,
        bottomD: d.thighRadius * 1.55,
        topD: d.thighRadius * 2.35
      }, m.shortsThigh);
      this.#createPrismPart(`${side}Shin`, {
        bottomW: d.shinRadius * 1.22,
        topW: d.shinRadius * 2.05,
        height: d.shinLength,
        bottomD: d.shinRadius * 1.32,
        topD: d.shinRadius * 2.20
      }, m.socksShin);
      this.#createBoxPart(`${side}Foot`, [d.footWidth, d.footHeight, d.footLength], m.shoe);
    }

    this.#buildJointBridges();
    this.#syncKitVisuals();
    this.#rebuildAssistantFlag();
  }

  #makeRectRing(x, y, z, halfW, halfD) {
    return [
      new THREE.Vector3(x - halfW, y, z + halfD),
      new THREE.Vector3(x + halfW, y, z + halfD),
      new THREE.Vector3(x + halfW, y, z - halfD),
      new THREE.Vector3(x - halfW, y, z - halfD)
    ];
  }

  #buildJointBridges() {
    const d = this.dimensions;

    const bridges = [
      {
        partA: 'pelvis',
        ringA: this.#makeRectRing(0, d.pelvisHeight * 0.5, 0, d.pelvisWidth * 0.5, d.torsoDepth * 0.5),
        partB: 'chest',
        ringB: this.#makeRectRing(0, -d.chestHeight * 0.5, 0, d.chestBottomWidth * 0.5, d.torsoDepth * 0.5),
        colorRole: 'waist'
      },
      {
        partA: 'chest',
        ringA: this.#makeRectRing(
          0,
          d.chestHeight * 0.48,
          -d.headRadius * 0.06,
          Math.min(d.chestTopWidth * 0.40, d.headRadius * 0.46),
          Math.min(d.torsoDepth * 0.40, d.headRadius * 0.44)
        ),
        partB: 'head',
        ringB: this.#makeRectRing(
          0,
          -d.headRadius * 0.96,
          -d.headRadius * 0.08,
          d.headRadius * 0.36,
          d.headRadius * 0.38
        ),
        colorRole: 'skin'
      }
    ];

    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      const chestXTop = sign * d.chestTopWidth * 0.44;
      const chestXLow = sign * (d.chestBottomWidth * 0.2 + d.chestTopWidth * 0.8) * 0.44;
      const chestYTop = d.chestHeight * 0.49;
      const chestYLow = d.chestHeight * 0.28;
      const chestZ = Math.min(d.torsoDepth * 0.46, d.upperArmRadius * 1.15);
      const armHalfW = d.upperArmRadius * 1.125;
      const armHalfD = d.upperArmRadius * 1.175;
      const armY = d.upperArmLength * 0.5;

      const shoulderRingA = sign > 0
        ? [
            new THREE.Vector3(chestXTop, chestYTop, chestZ),
            new THREE.Vector3(chestXLow, chestYLow, chestZ),
            new THREE.Vector3(chestXLow, chestYLow, -chestZ),
            new THREE.Vector3(chestXTop, chestYTop, -chestZ)
          ]
        : [
            new THREE.Vector3(chestXTop, chestYTop, chestZ),
            new THREE.Vector3(chestXTop, chestYTop, -chestZ),
            new THREE.Vector3(chestXLow, chestYLow, -chestZ),
            new THREE.Vector3(chestXLow, chestYLow, chestZ)
          ];

      const shoulderRingB = sign > 0
        ? [
            new THREE.Vector3(-armHalfW, armY, armHalfD),
            new THREE.Vector3(armHalfW, armY, armHalfD),
            new THREE.Vector3(armHalfW, armY, -armHalfD),
            new THREE.Vector3(-armHalfW, armY, -armHalfD)
          ]
        : [
            new THREE.Vector3(armHalfW, armY, armHalfD),
            new THREE.Vector3(armHalfW, armY, -armHalfD),
            new THREE.Vector3(-armHalfW, armY, -armHalfD),
            new THREE.Vector3(-armHalfW, armY, armHalfD)
          ];

      bridges.push(
        {
          partA: 'chest',
          ringA: shoulderRingA,
          partB: `${side}UpperArm`,
          ringB: shoulderRingB,
          colorRole: side === 'left' ? 'sleeveLeft' : 'sleeveRight'
        },
        {
          partA: `${side}Forearm`,
          ringA: this.#makeRectRing(0, d.forearmLength * 0.5, 0, d.forearmRadius * 1.025, d.forearmRadius * 1.075),
          partB: `${side}UpperArm`,
          ringB: this.#makeRectRing(0, -d.upperArmLength * 0.5, 0, d.upperArmRadius * 0.725, d.upperArmRadius * 0.775),
          colorRole: 'skin'
        },
        {
          partA: `${side}Thigh`,
          ringA: this.#makeRectRing(0, d.thighLength * 0.5, 0, d.thighRadius * 1.10, d.thighRadius * 1.175),
          partB: 'pelvis',
          ringB: this.#makeRectRing(
            sign * d.hipOffset,
            -d.pelvisHeight * 0.5,
            0,
            Math.min(d.pelvisWidth * 0.24, d.thighRadius * 1.05),
            Math.min(d.torsoDepth * 0.48, d.thighRadius * 1.12)
          ),
          colorRole: 'shorts'
        },
        {
          partA: `${side}Shin`,
          ringA: this.#makeRectRing(0, d.shinLength * 0.5, 0, d.shinRadius * 1.025, d.shinRadius * 1.10),
          partB: `${side}Thigh`,
          ringB: this.#makeRectRing(0, -d.thighLength * 0.5, 0, d.thighRadius * 0.74, d.thighRadius * 0.775),
          colorRole: 'skin'
        },
        {
          partA: `${side}Foot`,
          ringA: this.#makeRectRing(
            0,
            d.footHeight * 0.5,
            -d.footLength * 0.22,
            Math.min(d.footWidth * 0.48, d.shinRadius * 0.62),
            d.shinRadius * 0.66
          ),
          partB: `${side}Shin`,
          ringB: this.#makeRectRing(0, -d.shinLength * 0.5, 0, d.shinRadius * 0.61, d.shinRadius * 0.66),
          colorRole: 'socks'
        }
      );
    }

    const vertexCount = bridges.length * 4 * 6; // 12 bridges * 4 faces * 2 tris * 3 verts
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);

    this.jointBridges = bridges;
    this.jointBridgeGeometry = new THREE.BufferGeometry();
    this.jointBridgeGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.jointBridgeGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.#updateBridgeColors();

    this.jointBridgeMesh = new THREE.Mesh(this.jointBridgeGeometry, this.materials.bridge);
    this.jointBridgeMesh.castShadow = true;
    this.jointBridgeMesh.receiveShadow = true;
    this.jointBridgeMesh.frustumCulled = false;
    this.scene.add(this.jointBridgeMesh);
  }

  #resolveBridgeColor(bridge) {
    if (bridge.colorRole === 'waist') return getShirtWaistColor(this.kit.shirt);
    if (bridge.colorRole === 'sleeveLeft') return getShirtSleeveColor(this.kit.shirt, 'left');
    if (bridge.colorRole === 'sleeveRight' || bridge.colorRole === 'sleeve') return getShirtSleeveColor(this.kit.shirt, 'right');
    if (bridge.colorRole === 'shorts') return this.kit.shorts.color;
    if (bridge.colorRole === 'socks') return this.kit.socks.color;
    if (bridge.colorRole === 'skin') return this.appearance.skinColor;
    return bridge.color;
  }

  #updateBridgeColors() {
    if (!this.jointBridgeGeometry || this.jointBridges.length === 0) return;

    const colorAttr = this.jointBridgeGeometry.getAttribute('color');
    const arr = colorAttr.array;
    const tmpColor = new THREE.Color();

    this.jointBridges.forEach((bridge, bIdx) => {
      tmpColor.setHex(this.#resolveBridgeColor(bridge));
      const baseOffset = bIdx * 24 * 3;
      for (let v = 0; v < 24; v++) {
        arr[baseOffset + v * 3] = tmpColor.r;
        arr[baseOffset + v * 3 + 1] = tmpColor.g;
        arr[baseOffset + v * 3 + 2] = tmpColor.b;
      }
    });

    colorAttr.needsUpdate = true;
  }

  #createPrismPart(name, dimensions, material) {
    const { threeGeometry, cannonShape } = createTruncatedPyramidShapes(dimensions);
    const bottomD = dimensions.bottomD;
    const topD = dimensions.topD ?? bottomD;
    const bounds = {
      bw: dimensions.bottomW * 0.5,
      tw: dimensions.topW * 0.5,
      hh: dimensions.height * 0.5,
      bd: bottomD * 0.5,
      td: topD * 0.5,
      bz: dimensions.bottomZOffset || 0,
      tz: dimensions.topZOffset || 0
    };
    this.#createCustomPart(name, threeGeometry, cannonShape, material, bounds);
  }

  #createDoublePrismPart(name, dimensions, material) {
    const { threeGeometry, cannonShape } = createDoubleFrustumShapes(dimensions);
    const bounds = {
      bw: dimensions.bottomW * 0.5,
      tw: Math.max(dimensions.midW, dimensions.topW) * 0.5,
      hh: dimensions.height * 0.5,
      bd: dimensions.bottomD * 0.5,
      td: Math.max(dimensions.midD, dimensions.topD) * 0.5,
      bz: dimensions.bottomZOffset || 0,
      tz: dimensions.midZOffset || 0
    };
    this.#createCustomPart(name, threeGeometry, cannonShape, material, bounds);
  }

  #disposeHeadFeatures() {
    const headMesh = this.parts.head?.mesh;
    if (!headMesh) return;
    while (headMesh.children.length > 0) {
      const child = headMesh.children[headMesh.children.length - 1];
      headMesh.remove(child);
      child.geometry.dispose();
    }
  }

  #addHeadSubPrism(headMesh, { x = 0, y = 0, z = 0, ...prismParams }, material) {
    const { threeGeometry } = createTruncatedPyramidShapes(prismParams);
    const mesh = new THREE.Mesh(threeGeometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    headMesh.add(mesh);
  }

  #rebuildHeadFeatures() {
    const headMesh = this.parts.head?.mesh;
    if (!headMesh) return;
    this.#disposeHeadFeatures();

    const r = this.dimensions.headRadius;
    const m = this.materials;
    const { hair, beard, nose } = this.headFeatures;

    // Eyebrows (fixed size, two small flat-faced prisms above the nose)
    for (const sign of [1, -1]) {
      this.#addHeadSubPrism(headMesh, {
        x: sign * 0.30 * r,
        y: 0.39 * r,
        bottomW: 0.36 * r,
        topW: 0.34 * r,
        height: 0.10 * r,
        bottomD: 0.23 * r,
        topD: 0.22 * r,
        bottomZOffset: 0.915 * r,
        topZOffset: 0.925 * r
      }, m.hair);
    }

    // Nose (flat-faced nasal prism protruding forward from face)
    const noseProtrusion = { small: 0.22, medium: 0.44, large: 0.72 }[nose] ?? 0.44;
    const noseBaseW = { small: 0.22, medium: 0.30, large: 0.38 }[nose] ?? 0.30;
    const noseTopW = { small: 0.12, medium: 0.16, large: 0.21 }[nose] ?? 0.16;
    const noseTopD = { small: 0.22, medium: 0.28, large: 0.34 }[nose] ?? 0.28;
    const botZBack = 0.70 * r;
    const botZFront = (0.84 + noseProtrusion) * r;
    const topZBack = 0.74 * r;
    const topZFront = topZBack + noseTopD * r;
    this.#addHeadSubPrism(headMesh, {
      y: 0.09 * r,
      bottomW: noseBaseW * r,
      topW: noseTopW * r,
      height: 0.50 * r,
      bottomD: botZFront - botZBack,
      topD: topZFront - topZBack,
      bottomZOffset: (botZBack + botZFront) * 0.5,
      topZOffset: (topZBack + topZFront) * 0.5
    }, m.skin);

    // Beard (none, 70s thick mustache, short boxed trim, long hipster)
    if (beard === 'mustache') {
      // Thick 1970s chevron mustache right under the nose (y: -0.40r to -0.16r)
      this.#addHeadSubPrism(headMesh, {
        y: -0.28 * r,
        bottomW: 0.90 * r,
        topW: 0.64 * r,
        height: 0.24 * r,
        bottomD: 0.36 * r,
        topD: 0.32 * r,
        bottomZOffset: 0.89 * r,
        topZOffset: 0.88 * r
      }, m.beard);

      // Slight drooping outer tips framing the mouth corners (y: -0.50r to -0.24r)
      for (const sign of [1, -1]) {
        this.#addHeadSubPrism(headMesh, {
          x: sign * 0.42 * r,
          y: -0.37 * r,
          bottomW: 0.20 * r,
          topW: 0.24 * r,
          height: 0.26 * r,
          bottomD: 0.26 * r,
          topD: 0.32 * r,
          bottomZOffset: 0.85 * r,
          topZOffset: 0.87 * r
        }, m.beard);
      }
    } else if (beard === 'short' || beard === 'long') {
      const frontProtrusion = beard === 'long' ? 0.14 * r : 0.10 * r;

      // Chin / lower jaw base below the mouth (y: -1.04r to -0.60r)
      this.#addHeadSubPrism(headMesh, {
        y: -0.82 * r,
        bottomW: (beard === 'long' ? 1.32 : 1.24) * r,
        topW: 1.44 * r,
        height: 0.44 * r,
        bottomD: (beard === 'long' ? 1.18 : 1.34) * r,
        topD: 1.18 * r,
        bottomZOffset: (beard === 'long' ? 0.34 : 0.10) * r,
        topZOffset: (0.24 * r) + frontProtrusion * 0.4
      }, m.beard);

      // Mustache / upper lip bar above the mouth (y: -0.36r to -0.20r)
      this.#addHeadSubPrism(headMesh, {
        y: -0.28 * r,
        bottomW: 1.46 * r,
        topW: 1.48 * r,
        height: 0.16 * r,
        bottomD: 0.90 * r + frontProtrusion,
        topD: 0.92 * r + frontProtrusion,
        bottomZOffset: 0.36 * r + frontProtrusion * 0.5,
        topZOffset: 0.37 * r + frontProtrusion * 0.5
      }, m.beard);

      // Left & right cheek/jaw pillars framing the mouth hole (y: -0.62r to -0.22r)
      for (const sign of [1, -1]) {
        this.#addHeadSubPrism(headMesh, {
          x: sign * 0.505 * r,
          y: -0.42 * r,
          bottomW: 0.45 * r,
          topW: 0.47 * r,
          height: 0.40 * r,
          bottomD: 0.88 * r + frontProtrusion,
          topD: 0.90 * r + frontProtrusion,
          bottomZOffset: 0.34 * r + frontProtrusion * 0.5,
          topZOffset: 0.36 * r + frontProtrusion * 0.5
        }, m.beard);
      }

      if (beard === 'long') {
        this.#addHeadSubPrism(headMesh, {
          y: -1.46 * r,
          bottomW: 0.68 * r,
          topW: 1.32 * r,
          height: 0.94 * r,
          bottomD: 0.44 * r,
          topD: 0.78 * r,
          bottomZOffset: 0.62 * r,
          topZOffset: 0.54 * r
        }, m.beard);
      }
    }

    // Hair (none, short athletic cap, quiff, Mr. T mohawk, low ponytail, sleek long, Valderrama mane, low-poly afro)
    if (hair === 'short') {
      this.#addHeadSubPrism(headMesh, {
        y: 0.85 * r,
        bottomW: 1.64 * r,
        topW: 1.44 * r,
        height: 0.70 * r,
        bottomD: 1.80 * r,
        topD: 1.50 * r,
        bottomZOffset: 0.11 * r,
        topZOffset: 0.06 * r
      }, m.hair);
      this.#addHeadSubPrism(headMesh, {
        y: 0.155 * r,
        bottomW: 1.34 * r,
        topW: 1.60 * r,
        height: 0.81 * r,
        bottomD: 0.58 * r,
        topD: 0.72 * r,
        bottomZOffset: -0.52 * r,
        topZOffset: -0.54 * r
      }, m.hair);
    } else if (hair === 'quiff') {
      // Shaved sides & back: hair strictly on top crown with a forward-swept peak over the forehead
      this.#addHeadSubPrism(headMesh, {
        y: 0.98 * r,
        bottomW: 1.34 * r,
        topW: 1.08 * r,
        height: 0.68 * r,
        bottomD: 1.54 * r,
        topD: 1.38 * r,
        bottomZOffset: 0.12 * r,
        topZOffset: 0.34 * r
      }, m.hair);
      // Forward angular peak jutting above the brow
      this.#addHeadSubPrism(headMesh, {
        y: 1.03 * r,
        bottomW: 1.12 * r,
        topW: 0.66 * r,
        height: 0.66 * r,
        bottomD: 0.68 * r,
        topD: 0.78 * r,
        bottomZOffset: 0.82 * r,
        topZOffset: 1.12 * r
      }, m.hair);
    } else if (hair === 'mohawk') {
      // Classic Mr. T central mohawk: bold vertical crest over crown + rear nape strip, shaved sides
      this.#addHeadSubPrism(headMesh, {
        y: 1.10 * r,
        bottomW: 0.44 * r,
        topW: 0.38 * r,
        height: 0.88 * r,
        bottomD: 1.72 * r,
        topD: 1.62 * r,
        bottomZOffset: 0.08 * r,
        topZOffset: 0.14 * r
      }, m.hair);
      this.#addHeadSubPrism(headMesh, {
        y: 0.22 * r,
        bottomW: 0.40 * r,
        topW: 0.44 * r,
        height: 1.16 * r,
        bottomD: 0.46 * r,
        topD: 0.56 * r,
        bottomZOffset: -0.68 * r,
        topZOffset: -0.82 * r
      }, m.hair);
    } else if (hair === 'ponytail') {
      // Sleek tied-back cap + low ponytail cascading behind the nape
      this.#addHeadSubPrism(headMesh, {
        y: 0.82 * r,
        bottomW: 1.62 * r,
        topW: 1.38 * r,
        height: 0.64 * r,
        bottomD: 1.80 * r,
        topD: 1.48 * r,
        bottomZOffset: 0.10 * r,
        topZOffset: 0.04 * r
      }, m.hair);
      this.#addHeadSubPrism(headMesh, {
        y: 0.10 * r,
        bottomW: 1.24 * r,
        topW: 1.58 * r,
        height: 1.04 * r,
        bottomD: 0.56 * r,
        topD: 0.72 * r,
        bottomZOffset: -0.52 * r,
        topZOffset: -0.54 * r
      }, m.hair);
      // Low tie knot at nape
      this.#addHeadSubPrism(headMesh, {
        y: -0.38 * r,
        bottomW: 0.44 * r,
        topW: 0.50 * r,
        height: 0.32 * r,
        bottomD: 0.36 * r,
        topD: 0.38 * r,
        bottomZOffset: -0.86 * r,
        topZOffset: -0.80 * r
      }, m.hair);
      // Upper flare & lower tapered tail clear of the upper back
      this.#addHeadSubPrism(headMesh, {
        y: -0.64 * r,
        bottomW: 0.58 * r,
        topW: 0.36 * r,
        height: 0.60 * r,
        bottomD: 0.46 * r,
        topD: 0.32 * r,
        bottomZOffset: -1.14 * r,
        topZOffset: -0.92 * r
      }, m.hair);
      this.#addHeadSubPrism(headMesh, {
        y: -1.22 * r,
        bottomW: 0.24 * r,
        topW: 0.56 * r,
        height: 0.60 * r,
        bottomD: 0.22 * r,
        topD: 0.44 * r,
        bottomZOffset: -1.24 * r,
        topZOffset: -1.14 * r
      }, m.hair);
    } else if (hair === 'long') {
      // Sleek, non-voluminous long hair framing cheeks and nape
      this.#addHeadSubPrism(headMesh, {
        y: 0.90 * r,
        bottomW: 1.82 * r,
        topW: 1.54 * r,
        height: 0.72 * r,
        bottomD: 1.92 * r,
        topD: 1.58 * r,
        bottomZOffset: 0.06 * r,
        topZOffset: 0.02 * r
      }, m.hair);
      for (const sign of [1, -1]) {
        this.#addHeadSubPrism(headMesh, {
          x: sign * 0.82 * r,
          y: -0.04 * r,
          bottomW: 0.36 * r,
          topW: 0.32 * r,
          height: 1.46 * r,
          bottomD: 1.06 * r,
          topD: 1.16 * r,
          bottomZOffset: -0.30 * r,
          topZOffset: -0.22 * r
        }, m.hair);
      }
      this.#addHeadSubPrism(headMesh, {
        y: -0.08 * r,
        bottomW: 1.92 * r,
        topW: 1.80 * r,
        height: 1.66 * r,
        bottomD: 0.50 * r,
        topD: 0.56 * r,
        bottomZOffset: -0.74 * r,
        topZOffset: -0.64 * r
      }, m.hair);
    } else if (hair === 'mane') {
      // Voluminous Valderrama-style mane
      this.#addHeadSubPrism(headMesh, {
        y: 1.21 * r,
        bottomW: 2.62 * r,
        topW: 2.44 * r,
        height: 1.46 * r,
        bottomD: 2.66 * r,
        topD: 2.42 * r,
        bottomZOffset: -0.02 * r,
        topZOffset: -0.06 * r
      }, m.hair);
      for (const sign of [1, -1]) {
        this.#addHeadSubPrism(headMesh, {
          x: sign * 1.02 * r,
          y: 0.15 * r,
          bottomW: 0.84 * r,
          topW: 0.66 * r,
          height: 1.54 * r,
          bottomD: 1.55 * r,
          topD: 1.48 * r,
          bottomZOffset: -0.24 * r,
          topZOffset: -0.18 * r
        }, m.hair);
      }
      this.#addHeadSubPrism(headMesh, {
        y: 0.07 * r,
        bottomW: 2.74 * r,
        topW: 2.54 * r,
        height: 1.78 * r,
        bottomD: 0.92 * r,
        topD: 0.82 * r,
        bottomZOffset: -0.88 * r,
        topZOffset: -0.78 * r
      }, m.hair);
    } else if (hair === 'afro') {
      // Low-poly vertically flattened spheroid with an exact 8-sided (octagonal) frontal cross-section
      const c8 = Math.cos(Math.PI / 8);
      const s8 = Math.sin(Math.PI / 8);
      const rx = 1.56 * r;
      const ry = 1.32 * r;
      const rz = 1.44 * r;
      const profile = [
        new THREE.Vector2(0, -ry * c8),
        new THREE.Vector2(rx * s8, -ry * c8),
        new THREE.Vector2(rx * c8, -ry * s8),
        new THREE.Vector2(rx * c8,  ry * s8),
        new THREE.Vector2(rx * s8,  ry * c8),
        new THREE.Vector2(0,  ry * c8)
      ];
      const rawGeo = new THREE.LatheGeometry(profile, 8, Math.PI / 8);
      rawGeo.scale(1, 1, rz / rx);
      const flatGeo = rawGeo.toNonIndexed();
      rawGeo.dispose();
      flatGeo.computeVertexNormals();
      const afroMesh = new THREE.Mesh(flatGeo, m.hair);
      afroMesh.position.set(0, 1.04 * r, -0.42 * r);
      afroMesh.castShadow = true;
      afroMesh.receiveShadow = true;
      headMesh.add(afroMesh);
    }
  }

  #createBoxPart(name, size, material) {
    const [w, h, d] = size;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.physicsWorld.defaultMaterial,
      shape: new CANNON.Box(new CANNON.Vec3(w * 0.5, h * 0.5, d * 0.5))
    });
    this.physicsWorld.world.addBody(body);
    const bounds = { bw: w * 0.5, tw: w * 0.5, hh: h * 0.5, bd: d * 0.5, td: d * 0.5, bz: 0, tz: 0 };
    this.parts[name] = { mesh, body, bounds };
  }

  #createCustomPart(name, threeGeometry, cannonShape, material, bounds = null) {
    const mesh = new THREE.Mesh(threeGeometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.physicsWorld.defaultMaterial,
      shape: cannonShape
    });
    this.physicsWorld.world.addBody(body);
    this.parts[name] = { mesh, body, bounds };
  }

  update(dt) {
    const pose = this.poseController.update(dt);
    const rootTransforms = this.poseController.consumeRootTransforms();
    if (rootTransforms.length > 0) {
      for (const tf of rootTransforms) {
        const sinF = Math.sin(this.facing);
        const cosF = Math.cos(this.facing);
        const lx = tf.localShiftX || 0;
        const lz = tf.localShiftZ || 0;
        if (Math.abs(lx) > 1e-6 || Math.abs(lz) > 1e-6) {
          this.rootPosition.x += cosF * lx + sinF * lz;
          this.rootPosition.z += -sinF * lx + cosF * lz;
        }
        if (Number.isFinite(tf.facingDelta) && Math.abs(tf.facingDelta) > 1e-6) {
          this.facing += tf.facingDelta;
          while (this.facing > Math.PI) this.facing -= TWO_PI;
          while (this.facing < -Math.PI) this.facing += TWO_PI;
        }
      }
    }
    const cues = this.poseController.consumeSoundCues();
    if (cues.length > 0 && typeof this.onSoundEvent === 'function') {
      const headY = (this.dimensions?.totalHeight ?? 1.80) * 0.90;
      for (const cue of cues) {
        const cueY = Number.isFinite(cue.y) ? cue.y : headY;
        this.onSoundEvent({
          ...cue,
          shoulderWidth: this.physique?.shoulderWidth || 'M',
          heightPreset: this.physique?.height || 'M',
          totalHeight: this.dimensions?.totalHeight ?? 1.80,
          position: { x: this.rootPosition.x, y: cueY, z: this.rootPosition.z }
        });
      }
    }
    this.#updateLocomotion(dt, pose.translationalSpeed, pose.lateralSpeed || 0);
    this.#applyForwardKinematics(pose, dt);
  }

  #updateLocomotion(dt, translationalSpeed, lateralSpeed = 0) {
    const fwd = translationalSpeed || 0;
    const lat = lateralSpeed || 0;
    this.lastTranslationalSpeed = fwd;
    this.lastLateralSpeed = lat;
    const planarSpeed = Math.hypot(fwd, lat);
    if (planarSpeed > 0.02) {
      this.moveAngleOffset = Math.atan2(lat, fwd);
    } else {
      const poseCfg = Config.poses[this.poseController.currentPose];
      this.moveAngleOffset = poseCfg?.headingOffset || 0;
    }
    if (dt <= 0) return;

    // Apply smooth collision-induced heading deflection (capped / forbidden by pose/transition maxTurnRate)
    if (Math.abs(this.pendingHeadingDelta) > 1e-4) {
      const tr = this.poseController.transition;
      const trCfg = tr ? Config.transitions[`${tr.fromPose}->${tr.toPose}`] : null;
      const poseCfg = Config.poses[this.poseController.currentPose];
      const maxTurnCap = (tr && Number.isFinite(tr.maxTurnRate))
        ? tr.maxTurnRate
        : (trCfg && Number.isFinite(trCfg.maxTurnRate))
          ? trCfg.maxTurnRate
          : (poseCfg && Number.isFinite(poseCfg.maxTurnRate) ? poseCfg.maxTurnRate : Infinity);
      if (maxTurnCap <= 0) {
        this.pendingHeadingDelta = 0;
      } else {
        const turnRate = Math.min(Config.collisions.headingTurnRate ?? 11.0, maxTurnCap);
        const step = Math.sign(this.pendingHeadingDelta) * Math.min(Math.abs(this.pendingHeadingDelta), turnRate * dt);
        this.facing += step;
        this.pendingHeadingDelta -= step;
      }
    }

    // Apply decaying root-level collision knockback velocity (even when standing)
    const kbSpeedSq = this.knockbackVelocity.x * this.knockbackVelocity.x + this.knockbackVelocity.z * this.knockbackVelocity.z;
    if (kbSpeedSq > 1e-6) {
      this.rootPosition.x += this.knockbackVelocity.x * dt;
      this.rootPosition.z += this.knockbackVelocity.z * dt;
      const damping = Config.collisions.knockbackDamping ?? 5.8;
      const decay = Math.exp(-damping * dt);
      this.knockbackVelocity.x *= decay;
      this.knockbackVelocity.z *= decay;
      if (this.knockbackVelocity.lengthSq() < 1e-4) {
        this.knockbackVelocity.set(0, 0, 0);
      }
    }

    if (planarSpeed > 0.0001) {
      if (this.autoTurnAtBounds) {
        const halfLength = this.fieldLength * 0.5 - Config.field.turnMargin;
        const halfWidth = this.fieldWidth * 0.5 - Config.field.turnMargin;

        const moveHeading = this.facing + this.moveAngleOffset;
        const moveX = Math.sin(moveHeading);
        const moveZ = Math.cos(moveHeading);

        const nearEndX = (this.rootPosition.x > halfLength && moveX > 0) ||
                         (this.rootPosition.x < -halfLength && moveX < 0);
        const nearEndZ = (this.rootPosition.z > halfWidth && moveZ > 0) ||
                         (this.rootPosition.z < -halfWidth && moveZ < 0);

        if (nearEndX || nearEndZ) {
          const toCenterAngle = Math.atan2(-this.rootPosition.x, -this.rootPosition.z);
          let angleDiff = toCenterAngle - moveHeading;
          while (angleDiff > Math.PI) angleDiff -= TWO_PI;
          while (angleDiff < -Math.PI) angleDiff += TWO_PI;

          const turnRate = Math.max(2.6, planarSpeed * 1.45);
          const turnStep = Math.sign(angleDiff) * Math.min(Math.abs(angleDiff), turnRate * dt);
          this.facing += turnStep;
        }
      }

      const sinF = Math.sin(this.facing);
      const cosF = Math.cos(this.facing);
      // Local +Z is facing (sinF, cosF); local +X is mannequin's left (cosF, -sinF)
      this.rootPosition.x += (sinF * fwd + cosF * lat) * dt;
      this.rootPosition.z += (cosF * fwd - sinF * lat) * dt;
    }

    const hardLimitX = this.fieldLength * 0.5 + this.apronMargin;
    const hardLimitZ = this.fieldWidth * 0.5 + this.apronMargin;
    this.rootPosition.x = Math.max(-hardLimitX, Math.min(hardLimitX, this.rootPosition.x));
    this.rootPosition.z = Math.max(-hardLimitZ, Math.min(hardLimitZ, this.rootPosition.z));
  }

  #applyForwardKinematics(pose, dt) {
    const d = this.dimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

    const rootQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.facing);
    const localOffset = new THREE.Vector3(
      pose.pelvisOffsetX,
      standingPelvisHeight + pose.pelvisOffsetY,
      pose.pelvisOffsetZ || 0
    ).applyQuaternion(rootQuat);

    const pelvisPos = this.rootPosition.clone().add(localOffset);
    const pelvisLocalQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pose.pelvisPitch, pose.pelvisYaw, pose.pelvisRoll, 'YXZ')
    );
    const pelvisQuat = rootQuat.clone().multiply(pelvisLocalQuat);
    this.#setPartTransform('pelvis', pelvisPos, pelvisQuat, dt);

    // Spine -> Chest
    const spineJointPos = this.#localToWorld(pelvisPos, pelvisQuat, new THREE.Vector3(0, d.pelvisHeight * 0.5, 0));
    const chestLocalQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pose.chestPitch, pose.chestYaw, pose.chestRoll || 0, 'YXZ')
    );
    const chestQuat = pelvisQuat.clone().multiply(chestLocalQuat);
    const chestPos = this.#localToWorld(spineJointPos, chestQuat, new THREE.Vector3(0, d.chestHeight * 0.5, 0));
    this.#setPartTransform('chest', chestPos, chestQuat, dt);

    // Neck -> Head
    const neckJointPos = this.#localToWorld(chestPos, chestQuat, new THREE.Vector3(0, d.chestHeight * 0.5 + d.neckLength * 0.5, 0));
    const headQuat = chestQuat.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(pose.headPitch, pose.headYaw || 0, pose.headRoll || 0, 'YXZ'))
    );
    const headPos = this.#localToWorld(neckJointPos, headQuat, new THREE.Vector3(0, d.headRadius + d.neckLength * 0.5, 0));
    this.#setPartTransform('head', headPos, headQuat, dt);

    // Arms
    this.#updateArm('left', 1, chestPos, chestQuat, pose, dt);
    this.#updateArm('right', -1, chestPos, chestQuat, pose, dt);

    // Legs
    this.#updateLeg('left', 1, pelvisPos, pelvisQuat, rootQuat, pose, dt);
    this.#updateLeg('right', -1, pelvisPos, pelvisQuat, rootQuat, pose, dt);

    this.#enforceGroundClearance(dt);
    this.#updateJointBridges();
    this.#updateAssistantFlagCloth(dt);
  }

  /**
   * Ensures no mannequin rigid body penetrates below -Config.physics.groundPenetrationTolerance.
   */
  #enforceGroundClearance(dt) {
    const tol = Config.physics.groundPenetrationTolerance ?? 0.02;
    let minY = Infinity;

    for (const part of Object.values(this.parts)) {
      const b = part.bounds;
      if (!b) continue;
      const q = part.mesh.quaternion;
      const py = part.mesh.position.y;
      const m10 = 2 * (q.x * q.y + q.w * q.z);
      const m11 = 1 - 2 * (q.x * q.x + q.z * q.z);
      const m12 = 2 * (q.y * q.z - q.w * q.x);
      const abs10 = Math.abs(m10);
      const abs12 = Math.abs(m12);

      const botMinY = py - m11 * b.hh + m12 * b.bz - abs10 * b.bw - abs12 * b.bd;
      const topMinY = py + m11 * b.hh + m12 * b.tz - abs10 * b.tw - abs12 * b.td;
      const partMinY = botMinY < topMinY ? botMinY : topMinY;
      if (partMinY < minY) minY = partMinY;
    }

    if (minY < -tol) {
      const liftY = -tol - minY;
      for (const part of Object.values(this.parts)) {
        part.mesh.position.y += liftY;
        part.body.position.y += liftY;
        if (dt > 0) {
          part.body.velocity.y += liftY / dt;
        }
      }
    }
  }

  #updateJointBridges() {
    if (!this.jointBridgeGeometry || this.jointBridges.length === 0) return;

    const posAttr = this.jointBridgeGeometry.getAttribute('position');
    const arr = posAttr.array;
    const worldA = this._bridgeScratchA;
    const worldB = this._bridgeScratchB;
    let offset = 0;

    for (const bridge of this.jointBridges) {
      const partA = this.parts[bridge.partA];
      const partB = this.parts[bridge.partB];
      if (!partA || !partB) continue;

      for (let i = 0; i < 4; i++) {
        worldA[i].copy(bridge.ringA[i]).applyQuaternion(partA.mesh.quaternion).add(partA.mesh.position);
        worldB[i].copy(bridge.ringB[i]).applyQuaternion(partB.mesh.quaternion).add(partB.mesh.position);
      }

      for (let i = 0; i < 4; i++) {
        const next = (i + 1) & 3;
        const a0 = worldA[i];
        const a1 = worldA[next];
        const b0 = worldB[i];
        const b1 = worldB[next];

        arr[offset++] = a0.x; arr[offset++] = a0.y; arr[offset++] = a0.z;
        arr[offset++] = a1.x; arr[offset++] = a1.y; arr[offset++] = a1.z;
        arr[offset++] = b1.x; arr[offset++] = b1.y; arr[offset++] = b1.z;

        arr[offset++] = a0.x; arr[offset++] = a0.y; arr[offset++] = a0.z;
        arr[offset++] = b1.x; arr[offset++] = b1.y; arr[offset++] = b1.z;
        arr[offset++] = b0.x; arr[offset++] = b0.y; arr[offset++] = b0.z;
      }
    }

    posAttr.needsUpdate = true;
    this.jointBridgeGeometry.computeVertexNormals();
  }

  #updateArm(side, sign, chestPos, chestQuat, pose, dt) {
    const d = this.dimensions;
    const shoulderPitch = pose[`${side}ShoulderPitch`];
    const shoulderYaw = pose[`${side}ShoulderYaw`];
    const shoulderRoll = pose[`${side}ShoulderRoll`];
    const elbowPitch = pose[`${side}ElbowPitch`];

    const shoulderJointPos = this.#localToWorld(
      chestPos,
      chestQuat,
      new THREE.Vector3(sign * d.shoulderOffset, d.chestHeight * 0.42, 0)
    );
    const upperArmQuat = chestQuat.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(shoulderPitch, shoulderYaw, shoulderRoll, 'YXZ'))
    );
    const upperArmPos = this.#localToWorld(
      shoulderJointPos,
      upperArmQuat,
      new THREE.Vector3(0, -d.upperArmLength * 0.5, 0)
    );
    this.#setPartTransform(`${side}UpperArm`, upperArmPos, upperArmQuat, dt);

    const elbowJointPos = this.#localToWorld(
      upperArmPos,
      upperArmQuat,
      new THREE.Vector3(0, -d.upperArmLength * 0.5, 0)
    );
    const forearmQuat = upperArmQuat.clone().multiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -elbowPitch)
    );
    const forearmPos = this.#localToWorld(
      elbowJointPos,
      forearmQuat,
      new THREE.Vector3(0, -d.forearmLength * 0.5, 0)
    );
    this.#setPartTransform(`${side}Forearm`, forearmPos, forearmQuat, dt);
  }

  #updateLeg(side, sign, pelvisPos, pelvisQuat, rootQuat, pose, dt) {
    const d = this.dimensions;
    const hipPitch = pose[`${side}HipPitch`];
    const hipYaw = pose[`${side}HipYaw`] || 0;
    const hipSwingYaw = pose[`${side}HipSwingYaw`] || 0;
    const hipRoll = pose[`${side}HipRoll`];
    const kneePitch = pose[`${side}KneePitch`];
    const anklePitch = pose[`${side}AnklePitch`];
    const ankleYaw = pose[`${side}AnkleYaw`] || 0;
    const ankleRoll = pose[`${side}AnkleRoll`];

    const hipJointPos = this.#localToWorld(
      pelvisPos,
      pelvisQuat,
      new THREE.Vector3(sign * d.hipOffset, -d.pelvisHeight * 0.5, 0)
    );
    let thighLocalQuat;
    if (hipSwingYaw !== 0 || hipYaw !== 0) {
      thighLocalQuat = new THREE.Quaternion()
        .setFromAxisAngle(new THREE.Vector3(0, 1, 0), -hipSwingYaw)
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-hipPitch, 0, hipRoll, 'YXZ')))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hipSwingYaw + hipYaw));
    } else {
      thighLocalQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-hipPitch, 0, hipRoll, 'YXZ'));
    }
    const thighQuat = pelvisQuat.clone().multiply(thighLocalQuat);
    const thighPos = this.#localToWorld(
      hipJointPos,
      thighQuat,
      new THREE.Vector3(0, -d.thighLength * 0.5, 0)
    );
    this.#setPartTransform(`${side}Thigh`, thighPos, thighQuat, dt);

    const kneeJointPos = this.#localToWorld(
      thighPos,
      thighQuat,
      new THREE.Vector3(0, -d.thighLength * 0.5, 0)
    );
    const shinQuat = thighQuat.clone().multiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), kneePitch)
    );
    const shinPos = this.#localToWorld(
      kneeJointPos,
      shinQuat,
      new THREE.Vector3(0, -d.shinLength * 0.5, 0)
    );
    this.#setPartTransform(`${side}Shin`, shinPos, shinQuat, dt);

    const ankleJointPos = this.#localToWorld(
      shinPos,
      shinQuat,
      new THREE.Vector3(0, -d.shinLength * 0.5, 0)
    );
    const articulatedFootQuat = shinQuat.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-anklePitch, ankleYaw, ankleRoll, 'YXZ'))
    );
    const footFlatBlend = pose[`${side}FlatFootBlend`] ?? pose.flatFootBlend ?? 0;
    const footQuat = articulatedFootQuat.clone().slerp(rootQuat, footFlatBlend);

    const footPos = this.#localToWorld(
      ankleJointPos,
      footQuat,
      new THREE.Vector3(0, -d.footHeight * 0.5, d.footLength * 0.22)
    );
    this.#setPartTransform(`${side}Foot`, footPos, footQuat, dt);
  }

  #localToWorld(origin, orientation, localOffset) {
    return localOffset.clone().applyQuaternion(orientation).add(origin);
  }

  #setPartTransform(name, position, quaternion, dt) {
    const part = this.parts[name];
    if (!part) return;

    if (dt > 0) {
      part.body.velocity.set(
        (position.x - part.body.position.x) / dt,
        (position.y - part.body.position.y) / dt,
        (position.z - part.body.position.z) / dt
      );
    } else {
      part.body.velocity.set(0, 0, 0);
    }

    part.body.position.set(position.x, position.y, position.z);
    part.body.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);

    part.mesh.position.copy(position);
    part.mesh.quaternion.copy(quaternion);
  }
}
