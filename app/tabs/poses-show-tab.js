import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  buildRandomMannequinProfile,
  buildRandomizeUniformSection
} from '../ui-helpers.js';

const SHOW_FIELD_LENGTH = 32.0;

const LANE_SPECS = [
  // Ball-interaction lanes (3 S/Sb, 3 W/Wb, 3 J/Jb, 3 R/Rb across L/M/H speeds)
  { id: 'SHOW_S_L', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'L', x: -14.35 },
  { id: 'SHOW_S_M', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'M', x: -12.30 },
  { id: 'SHOW_S_H', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'H', x: -10.25 },

  { id: 'SHOW_W_L', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'L', x: -8.20 },
  { id: 'SHOW_W_M', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'M', x: -6.15 },
  { id: 'SHOW_W_H', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'H', x: -4.10 },

  { id: 'SHOW_J_L', mode: 'ball', group: 'J', basePose: 'jogging',  ballPose: 'joggingBall',  speed: 'L', x: -2.05 },
  { id: 'SHOW_J_M', mode: 'ball', group: 'J', basePose: 'jogging',  ballPose: 'joggingBall',  speed: 'M', x:  0.00 },
  { id: 'SHOW_J_H', mode: 'ball', group: 'J', basePose: 'jogging',  ballPose: 'joggingBall',  speed: 'H', x:  2.05 },

  { id: 'SHOW_R_L', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'L', x:  4.10 },
  { id: 'SHOW_R_M', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'M', x:  6.15 },
  { id: 'SHOW_R_H', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'H', x:  8.20 },

  // Fall & stand-up lanes (1 S, 1 W, 1 R alternating GF and GB)
  { id: 'SHOW_FALL_S', mode: 'fall', group: 'S', basePose: 'standing', x: 10.25 },
  { id: 'SHOW_FALL_W', mode: 'fall', group: 'W', basePose: 'walking',  x: 12.30 },
  { id: 'SHOW_FALL_R', mode: 'fall', group: 'R', basePose: 'running',  x: 14.35 }
];

const Z_MIN = -4.8;
const Z_MAX = 3.2; // 8.0m travel = 2/3 of the 12.0m short side
const TURN_RATE = 6.5;

const STANDING_TIMINGS = {
  L: { holdDuration: 1.0, waitDuration: 0.45 },
  M: { holdDuration: 0.75, waitDuration: 0.35 },
  H: { holdDuration: 0.55, waitDuration: 0.25 }
};

const FALL_GROUND_HOLD = 0.85;
const FALL_STAND_HOLD = 1.0;

/**
 * Poses Show tab: visual unit-test showcase with 12 synchronized mannequins
 * (9 ball-interaction lanes + 3 fall/stand-up lanes) inheriting Aesthetics settings.
 */
