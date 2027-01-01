import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { TWO_PI, lerp, smoothstep } from './math.js';
import {
  Config,
  REFERENCE_LEG_LENGTH,
  computeJugglingAnchor,
  computeGkCurledBallLocalPos,
  computeGkHandBounceBallLocalPos,
  computeGkRiseKinematics,
  computeGkDiveHandLocalAtContact
} from './config.js';
import { SOUND_EVENTS } from './sound.js';
import { resolveBallGoalCollisions } from './collisions.js';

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

let cachedSoccerBallTexture = null;

function getSharedSoccerBallTexture() {
  if (!cachedSoccerBallTexture) {
    cachedSoccerBallTexture = createSoccerBallTexture();
  }
  return cachedSoccerBallTexture;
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
    this.enabled = true;
    this.owner = null;
    this.prevWorldPos = new THREE.Vector3();
    this.hasPrevPos = false;
    this.releasedFlight = null;
    this.lastLaunchedTransition = null;
    this.freePosition = new THREE.Vector3(0, this.radius, 0);
    this.prevFreePosition = new THREE.Vector3(0, this.radius, 0);
    this.hasPrevFreePos = false;
    this.freeVelocity = new THREE.Vector3(0, 0, 0);
    this.freeSpin = 0; // Horizontal Magnus/side-spin angular turn rate (rad/s; + = CCW/left, - = CW/right)
    this.freeBounceOrHitCount = 0; // Incremented on every turf bounce, goalpost/net hit, or wall rebound
    this.bounceAtFieldBounds = false;
    this.hasGoals = false;
    this.goalSides = [-1, 1];
    this.releaseToFreePhysics = false;
    this.lastKickerId = null;
    this.kickIgnoreTimer = 0;
    this.fieldLength = Config.field.length;
    this.fieldWidth = Config.field.width;
    this.liveCatch = null;
    this.onSoundEvent = null;
    this._prevDribblePushing = false;
    this._prevJugglePhase = 0;
    this._lastTrapSoundTr = null;
    this._lastTrapDropBounceTr = null;

    const geometry = new THREE.SphereGeometry(this.radius, 28, 22);
    const material = new THREE.MeshStandardMaterial({
      map: getSharedSoccerBallTexture(),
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
    this.mode = 'in-control';
    this.freeSpin = 0;
    this.liveCatch = null;
    this.hasPrevPos = false;
  }

  /**
   * Switches the ball into independent free-flight / bouncing / rolling physics.
   */
  launchFree(
    position,
    velocity,
    {
      spin = 0,
      bounceAtBounds = true,
      hasGoals = this.hasGoals,
      goalSides = this.goalSides,
      fieldLength = Config.field.length,
      fieldWidth = Config.field.width
    } = {}
  ) {
    this.mode = 'free';
    this.owner = null;
    this.enabled = true;
    this.releasedFlight = null;
    this.lastLaunchedTransition = null;
    this.liveCatch = null;
    this.lastKickerId = null;
    this.kickIgnoreTimer = 0;
    this._prevDribblePushing = false;
    this._prevJugglePhase = 0;
    this._lastTrapSoundTr = null;
    this._lastTrapDropBounceTr = null;
    this.bounceAtFieldBounds = Boolean(bounceAtBounds);
    this.hasGoals = Boolean(hasGoals);
    this.goalSides = Array.isArray(goalSides) ? [...goalSides] : [-1, 1];
    this.fieldLength = fieldLength;
    this.fieldWidth = fieldWidth;

    this.freePosition.set(position.x, Math.max(this.radius, position.y), position.z);
    this.prevFreePosition.copy(this.freePosition);
    this.hasPrevFreePos = false;
    this.freeVelocity.set(velocity.x, velocity.y, velocity.z);
    this.freeSpin = Number.isFinite(spin) ? spin : 0;
    this.freeBounceOrHitCount = 0;
    this.hasPrevPos = false;
    this.#applyWorldTransform(this.freePosition, 0);
  }

  /**
   * Seamlessly hands off a colliding free ball into a mannequin's control pose
   * from its exact world collision position (zero visual pop/teleport).
   */
  captureByMannequin(mannequin, worldPos, duration = 0.42) {
    const invHeadingQuat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      -mannequin.facing
    );
    const startLocal = new THREE.Vector3(
      worldPos.x - mannequin.rootPosition.x,
      Math.max(this.radius, worldPos.y),
      worldPos.z - mannequin.rootPosition.z
    ).applyQuaternion(invHeadingQuat);

    this.mode = 'in-control';
    this.owner = mannequin;
    this.enabled = true;
    this.releasedFlight = null;
    this.lastLaunchedTransition = null;
    this.liveCatch = {
      startLocal,
      elapsed: 0,
      duration: Math.max(0.16, duration)
    };
    this.freeVelocity.set(0, 0, 0);
    this.freeSpin = 0;
  }

  /**
   * Binds a nearby free ball to a mannequin executing a live first-touch kick (S->S, W->W, R->R),
   * guiding it smoothly from its real world position onto the striking foot before launching free.
   */
  captureForFirstTouch(mannequin) {
    this.mode = 'in-control';
    this.owner = mannequin;
    this.enabled = true;
    this.liveCatch = null;
    this.releasedFlight = null;
    this.lastLaunchedTransition = null;
    this.freeVelocity.set(0, 0, 0);
    this.freeSpin = 0;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      this.hasPrevPos = false;
    }
  }

  reset() {
    this.hasPrevPos = false;
    this.releasedFlight = null;
    this.lastLaunchedTransition = null;
    this.liveCatch = null;
    this.lastKickerId = null;
    this.kickIgnoreTimer = 0;
    this._prevDribblePushing = false;
    this._prevJugglePhase = 0;
    this._lastTrapSoundTr = null;
    this._lastTrapDropBounceTr = null;
    if (this.mode === 'in-control' && this.owner) {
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
   * Computes the exact forward-most toe Z of the preferred foot at its strike peak
   * during moving ball poses (Wb, Rb), preventing foot-ball interpenetration across all physiques.
   */
  #getMovingContactFrontZ(poseName) {
    const poseCfg = Config.poses[poseName];
    const d = this.owner.dimensions;
    const pelvisLean = poseCfg?.pelvisLean || 0;
    const maxHipPitch = (poseCfg?.thighForwardBias || 0) + (poseCfg?.thighSwingAmplitude || 0);
    const legForwardAngle = maxHipPitch - pelvisLean;
    const footYawZ = d.hipOffset * Math.sin(poseCfg?.pelvisYawAmplitude || 0);
    return (
      footYawZ -
      (d.pelvisHeight * 0.5) * Math.sin(pelvisLean) +
      (d.thighLength + d.shinLength) * Math.sin(legForwardAngle) +
      d.footLength * 0.72 * Math.cos(legForwardAngle) +
      d.footHeight * 0.5 * Math.sin(Math.abs(legForwardAngle))
    );
  }

  /**
   * Computes the ball position in mannequin local space for a given ball pose and phase.
   * Only emits steady-pose dribble/juggle audio when emitSound is true (never for transition endpoint queries).
   */
  #evaluatePoseBallLocalPos(poseName, phase, emitSound = false) {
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

    const d = this.owner.dimensions;
    const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;

    if (params.gkCurled) {
      const info = computeGkCurledBallLocalPos(d, params.lieSign ?? 1, phase);
      return new THREE.Vector3(info.worldLocal.x, info.worldLocal.y, info.worldLocal.z);
    }

    if (params.gkHandBounce) {
      const normPhi = ((phase % TWO_PI) + TWO_PI) % TWO_PI;
      if (emitSound) {
        if (this.onSoundEvent && this._prevGkBouncePhase < Math.PI * 0.5 && normPhi >= Math.PI * 0.5) {
          const rp = this.owner.rootPosition;
          this.onSoundEvent({
            type: SOUND_EVENTS.BALL_BOUNCE,
            energy: 0.28,
            position: { x: rp.x, y: this.radius, z: rp.z }
          });
        }
        this._prevGkBouncePhase = normPhi;
      }
      const hb = computeGkHandBounceBallLocalPos(d, phase);
      return new THREE.Vector3(hb.x, hb.y, hb.z);
    }

    if (params.juggling) {
      const normPhi = ((phase % TWO_PI) + TWO_PI) % TWO_PI;
      if (emitSound) {
        if (this.onSoundEvent && this._prevJugglePhase > Math.PI * 1.5 && normPhi < Math.PI * 0.5) {
          const rp = this.owner.rootPosition;
          this.onSoundEvent({
            type: SOUND_EVENTS.BALL_DRIBBLE,
            pose: poseName,
            position: { x: rp.x, y: 0.35, z: rp.z }
          });
        }
        this._prevJugglePhase = normPhi;
      }

      const u = normPhi / TWO_PI;
      const parabola = 4 * u * (1 - u); // exact ballistic arc: 0 at foot tap, 1 at hip-height apex
      const anchor = computeJugglingAnchor(d);
      const contactBallY = anchor.tapInstepTopY + this.radius + (params.tapClearance ?? 0.015);
      const apexBallY = Math.max(contactBallY + 0.25 * legScale, d.hipHeight);
      const ballY = lerp(contactBallY, apexBallY, parabola);

      return new THREE.Vector3(footAnchorLocal.x, ballY, anchor.ballZ);
    }

    const { extension: s, isPushing, outboundT } = this.#evaluateElasticExtension(phase, params);
    if (emitSound) {
      if (this.onSoundEvent && isPushing && !this._prevDribblePushing) {
        const rp = this.owner.rootPosition;
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_DRIBBLE,
          pose: poseName,
          position: { x: rp.x, y: this.radius, z: rp.z }
        });
      }
      this._prevDribblePushing = isPushing;
    }
    const minGap = params.minGap;
    const maxGap = params.maxGap * legScale;
    const gap = lerp(minGap, maxGap, s);
    const bounceHeight = isPushing ? params.peakHeight * Math.sin(Math.PI * outboundT) : 0.0;
    const contactFrontZ = this.#getMovingContactFrontZ(poseName);

    return new THREE.Vector3(
      footAnchorLocal.x,
      this.radius + bounceHeight,
      contactFrontZ + this.radius + gap
    );
  }

  /**
   * Evaluates the prescribed ball trajectory for the S -> Sb trap transition ('low' or 'high').
   */
  #evaluateTrapTransitionBallLocalPos(tr, targetLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const variant = tr.variant || 'low';
    const d = this.owner.dimensions;
    const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;
    const footAnchorLocal = this.owner.getPreferredFootLocalAnchor();
    const distance = tr.transitionConfig?.approachDistance ?? 5.0;
    const angleRad = tr.angleRad ?? 0;
    const heightCfg = tr.heightConfig || {};

    const arrivalX = distance * Math.sin(angleRad);
    const arrivalZ = distance * Math.cos(angleRad);

    if (variant === 'high' || variant === 'highSteep') {
      const isSteep = variant === 'highSteep';
      const contactT = tr.contactT ?? 0.46;
      const defaultArrivalY = isSteep
        ? d.totalHeight * 2.15
        : (typeof heightCfg.heightMult === 'number'
          ? d.totalHeight * heightCfg.heightMult
          : d.hipHeight * (heightCfg.hipMult ?? 1.12));
      const arcHeight = isSteep ? 0.95 : (heightCfg.arc ?? 0.55);

      const arrival = tr.arrivalLocalPos
        ? new THREE.Vector3(tr.arrivalLocalPos.x, tr.arrivalLocalPos.y, tr.arrivalLocalPos.z)
        : new THREE.Vector3(
            isSteep ? arrivalX * 0.62 : arrivalX,
            Math.max(this.radius, defaultArrivalY),
            isSteep ? arrivalZ * 0.62 : arrivalZ
          );
      const chestContact = new THREE.Vector3(
        0,
        d.hipHeight + d.pelvisHeight * (isSteep ? 0.52 : 0.65) + d.chestHeight * (isSteep ? 0.64 : 0.68),
        d.torsoDepth * 0.5 + this.radius + (isSteep ? 0.08 : 0.05)
      );
      const dropForward =
        tr.toPose === 'runningBall' ? 0.56 :
        tr.toPose === 'joggingBall' ? 0.48 :
        (tr.toPose === 'walkingBall' && isSteep) ? 0.40 : 0.24;
      const dropPoint = new THREE.Vector3(
        footAnchorLocal.x * 0.85,
        this.radius,
        footAnchorLocal.z + this.radius + dropForward * legScale
      );

      if (rawT <= contactT) {
        const u = rawT / Math.max(0.001, contactT);
        const pos = arrival.clone().lerp(chestContact, u);
        pos.y += arcHeight * Math.sin(u * Math.PI);
        return pos;
      }

      if (!this.releaseToFreePhysics && !tr.liveCatch && this.onSoundEvent && this._lastTrapSoundTr !== tr) {
        this._lastTrapSoundTr = tr;
        const energy = Math.max(0.20, Math.min(0.65, 0.55 / Math.max(0.5, tr.duration || 1.0)));
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_CONTROL,
          energy,
          isHigh: true,
          position: { x: this.owner.rootPosition.x, y: chestContact.y, z: this.owner.rootPosition.z }
        });
      }

      const afterContact = Math.max(0.001, 1 - contactT);
      const dropEndT = contactT + afterContact * 0.70;
      if (rawT <= dropEndT) {
        const v = (rawT - contactT) / (dropEndT - contactT);
        const horizT = 1 - Math.pow(1 - v, 1.45);
        return new THREE.Vector3(
          lerp(chestContact.x, dropPoint.x, smoothstep(v)),
          lerp(chestContact.y, dropPoint.y, v * v) + 0.18 * Math.sin(v * Math.PI),
          lerp(chestContact.z, dropPoint.z, horizT)
        );
      }

      if (!this.releaseToFreePhysics && !tr.liveCatch && this.onSoundEvent && this._lastTrapDropBounceTr !== tr) {
        this._lastTrapDropBounceTr = tr;
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_BOUNCE,
          energy: 0.28,
          position: { x: this.owner.rootPosition.x, y: this.radius, z: this.owner.rootPosition.z }
        });
      }

      const w = (rawT - dropEndT) / Math.max(0.001, 1 - dropEndT);
      const pos = dropPoint.clone().lerp(targetLocal, smoothstep(w));
      pos.y = this.radius + 0.07 * Math.sin(w * Math.PI);
      return pos;
    }

    // Low trap (below pelvis): incoming pass -> raised preferred foot -> smooth settle to Sb
    const contactT = tr.contactT ?? 0.50;
    const defaultArrivalY = Math.max(this.radius, d.hipHeight * (heightCfg.hipMult ?? 0.38));
    const arcHeight = heightCfg.arc ?? 0.18;
    const contactLift = heightCfg.contactLift ?? 0.22;

    const arrival = tr.arrivalLocalPos
      ? new THREE.Vector3(tr.arrivalLocalPos.x, tr.arrivalLocalPos.y, tr.arrivalLocalPos.z)
      : new THREE.Vector3(arrivalX, defaultArrivalY, arrivalZ);
    const footContact = new THREE.Vector3(
      footAnchorLocal.x,
      this.radius + contactLift * legScale,
      footAnchorLocal.z + this.radius + 0.32 * legScale
    );

    if (rawT <= contactT) {
      const u = rawT / Math.max(0.001, contactT);
      const pos = arrival.clone().lerp(footContact, u);
      pos.y += arcHeight * Math.sin(u * Math.PI);
      return pos;
    }

    if (!this.releaseToFreePhysics && !tr.liveCatch && this.onSoundEvent && this._lastTrapSoundTr !== tr) {
      this._lastTrapSoundTr = tr;
      const energy = Math.max(0.20, Math.min(0.65, 0.55 / Math.max(0.5, tr.duration || 1.0)));
      this.onSoundEvent({
        type: SOUND_EVENTS.BALL_CONTROL,
        energy,
        isHigh: false,
        position: { x: this.owner.rootPosition.x, y: footContact.y, z: this.owner.rootPosition.z }
      });
    }

    const v = (rawT - contactT) / Math.max(0.001, 1 - contactT);
    const groundT = Math.min(1, v / 0.62);
    const pos = footContact.clone().lerp(targetLocal, smoothstep(v));
    pos.y = lerp(footContact.y, targetLocal.y, smoothstep(groundT));
    return pos;
  }

  /**
   * Launches either a real free-physics ball (gameplay mode) or a 5m preview flight (Poses/Poses Show)
   * right when the foot strikes the ball during a release or first-touch kick.
   */
  #launchReleasedFlight(tr, strikeLocalPos) {
    const kicker = this.owner;
    const headingQuat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      kicker.facing
    );
    const startWorldPos = strikeLocalPos.clone().applyQuaternion(headingQuat).add(kicker.rootPosition);
    const launchHeading = kicker.facing + (tr.angleRad ?? 0);
    const forwardDir = new THREE.Vector3(Math.sin(launchHeading), 0, Math.cos(launchHeading));

    if (this.releaseToFreePhysics) {
      let vel;
      if (tr.freeLaunchVelocity) {
        vel = { ...tr.freeLaunchVelocity };
      } else {
        const baseSpeed = tr.kickType === 'power' ? 18.0 : tr.kickType === 'soft' ? 12.5 : 8.5;
        const peakY = tr.heightConfig?.peakY ?? 0.0;
        const vy = peakY > 0.05 ? Math.sqrt(Math.max(0, 2 * Math.abs(Config.physics.gravity) * peakY)) : 0.0;
        vel = { x: forwardDir.x * baseSpeed, y: vy, z: forwardDir.z * baseSpeed };
      }

      this.lastLaunchedTransition = tr;
      this.launchFree(startWorldPos, vel, {
        spin: Number(tr.freeLaunchSpin) || 0,
        bounceAtBounds: this.bounceAtFieldBounds,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });
      this.lastKickerId = kicker.spawnConfig?.id || null;
      this.kickIgnoreTimer = Config.player?.kickIgnoreSeconds ?? 0.28;

      if (this.onSoundEvent) {
        const launchSpeed = Math.hypot(vel.x, vel.y, vel.z);
        const action = tr.kickAction || (tr.kickType === 'pass' ? 'pass' : 'shoot');
        const maxRef = action === 'shoot' ? 28.0 : 16.0;
        const energy = Math.max(0.08, Math.min(1, (launchSpeed - 4.0) / Math.max(1, maxRef - 4.0)));
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_KICK,
          action,
          kickType: tr.kickType,
          energy,
          position: { x: startWorldPos.x, y: startWorldPos.y, z: startWorldPos.z }
        });

        // Emit signature "bim" (first-touch) or "pah" (in-possession) vocalization on 100% power Shoot (B)
        if (tr.isMaxPowerShot && action === 'shoot') {
          this.onSoundEvent({
            type: SOUND_EVENTS.VOICE_MAX_SHOT,
            syllable: tr.liveFirstTouch ? 'bim' : 'pah',
            shoulderWidth: kicker.physique?.shoulderWidth || 'M',
            position: { x: kicker.rootPosition.x, y: 1.3, z: kicker.rootPosition.z }
          });
        }
      }
      return;
    }

    this.releasedFlight = {
      startWorldPos,
      forwardDir,
      distance: tr.transitionConfig?.flightDistance ?? 5.0,
      peakY: tr.heightConfig?.peakY ?? 0.0,
      arcSpan: tr.heightConfig?.arcSpan ?? 1.0,
      duration: Math.max(0.05, tr.flightDuration || 0.52),
      elapsed: 0
    };
    this.lastLaunchedTransition = tr;

    // Preview-mode kick touch (Poses / Poses Show): always non-max energy, so no bim/pah max-shot vocalization
    if (this.onSoundEvent) {
      const action = tr.kickType === 'pass' ? 'pass' : 'shoot';
      const energy = tr.kickType === 'power' ? 0.82 : tr.kickType === 'soft' ? 0.52 : 0.30;
      this.onSoundEvent({
        type: SOUND_EVENTS.BALL_KICK,
        action,
        kickType: tr.kickType,
        energy,
        position: { x: startWorldPos.x, y: startWorldPos.y, z: startWorldPos.z }
      });
    }
  }

  /**
   * Detaches the ball loosely when a ball-carrying mannequin falls (Sb/Wb/Rb -> GB/GF).
   * In gameplay mode switches to real free physics; in preview tabs plays a short loose roll.
   */
  #launchDroppedBallOnFall(tr, dropLocalPos) {
    const owner = this.owner;
    const headingQuat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      owner.facing
    );
    const startWorldPos = dropLocalPos.clone().applyQuaternion(headingQuat).add(owner.rootPosition);
    startWorldPos.y = Math.max(this.radius, startWorldPos.y);

    const isFrontFall = tr.customCurve === 'fallToGroundFront';
    const prefSign = owner.preferredFoot === 'left' ? 1 : -1;
    const preSpeed = owner.lastTranslationalSpeed || Config.poses[tr.fromPose]?.translationalSpeed || 0;

    // Forward & gentle outward scatter so the loose ball rolls clear of the falling body and outstretched arms
    // (when knocked backward off SCb, the foot resting on top squirts the ball briskly forward out from under the sole)
    const isFootOnBallBack = !isFrontFall && tr.fromPose === 'standingControlBall';
    const fwdSpeed = isFrontFall
      ? Math.max(5.2, preSpeed * 1.45)
      : Math.max(isFootOnBallBack ? 3.2 : 1.6, preSpeed * 0.72);
    const latSpeed = prefSign * (isFrontFall ? 1.75 : (isFootOnBallBack ? 0.65 : 0.45));
    const upSpeed = isFrontFall ? 0.95 : 0.45;

    const fwdX = Math.sin(owner.facing);
    const fwdZ = Math.cos(owner.facing);
    const leftX = Math.cos(owner.facing);
    const leftZ = -Math.sin(owner.facing);

    const vx = fwdX * fwdSpeed + leftX * latSpeed;
    const vz = fwdZ * fwdSpeed + leftZ * latSpeed;

    if (this.releaseToFreePhysics) {
      this.lastLaunchedTransition = tr;
      this.launchFree(startWorldPos, { x: vx, y: upSpeed, z: vz }, {
        bounceAtBounds: this.bounceAtFieldBounds,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });
      this.lastKickerId = owner.spawnConfig?.id || null;
      this.kickIgnoreTimer = 0.45;
      return;
    }

    const horizSpeed = Math.hypot(vx, vz) || 1;
    const duration = isFrontFall ? 0.76 : 0.72;
    this.releasedFlight = {
      startWorldPos,
      forwardDir: new THREE.Vector3(vx / horizSpeed, 0, vz / horizSpeed),
      distance: horizSpeed * duration * 0.85,
      peakY: isFrontFall ? 0.10 : 0.05,
      arcSpan: 1.0,
      duration,
      elapsed: 0
    };
    this.lastLaunchedTransition = tr;
  }

  /**
   * Launches a preview parry deflection when a GK parry dive contacts the incoming shot in Poses tab.
   */
  #launchGkParryBall(tr, contactLocalPos) {
    const owner = this.owner;
    const headingQuat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      owner.facing
    );
    const startWorldPos = contactLocalPos.clone().applyQuaternion(headingQuat).add(owner.rootPosition);
    startWorldPos.y = Math.max(this.radius, startWorldPos.y);

    const p = tr.diveProfile || {};
    const dirSign = p.dirSign || (owner.preferredFoot === 'left' ? 1 : -1);
    const fwdX = Math.sin(owner.facing);
    const fwdZ = Math.cos(owner.facing);
    const leftX = Math.cos(owner.facing);
    const leftZ = -Math.sin(owner.facing);

    // Deflect diagonally outward and forward away from goal
    const defFwd = p.dir === 'C' ? 1.0 : 0.65;
    const defLat = p.dir === 'C' ? dirSign * 0.45 : dirSign * 0.90;
    const vx = fwdX * defFwd + leftX * defLat;
    const vz = fwdZ * defFwd + leftZ * defLat;
    const norm = Math.hypot(vx, vz) || 1;

    this.releasedFlight = {
      startWorldPos,
      forwardDir: new THREE.Vector3(vx / norm, 0, vz / norm),
      distance: 5.5,
      peakY: p.height === 'H' ? 0.65 : (p.height === 'M' ? 0.40 : 0.22),
      arcSpan: 0.92,
      duration: 0.68,
      elapsed: 0
    };
    this.lastLaunchedTransition = tr;

    if (this.onSoundEvent) {
      this.onSoundEvent({
        type: SOUND_EVENTS.BALL_REBOUND,
        energy: 0.72,
        position: { x: startWorldPos.x, y: startWorldPos.y, z: startWorldPos.z }
      });
    }
  }

  #evaluateReleasedFlightWorldPos(dt) {
    if (!this.releasedFlight) return null;
    const flight = this.releasedFlight;
    flight.elapsed += dt;
    if (flight.elapsed > flight.duration) {
      this.releasedFlight = null;
      return null;
    }

    const u = Math.min(1, flight.elapsed / flight.duration);
    const horizDist = flight.distance * (u + 0.06 * u * (1 - u));
    const worldPos = flight.startWorldPos.clone().addScaledVector(flight.forwardDir, horizDist);
    const baseLineY = lerp(flight.startWorldPos.y, this.radius, Math.min(1, u / 0.35));
    worldPos.y = flight.peakY > 0
      ? baseLineY + flight.peakY * Math.sin(u * Math.PI * flight.arcSpan)
      : baseLineY;
    return worldPos;
  }

  /**
   * Evaluates the current local ball position, smoothly interpolating from source
   * to destination pose whenever transitioning between poses with the ball.
   */
  #getCurrentBallLocalPos(poseController) {
    if (!poseController.isTransitioning()) {
      return this.#evaluatePoseBallLocalPos(poseController.currentPose, poseController.phase, true);
    }

    const tr = poseController.transition;
    if (tr.customCurve === 'firstTouchKick' || tr.customCurve === 'firstTouchRunKick') {
      const footAnchorLocal = this.owner.getPreferredFootLocalAnchor();
      // In-stride R -> R strikes meet the ball cleanly at ground/ankle level (any small hop happens post-strike)
      const strikeLocal = new THREE.Vector3(
        footAnchorLocal.x,
        this.radius,
        footAnchorLocal.z + this.radius + 0.06
      );
      const approachDuration = Math.max(0.05, tr.approachDuration || tr.windupDuration || 0.45);
      if (tr.elapsed < approachDuration) {
        if (tr.liveFirstTouch && tr.arrivalWorldPos) {
          // Interpolate directly in world space from exact live ball position to moving strike foot
          const u = Math.min(1, tr.elapsed / approachDuration);
          const headingQuat = new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(0, 1, 0),
            this.owner.facing
          );
          const strikeWorld = strikeLocal.clone().applyQuaternion(headingQuat).add(this.owner.rootPosition);
          const startWorld = new THREE.Vector3(
            tr.arrivalWorldPos.x,
            Math.max(this.radius, tr.arrivalWorldPos.y),
            tr.arrivalWorldPos.z
          );
          const worldPos = startWorld.lerp(strikeWorld, u);
          worldPos.y = Math.max(this.radius, worldPos.y);
          const invHeadingQuat = headingQuat.clone().invert();
          return worldPos.sub(this.owner.rootPosition).applyQuaternion(invHeadingQuat);
        }

        const distance = tr.transitionConfig?.approachDistance ?? 5.0;
        const incomingRad = tr.incomingAngleRad ?? 0;
        const arrival = tr.arrivalLocalPos
          ? new THREE.Vector3(tr.arrivalLocalPos.x, Math.max(this.radius, tr.arrivalLocalPos.y), tr.arrivalLocalPos.z)
          : new THREE.Vector3(
              footAnchorLocal.x * 0.35 + distance * Math.sin(incomingRad),
              this.radius,
              distance * Math.cos(incomingRad)
            );
        const u = Math.min(1, tr.elapsed / approachDuration);
        const approachPeakY = tr.heightConfig?.approachPeakY ?? 0.08;
        const pos = arrival.clone().lerp(strikeLocal, u);
        pos.y = Math.max(this.radius, lerp(arrival.y, strikeLocal.y, u) + approachPeakY * Math.sin(u * Math.PI));
        return pos;
      }
      if (this.lastLaunchedTransition !== tr) {
        this.#launchReleasedFlight(tr, strikeLocal);
      }
      return null;
    }

    if (tr.customCurve === 'releaseBall') {
      const footAnchorLocal = this.owner.getPreferredFootLocalAnchor();
      const strikeLocal = new THREE.Vector3(
        footAnchorLocal.x,
        this.radius,
        footAnchorLocal.z + this.radius + 0.06
      );
      if (tr.elapsed < tr.windupDuration) {
        const fromLocal = this.#evaluatePoseBallLocalPos(tr.fromPose, tr.fromPhase) || strikeLocal.clone();
        const u = smoothstep(tr.windupDuration > 0 ? tr.elapsed / tr.windupDuration : 1);
        return fromLocal.lerp(strikeLocal, u);
      }
      if (this.lastLaunchedTransition !== tr) {
        this.#launchReleasedFlight(tr, strikeLocal);
      }
      return null;
    }

    if (
      (tr.customCurve === 'fallToGroundBack' || tr.customCurve === 'fallToGroundFront' || tr.customCurve === 'stumbleToStand') &&
      Config.poses[tr.fromPose]?.hasBall
    ) {
      if (this.lastLaunchedTransition !== tr) {
        const dropLocal = this.#evaluatePoseBallLocalPos(tr.fromPose, tr.fromPhase);
        if (dropLocal) {
          this.#launchDroppedBallOnFall(tr, dropLocal);
        }
      }
      return null;
    }

    const fromPhase = tr.customCurve === 'shiftGait' ? tr.livePhase : tr.fromPhase;
    const fromLocal = this.#evaluatePoseBallLocalPos(tr.fromPose, fromPhase);
    const toPhase = (
      tr.customCurve === 'trapInMotion' ||
      tr.customCurve === 'shiftGait' ||
      (tr.customCurve === 'hurdleHop' && tr.toPose !== 'standingBall')
    ) ? tr.livePhase : tr.toPhase;
    const toLocal = this.#evaluatePoseBallLocalPos(tr.toPose, toPhase);

    if (tr.customCurve === 'gkDive') {
      const d = this.owner.dimensions;
      const p = tr.diveProfile;
      if (!p) return toLocal || null;
      const contactPt = computeGkDiveHandLocalAtContact(d, p);
      const contactLocal = new THREE.Vector3(contactPt.x, contactPt.y, contactPt.z);

      if (tr.elapsed < p.contactTime) {
        // Incoming shot arriving straight at the GK's outstretched hands at contactTime
        const u = Math.max(0, Math.min(1, tr.elapsed / Math.max(0.05, p.contactTime)));
        const startPos = new THREE.Vector3(
          contactLocal.x * 0.35,
          Math.max(this.radius, lerp(this.radius + 0.15, contactLocal.y * 0.72, 0.5)),
          contactLocal.z + 6.5
        );
        const pos = startPos.lerp(contactLocal, u);
        pos.y = Math.max(this.radius, pos.y + 0.18 * Math.sin(u * Math.PI));
        return pos;
      }

      if (p.outcome === 'parry') {
        if (this.lastLaunchedTransition !== tr) {
          this.#launchGkParryBall(tr, contactLocal);
        }
        return null;
      }

      // Catch outcome: emit control sound once at hand contact, then pull ball smoothly into GSb/GCLb/GCRb
      if (this.onSoundEvent && this._lastGkCatchTr !== tr) {
        this._lastGkCatchTr = tr;
        const headingQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.owner.facing);
        const wp = contactLocal.clone().applyQuaternion(headingQuat).add(this.owner.rootPosition);
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_CONTROL,
          energy: 0.62,
          isHigh: p.height !== 'L',
          position: { x: wp.x, y: wp.y, z: wp.z }
        });
      }

      if (!toLocal) return contactLocal;
      const uSettle = smoothstep(Math.max(0, Math.min(1, (tr.elapsed - p.contactTime) / Math.max(0.08, p.landTime - p.contactTime))));
      const pos = contactLocal.clone().lerp(toLocal, uSettle);
      // Slight forward clear-arc while pulling into body so ball stays clear of limbs during tuck
      const clearZ = (p.isGroundSave ? 0.12 : 0.08) * Math.sin(uSettle * Math.PI);
      pos.z += clearZ;
      pos.y = Math.max(this.radius, pos.y);
      return pos;
    }

    if (tr.customCurve === 'gkDropBallToFeet' && fromLocal && toLocal) {
      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      const dropStart = 0.24;
      const hitTurf = 0.72;
      if (rawT <= dropStart) {
        const u = smoothstep(rawT / dropStart);
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, u * 0.35),
          lerp(fromLocal.y, fromLocal.y - 0.14, u),
          lerp(fromLocal.z, toLocal.z, u * 0.45)
        );
      }
      if (rawT <= hitTurf) {
        const v = (rawT - dropStart) / (hitTurf - dropStart);
        const startY = fromLocal.y - 0.14;
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, 0.35 + 0.65 * smoothstep(v)),
          lerp(startY, this.radius, v * v),
          lerp(fromLocal.z, toLocal.z, 0.45 + 0.55 * smoothstep(v))
        );
      }
      const w = (rawT - hitTurf) / Math.max(0.001, 1 - hitTurf);
      return new THREE.Vector3(toLocal.x, this.radius + 0.08 * Math.sin(w * Math.PI), toLocal.z);
    }

    if (tr.customCurve === 'gkRiseFromCurled' && fromLocal && toLocal) {
      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      const d = this.owner.dimensions;
      const lieSign = Config.poses[tr.fromPose]?.lieSign ?? 1;
      const pref = this.owner.preferredFoot || 'right';
      const k = computeGkRiseKinematics(d, lieSign, pref, rawT);
      return new THREE.Vector3(k.ballWorld.x, k.ballWorld.y, k.ballWorld.z);
    }

    if (tr.customCurve === 'hurdleHop' && fromLocal && toLocal) {
      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      const d = this.owner.dimensions;
      const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;
      const vCfg = tr.variantConfig || tr.transitionConfig || {};
      const mode = vCfg.mode || 'run';
      const peakY = Math.max(this.radius + 0.25, (vCfg.ballPeakY ?? 0.75) * legScale);
      const landT = 0.86;

      if (mode === 'stand') {
        const scoopStart = 0.10;
        const scoopEnd = 0.26;
        const releaseY = Math.min(peakY - 0.12, this.radius + 0.24 * legScale);
        const launchZ = Math.max(fromLocal.z, toLocal.z) + 0.20 * legScale;
        const peakZ = Math.max(fromLocal.z, toLocal.z) + 0.30 * legScale;

        if (rawT <= scoopStart) {
          return fromLocal.clone();
        }
        if (this.onSoundEvent && this._lastHopLaunchTr !== tr) {
          this._lastHopLaunchTr = tr;
          const rp = this.owner.rootPosition;
          this.onSoundEvent({
            type: SOUND_EVENTS.BALL_DRIBBLE,
            pose: tr.fromPose,
            position: { x: rp.x, y: this.radius, z: rp.z }
          });
        }
        if (rawT <= scoopEnd) {
          const u = smoothstep((rawT - scoopStart) / (scoopEnd - scoopStart));
          return new THREE.Vector3(
            lerp(fromLocal.x, toLocal.x, u),
            lerp(fromLocal.y, releaseY, Math.pow(u, 0.80)),
            lerp(fromLocal.z, launchZ, u)
          );
        }
        if (rawT <= landT) {
          const v = (rawT - scoopEnd) / (landT - scoopEnd);
          const baseY = lerp(releaseY, toLocal.y, v);
          const arcH = peakY - 0.5 * (releaseY + toLocal.y);
          return new THREE.Vector3(
            toLocal.x,
            baseY + arcH * 4 * v * (1 - v),
            lerp(launchZ, toLocal.z, smoothstep(v)) + (peakZ - 0.5 * (launchZ + toLocal.z)) * Math.sin(v * Math.PI)
          );
        }
        const w = (rawT - landT) / Math.max(0.001, 1 - landT);
        return new THREE.Vector3(
          toLocal.x,
          toLocal.y + 0.04 * legScale * Math.sin(w * Math.PI),
          toLocal.z
        );
      }

      const launchT = 0.12;
      const startY = this.radius + 0.04 * legScale;
      const startZ = Math.max(fromLocal.z, toLocal.z) + 0.12 * legScale;
      const zClearExtra = (mode === 'run' ? 0.36 : 0.24) * legScale;
      const peakZ = Math.max(fromLocal.z, toLocal.z) + zClearExtra;

      if (rawT <= launchT) {
        const u = rawT / launchT;
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, u * 0.25),
          lerp(fromLocal.y, startY, u),
          lerp(fromLocal.z, startZ, u)
        );
      }
      if (this.onSoundEvent && this._lastHopLaunchTr !== tr) {
        this._lastHopLaunchTr = tr;
        const rp = this.owner.rootPosition;
        this.onSoundEvent({
          type: SOUND_EVENTS.BALL_DRIBBLE,
          pose: tr.fromPose,
          position: { x: rp.x, y: this.radius, z: rp.z }
        });
      }
      if (rawT <= landT) {
        const v = (rawT - launchT) / (landT - launchT);
        const baseY = lerp(startY, toLocal.y, v);
        const arcH = peakY - 0.5 * (startY + toLocal.y);
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, 0.25 + 0.75 * smoothstep(v)),
          baseY + arcH * 4 * v * (1 - v),
          lerp(startZ, toLocal.z, smoothstep(v)) + (peakZ - 0.5 * (startZ + toLocal.z)) * Math.sin(v * Math.PI)
        );
      }
      const w = (rawT - landT) / Math.max(0.001, 1 - landT);
      return new THREE.Vector3(
        toLocal.x,
        toLocal.y + 0.035 * legScale * Math.sin(w * Math.PI),
        toLocal.z
      );
    }

    if ((tr.customCurve === 'trapToStandingBall' || tr.customCurve === 'trapInMotion') && toLocal) {
      return this.#evaluateTrapTransitionBallLocalPos(tr, toLocal);
    }

    if (tr.customCurve === 'scoopToJuggle' && fromLocal && toLocal) {
      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      const d = this.owner.dimensions;
      const anchor = computeJugglingAnchor(d);
      const p1End = 0.36;
      const scoopEnd = 0.68;

      if (rawT <= p1End) {
        // Phase 1: ball rests stationary on the turf while the foot steps back behind/under it
        return fromLocal.clone();
      }

      // Phase 2a: ball rides cleanly on top of the toe moving up-and-forward at 45 degrees
      const scoopLift = anchor.tapSoleY - 0.015;
      const releaseY = this.radius + scoopLift + d.footHeight + 0.02;
      const releaseZ = Math.min(anchor.ballZ, fromLocal.z + scoopLift);

      if (rawT <= scoopEnd) {
        const u = smoothstep((rawT - p1End) / (scoopEnd - p1End));
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, u),
          lerp(fromLocal.y, releaseY, Math.pow(u, 0.75)),
          lerp(fromLocal.z, releaseZ, u)
        );
      }

      // Phase 2b: ball arcs smoothly from the scooping foot up to the exact SJb(pi) hip-height apex
      const v = (rawT - scoopEnd) / Math.max(0.001, 1 - scoopEnd);
      const riseEase = 1 - Math.pow(1 - v, 2.0);
      return new THREE.Vector3(
        toLocal.x,
        lerp(releaseY, toLocal.y, riseEase),
        lerp(releaseZ, toLocal.z, smoothstep(v))
      );
    }

    if (tr.customCurve === 'dropFromJuggle' && fromLocal && toLocal) {
      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      const hitTurfT = 0.38;
      const settleT = 0.56;

      if (rawT <= hitTurfT) {
        // Ball drops naturally under gravity toward the turf while rolling gently back toward SCb
        const u = rawT / hitTurfT;
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, u * 0.7),
          lerp(fromLocal.y, this.radius, u * u),
          lerp(fromLocal.z, toLocal.z, smoothstep(u) * 0.75)
        );
      }

      if (rawT <= settleT) {
        // One soft damped turf bounce as ball settles at SCb spot
        const v = (rawT - hitTurfT) / (settleT - hitTurfT);
        return new THREE.Vector3(
          lerp(fromLocal.x, toLocal.x, 0.7 + 0.3 * v),
          this.radius + 0.07 * Math.sin(v * Math.PI),
          lerp(fromLocal.z, toLocal.z, 0.75 + 0.25 * smoothstep(v))
        );
      }

      // Ball rests stationary on turf while strong foot steps onto top of it
      return toLocal.clone();
    }

    if (fromLocal && toLocal) {
      const alpha = smoothstep(tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1);
      return fromLocal.lerp(toLocal, alpha);
    }

    return null;
  }

  #stepFreePhysics(dt) {
    if (dt <= 0) return;
    this.prevFreePosition.copy(this.freePosition);
    this.hasPrevFreePos = true;
    const fp = Config.ball.freePhysics;
    const gravity = Config.physics.gravity;
    const r = this.radius;
    const speedEst = Math.hypot(this.freeVelocity.x, this.freeVelocity.y, this.freeVelocity.z);
    const baseSubSteps = dt > 1 / 90 ? 2 : 1;
    // Extra sub-stepping when goals are active so fast shots never tunnel through 12 cm posts
    const subSteps = this.hasGoals
      ? Math.min(8, Math.max(2, Math.ceil((speedEst * dt) / 0.075)))
      : baseSubSteps;
    const subDt = dt / subSteps;

    const airDrag = fp.airDrag ?? 0.60;
    const restitution = fp.groundRestitution ?? 0.62;
    const bounceFriction = fp.groundBounceFriction ?? 0.84;
    const bounceSpinDamping = fp.bounceSpinDamping ?? 0.65;
    const rollingFriction = fp.rollingFriction ?? 8.0;
    const stopSpeed = fp.stopSpeed ?? 0.08;
    const bounceStopVy = fp.bounceStopVy ?? 0.38;
    const wallRestitution = fp.wallRestitution ?? 0.68;

    const halfL = this.fieldLength * 0.5;
    const limX = halfL - r;
    const limZ = this.fieldWidth * 0.5 - r;
    const goalCfg = Config.goals;
    const goalHalfW = (goalCfg?.innerWidth ?? 7.32) * 0.5;
    const goalH = goalCfg?.innerHeight ?? 2.44;
    let postSoundEmitted = false;

    for (let s = 0; s < subSteps; s++) {
      // Mutually exclusive airborne vs. grounded-rolling branch (eliminates the (r, r + 0.002] dead zone
      // where neither gravity/drag nor rolling friction previously ran).
      const groundedRolling =
        this.freePosition.y <= r + 0.002 && Math.abs(this.freeVelocity.y) <= 0.001;
      if (!groundedRolling) {
        this.freeVelocity.y += gravity * subDt;
        const drag = Math.exp(-airDrag * subDt);
        this.freeVelocity.x *= drag;
        this.freeVelocity.y *= drag;
        this.freeVelocity.z *= drag;
      } else {
        this.freePosition.y = r;
        this.freeVelocity.y = 0;
      }

      // Lateral Magnus / turf side-spin curvature (pure horizontal heading turn; preserves speed)
      if (Math.abs(this.freeSpin) > 1e-4) {
        const dTheta = this.freeSpin * subDt;
        const c = Math.cos(dTheta);
        const sn = Math.sin(dTheta);
        const vx0 = this.freeVelocity.x;
        const vz0 = this.freeVelocity.z;
        this.freeVelocity.x = vx0 * c + vz0 * sn;
        this.freeVelocity.z = -vx0 * sn + vz0 * c;
      }

      this.freePosition.x += this.freeVelocity.x * subDt;
      this.freePosition.y += this.freeVelocity.y * subDt;
      this.freePosition.z += this.freeVelocity.z * subDt;

      // Ground bounce & turf rolling friction
      if (this.freePosition.y <= r) {
        this.freePosition.y = r;
        if (this.freeVelocity.y < -bounceStopVy) {
          const impactVy = Math.abs(this.freeVelocity.y);
          if (this.onSoundEvent) {
            const energy = Math.max(0.05, Math.min(1, (impactVy - bounceStopVy) / 8.5));
            this.onSoundEvent({
              type: SOUND_EVENTS.BALL_BOUNCE,
              energy,
              position: { x: this.freePosition.x, y: this.radius, z: this.freePosition.z }
            });
          }
          this.freeVelocity.y = -this.freeVelocity.y * restitution;
          this.freeVelocity.x *= bounceFriction;
          this.freeVelocity.z *= bounceFriction;
          this.freeSpin *= bounceSpinDamping;
          this.freeBounceOrHitCount++;
        } else {
          this.freeVelocity.y = 0;
          const hSpeed = Math.hypot(this.freeVelocity.x, this.freeVelocity.z);
          if (hSpeed <= stopSpeed) {
            this.freeVelocity.x = 0;
            this.freeVelocity.z = 0;
            this.freeSpin = 0;
          } else {
            const nextSpeed = Math.max(0, hSpeed - rollingFriction * subDt);
            const scale = nextSpeed / hSpeed;
            this.freeVelocity.x *= scale;
            this.freeVelocity.z *= scale;
          }
        }
      }

      // Regulation cylindrical posts/crossbar + deadened flat nets
      if (this.hasGoals) {
        const goalHit = resolveBallGoalCollisions(
          this.freePosition,
          this.freeVelocity,
          r,
          this.fieldLength,
          goalCfg,
          this.goalSides
        );
        if (goalHit) {
          this.freeSpin *= 0.25;
          this.freeBounceOrHitCount++;
        }
        if (goalHit && this.onSoundEvent && !postSoundEmitted && goalHit.impactSpeed > 0.5) {
          postSoundEmitted = true;
          const isPost = goalHit.hit === 'post';
          this.onSoundEvent({
            type: isPost ? SOUND_EVENTS.BALL_POST : SOUND_EVENTS.BALL_NET,
            speed: goalHit.impactSpeed,
            energy: Math.max(0.05, Math.min(1, goalHit.impactSpeed / (isPost ? 28.0 : 24.0))),
            position: { x: this.freePosition.x, y: this.freePosition.y, z: this.freePosition.z }
          });
        }
      }

      // Soft invisible perimeter wall rebounds in test mode (goal mouth stays open on sides with a goal);
      // when bounceAtFieldBounds is false (Match Rules active), keep soft containment at the outer turf apron
      // (~3.2 m outside the white lines) so balls cross the pitch lines cleanly without flying off into the void.
      if (this.bounceAtFieldBounds) {
        const inMouthYZ =
          Math.abs(this.freePosition.z) < goalHalfW - 0.01 &&
          this.freePosition.y < goalH - 0.01;
        const openRight = this.hasGoals && inMouthYZ && this.goalSides.includes(1);
        const openLeft = this.hasGoals && inMouthYZ && this.goalSides.includes(-1);

        if (!openRight && this.freePosition.x > limX && this.freePosition.x < halfL + 0.5) {
          this.freePosition.x = limX;
          this.freeVelocity.x = -Math.abs(this.freeVelocity.x) * wallRestitution;
        } else if (!openLeft && this.freePosition.x < -limX && this.freePosition.x > -halfL - 0.5) {
          this.freePosition.x = -limX;
          this.freeVelocity.x = Math.abs(this.freeVelocity.x) * wallRestitution;
        }
        if (this.freePosition.z > limZ) {
          this.freePosition.z = limZ;
          this.freeVelocity.z = -Math.abs(this.freeVelocity.z) * wallRestitution;
        } else if (this.freePosition.z < -limZ) {
          this.freePosition.z = -limZ;
          this.freeVelocity.z = Math.abs(this.freeVelocity.z) * wallRestitution;
        }
      } else {
        const apronLimX = halfL + 3.2 - r;
        const apronLimZ = this.fieldWidth * 0.5 + 3.2 - r;
        if (this.freePosition.x > apronLimX) {
          this.freePosition.x = apronLimX;
          this.freeVelocity.x = -Math.abs(this.freeVelocity.x) * 0.35;
        } else if (this.freePosition.x < -apronLimX) {
          this.freePosition.x = -apronLimX;
          this.freeVelocity.x = Math.abs(this.freeVelocity.x) * 0.35;
        }
        if (this.freePosition.z > apronLimZ) {
          this.freePosition.z = apronLimZ;
          this.freeVelocity.z = -Math.abs(this.freeVelocity.z) * 0.35;
        } else if (this.freePosition.z < -apronLimZ) {
          this.freePosition.z = -apronLimZ;
          this.freeVelocity.z = Math.abs(this.freeVelocity.z) * 0.35;
        }
      }
    }
  }

  #isBallHeldByGkHands(poseController) {
    if (!poseController) return false;
    const tr = poseController.transition;
    if (tr) {
      if (tr.customCurve === 'gkRiseFromCurled') return true;
      if (tr.customCurve === 'gkDive' && tr.diveOutcome === 'catch' && tr.diveProfile && tr.elapsed >= tr.diveProfile.contactTime) {
        return true;
      }
      const fromDribble = Config.ball.dribble[tr.fromPose];
      const toDribble = Config.ball.dribble[tr.toPose];
      return !!(
        (fromDribble?.gkHandBounce || fromDribble?.gkCurled) &&
        (toDribble?.gkHandBounce || toDribble?.gkCurled)
      );
    }
    const dribble = Config.ball.dribble[poseController.currentPose];
    return !!(dribble?.gkHandBounce || dribble?.gkCurled);
  }

  #applyWorldTransform(worldPos, dt, allowRoll = true) {
    this.mesh.visible = true;
    this.body.collisionResponse = true;

    if (this.hasPrevPos && dt > 0) {
      if (allowRoll) {
        const displacement = worldPos.clone().sub(this.prevWorldPos);
        displacement.y = 0;
        const dist = displacement.length();
        if (dist > 0.0001) {
          const rollAxis = new THREE.Vector3(displacement.z, 0, -displacement.x).normalize();
          const rollAngle = dist / this.radius;
          const deltaRot = new THREE.Quaternion().setFromAxisAngle(rollAxis, rollAngle);
          this.mesh.quaternion.premultiply(deltaRot);
        }
        if (this.mode === 'free' && Math.abs(this.freeSpin) > 0.05) {
          const spinRot = new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(0, 1, 0),
            this.freeSpin * 3.5 * dt
          );
          this.mesh.quaternion.premultiply(spinRot);
        }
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

  update(dt) {
    if (this.kickIgnoreTimer > 0 && dt > 0) {
      this.kickIgnoreTimer = Math.max(0, this.kickIgnoreTimer - dt);
      if (this.kickIgnoreTimer === 0) {
        this.lastKickerId = null;
      }
    }

    if (!this.enabled) {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      return;
    }

    if (this.mode === 'free') {
      this.#stepFreePhysics(dt);
      this.#applyWorldTransform(this.freePosition, dt);
      return;
    }

    if (!this.owner || this.mode !== 'in-control') {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      return;
    }

    const poseController = this.owner.poseController;
    let ballLocal = null;

    if (this.liveCatch) {
      this.liveCatch.elapsed += dt;
      const u = Math.min(1, this.liveCatch.elapsed / this.liveCatch.duration);
      const targetPose = poseController.isTransitioning()
        ? poseController.transition.toPose
        : poseController.currentPose;
      const targetPhase = poseController.isTransitioning()
        ? (
            poseController.transition.customCurve === 'trapInMotion' ||
            poseController.transition.customCurve === 'shiftGait'
              ? poseController.transition.livePhase
              : poseController.transition.toPhase
          )
        : poseController.phase;
      const targetLocal = this.#evaluatePoseBallLocalPos(targetPose, targetPhase);

      if (targetLocal) {
        const sU = smoothstep(u);
        ballLocal = this.liveCatch.startLocal.clone().lerp(targetLocal, sU);
        // Natural damped gravity drop from high catches down to the foot
        ballLocal.y = lerp(this.liveCatch.startLocal.y, targetLocal.y, Math.min(1, u * u * 1.15));
        if (ballLocal.y < this.radius) ballLocal.y = this.radius;
      }
      if (u >= 1) {
        this.liveCatch = null;
      }
    }

    if (!ballLocal) {
      ballLocal = this.#getCurrentBallLocalPos(poseController);
      // If releaseToFreePhysics switched the ball to 'free' during the strike frame, step immediately
      if (this.mode === 'free') {
        this.#applyWorldTransform(this.freePosition, dt);
        return;
      }
    }

    let worldPos = null;

    if (ballLocal) {
      this.releasedFlight = null;
      const headingQuat = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        this.owner.facing
      );
      worldPos = ballLocal.applyQuaternion(headingQuat).add(this.owner.rootPosition);
    } else if (this.releasedFlight) {
      worldPos = this.#evaluateReleasedFlightWorldPos(dt);
    }

    if (!worldPos) {
      this.mesh.visible = false;
      this.body.collisionResponse = false;
      this.hasPrevPos = false;
      return;
    }

    const allowRoll = !this.releasedFlight ? !this.#isBallHeldByGkHands(poseController) : true;
    this.#applyWorldTransform(worldPos, dt, allowRoll);
  }
}
