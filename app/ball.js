import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { TWO_PI, lerp, smoothstep } from './math.js';
import { Config } from './config.js';

/**
 * Generates a procedural classic soccer ball texture (pentagon panels & seams).
 */
function createSoccerBallTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  const cols = 8;
  const rows = 4;
  const cellW = canvas.width / cols;
  const cellH = canvas.height / rows;

  for (let r = 0; r <= rows; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * cellH);
    ctx.lineTo(canvas.width, r * cellH);
    ctx.stroke();
  }

  ctx.fillStyle = '#1e293b';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r + c) % 2 === 0) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const rad = Math.min(cellW, cellH) * 0.27;
        ctx.beginPath();
        for (let k = 0; k < 5; k++) {
          const angle = -Math.PI / 2 + (k * TWO_PI) / 5;
          const px = cx + Math.cos(angle) * rad;
          const py = cy + Math.sin(angle) * rad;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
}

/**
 * Soccer ball entity supporting 'in-control' static (Sb) and elastic (Wb, Rb) dynamics,
 * with smooth local-position blending across all ball-pose transitions.
 */
export class Ball {
  constructor(scene, physicsWorld) {
    this.scene = scene;
    this.physicsWorld = physicsWorld;
    this.radius = Config.ball.radius;
    this.mode = 'in-control';
    this.owner = null;
    this.prevWorldPos = new THREE.Vector3();
    this.hasPrevPos = false;

    const geometry = new THREE.SphereGeometry(this.radius, 28, 22);
    const material = new THREE.MeshStandardMaterial({
      map: createSoccerBallTexture(),
      roughness: 0.42,
      metalness: 0.05
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
    this.scene.add(this.mesh);

    this.body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Sphere(this.radius),
      collisionResponse: false
    });
    this.physicsWorld.world.addBody(this.body);
  }

  setOwner(mannequin) {
    this.owner = mannequin;
    this.hasPrevPos = false;
  }

  reset() {
    this.hasPrevPos = false;
    if (this.owner) {
      this.update(0);
    }
  }

  #evaluateElasticExtension(phase, params) {
    const footPhaseOffset = this.owner?.preferredFoot === 'left' ? Math.PI * 0.5 : Math.PI * 1.5;
    const alignedPhase = (phase - footPhaseOffset + TWO_PI) % TWO_PI;
    const cyclePos = ((alignedPhase / TWO_PI) * params.touchesPerCycle) % 1.0;
    const split = params.pushSplit ?? 0.18;

    if (cyclePos < split) {
      const t = cyclePos / split;
      const extension = 1 - Math.pow(1 - t, params.pushSharpness ?? 4.2);
      return { extension, isPushing: true, outboundT: t };
    }

    const t = (cyclePos - split) / (1 - split);
    const extension = Math.pow(1 - t, params.returnSharpness ?? 1.1);
    return { extension, isPushing: false, outboundT: 1 };
  }

  /**
   * Computes the ball position in mannequin local space for a given ball pose and phase.
   */
  #evaluatePoseBallLocalPos(poseName, phase) {
    const params = Config.ball.dribble[poseName];
    if (!params) return null;

    const footAnchorLocal = this.owner.getPreferredFootLocalAnchor();
    if (params.static) {
      return new THREE.Vector3(
        footAnchorLocal.x,
        this.radius,
        footAnchorLocal.z + this.radius + params.gap
      );
    }

    const { extension: s, isPushing, outboundT } = this.#evaluateElasticExtension(phase, params);
    const gap = lerp(params.minGap, params.maxGap, s);
    const bounceHeight = isPushing ? params.peakHeight * Math.sin(Math.PI * outboundT) : 0.0;

    return new THREE.Vector3(
      footAnchorLocal.x,
      this.radius + bounceHeight,
      footAnchorLocal.z + this.radius + gap
    );
  }

  /**
   * Evaluates the current local ball position, smoothly interpolating from source
   * to destination pose whenever transitioning between poses with the ball.
   */
  #getCurrentBallLocalPos(poseController) {
    if (!poseController.isTransitioning()) {
      return this.#evaluatePoseBallLocalPos(poseController.currentPose, poseController.phase);
    }

    const tr = poseController.transition;
    const fromLocal = this.#evaluatePoseBallLocalPos(tr.fromPose, tr.fromPhase);
    const toLocal = this.#evaluatePoseBallLocalPos(tr.toPose, tr.toPhase);

    if (fromLocal && toLocal) {
      const alpha = smoothstep(tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1);
      return fromLocal.lerp(toLocal, alpha);
    }

    return null;
  }

  update(dt) {
    if (!this.owner || this.mode !== 'in-control') {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      return;
    }

    const ballLocal = this.#getCurrentBallLocalPos(this.owner.poseController);
    if (!ballLocal) {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      this.hasPrevPos = false;
      return;
    }

    this.mesh.visible = true;
    this.body.collisionResponse = true;

    const headingQuat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      this.owner.heading
    );
    const worldPos = ballLocal.applyQuaternion(headingQuat).add(this.owner.rootPosition);

    if (this.hasPrevPos && dt > 0) {
      const displacement = worldPos.clone().sub(this.prevWorldPos);
      displacement.y = 0;
      const dist = displacement.length();
      if (dist > 0.0001) {
        const rollAxis = new THREE.Vector3(displacement.z, 0, -displacement.x).normalize();
        const rollAngle = dist / this.radius;
        const deltaRot = new THREE.Quaternion().setFromAxisAngle(rollAxis, rollAngle);
        this.mesh.quaternion.premultiply(deltaRot);
      }

      this.body.velocity.set(
        (worldPos.x - this.prevWorldPos.x) / dt,
        (worldPos.y - this.prevWorldPos.y) / dt,
        (worldPos.z - this.prevWorldPos.z) / dt
      );
    } else {
      this.body.velocity.set(0, 0, 0);
    }

    this.prevWorldPos.copy(worldPos);
    this.hasPrevPos = true;

    this.mesh.position.copy(worldPos);
    this.body.position.set(worldPos.x, worldPos.y, worldPos.z);
    this.body.quaternion.set(
      this.mesh.quaternion.x,
      this.mesh.quaternion.y,
      this.mesh.quaternion.z,
      this.mesh.quaternion.w
    );
  }
}
