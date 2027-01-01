import * as THREE from 'three';
import { Config, GK_DIVE_SPECS, computeGkDiveProfile } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { deriveGoalkeeperKit } from '../kit.js';
import {
  CollisionEngine,
  resolveMannequinGoalCollisions,
  selectBestGkDiveForShot
} from '../collisions.js';
import { GamepadInputProvider } from '../input.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  createControlSection,
  styleToggleButton,
  buildBodyDimensionsBlock,
  buildSportCharacteristicsSection
} from '../ui-helpers.js';

const SHOT_SPEED_PRESETS = [
  { key: 'slow',   label: '18 m/s', speed: 18 },
  { key: 'med',    label: '26 m/s', speed: 26 },
  { key: 'fast',   label: '34 m/s', speed: 34 },
  { key: 'rocket', label: '40 m/s', speed: 40 }
];

const GK_MODE_OPTIONS = [
  { key: 'auto',  label: 'Auto Dive' },
  { key: 'stand', label: 'Stand Still' }
];

const CAPSULE_COLORS = {
  torso:         0x06b6d4, // cyan (elliptical torso)
  leftUpperArm:  0x34d399, // light emerald
  leftForearm:   0x10b981, // emerald (gloves/forearms)
  rightUpperArm: 0x34d399,
  rightForearm:  0x10b981,
  leftThigh:     0xfbbf24, // light amber
  leftShin:      0xf59e0b, // amber
  rightThigh:    0xfbbf24,
  rightShin:     0xf59e0b
};

/**
 * Exact 3D ballistic launch solver under linear air drag + gravity so a penalty shot from `origin`
 * launched at `launchSpeed` passes cleanly through `target` on the goal plane, returning `{ velocity, flightTime, pointAtX }`.
 */
function solvePenaltyShotBallistics(origin, target, launchSpeed) {
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const k = Math.max(0, Config.ball?.freePhysics?.airDrag ?? 0.40);
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;

  const evalVelForTime = (T) => {
    const E = k > 1e-5 ? (1 - Math.exp(-k * T)) / k : T;
    const vx = dx / Math.max(1e-4, E);
    const vz = dz / Math.max(1e-4, E);
    const vy = k > 1e-5
      ? (dy + (g / k) * T) / Math.max(1e-4, E) - g / k
      : dy / Math.max(1e-4, T) + 0.5 * g * T;
    return { vx, vy, vz, speed: Math.hypot(vx, vy, vz) };
  };

  // Bisect flight time T so launch speed matches desired speed
  let lo = 0.14;
  let hi = 1.65;
  for (let i = 0; i < 22; i++) {
    const mid = 0.5 * (lo + hi);
    const res = evalVelForTime(mid);
    if (res.speed > launchSpeed) lo = mid;
    else hi = mid;
  }
  const T = 0.5 * (lo + hi);
  const vel = evalVelForTime(T);

  // Predict exact 3D point where the shot crosses an arbitrary plane xPlane (e.g. goalkeeper X)
  const pointAtX = (xPlane) => {
    const frac = Math.max(0.05, Math.min(1.0, (xPlane - origin.x) / Math.max(1e-4, dx)));
    let tLo = 0.01;
    let tHi = T;
    for (let i = 0; i < 16; i++) {
      const m = 0.5 * (tLo + tHi);
      const Em = k > 1e-5 ? (1 - Math.exp(-k * m)) / k : m;
      const xm = origin.x + vel.vx * Em;
      if (xm < xPlane) tLo = m;
      else tHi = m;
    }
    const tx = 0.5 * (tLo + tHi);
    const Ex = k > 1e-5 ? (1 - Math.exp(-k * tx)) / k : tx;
    const x = origin.x + vel.vx * Ex;
    const z = origin.z + vel.vz * Ex;
    const y = k > 1e-5
      ? origin.y + (vel.vy + g / k) * Ex - (g / k) * tx
      : origin.y + vel.vy * tx - 0.5 * g * tx * tx;
    return { x, y: Math.max(Config.ball.radius, y), z, t: tx };
  };

  return {
    velocity: { x: vel.vx, y: vel.vy, z: vel.vz },
    flightTime: T,
    pointAtX
  };
}

/**
 * Goalkeeper tab: penalty-spot-view 3D testing bench for Phase 2 (5-cylinder live-FK collision proxy,
 * GK catch-vs-parry evaluation, physical deflection, and mid-dive in-place catch promotion).
 * Clicking anywhere on the goal fires a real free-physics shot from the 11m penalty spot toward that
 * exact 3D point and triggers the optimal dive among the 27 parametric diving saves.
 */