export class PosesShowTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null }) {
    this.id = 'poses-show';
    this.label = 'Poses Show';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: false, offballAgent: false, matchRules: false };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;

    this.actors = [];
    this.rootEl = null;
    this.isRandomized = false;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';

      const { section } = buildRandomizeUniformSection('Physical + Sport + Kit', {
        onRandomize: () => this.#randomizeAllAppearances(),
        onUniform: () => this.#applyUniformAppearance()
      });
      this.rootEl.appendChild(section);
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);
    this.sceneRenderer.setFieldLength(SHOW_FIELD_LENGTH);

    if (this.actors.length === 0) {
      this.#createShowcaseActors();
    }

    for (const actor of this.actors) {
      actor.mannequin.setVisible(true);
      actor.ball?.setEnabled(true);
      if (!this.isRandomized) {
        actor.mannequin.syncAestheticsFrom(this.primaryMannequin);
      }
    }

    this.onReset();
  }

  onDeactivate() {
    for (const actor of this.actors) {
      actor.mannequin.setVisible(false);
      actor.ball?.setEnabled(false);
    }

    this.sceneRenderer.setFieldLength(Config.field.length);
    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    for (const actor of this.actors) {
      const { spec, mannequin, ball } = actor;
      if (!this.isRandomized) {
        mannequin.syncAestheticsFrom(this.primaryMannequin);
      }
      mannequin.rootPosition.set(spec.x, 0, Z_MIN);
      mannequin.facing = 0;
      mannequin.poseController.reset(spec.basePose);
      mannequin.update(0);
      ball?.reset();

      actor.phase = 'outbound';
      actor.turnAngle = 0;
      actor.actionDoneOnLap = false;
      actor.trapToggle = 0;
      actor.fallToggle = 0;
      actor.timer = 0;
      actor.lastFallTr = null;
    }
  }

  #randomizeAllAppearances() {
    this.isRandomized = true;
    for (const actor of this.actors) {
      const profile = buildRandomMannequinProfile({ physical: true, sport: true, kit: true });
      actor.mannequin.syncAestheticsFrom(profile, { physical: true, sport: true, kit: true });
      actor.ball?.update(0);
    }
  }

  #applyUniformAppearance() {
    this.isRandomized = false;
    for (const actor of this.actors) {
      actor.mannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: true, kit: true });
      actor.ball?.update(0);
    }
  }

  getCameraTarget() {
    return this.actors[5]?.mannequin.rootPosition || null;
  }

  onUpdate(dt) {
    for (const actor of this.actors) {
      if (actor.spec.mode === 'fall') {
        if (actor.spec.group === 'S') {
          this.#updateStandingFallLane(actor, dt);
        } else {
          this.#updateMovingFallLane(actor, dt);
        }
      } else if (actor.spec.group === 'S') {
        this.#updateStandingLane(actor, dt);
      } else {
        this.#updateMovingLane(actor, dt);
      }
      actor.mannequin.update(dt);
      const activeTr = actor.mannequin.poseController.transition;
      if (
        this.soundEngine &&
        activeTr &&
        activeTr !== actor.lastFallTr &&
        activeTr.variant !== 'slide' &&
        activeTr.variant !== 'sideLeft' &&
        activeTr.variant !== 'sideRight' &&
        (activeTr.customCurve === 'fallToGroundBack' || activeTr.customCurve === 'fallToGroundFront')
      ) {
        actor.lastFallTr = activeTr;
        const rp = actor.mannequin.rootPosition;
        this.soundEngine.emit({
          type: SOUND_EVENTS.VOICE_COLLISION,
          kind: 'fall',
          shoulderWidth: actor.mannequin.physique?.shoulderWidth || 'M',
          fallPose: activeTr.toPose,
          intensity: 0.5,
          position: { x: rp.x, y: 1.0, z: rp.z }
        });
      }
      actor.ball?.update(dt);
    }
  }

  #createShowcaseActors() {
    const baseSpawn = Config.mannequins[0];
    this.actors = LANE_SPECS.map((spec, idx) => {
      const spawnCfg = {
        ...baseSpawn,
        id: spec.id,
        name: spec.id,
        shirtNumber: idx + 1,
        x: spec.x,
        z: Z_MIN,
        heading: 0,
        pose: spec.basePose,
        autoTurnAtBounds: false,
        fieldLength: SHOW_FIELD_LENGTH
      };

      const mannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, spawnCfg);
      let ball = null;
      if (spec.mode === 'ball') {
        ball = new Ball(this.sceneRenderer.scene, this.physicsWorld);
        ball.setOwner(mannequin);
        ball.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
      }

      return {
        spec,
        mannequin,
        ball,
        phase: 'outbound',
        actionDoneOnLap: false,
        trapToggle: 0,
        fallToggle: 0,
        timer: 0,
        lastFallTr: null
      };
    });
  }

  #updateStandingLane(actor, dt) {
    const { spec, mannequin, ball } = actor;
    const ctrl = mannequin.poseController;
    if (ctrl.isTransitioning()) {
      actor.timer = 0;
      return;
    }

    const timing = STANDING_TIMINGS[spec.speed] || STANDING_TIMINGS.M;
    if (ctrl.currentPose === spec.basePose) {
      if (ball.releasedFlight) {
        actor.timer = 0;
        return;
      }
      actor.timer += dt;
      if (actor.timer >= timing.waitDuration) {
        const trapHeight = actor.trapToggle % 2 === 0 ? 'LM' : 'HM';
        actor.trapToggle++;
        actor.timer = 0;
        ctrl.requestPose(spec.ballPose, {
          speed: spec.speed,
          height: trapHeight,
          angle: 'center'
        });
      }
    } else if (ctrl.currentPose === spec.ballPose) {
      actor.timer += dt;
      if (actor.timer >= timing.holdDuration) {
        actor.timer = 0;
        ctrl.requestPose(spec.basePose, {
          speed: spec.speed,
          height: 'L',
          angle: 'center'
        });
      }
    }
  }

  #updateStandingFallLane(actor, dt) {
    const { mannequin } = actor;
    const ctrl = mannequin.poseController;
    if (ctrl.isTransitioning()) {
      actor.timer = 0;
      return;
    }

    if (ctrl.currentPose === 'standing') {
      actor.timer += dt;
      if (actor.timer >= FALL_STAND_HOLD) {
        const nextGround = actor.fallToggle % 2 === 0 ? 'groundFront' : 'groundBack';
        actor.fallToggle++;
        actor.timer = 0;
        ctrl.requestPose(nextGround);
      }
    } else if (ctrl.currentPose === 'groundFront' || ctrl.currentPose === 'groundBack') {
      actor.timer += dt;
      if (actor.timer >= FALL_GROUND_HOLD) {
        actor.timer = 0;
        ctrl.requestPose('standing');
      }
    }
  }

  #updateMovingFallLane(actor, dt) {
    const { spec, mannequin } = actor;
    const ctrl = mannequin.poseController;

    if (actor.phase === 'outbound') {
      mannequin.facing = 0;
      actor.turnAngle = 0;
      mannequin.rootPosition.x = spec.x;

      if (ctrl.isTransitioning()) {
        actor.timer = 0;
        return;
      }

      // Grounded after fall: pause briefly, then stand up to S
      if (ctrl.currentPose === 'groundFront' || ctrl.currentPose === 'groundBack') {
        actor.timer += dt;
        if (actor.timer >= FALL_GROUND_HOLD) {
          actor.timer = 0;
          ctrl.requestPose('standing');
        }
        return;
      }

      // Back in S after standing up: hold 1.0s before resuming natural W or R
      if (ctrl.currentPose === 'standing') {
        actor.timer += dt;
        if (actor.timer >= FALL_STAND_HOLD) {
          actor.timer = 0;
          ctrl.requestPose(spec.basePose);
        }
        return;
      }

      // Trigger alternating GF / GB fall once per outbound lap
      if (!actor.actionDoneOnLap && ctrl.currentPose === spec.basePose) {
        const triggerZ = spec.group === 'R' ? -3.6 : -2.4;
        if (mannequin.rootPosition.z >= triggerZ) {
          const nextGround = actor.fallToggle % 2 === 0 ? 'groundFront' : 'groundBack';
          actor.fallToggle++;
          actor.actionDoneOnLap = true;
          actor.timer = 0;
          ctrl.requestPose(nextGround);
          return;
        }
      }

      if (mannequin.rootPosition.z >= Z_MAX) {
        mannequin.rootPosition.z = Z_MAX;
        actor.phase = 'turningToReturn';
      }
      return;
    }

    this.#updateShuttleTurnAndReturn(actor, dt);
  }

  #updateMovingLane(actor, dt) {
    const { spec, mannequin } = actor;
    const ctrl = mannequin.poseController;

    if (actor.phase === 'outbound') {
      mannequin.facing = 0;
      actor.turnAngle = 0;
      mannequin.rootPosition.x = spec.x;

      if (!actor.actionDoneOnLap && !ctrl.isTransitioning()) {
        const hasBall = ctrl.currentPose === spec.ballPose;
        const triggerZ = hasBall
          ? (spec.group === 'R' ? -3.6 : spec.group === 'J' ? -3.0 : -2.4)
          : (spec.group === 'R' ? -4.6 : spec.group === 'J' ? -4.0 : -3.0);

        if (mannequin.rootPosition.z >= triggerZ) {
          actor.actionDoneOnLap = true;
          if (!hasBall) {
            const trapHeight = actor.trapToggle % 2 === 0 ? 'LM' : 'HM';
            actor.trapToggle++;
            ctrl.requestPose(spec.ballPose, {
              speed: spec.speed,
              height: trapHeight,
              angle: 'center'
            });
          } else {
            ctrl.requestPose(spec.basePose, {
              speed: spec.speed,
              height: 'L',
              angle: 'center'
            });
          }
        }
      }

      if (mannequin.rootPosition.z >= Z_MAX && !ctrl.isTransitioning()) {
        mannequin.rootPosition.z = Z_MAX;
        actor.phase = 'turningToReturn';
      }
      return;
    }

    this.#updateShuttleTurnAndReturn(actor, dt);
  }

  #updateShuttleTurnAndReturn(actor, dt) {
    const { spec, mannequin } = actor;
    const ctrl = mannequin.poseController;

    if (actor.phase === 'turningToReturn') {
      const nextAngle = Math.min(Math.PI, (actor.turnAngle ?? mannequin.facing) + TURN_RATE * dt);
      actor.turnAngle = nextAngle;
      mannequin.facing = nextAngle;
      mannequin.rootPosition.x = spec.x;
      if (mannequin.rootPosition.z > Z_MAX) mannequin.rootPosition.z = Z_MAX;
      if (nextAngle >= Math.PI - 0.001) {
        actor.turnAngle = Math.PI;
        mannequin.facing = Math.PI;
        actor.phase = 'returning';
      }
      return;
    }

    if (actor.phase === 'returning') {
      actor.turnAngle = Math.PI;
      mannequin.facing = Math.PI;
      mannequin.rootPosition.x = spec.x;

      if (mannequin.rootPosition.z <= Z_MIN && !ctrl.isTransitioning()) {
        mannequin.rootPosition.z = Z_MIN;
        actor.turnAngle = Math.PI;
        actor.phase = 'turningToOutbound';
      }
      return;
    }

    if (actor.phase === 'turningToOutbound') {
      const nextAngle = Math.min(Math.PI * 2, (actor.turnAngle ?? Math.PI) + TURN_RATE * dt);
      actor.turnAngle = nextAngle;
      mannequin.facing = nextAngle;
      mannequin.rootPosition.x = spec.x;
      if (mannequin.rootPosition.z < Z_MIN) mannequin.rootPosition.z = Z_MIN;
      if (nextAngle >= Math.PI * 2 - 0.001) {
        actor.turnAngle = 0;
        mannequin.facing = 0;
        mannequin.rootPosition.x = spec.x;
        actor.actionDoneOnLap = false;
        actor.phase = 'outbound';
      }
    }
  }
}
