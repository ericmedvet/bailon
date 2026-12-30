import { Config, REFERENCE_LEG_LENGTH } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { CollisionEngine } from '../collisions.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  createControlSection,
  styleToggleButton,
  buildStrengthStarsRow,
  buildTechniqueStarsRow
} from '../ui-helpers.js';

const COLLISION_OPPONENT_OPTIONS = [
  { key: 'mannequin', label: 'Mannequin' },
  { key: 'ball',      label: 'Ball' }
];

const COLLISION_POSE_OPTIONS = [
  { key: 'standing', label: 'S' },
  { key: 'walking',  label: 'W' },
  { key: 'jogging',  label: 'J' },
  { key: 'running',  label: 'R' }
];

const COLLISION_ANGLE_OPTIONS = [0, 30, 45, 90, 135, 180];
const BALL_ARRIVAL_ANGLE_OPTIONS = [0, 45, 90, 135, 160, 180];

const COLLISION_OFFSET_OPTIONS = [
  { key: 'center',    label: 'Center' },
  { key: 'offCenter', label: 'Off-Center' }
];

const BALL_POSSESSION_OPTIONS = [
  { key: false, label: 'No' },
  { key: true,  label: 'Yes' }
];

const POSE_WITH_BALL_MAP = {
  standing: 'standingBall',
  walking:  'walkingBall',
  jogging:  'joggingBall',
  running:  'runningBall'
};

const BALL_SPEED_OPTIONS = [
  { key: 'L', label: 'L', speed: 6.5 },
  { key: 'M', label: 'M', speed: 11.5 },
  { key: 'H', label: 'H', speed: 17.0 }
];

const BALL_HEIGHT_OPTIONS = [
  { key: 'L',  label: 'L',  title: 'Low (Foot / Ground)' },
  { key: 'LM', label: 'LM', title: 'Low-Mid (Knee / Thigh)' },
  { key: 'HM', label: 'HM', title: 'High-Mid (Chest)' },
  { key: 'H',  label: 'H',  title: 'High (Head / Shoulder)' }
];

/**
 * Collisions tab: interactive sandbox for testing mannequin-mannequin
 * and free-ball vs mannequin collisions across speeds, angles, heights,
 * Strength, and Technique.
 */