export class GoalkeeperTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null }) {
    this.id = 'goalkeeper';
    this.label = 'Goalkeeper';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: false, matchRules: false };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;

    this.fieldLength = Config.playField?.length ?? 52.5;
    this.fieldWidth = Config.playField?.width ?? 68.0;
    this.goalSides = [1];
    this.goalX = this.fieldLength * 0.5;
    this.penaltySpotX = this.goalX - 11.0;
    this.gkSpawnX = this.goalX - 0.85;

    this.collisionEngine = new CollisionEngine();
    this.gkMannequin = null;
    this.testBall = null;

    this.settings = {
      shotSpeedKey: 'med',
      gkMode: 'auto', // 'auto' | 'stand'
      showCapsules: true
    };

    this.isActive = false;
    this.rootEl = null;
    this.dimensionsControl = null;
    this.sportControl = null;
    this.speedButtons = {};
    this.modeButtons = {};
    this.capsuleToggleBtn = null;
    this.replayBtn = null;
    this.readoutEl = null;
    this.hintEl = null;

    // Last shot state for Replay & live result tracking
    this.lastShotTarget = null;
    this.lastShotSpeed = null;
    this.activeShot = null;
    this.lastResult = null;

    // Gamepad 1 aiming & charge-to-shoot state
    this.gamepadProvider = new GamepadInputProvider(0, {
      onConnectionChange: () => this.#syncGamepadUI()
    });
    this.gpTargetY = 1.25;
    this.gpTargetZ = 0.0;
    this._gpShootCharge = 0;
    this._gpPrevShoot = false;
    this.gpStatusEl = null;
    this.gpPowerWrapEl = null;
    this.gpPowerFillEl = null;
    this.gpPowerValEl = null;

    // 3D interactive aim reticle on the goal plane + 5-cylinder debug meshes
    this.raycaster = new THREE.Raycaster();
    this.goalPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), this.goalX);
    this.reticleGroup = null;
    this.capsuleDebugGroup = null;
    this.capsuleDebugMeshes = {};
    this._pointerDownPos = null;

    this._onPointerMove = (e) => this.#handlePointerMove(e);
    this._onPointerDown = (e) => this.#handlePointerDown(e);
    this._onPointerUp = (e) => this.#handlePointerUp(e);
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }
    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.isActive = true;
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);

    this.sceneRenderer.setFieldDimensions(this.fieldLength, this.fieldWidth, { goalSides: this.goalSides });
    this.#ensureSceneObjects();
    this.#syncGkAppearanceFromPrimary();
    this.onReset();
    this.#bindViewportEvents();
    this.gamepadProvider.setEnabled(true);
    this.#syncGamepadUI();
    this.syncAll();
  }

  onDeactivate() {
    this.isActive = false;
    this.gamepadProvider.setEnabled(false);
    this._gpShootCharge = 0;
    this._gpPrevShoot = false;
    this.#unbindViewportEvents();
    this.#setObjectsVisible(false);

    this.sceneRenderer.setFieldDimensions(Config.field.length, Config.field.width);
    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
  }

  onReset() {
    if (!this.gkMannequin || !this.testBall) return;
    this.collisionEngine.reset();
    this.activeShot = null;
    this._gpShootCharge = 0;
    this._gpPrevShoot = false;
    this.gpTargetY = 1.25;
    this.gpTargetZ = 0.0;

    this.#resetGkToGoalLine();
    this.#resetBallToPenaltySpot();
    this.#applyPenaltyViewCamera();
    this.#updateCapsuleDebugVisuals();
    this.#syncGamepadUI();
    this.#updateReadout();
  }

  syncAll() {
    this.dimensionsControl?.sync();
    this.sportControl?.sync();
    this.#updateControlStyles();
    this.#updateReadout();
  }

  #applyPenaltyViewCamera() {
    this.sceneRenderer.setCameraMode('field');
    this.sceneRenderer.camera.position.set(this.goalX - 15.8, 2.05, 0);
    this.sceneRenderer.controls.target.set(this.goalX, 1.25, 0);
    this.sceneRenderer.controls.update();
  }

  #applyKit(mannequin, kitSpec) {
    if (!mannequin || !kitSpec) return;
    if (kitSpec.shirt?.model) mannequin.setShirtModel(kitSpec.shirt.model);
    if (Array.isArray(kitSpec.shirt?.colors)) {
      kitSpec.shirt.colors.forEach((c, idx) => mannequin.setShirtColor(idx, c));
    }
    if (kitSpec.shorts?.model) mannequin.setShortsModel(kitSpec.shorts.model);
    if (kitSpec.shorts?.color !== undefined) mannequin.setShortsColor(kitSpec.shorts.color);
    if (kitSpec.socks?.model) mannequin.setSocksModel(kitSpec.socks.model);
    if (kitSpec.socks?.color !== undefined) mannequin.setSocksColor(kitSpec.socks.color);
  }

  #ensureSceneObjects() {
    if (!this.gkMannequin) {
      const gkKit = deriveGoalkeeperKit(this.primaryMannequin.kit);
      this.gkMannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
        id: 'GK_TEST',
        name: 'Goalkeeper',
        isGk: true,
        shirtNumber: 1,
        x: this.gkSpawnX,
        z: 0,
        heading: -Math.PI * 0.5,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth,
        autoTurnAtBounds: false,
        apronMargin: 2.0,
        preferredFoot: this.primaryMannequin.preferredFoot,
        strength: this.primaryMannequin.strength,
        technique: this.primaryMannequin.technique,
        speed: this.primaryMannequin.speed,
        stamina: this.primaryMannequin.stamina,
        agility: this.primaryMannequin.agility,
        intelligence: this.primaryMannequin.intelligence,
        pose: 'gkStanding'
      });
      this.#applyKit(this.gkMannequin, gkKit);
      this.gkMannequin.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    }

    if (!this.testBall) {
      this.testBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
      this.testBall.releaseToFreePhysics = true;
      this.testBall.hasGoals = true;
      this.testBall.goalSides = [...this.goalSides];
      this.testBall.fieldLength = this.fieldLength;
      this.testBall.fieldWidth = this.fieldWidth;
      this.testBall.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    }

    if (!this.reticleGroup) {
      this.reticleGroup = new THREE.Group();
      const ringGeo = new THREE.RingGeometry(0.16, 0.22, 24);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.88,
        depthTest: false
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.y = -Math.PI * 0.5;
      const dotGeo = new THREE.CircleGeometry(0.055, 16);
      const dotMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthTest: false
      });
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.rotation.y = -Math.PI * 0.5;
      dot.position.x = -0.004;
      this.reticleGroup.add(ring);
      this.reticleGroup.add(dot);
      this.reticleGroup.visible = false;
      this.reticleGroup.renderOrder = 999;
      this.sceneRenderer.scene.add(this.reticleGroup);
    }

    if (!this.capsuleDebugGroup) {
      this.capsuleDebugGroup = new THREE.Group();
      for (const [part, color] of Object.entries(CAPSULE_COLORS)) {
        const group = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({
          color,
          wireframe: true,
          transparent: true,
          opacity: 0.55
        });
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true), mat);
        const capA = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), mat);
        const capB = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), mat);
        group.add(cyl, capA, capB);
        this.capsuleDebugMeshes[part] = { group, cyl, capA, capB };
        this.capsuleDebugGroup.add(group);
      }
      this.sceneRenderer.scene.add(this.capsuleDebugGroup);
    }

    this.#setObjectsVisible(true);
  }

  #setObjectsVisible(visible) {
    this.gkMannequin?.setVisible(visible);
    this.testBall?.setEnabled(visible);
    if (this.reticleGroup) this.reticleGroup.visible = false;
    if (this.capsuleDebugGroup) {
      this.capsuleDebugGroup.visible = visible && this.settings.showCapsules;
    }
  }

  #syncGkAppearanceFromPrimary() {
    if (!this.gkMannequin || !this.primaryMannequin) return;
    this.gkMannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: true, kit: false });
    this.#applyKit(this.gkMannequin, deriveGoalkeeperKit(this.primaryMannequin.kit));
    this.gkMannequin.isGk = true;
    this.gkMannequin.setShirtNumber(1);
    this.dimensionsControl?.sync();
    this.sportControl?.sync();
  }

  #resetGkToGoalLine() {
    const gk = this.gkMannequin;
    if (!gk) return;
    gk.clearCollisionMotion();
    gk.rootPosition.set(this.gkSpawnX, 0, 0);
    gk.facing = -Math.PI * 0.5;
    gk.heading = -Math.PI * 0.5;
    gk.poseController.reset('gkStanding');
    gk.update(0);
  }

  #resetBallToPenaltySpot() {
    const b = this.testBall;
    if (!b) return;
    b.setEnabled(true);
    b.launchFree(
      { x: this.penaltySpotX, y: Config.ball.radius, z: 0 },
      { x: 0, y: 0, z: 0 },
      { bounceAtBounds: false, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth, goalSides: this.goalSides }
    );
  }

  #bindViewportEvents() {
    const dom = this.sceneRenderer?.renderer?.domElement;
    if (!dom) return;
    dom.addEventListener('pointermove', this._onPointerMove);
    dom.addEventListener('pointerdown', this._onPointerDown);
    dom.addEventListener('pointerup', this._onPointerUp);
  }

  #unbindViewportEvents() {
    const dom = this.sceneRenderer?.renderer?.domElement;
    if (!dom) return;
    dom.removeEventListener('pointermove', this._onPointerMove);
    dom.removeEventListener('pointerdown', this._onPointerDown);
    dom.removeEventListener('pointerup', this._onPointerUp);
  }

  #pickGoalPlanePoint(event) {
    const dom = this.sceneRenderer?.renderer?.domElement;
    if (!dom) return null;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.sceneRenderer.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.goalPlane, hit)) return null;

    // Accept clicks inside and slightly outside the 7.32m x 2.44m goal mouth
    const maxZ = (Config.goals?.width ?? 7.32) * 0.5 + 1.15;
    const maxY = (Config.goals?.height ?? 2.44) + 0.90;
    if (Math.abs(hit.z) > maxZ || hit.y < 0.02 || hit.y > maxY) return null;

    hit.y = Math.max(Config.ball.radius, hit.y);
    return hit;
  }

  #handlePointerMove(event) {
    if (!this.isActive || !this.reticleGroup) return;
    const pt = this.#pickGoalPlanePoint(event);
    if (pt) {
      this.gpTargetY = pt.y;
      this.gpTargetZ = pt.z;
      this.reticleGroup.position.set(this.goalX - 0.02, pt.y, pt.z);
      this.reticleGroup.visible = true;
    } else if (!this.gamepadProvider?.connected) {
      this.reticleGroup.visible = false;
    }
  }

  #handlePointerDown(event) {
    if (!this.isActive || event.button !== 0) return;
    this._pointerDownPos = { x: event.clientX, y: event.clientY };
  }

  #handlePointerUp(event) {
    if (!this.isActive || event.button !== 0 || !this._pointerDownPos) return;
    const distPx = Math.hypot(
      event.clientX - this._pointerDownPos.x,
      event.clientY - this._pointerDownPos.y
    );
    this._pointerDownPos = null;
    if (distPx > 6) return; // camera orbit drag, not a click

    const pt = this.#pickGoalPlanePoint(event);
    if (!pt) return;
    this.#firePenaltyShot({ x: this.goalX, y: pt.y, z: pt.z });
  }

  #firePenaltyShot(targetPoint, customSpeed = null) {
    if (!this.gkMannequin || !this.testBall) return;
    const speedPreset = SHOT_SPEED_PRESETS.find((p) => p.key === this.settings.shotSpeedKey) || SHOT_SPEED_PRESETS[1];
    const launchSpeed = (typeof customSpeed === 'number' && Number.isFinite(customSpeed) && customSpeed > 0)
      ? customSpeed
      : speedPreset.speed;

    this.lastShotTarget = { ...targetPoint };
    this.lastShotSpeed = launchSpeed;
    this.collisionEngine.reset();
    this.#resetGkToGoalLine();

    const origin = { x: this.penaltySpotX, y: Config.ball.radius, z: 0 };
    const solved = solvePenaltyShotBallistics(origin, targetPoint, launchSpeed);

    // Launch real free-physics ball from the penalty spot
    this.testBall.launchFree(origin, solved.velocity, {
      bounceAtBounds: false,
      hasGoals: true,
      fieldLength: this.fieldLength,
      fieldWidth: this.fieldWidth,
      goalSides: this.goalSides
    });
    this.soundEngine?.emit({
      type: SOUND_EVENTS.BALL_KICK,
      action: 'shoot',
      energy: Math.min(1, launchSpeed / 40),
      position: origin
    });

    // Predict intercept at the goalkeeper's X plane and schedule the optimal PARRY dive (-> GKS)
    // using the exact dive timing rule (wait until remaining flight <= contactTime + 0.08s so slow
    // lobs above the head are caught cleanly instead of jumping too early!)
    const interceptAtGk = solved.pointAtX(this.gkSpawnX);
    let chosenDive = null;
    let diveDelaySec = 0;
    if (this.settings.gkMode === 'auto') {
      const sel = selectBestGkDiveForShot({
        gkPos: { x: this.gkSpawnX, z: 0 },
        gkFacing: -Math.PI * 0.5,
        interceptPoint: interceptAtGk,
        flightTime: interceptAtGk.t,
        strength: this.gkMannequin.strength,
        agility: this.gkMannequin.agility,
        bodyDimensions: this.gkMannequin.dimensions,
        preferredFoot: this.gkMannequin.preferredFoot
      });
      chosenDive = sel.code;
      diveDelaySec = Math.max(0, interceptAtGk.t - (sel.profile.contactTime + 0.06));
      if (diveDelaySec <= 0.01) {
        this.gkMannequin.poseController.requestGkDive(chosenDive, 'parry');
      }
    }

    this.activeShot = {
      target: { ...targetPoint },
      launchSpeed,
      chosenDive,
      diveTriggered: diveDelaySec <= 0.01,
      diveDelaySec,
      interceptAtGk,
      resolved: false,
      elapsed: 0
    };
    this.lastResult = {
      outcome: 'IN FLIGHT',
      diveCode: chosenDive || 'STAND',
      launchSpeed,
      targetY: targetPoint.y,
      targetZ: targetPoint.z,
      hitPart: '-',
      distToHands: null,
      reason: 'Ball traveling to goal...'
    };
    this.#updateReadout();
  }

  onUpdate(dt) {
    if (!this.isActive || !this.gkMannequin || !this.testBall) return;

    this.#stepGamepadControl(dt);

    if (this.activeShot && !this.activeShot.resolved) {
      this.activeShot.elapsed += dt;
      if (!this.activeShot.diveTriggered && this.activeShot.chosenDive && this.activeShot.elapsed >= this.activeShot.diveDelaySec) {
        this.activeShot.diveTriggered = true;
        this.gkMannequin.poseController.requestGkDive(this.activeShot.chosenDive, 'parry');
      }
    }

    this.gkMannequin.update(dt);
    resolveMannequinGoalCollisions([this.gkMannequin], this.fieldLength, this.goalSides);

    this.testBall.update(dt);

    const events = this.collisionEngine.resolveBallMannequinCollisions(this.testBall, [this.gkMannequin], dt);
    if (events.length > 0) {
      const ev = events[0];
      const mp = this.testBall.mesh.position;
      const bp = { x: mp.x, y: mp.y, z: mp.z };
      if (ev.controlled) {
        this.soundEngine?.emit({
          type: SOUND_EVENTS.BALL_CONTROL,
          energy: Math.min(1, (ev.relSpeed || 12) / 30),
          isHigh: (ev.ballHeight || 0) >= this.gkMannequin.dimensions.hipHeight,
          position: bp
        });
      } else {
        this.soundEngine?.emit({
          type: SOUND_EVENTS.BALL_REBOUND,
          energy: Math.min(1, (ev.relSpeed || 12) / 30),
          position: bp
        });
      }

      if (this.activeShot && !this.activeShot.resolved) {
        this.activeShot.resolved = true;
        this.lastResult = {
          outcome: ev.controlled ? (ev.promotedDive ? 'CAUGHT (PROMOTED)' : 'CAUGHT') : 'PARRIED',
          diveCode: this.activeShot.chosenDive || 'STAND',
          launchSpeed: this.activeShot.launchSpeed,
          targetY: this.activeShot.target.y,
          targetZ: this.activeShot.target.z,
          hitPart: ev.hitPart || 'capsule',
          distToHands: ev.distToHands,
          relSpeed: ev.relSpeed,
          reason: ev.reason
        };
        this.#updateReadout();
      }
    }

    // Detect GOAL or MISS if ball passes goal line without being caught
    if (this.activeShot && !this.activeShot.resolved && this.testBall.mode === 'free') {
      const bp = this.testBall.freePosition;
      const halfGoalW = (Config.goals?.width ?? 7.32) * 0.5;
      const goalH = Config.goals?.height ?? 2.44;
      if (bp.x > this.goalX + Config.ball.radius) {
        const isGoal = Math.abs(bp.z) < halfGoalW && bp.y < goalH;
        this.activeShot.resolved = true;
        this.lastResult = {
          outcome: isGoal ? 'GOAL' : 'MISS / WIDE',
          diveCode: this.activeShot.chosenDive || 'STAND',
          launchSpeed: this.activeShot.launchSpeed,
          targetY: this.activeShot.target.y,
          targetZ: this.activeShot.target.z,
          hitPart: 'none',
          distToHands: null,
          reason: isGoal ? 'Past goalkeeper into net' : 'Off target'
        };
        this.#updateReadout();
      }
    }

    this.#updateCapsuleDebugVisuals();
  }

  #stepGamepadControl(dt) {
    if (!this.gamepadProvider) return;
    const gp = this.gamepadProvider.getState();
    if (!gp?.connected) {
      if (this._gpShootCharge > 0 || this._gpPrevShoot) {
        this._gpShootCharge = 0;
        this._gpPrevShoot = false;
        this.#syncGamepadUI();
      }
      return;
    }

    const maxZ = (Config.goals?.width ?? 7.32) * 0.5 + 1.15;
    const maxY = (Config.goals?.height ?? 2.44) + 0.90;
    const minY = Config.ball.radius;
    const stickX = gp.stickX || 0;
    const stickY = gp.stickY || 0;

    if (dt > 0 && (Math.abs(stickX) > 1e-3 || Math.abs(stickY) > 1e-3)) {
      // Camera looks along +X: screen right = +Z, screen up = +Y (stickY < 0 is stick UP)
      this.gpTargetZ = Math.max(-maxZ, Math.min(maxZ, this.gpTargetZ + stickX * 5.2 * dt));
      this.gpTargetY = Math.max(minY, Math.min(maxY, this.gpTargetY - stickY * 3.6 * dt));
    }

    const pCfg = Config.player || {};
    const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);
    const minShoot = pCfg.shootMinSpeed ?? 10.0;
    const maxTable = pCfg.shootMaxSpeedByStrength || [35.0, 37.5, 40.0, 42.5, 45.0];
    const maxShoot = maxTable[2] ?? 40.0;

    const shootHeld = Boolean(gp.shoot);
    if (shootHeld) {
      if (!this._gpPrevShoot) {
        this.soundEngine?.unlock();
        this._gpShootCharge = 0;
      }
      if (dt > 0) {
        this._gpShootCharge = Math.min(1.0, this._gpShootCharge + dt / chargeDur);
      }
    } else if (this._gpPrevShoot) {
      const effCharge = Math.max(0.08, this._gpShootCharge);
      const speed = Number((minShoot + effCharge * (maxShoot - minShoot)).toFixed(1));
      this._gpShootCharge = 0;
      this.#firePenaltyShot({ x: this.goalX, y: this.gpTargetY, z: this.gpTargetZ }, speed);
    }
    this._gpPrevShoot = shootHeld;

    if (this.reticleGroup) {
      this.reticleGroup.position.set(this.goalX - 0.02, this.gpTargetY, this.gpTargetZ);
      const s = 1.0 + 0.38 * this._gpShootCharge;
      this.reticleGroup.scale.setScalar(s);
      this.reticleGroup.visible = true;
    }

    this.#syncGamepadUI();
  }

  #syncGamepadUI() {
    const connected = Boolean(this.gamepadProvider?.connected);
    if (this.gpStatusEl) {
      this.gpStatusEl.textContent = connected
        ? 'Gamepad 1: L-Stick aim · B Shoot (hold = speed)'
        : 'Gamepad 1: not connected (mouse click active)';
      this.gpStatusEl.className = connected
        ? 'text-[10px] font-medium text-emerald-700'
        : 'text-[10px] text-slate-400';
    }
    if (this.gpPowerWrapEl) {
      this.gpPowerWrapEl.classList.toggle('hidden', !connected);
    }
    if (connected && this.gpPowerFillEl && this.gpPowerValEl) {
      const pCfg = Config.player || {};
      const minShoot = pCfg.shootMinSpeed ?? 10.0;
      const maxTable = pCfg.shootMaxSpeedByStrength || [35.0, 37.5, 40.0, 42.5, 45.0];
      const maxShoot = maxTable[2] ?? 40.0;
      const pct = Math.round(this._gpShootCharge * 100);
      this.gpPowerFillEl.style.width = `${pct}%`;
      const estSpeed = this._gpShootCharge > 0
        ? (minShoot + Math.max(0.08, this._gpShootCharge) * (maxShoot - minShoot)).toFixed(1)
        : '-';
      this.gpPowerValEl.textContent = this._gpShootCharge > 0 ? `${estSpeed} m/s` : 'Hold B';
    }
  }

  #updateCapsuleDebugVisuals() {
    if (!this.capsuleDebugGroup) return;
    const show = this.isActive && this.settings.showCapsules && Boolean(this.gkMannequin);
    this.capsuleDebugGroup.visible = show;
    if (!show) return;

    const data = this.gkMannequin.getGoalkeeperCollisionCapsules();
    if (!data) return;

    const up = new THREE.Vector3(0, 1, 0);
    const basisMat = new THREE.Matrix4();
    for (const cap of data.capsules) {
      const entry = this.capsuleDebugMeshes[cap.part];
      if (!entry) continue;
      const a = new THREE.Vector3(cap.a.x, cap.a.y, cap.a.z);
      const b = new THREE.Vector3(cap.b.x, cap.b.y, cap.b.z);
      const dir = b.clone().sub(a);
      const len = Math.max(0.01, dir.length());
      const mid = a.clone().add(b).multiplyScalar(0.5);

      if (cap.elliptical && cap.rightAxis && cap.upAxis && cap.fwdAxis) {
        const rx = new THREE.Vector3(cap.rightAxis.x, cap.rightAxis.y, cap.rightAxis.z);
        const ux = new THREE.Vector3(cap.upAxis.x, cap.upAxis.y, cap.upAxis.z);
        const fx = new THREE.Vector3(cap.fwdAxis.x, cap.fwdAxis.y, cap.fwdAxis.z);
        basisMat.makeBasis(rx, ux, fx);
        const q = new THREE.Quaternion().setFromRotationMatrix(basisMat);

        entry.cyl.position.copy(mid);
        entry.cyl.scale.set(cap.radiusX, len, cap.radiusZ);
        entry.cyl.quaternion.copy(q);

        entry.capA.position.copy(a);
        entry.capA.scale.set(cap.radiusX, cap.radiusZ, cap.radiusZ);
        entry.capA.quaternion.copy(q);
        entry.capB.position.copy(b);
        entry.capB.scale.set(cap.radiusX, cap.radiusZ, cap.radiusZ);
        entry.capB.quaternion.copy(q);
      } else {
        entry.cyl.position.copy(mid);
        entry.cyl.scale.set(cap.radius, len, cap.radius);
        entry.cyl.quaternion.setFromUnitVectors(up, dir.divideScalar(len));

        entry.capA.position.copy(a);
        entry.capA.scale.setScalar(cap.radius);
        entry.capB.position.copy(b);
        entry.capB.scale.setScalar(cap.radius);
      }
    }
  }

  #buildControls(container) {
    // Ensure GK mannequin exists so dimension/sport widgets bind directly to it
    this.#ensureSceneObjects();
    this.#setObjectsVisible(false);

    // 1. Instructions + Shot Controls
    const shotSection = createControlSection('Penalty Shot Bench');

    this.hintEl = document.createElement('p');
    this.hintEl.className = 'text-[11px] leading-snug text-slate-600';
    this.hintEl.textContent = 'Click any point on the goal (or aim with Gamepad 1 L-Stick + hold/release B Shoot) to fire a live penalty shot and test the 9-capsule GK proxy.';
    shotSection.appendChild(this.hintEl);

    // Gamepad 1 status & live charge bar
    this.gpStatusEl = document.createElement('div');
    this.gpStatusEl.className = 'text-[10px] text-slate-400';
    shotSection.appendChild(this.gpStatusEl);

    this.gpPowerWrapEl = document.createElement('div');
    this.gpPowerWrapEl.className = 'hidden flex items-center gap-2 pt-0.5';
    const gpBarTrack = document.createElement('div');
    gpBarTrack.className = 'flex-1 h-2 rounded-full bg-slate-200 overflow-hidden';
    this.gpPowerFillEl = document.createElement('div');
    this.gpPowerFillEl.className = 'h-full rounded-full bg-rose-500 transition-[width] duration-75';
    this.gpPowerFillEl.style.width = '0%';
    gpBarTrack.appendChild(this.gpPowerFillEl);
    this.gpPowerValEl = document.createElement('span');
    this.gpPowerValEl.className = 'w-14 text-right text-[10px] font-mono text-slate-600';
    this.gpPowerValEl.textContent = 'Hold B';
    this.gpPowerWrapEl.append(gpBarTrack, this.gpPowerValEl);
    shotSection.appendChild(this.gpPowerWrapEl);

    // Shot speed row
    const speedRow = document.createElement('div');
    speedRow.className = 'flex items-center justify-between gap-2 pt-1';
    const speedLbl = document.createElement('span');
    speedLbl.className = 'text-xs text-slate-600';
    speedLbl.textContent = 'Shot Speed';
    const speedGrp = document.createElement('div');
    speedGrp.className = 'flex gap-1';
    for (const opt of SHOT_SPEED_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.settings.shotSpeedKey = opt.key;
        this.#updateControlStyles();
      });
      speedGrp.appendChild(btn);
      this.speedButtons[opt.key] = btn;
    }
    speedRow.append(speedLbl, speedGrp);
    shotSection.appendChild(speedRow);

    // GK behavior mode row
    const modeRow = document.createElement('div');
    modeRow.className = 'flex items-center justify-between gap-2';
    const modeLbl = document.createElement('span');
    modeLbl.className = 'text-xs text-slate-600';
    modeLbl.textContent = 'GK Action';
    const modeGrp = document.createElement('div');
    modeGrp.className = 'flex gap-1';
    for (const opt of GK_MODE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.settings.gkMode = opt.key;
        this.#updateControlStyles();
      });
      modeGrp.appendChild(btn);
      this.modeButtons[opt.key] = btn;
    }
    modeRow.append(modeLbl, modeGrp);
    shotSection.appendChild(modeRow);

    // 5-Cylinder Proxy overlay toggle + Replay button
    const actionsRow = document.createElement('div');
    actionsRow.className = 'flex items-center gap-1.5 pt-1';

    this.capsuleToggleBtn = document.createElement('button');
    this.capsuleToggleBtn.type = 'button';
    this.capsuleToggleBtn.textContent = '9-Caps Proxy';
    this.capsuleToggleBtn.addEventListener('click', () => {
      this.settings.showCapsules = !this.settings.showCapsules;
      this.#updateControlStyles();
      this.#updateCapsuleDebugVisuals();
    });

    this.replayBtn = document.createElement('button');
    this.replayBtn.type = 'button';
    this.replayBtn.textContent = 'Replay Shot';
    this.replayBtn.className = 'flex-1 py-1 px-2 text-xs font-semibold rounded bg-rose-600 hover:bg-rose-700 text-white transition-colors disabled:opacity-40';
    this.replayBtn.addEventListener('click', () => {
      if (this.lastShotTarget) {
        this.#firePenaltyShot(this.lastShotTarget, this.lastShotSpeed);
      }
    });

    actionsRow.append(this.capsuleToggleBtn, this.replayBtn);
    shotSection.appendChild(actionsRow);

    // Live result readout
    this.readoutEl = document.createElement('div');
    this.readoutEl.className = 'rounded bg-slate-100/90 border border-slate-200 px-2 py-1.5 text-[11px] font-mono text-slate-700 space-y-0.5';
    shotSection.appendChild(this.readoutEl);

    container.appendChild(shotSection);

    // 2. Physical characteristics
    const physSection = createControlSection('Goalkeeper Physique');
    this.dimensionsControl = buildBodyDimensionsBlock(this.gkMannequin);
    physSection.appendChild(this.dimensionsControl.element);
    container.appendChild(physSection);

    // 3. Sport characteristics
    this.sportControl = buildSportCharacteristicsSection(this.gkMannequin);
    container.appendChild(this.sportControl.section);
  }

  #updateControlStyles() {
    for (const [k, btn] of Object.entries(this.speedButtons)) {
      styleToggleButton(btn, k === this.settings.shotSpeedKey, 'px-1.5 py-0.5 text-[11px]');
    }
    for (const [k, btn] of Object.entries(this.modeButtons)) {
      styleToggleButton(btn, k === this.settings.gkMode, 'px-2 py-0.5 text-[11px]');
    }
    if (this.capsuleToggleBtn) {
      styleToggleButton(this.capsuleToggleBtn, this.settings.showCapsules, 'px-2 py-1 text-xs');
    }
    if (this.replayBtn) {
      this.replayBtn.disabled = !this.lastShotTarget;
    }
  }

  #updateReadout() {
    if (!this.readoutEl) return;
    if (!this.lastResult) {
      this.readoutEl.innerHTML = `<div class="text-slate-400">Ready — click on the goal to shoot.</div>`;
      return;
    }
    const r = this.lastResult;
    const badgeColor =
      r.outcome.startsWith('CAUGHT') ? 'text-emerald-700 font-bold' :
      r.outcome === 'PARRIED' ? 'text-amber-700 font-bold' :
      r.outcome === 'GOAL' ? 'text-rose-700 font-bold' :
      'text-slate-600 font-semibold';
    const dHandStr = typeof r.distToHands === 'number' ? `${r.distToHands.toFixed(2)}m` : '-';
    this.readoutEl.innerHTML = `
      <div class="flex justify-between"><span class="${badgeColor}">${r.outcome}</span><span>Dive: <b>${r.diveCode}</b></span></div>
      <div>Hit: <b>${r.hitPart}</b> · dHand: ${dHandStr} · v: ${r.relSpeed ?? r.launchSpeed} m/s</div>
      <div class="text-[10px] text-slate-500 truncate" title="${r.reason}">${r.reason}</div>
    `;
    this.#updateControlStyles();
  }
}
