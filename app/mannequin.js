import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { TWO_PI } from './math.js';
import { Config, computeBodyDimensions } from './config.js';
import { DynamicPoseController } from './poses.js';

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
 * 13-rigid-body parametric mannequin driven by DynamicPoseController.
 */
export class Mannequin {
  constructor(scene, physicsWorld, spawnConfig, onPoseStateChange = null) {
    this.scene = scene;
    this.physicsWorld = physicsWorld;
    this.spawnConfig = spawnConfig;
    this.preferredFoot = spawnConfig.preferredFoot || 'right';
    this.parts = {};

    this.physique = { ...Config.defaultPhysique };
    this.dimensions = computeBodyDimensions(this.physique);

    this.rootPosition = new THREE.Vector3(spawnConfig.x, 0, spawnConfig.z);
    this.heading = spawnConfig.heading || 0;
    this.poseController = new DynamicPoseController(spawnConfig.pose || 'standing', onPoseStateChange);
    this.poseController.setBodyDimensions(this.dimensions);

    this.materials = {
      shirt: new THREE.MeshStandardMaterial({ color: spawnConfig.shirtColor, roughness: 0.6 }),
      short: new THREE.MeshStandardMaterial({ color: spawnConfig.shortColor, roughness: 0.65 }),
      skin: new THREE.MeshStandardMaterial({ color: Config.colors.skin, roughness: 0.55 }),
      joint: new THREE.MeshStandardMaterial({ color: Config.colors.joint, roughness: 0.5 }),
      shoe: new THREE.MeshStandardMaterial({ color: Config.colors.shoe, roughness: 0.45 })
    };

    this.#buildSegments();
    this.reset();
  }

  setPreferredFoot(foot) {
    if (foot !== 'left' && foot !== 'right') return;
    this.preferredFoot = foot;
  }

  setPhysiqueParameter(paramKey, sizeValue) {
    if (!Config.physiquePresets[paramKey] || !Config.physiquePresets[paramKey][sizeValue]) return;
    this.physique[paramKey] = sizeValue;
    this.dimensions = computeBodyDimensions(this.physique);
    this.poseController.setBodyDimensions(this.dimensions);

    this.#disposeSegments();
    this.#buildSegments();
    this.update(0);
  }