export class CollisionsTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null }) {
    this.id = 'collisions';
    this.label = 'Collisions';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: false, matchRules: false };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;

    this.collisionEngine = new CollisionEngine();
    this.mannequinA = null;
    this.mannequinB = null;
    this.testBall = null;

    this.setup = {
      opponent: 'mannequin', // 'mannequin' | 'ball'
      poseA: 'running',
      poseB: 'running',
      hasBallB: false,
      strengthA: Config.sport.defaultStrength,
      techniqueA: Config.sport.defaultTechnique,
      strengthB: Config.sport.defaultStrength,
      techniqueB: Config.sport.defaultTechnique,
      incidenceDeg: 30,
      offsetMode: 'center',
      ballSpeed: 'M',
      ballHeight: 'LM',
      ballAngleDeg: 90
    };

    this.rootEl = null;
    this.opponentButtons = {};
    this.poseAButtons = {};
    this.poseBButtons = {};
    this.hasBallBButtons = {};
    this.angleButtons = {};
    this.offsetButtons = {};
    this.ballSpeedButtons = {};
    this.ballHeightButtons = {};
    this.ballAngleButtons = {};
    this.strengthAControl = null;
    this.techniqueAControl = null;
    this.strengthBControl = null;
    this.techniqueBControl = null;
    this.mannequinOpponentPanel = null;
    this.ballOpponentPanel = null;
    this.readoutEl = null;
    this.lastEvent = null;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);
    this.sceneRenderer.setFieldLength(Config.field.length);

    if (!this.mannequinA || !this.mannequinB || !this.testBall) {
      this.#createTestEntities();
    }

    this.#syncAppearanceFromPrimary();
    this.mannequinA.setVisible(true);
    this.onReset();
  }

  onDeactivate() {
    this.mannequinA?.setVisible(false);
    this.mannequinB?.setVisible(false);
    this.testBall?.setEnabled(false);
    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    if (!this.mannequinA || !this.mannequinB || !this.testBall) return;
    this.#syncAppearanceFromPrimary();
    this.collisionEngine.reset();
    this.lastEvent = null;

    if (this.setup.opponent === 'ball') {
      this.mannequinB.setVisible(false);
      this.testBall.setEnabled(true);
      this.#spawnBallCollisionScenario();
    } else {
      this.mannequinB.setVisible(true);
      this.#spawnMannequinCollisionScenario();
    }

    this.#updateReadout();
    this.syncAll();
  }

  syncAll() {
    for (const opt of COLLISION_OPPONENT_OPTIONS) {
      if (this.opponentButtons[opt.key]) {
        styleToggleButton(this.opponentButtons[opt.key], opt.key === this.setup.opponent, 'flex-1 py-1');
      }
    }
    if (this.mannequinOpponentPanel) {
      this.mannequinOpponentPanel.classList.toggle('hidden', this.setup.opponent !== 'mannequin');
    }
    if (this.ballOpponentPanel) {
      this.ballOpponentPanel.classList.toggle('hidden', this.setup.opponent !== 'ball');
    }

    for (const opt of COLLISION_POSE_OPTIONS) {
      if (this.poseAButtons[opt.key]) {
        styleToggleButton(this.poseAButtons[opt.key], opt.key === this.setup.poseA, 'w-7 py-0.5');
      }
      if (this.poseBButtons[opt.key]) {
        styleToggleButton(this.poseBButtons[opt.key], opt.key === this.setup.poseB, 'w-7 py-0.5');
      }
    }
    for (const deg of COLLISION_ANGLE_OPTIONS) {
      if (this.angleButtons[deg]) {
        styleToggleButton(this.angleButtons[deg], deg === this.setup.incidenceDeg, 'px-1.5 py-0.5');
      }
    }
    for (const opt of COLLISION_OFFSET_OPTIONS) {
      if (this.offsetButtons[opt.key]) {
        styleToggleButton(this.offsetButtons[opt.key], opt.key === this.setup.offsetMode, 'px-2 py-0.5');
      }
    }
    for (const opt of BALL_SPEED_OPTIONS) {
      if (this.ballSpeedButtons[opt.key]) {
        styleToggleButton(this.ballSpeedButtons[opt.key], opt.key === this.setup.ballSpeed, 'w-7 py-0.5');
      }
    }
    for (const opt of BALL_HEIGHT_OPTIONS) {
      if (this.ballHeightButtons[opt.key]) {
        styleToggleButton(this.ballHeightButtons[opt.key], opt.key === this.setup.ballHeight, 'px-1.5 py-0.5');
      }
    }
    for (const deg of BALL_ARRIVAL_ANGLE_OPTIONS) {
      if (this.ballAngleButtons[deg]) {
        styleToggleButton(this.ballAngleButtons[deg], deg === this.setup.ballAngleDeg, 'px-1.5 py-0.5');
      }
    }

    for (const opt of BALL_POSSESSION_OPTIONS) {
      const btn = this.hasBallBButtons[String(opt.key)];
      if (btn) {
        styleToggleButton(btn, opt.key === this.setup.hasBallB, 'px-2 py-0.5');
      }
    }

    this.strengthAControl?.sync();
    this.techniqueAControl?.sync();
    this.strengthBControl?.sync();
    this.techniqueBControl?.sync();
  }

  getCameraTarget() {
    return this.mannequinA?.rootPosition || null;
  }

  onUpdate(dt) {
    if (!this.mannequinA) return;

    if (this.setup.opponent === 'ball') {
      this.mannequinA.update(dt);
      this.testBall.update(dt);
      const events = this.collisionEngine.resolveBallMannequinCollisions(
        this.testBall,
        [this.mannequinA],
        dt
      );
      if (events.length > 0) {
        this.#playBallCollisionSounds(events, this.mannequinA.rootPosition);
        this.lastEvent = events[events.length - 1];
        this.#updateReadout();
      }
      return;
    }

    if (!this.mannequinB) return;
    this.mannequinA.update(dt);
    this.mannequinB.update(dt);

    const events = this.collisionEngine.resolveMannequinCollisions(
      [this.mannequinA, this.mannequinB],
      dt
    );
    if (events.length > 0) {
      this.#playMannequinFallSounds(events);
      this.lastEvent = events[events.length - 1];
      this.#updateReadout();
    }

    if (this.setup.hasBallB) {
      this.testBall.update(dt);
      if (this.testBall.mode === 'free') {
        const bEvents = this.collisionEngine.resolveBallMannequinCollisions(
          this.testBall,
          [this.mannequinA, this.mannequinB],
          dt
        );
        if (bEvents.length > 0) {
          this.#playBallCollisionSounds(bEvents, this.testBall.freePosition);
        }
      }
    }
  }

  #playBallCollisionSounds(events, pos = { x: 0, y: 0.5, z: 0 }) {
    if (!this.soundEngine) return;
    for (const ev of events) {
      const energy = Math.max(0.08, Math.min(1, (ev.relSpeed || 0) / 18.0));
      this.soundEngine.emit({
        type: ev.controlled ? SOUND_EVENTS.BALL_CONTROL : SOUND_EVENTS.BALL_REBOUND,
        energy,
        isHigh: ev.variantCode === 'SH' || ev.variantCode === 'SHH',
        position: { x: pos?.x || 0, y: ev.ballHeight ?? pos?.y ?? 0.5, z: pos?.z || 0 }
      });
    }
  }

  #playMannequinFallSounds(events) {
    if (!this.soundEngine) return;
    let voiceIdx = 0;
    for (const ev of events) {
      const list = ev.vocalizations || ev.falls || [];
      for (const v of list) {
        const rp = v.mannequin.rootPosition;
        this.soundEngine.emit({
          type: SOUND_EVENTS.VOICE_COLLISION,
          shoulderWidth: v.mannequin.physique?.shoulderWidth || 'M',
          kind: v.kind || 'fall',
          fallPose: v.fallPose || 'groundBack',
          intensity: v.intensity ?? 0.5,
          position: { x: rp.x, y: 1.0, z: rp.z },
          delaySec: voiceIdx === 0 ? 0 : (0.025 + Math.random() * 0.025) * voiceIdx
        });
        voiceIdx++;
      }
    }
  }

  #createTestEntities() {
    const baseSpawn = Config.mannequins[0];
    this.mannequinA = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
      ...baseSpawn,
      id: 'COL_A',
      name: 'Mannequin A',
      shirtNumber: 1,
      autoTurnAtBounds: false
    });
    this.mannequinB = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
      ...baseSpawn,
      id: 'COL_B',
      name: 'Mannequin B',
      shirtNumber: 2,
      autoTurnAtBounds: false
    });
    this.testBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.testBall.releaseToFreePhysics = true;
    this.testBall.bounceAtFieldBounds = true;
    this.testBall.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    this.testBall.setEnabled(false);
  }

  #syncAppearanceFromPrimary() {
    if (!this.mannequinA || !this.mannequinB) return;
    this.mannequinA.syncAestheticsFrom(this.primaryMannequin);
    this.mannequinA.setStrength(this.setup.strengthA);
    this.mannequinA.setTechnique(this.setup.techniqueA);

    // Give Mannequin B a clearly contrasting opponent kit while keeping physique synced
    const primaryShirtHex = this.primaryMannequin.kit.shirt.colors[0];
    const oppShirtHex = primaryShirtHex === 0xdc2626 ? 0x2563eb : 0xdc2626;
    const oppProfile = {
      physique: { ...this.primaryMannequin.physique },
      headFeatures: { ...this.primaryMannequin.headFeatures },
      appearance: { ...this.primaryMannequin.appearance },
      preferredFoot: this.primaryMannequin.preferredFoot,
      strength: this.setup.strengthB,
      technique: this.setup.techniqueB,
      kit: {
        shirt: { model: 'solid', colors: [oppShirtHex, 0xf8fafc, 0xfacc15] },
        shorts: { model: this.primaryMannequin.kit.shorts.model, color: 0xf8fafc },
        socks: { model: this.primaryMannequin.kit.socks.model, color: oppShirtHex }
      }
    };
    this.mannequinB.syncAestheticsFrom(oppProfile);
  }

  #getPoseSpeed(mannequin, poseKey) {
    const baseSpeed = Config.poses[poseKey]?.translationalSpeed || 0;
    const legScale = mannequin.dimensions.hipHeight / REFERENCE_LEG_LENGTH;
    return baseSpeed * legScale;
  }

  #getBallTargetHeight(mannequin, heightKey) {
    const d = mannequin.dimensions;
    const r = Config.ball.radius;
    switch (heightKey) {
      case 'L':  return r;
      case 'LM': return Math.max(r + 0.12, d.hipHeight * 0.56);
      case 'HM': return d.hipHeight + d.pelvisHeight * 0.55 + d.chestHeight * 0.60;
      case 'H':  return Math.max(d.hipHeight + 0.35, d.totalHeight * 0.88);
      default:   return Math.max(r + 0.12, d.hipHeight * 0.56);
    }
  }

  #spawnBallCollisionScenario() {
    const mA = this.mannequinA;
    mA.clearCollisionMotion();
    mA.setStrength(this.setup.strengthA);
    mA.setTechnique(this.setup.techniqueA);

    const vA = this.#getPoseSpeed(mA, this.setup.poseA);
    const headingA = Math.PI * 0.5; // +X (left -> right)
    const speedCfg = BALL_SPEED_OPTIONS.find((s) => s.key === this.setup.ballSpeed) || BALL_SPEED_OPTIONS[1];
    const targetRelSpeed = speedCfg.speed;
    const targetY = this.#getBallTargetHeight(mA, this.setup.ballHeight);

    // Arrival direction in world XZ relative to Mannequin A's front (+X):
    // 0 deg = arriving from +X (front), 90 deg = arriving from -Z (side), 180 deg = arriving from -X (rear)
    const arrRad = (this.setup.ballAngleDeg * Math.PI) / 180;
    const arrX = Math.cos(arrRad);
    const arrZ = -Math.sin(arrRad);

    const desiredBallVx = vA - arrX * targetRelSpeed;
    const desiredBallVz = -arrZ * targetRelSpeed;

    const maxX = Config.field.length * 0.5 - 0.65;
    const maxZ = Config.field.width * 0.5 - 0.65;
    let leadTime = 0.68;
    if (Math.abs(desiredBallVx) > 0.1) {
      leadTime = Math.min(leadTime, maxX / Math.abs(desiredBallVx));
    }
    if (Math.abs(desiredBallVz) > 0.1) {
      leadTime = Math.min(leadTime, maxZ / Math.abs(desiredBallVz));
    }
    if (vA > 0.1) {
      leadTime = Math.min(leadTime, (maxX - 0.5) / vA);
    }
    leadTime = Math.max(0.24, leadTime);

    mA.rootPosition.set(-vA * leadTime, 0, 0);
    mA.heading = headingA;
    mA.poseController.reset(this.setup.poseA);
    mA.update(0);

    const r = Config.ball.radius;
    const fp = Config.ball.freePhysics;
    const g = Config.physics.gravity;
    const isGroundPass = this.setup.ballHeight === 'L';

    let launchVx = desiredBallVx;
    let launchVz = desiredBallVz;
    let launchVy = 0;
    let launchY = r;

    if (isGroundPass) {
      // Compensate for grass rolling friction so ground pass arrives at target speed & exact time
      const hSpeed = Math.hypot(desiredBallVx, desiredBallVz);
      const rollFric = fp.rollingFriction ?? 1.55;
      if (hSpeed > 0.1) {
        const boost = 0.5 * rollFric * leadTime;
        const scale = (hSpeed + boost) / hSpeed;
        launchVx *= scale;
        launchVz *= scale;
      }
      launchY = r;
      launchVy = 0;
    } else {
      // Compensate lightly for airborne drag and solve exact parabolic arc arriving at y = targetY
      const airDrag = fp.airDrag ?? 0.16;
      const dragComp = 1 / Math.max(0.7, 1 - 0.5 * airDrag * leadTime);
      launchVx *= dragComp;
      launchVz *= dragComp;
      launchY = r + 0.06;
      launchVy = ((targetY - launchY) - 0.5 * g * leadTime * leadTime) / leadTime;
    }

    const startBallX = Math.max(-maxX, Math.min(maxX, -desiredBallVx * leadTime));
    const startBallZ = Math.max(-maxZ, Math.min(maxZ, -desiredBallVz * leadTime));

    this.testBall.launchFree(
      { x: startBallX, y: launchY, z: startBallZ },
      { x: launchVx, y: launchVy, z: launchVz },
      { bounceAtBounds: true, fieldLength: Config.field.length, fieldWidth: Config.field.width }
    );
  }

  #spawnMannequinCollisionScenario() {
    const mA = this.mannequinA;
    const mB = this.mannequinB;
    mA.clearCollisionMotion();
    mB.clearCollisionMotion();
    mA.setStrength(this.setup.strengthA);
    mA.setTechnique(this.setup.techniqueA);
    mB.setStrength(this.setup.strengthB);
    mB.setTechnique(this.setup.techniqueB);

    const actualPoseB = this.setup.hasBallB
      ? (POSE_WITH_BALL_MAP[this.setup.poseB] || this.setup.poseB)
      : this.setup.poseB;

    const vA = this.#getPoseSpeed(mA, this.setup.poseA);
    const vB = this.#getPoseSpeed(mB, actualPoseB);
    const rA = mA.getCollisionProxy().radius;
    const rB = mB.getCollisionProxy().radius;
    const contactDist = rA + rB;

    const deg = this.setup.incidenceDeg;
    const incRad = (deg * Math.PI) / 180;
    const leadTime = 0.85;

    let headingA = Math.PI * 0.5; // +X (left -> right)
    let headingB = headingA + incRad;

    if (vA < 0.05 && vB < 0.05) {
      mA.rootPosition.set(-0.9, 0, 0);
      mB.rootPosition.set(0.9, 0, 0);
      mA.heading = Math.PI * 0.5;
      mB.heading = -Math.PI * 0.5;
    } else {
      if (deg === 0 && Math.abs(vA - vB) < 0.15) {
        const converge = (5 * Math.PI) / 180;
        headingA = Math.PI * 0.5 - converge;
        headingB = Math.PI * 0.5 + converge;
      }

      const fAx = Math.sin(headingA);
      const fAz = Math.cos(headingA);
      const fBx = Math.sin(headingB);
      const fBz = Math.cos(headingB);

      let relVx = fAx * vA - fBx * vB;
      let relVz = fAz * vA - fBz * vB;
      let relLen = Math.hypot(relVx, relVz);
      if (relLen < 1e-3) {
        relVx = 1;
        relVz = 0;
        relLen = 1;
      }
      const relDirX = relVx / relLen;
      const relDirZ = relVz / relLen;
      const perpX = -relDirZ;
      const perpZ = relDirX;

      const lateralOffset = this.setup.offsetMode === 'offCenter' ? contactDist * 0.56 : 0;

      const startAx = -fAx * vA * leadTime - relDirX * (contactDist * 0.25) - perpX * (lateralOffset * 0.5);
      const startAz = -fAz * vA * leadTime - relDirZ * (contactDist * 0.25) - perpZ * (lateralOffset * 0.5);
      const startBx = -fBx * vB * leadTime + relDirX * (contactDist * 0.25) + perpX * (lateralOffset * 0.5);
      const startBz = -fBz * vB * leadTime + relDirZ * (contactDist * 0.25) + perpZ * (lateralOffset * 0.5);

      const maxX = Config.field.length * 0.5 - 0.8;
      const maxZ = Config.field.width * 0.5 - 0.8;
      mA.rootPosition.set(
        Math.max(-maxX, Math.min(maxX, startAx)),
        0,
        Math.max(-maxZ, Math.min(maxZ, startAz))
      );
      mB.rootPosition.set(
        Math.max(-maxX, Math.min(maxX, startBx)),
        0,
        Math.max(-maxZ, Math.min(maxZ, startBz))
      );
      mA.heading = headingA;
      mB.heading = headingB;
    }

    mA.poseController.reset(this.setup.poseA);
    mB.poseController.reset(actualPoseB);
    mA.update(0);
    mB.update(0);

    if (this.setup.hasBallB) {
      this.testBall.releaseToFreePhysics = true;
      this.testBall.bounceAtFieldBounds = true;
      this.testBall.setOwner(mB);
      this.testBall.setEnabled(true);
      this.testBall.reset();
    } else {
      this.testBall.setEnabled(false);
    }
  }

  #buildControls(container) {
    // 1. Opponent Mode Switch (Mannequin vs Ball)
    const oppSec = createControlSection('Collision Target');
    const oppRow = document.createElement('div');
    oppRow.className = 'flex gap-1.5';
    COLLISION_OPPONENT_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.setup.opponent === opt.key) return;
        this.setup.opponent = opt.key;
        this.onReset();
      });
      oppRow.appendChild(btn);
      this.opponentButtons[opt.key] = btn;
    });
    oppSec.appendChild(oppRow);
    container.appendChild(oppSec);

    // 2. Mannequin A (Primary — always present)
    const secA = createControlSection('Mannequin A (Primary)');
    const poseARow = this.#buildPoseRow('Speed', this.poseAButtons, (key) => {
      this.setup.poseA = key;
      this.onReset();
    });
    this.strengthAControl = buildStrengthStarsRow(
      () => this.setup.strengthA,
      (val) => {
        this.setup.strengthA = val;
        this.onReset();
      }
    );
    this.techniqueAControl = buildTechniqueStarsRow(
      () => this.setup.techniqueA,
      (val) => {
        this.setup.techniqueA = val;
        this.onReset();
      }
    );
    secA.appendChild(poseARow);
    secA.appendChild(this.strengthAControl.row);
    secA.appendChild(this.techniqueAControl.row);
    container.appendChild(secA);

    // 3A. Mannequin Opponent Panel
    this.mannequinOpponentPanel = document.createElement('div');
    this.mannequinOpponentPanel.className = 'space-y-2.5';

    const secB = createControlSection('Mannequin B (Opponent)');
    const poseBRow = this.#buildPoseRow('Speed', this.poseBButtons, (key) => {
      this.setup.poseB = key;
      this.onReset();
    });
    this.strengthBControl = buildStrengthStarsRow(
      () => this.setup.strengthB,
      (val) => {
        this.setup.strengthB = val;
        this.onReset();
      }
    );
    this.techniqueBControl = buildTechniqueStarsRow(
      () => this.setup.techniqueB,
      (val) => {
        this.setup.techniqueB = val;
        this.onReset();
      }
    );
    const hasBallBRow = document.createElement('div');
    hasBallBRow.className = 'flex items-center justify-between gap-2';
    const hasBallBLabel = document.createElement('span');
    hasBallBLabel.className = 'text-xs text-slate-600';
    hasBallBLabel.textContent = 'Has Ball';
    const hasBallBGroup = document.createElement('div');
    hasBallBGroup.className = 'flex gap-1';
    BALL_POSSESSION_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.setup.hasBallB === opt.key) return;
        this.setup.hasBallB = opt.key;
        this.onReset();
      });
      hasBallBGroup.appendChild(btn);
      this.hasBallBButtons[String(opt.key)] = btn;
    });
    hasBallBRow.appendChild(hasBallBLabel);
    hasBallBRow.appendChild(hasBallBGroup);

    secB.appendChild(poseBRow);
    secB.appendChild(hasBallBRow);
    secB.appendChild(this.strengthBControl.row);
    secB.appendChild(this.techniqueBControl.row);
    this.mannequinOpponentPanel.appendChild(secB);

    const geoSec = createControlSection('Mannequin vs Mannequin');
    const angleRow = document.createElement('div');
    angleRow.className = 'space-y-1';
    const angleLabel = document.createElement('div');
    angleLabel.className = 'text-xs text-slate-600';
    angleLabel.textContent = 'Incidence Angle';
    const angleGroup = document.createElement('div');
    angleGroup.className = 'flex flex-wrap gap-1';
    COLLISION_ANGLE_OPTIONS.forEach((deg) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${deg}°`;
      btn.title = `Trajectory incidence angle: ${deg}°`;
      btn.addEventListener('click', () => {
        this.setup.incidenceDeg = deg;
        this.onReset();
      });
      angleGroup.appendChild(btn);
      this.angleButtons[deg] = btn;
    });
    angleRow.appendChild(angleLabel);
    angleRow.appendChild(angleGroup);
    geoSec.appendChild(angleRow);

    const offsetRow = document.createElement('div');
    offsetRow.className = 'flex items-center justify-between gap-2 pt-1';
    const offsetLabel = document.createElement('span');
    offsetLabel.className = 'text-xs text-slate-600';
    offsetLabel.textContent = 'Impact Offset';
    const offsetGroup = document.createElement('div');
    offsetGroup.className = 'flex gap-1';
    COLLISION_OFFSET_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.setup.offsetMode = opt.key;
        this.onReset();
      });
      offsetGroup.appendChild(btn);
      this.offsetButtons[opt.key] = btn;
    });
    offsetRow.appendChild(offsetLabel);
    offsetRow.appendChild(offsetGroup);
    geoSec.appendChild(offsetRow);
    this.mannequinOpponentPanel.appendChild(geoSec);
    container.appendChild(this.mannequinOpponentPanel);

    // 3B. Ball Opponent Panel (no Impact Offset)
    this.ballOpponentPanel = document.createElement('div');
    this.ballOpponentPanel.className = 'space-y-2.5';

    const ballSec = createControlSection('Ball vs Mannequin');

    const speedRow = document.createElement('div');
    speedRow.className = 'flex items-center justify-between gap-2';
    const speedLabel = document.createElement('span');
    speedLabel.className = 'text-xs text-slate-600';
    speedLabel.textContent = 'Ball Speed';
    const speedGroup = document.createElement('div');
    speedGroup.className = 'flex gap-1';
    BALL_SPEED_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.title = `Relative speed: ${opt.speed} m/s`;
      btn.addEventListener('click', () => {
        this.setup.ballSpeed = opt.key;
        this.onReset();
      });
      speedGroup.appendChild(btn);
      this.ballSpeedButtons[opt.key] = btn;
    });
    speedRow.appendChild(speedLabel);
    speedRow.appendChild(speedGroup);
    ballSec.appendChild(speedRow);

    const heightRow = document.createElement('div');
    heightRow.className = 'flex items-center justify-between gap-2';
    const heightLabel = document.createElement('span');
    heightLabel.className = 'text-xs text-slate-600';
    heightLabel.textContent = 'Ball Height';
    const heightGroup = document.createElement('div');
    heightGroup.className = 'flex gap-1';
    BALL_HEIGHT_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.title = opt.title;
      btn.addEventListener('click', () => {
        this.setup.ballHeight = opt.key;
        this.onReset();
      });
      heightGroup.appendChild(btn);
      this.ballHeightButtons[opt.key] = btn;
    });
    heightRow.appendChild(heightLabel);
    heightRow.appendChild(heightGroup);
    ballSec.appendChild(heightRow);

    const bAngleRow = document.createElement('div');
    bAngleRow.className = 'space-y-1 pt-0.5';
    const bAngleLabel = document.createElement('div');
    bAngleLabel.className = 'text-xs text-slate-600';
    bAngleLabel.textContent = 'Arrival Angle (from Front)';
    const bAngleGroup = document.createElement('div');
    bAngleGroup.className = 'flex flex-wrap gap-1';
    BALL_ARRIVAL_ANGLE_OPTIONS.forEach((deg) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${deg}°`;
      btn.title = `Relative arrival angle from front: ${deg}°`;
      btn.addEventListener('click', () => {
        this.setup.ballAngleDeg = deg;
        this.onReset();
      });
      bAngleGroup.appendChild(btn);
      this.ballAngleButtons[deg] = btn;
    });
    bAngleRow.appendChild(bAngleLabel);
    bAngleRow.appendChild(bAngleGroup);
    ballSec.appendChild(bAngleRow);

    this.ballOpponentPanel.appendChild(ballSec);
    container.appendChild(this.ballOpponentPanel);

    // 4. Shared Replay Button
    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.textContent = 'Replay Collision';
    replayBtn.className =
      'w-full px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-white transition cursor-pointer';
    replayBtn.addEventListener('click', () => this.onReset());
    container.appendChild(replayBtn);

    // 5. Last Impact Debug Readout
    const logSec = createControlSection('Last Impact');
    this.readoutEl = document.createElement('div');
    this.readoutEl.className = 'text-[11px] leading-relaxed text-slate-600 font-mono whitespace-pre-line';
    this.#updateReadout();
    logSec.appendChild(this.readoutEl);
    container.appendChild(logSec);
  }

  #buildPoseRow(labelText, btnMap, onSelect) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2';

    const label = document.createElement('span');
    label.className = 'text-xs text-slate-600';
    label.textContent = labelText;

    const group = document.createElement('div');
    group.className = 'flex gap-1';

    COLLISION_POSE_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.title = Config.poses[opt.key]?.title || opt.label;
      btn.addEventListener('click', () => onSelect(opt.key));
      group.appendChild(btn);
      btnMap[opt.key] = btn;
    });

    row.appendChild(label);
    row.appendChild(group);
    return row;
  }

  #updateReadout() {
    if (!this.readoutEl) return;
    if (!this.lastEvent) {
      this.readoutEl.textContent = 'Waiting for impact...';
      return;
    }
    const e = this.lastEvent;
    if (e.type === 'ball') {
      const header = e.controlled
        ? `CONTROLLED (->${Config.poses[e.targetPose]?.label || e.targetPose}, ${e.variantCode})`
        : 'REBOUND (damped)';
      this.readoutEl.textContent =
        `${header}\n` +
        `${e.reason}\n` +
        `ang: ${e.arrivalDeg}°  v_rel: ${e.relSpeed} m/s  h: ${e.ballHeight} m`;
      return;
    }
    this.readoutEl.textContent =
      `${e.regime}\n` +
      `angle: ${e.incidenceDeg}°  v_n: ${e.vRelN} m/s\n` +
      `A: ${e.outcomeA}  |  B: ${e.outcomeB}`;
  }
}