  reset() {
    this.rootPosition.set(this.spawnConfig.x, 0, this.spawnConfig.z);
    this.heading = this.spawnConfig.heading || 0;
    this.preferredFoot = this.spawnConfig.preferredFoot || 'right';
    this.poseController.reset(this.spawnConfig.pose || 'standing');
    this.update(0);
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
    for (const part of Object.values(this.parts)) {
      this.scene.remove(part.mesh);
      part.mesh.geometry.dispose();
      this.physicsWorld.world.removeBody(part.body);
    }
    this.parts = {};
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

    // 3. Head (sculpted flat-faced prism with slight forward brow taper for pose legibility)
    this.#createPrismPart('head', {
      bottomW: d.headRadius * 1.15,
      topW: d.headRadius * 1.62,
      height: d.headRadius * 2.0,
      bottomD: d.headRadius * 1.30,
      topD: d.headRadius * 1.78,
      bottomZOffset: d.headRadius * 0.05,
      topZOffset: d.headRadius * 0.14
    }, m.skin);

    // 4-7. Left & Right Arms (athletic tapered prisms)
    for (const side of ['left', 'right']) {
      this.#createPrismPart(`${side}UpperArm`, {
        bottomW: d.upperArmRadius * 1.45,
        topW: d.upperArmRadius * 2.25,
        height: d.upperArmLength,
        bottomD: d.upperArmRadius * 1.55,
        topD: d.upperArmRadius * 2.35
      }, m.shirt);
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
      }, m.short);
      this.#createPrismPart(`${side}Shin`, {
        bottomW: d.shinRadius * 1.22,
        topW: d.shinRadius * 2.05,
        height: d.shinLength,
        bottomD: d.shinRadius * 1.32,
        topD: d.shinRadius * 2.20
      }, m.skin);
      this.#createBoxPart(`${side}Foot`, [d.footWidth, d.footHeight, d.footLength], m.shoe);
    }
  }

  #createPrismPart(name, dimensions, material) {
    const { threeGeometry, cannonShape } = createTruncatedPyramidShapes(dimensions);
    this.#createCustomPart(name, threeGeometry, cannonShape, material);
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
    this.parts[name] = { mesh, body };
  }

  #createCustomPart(name, threeGeometry, cannonShape, material) {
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
    this.parts[name] = { mesh, body };
  }

  update(dt) {
    const pose = this.poseController.update(dt);
    this.#updateLocomotion(dt, pose.translationalSpeed);
    this.#applyForwardKinematics(pose, dt);
  }

  #updateLocomotion(dt, translationalSpeed) {
    if (dt <= 0 || translationalSpeed <= 0.0001) return;

    const halfLength = Config.field.length * 0.5 - Config.field.turnMargin;
    const halfWidth = Config.field.width * 0.5 - Config.field.turnMargin;

    const forwardX = Math.sin(this.heading);
    const forwardZ = Math.cos(this.heading);

    const nearEndX = (this.rootPosition.x > halfLength && forwardX > 0) ||
                     (this.rootPosition.x < -halfLength && forwardX < 0);
    const nearEndZ = (this.rootPosition.z > halfWidth && forwardZ > 0) ||
                     (this.rootPosition.z < -halfWidth && forwardZ < 0);

    if (nearEndX || nearEndZ) {
      const toCenterAngle = Math.atan2(-this.rootPosition.x, -this.rootPosition.z);
      let angleDiff = toCenterAngle - this.heading;
      while (angleDiff > Math.PI) angleDiff -= TWO_PI;
      while (angleDiff < -Math.PI) angleDiff += TWO_PI;

      const turnRate = Math.max(2.6, translationalSpeed * 1.45);
      const turnStep = Math.sign(angleDiff) * Math.min(Math.abs(angleDiff), turnRate * dt);
      this.heading += turnStep;
    }

    this.rootPosition.x += Math.sin(this.heading) * translationalSpeed * dt;
    this.rootPosition.z += Math.cos(this.heading) * translationalSpeed * dt;

    const hardLimitX = Config.field.length * 0.5 - 0.35;
    const hardLimitZ = Config.field.width * 0.5 - 0.35;
    this.rootPosition.x = Math.max(-hardLimitX, Math.min(hardLimitX, this.rootPosition.x));
    this.rootPosition.z = Math.max(-hardLimitZ, Math.min(hardLimitZ, this.rootPosition.z));
  }

  #applyForwardKinematics(pose, dt) {
    const d = this.dimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

    const rootQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.heading);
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
      new THREE.Euler(pose.chestPitch, pose.chestYaw, 0, 'YXZ')
    );
    const chestQuat = pelvisQuat.clone().multiply(chestLocalQuat);
    const chestPos = this.#localToWorld(spineJointPos, chestQuat, new THREE.Vector3(0, d.chestHeight * 0.5, 0));
    this.#setPartTransform('chest', chestPos, chestQuat, dt);

    // Neck -> Head
    const neckJointPos = this.#localToWorld(chestPos, chestQuat, new THREE.Vector3(0, d.chestHeight * 0.5 + d.neckLength * 0.5, 0));
    const headQuat = chestQuat.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(pose.headPitch, 0, 0, 'YXZ'))
    );
    const headPos = this.#localToWorld(neckJointPos, headQuat, new THREE.Vector3(0, d.headRadius + d.neckLength * 0.5, 0));
    this.#setPartTransform('head', headPos, headQuat, dt);

    // Arms
    this.#updateArm('left', 1, chestPos, chestQuat, pose, dt);
    this.#updateArm('right', -1, chestPos, chestQuat, pose, dt);

    // Legs
    this.#updateLeg('left', 1, pelvisPos, pelvisQuat, rootQuat, pose, dt);
    this.#updateLeg('right', -1, pelvisPos, pelvisQuat, rootQuat, pose, dt);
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
    const hipRoll = pose[`${side}HipRoll`];
    const kneePitch = pose[`${side}KneePitch`];
    const anklePitch = pose[`${side}AnklePitch`];
    const ankleRoll = pose[`${side}AnkleRoll`];

    const hipJointPos = this.#localToWorld(
      pelvisPos,
      pelvisQuat,
      new THREE.Vector3(sign * d.hipOffset, -d.pelvisHeight * 0.5, 0)
    );
    const thighQuat = pelvisQuat.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-hipPitch, 0, hipRoll, 'YXZ'))
    );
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
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-anklePitch, 0, ankleRoll, 'YXZ'))
    );
    const footQuat = articulatedFootQuat.clone().slerp(rootQuat, pose.flatFootBlend || 0);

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
