import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';

const LANE_SPECS = [
  { id: 'SHOW_S_L', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'L', x: -8.2 },
  { id: 'SHOW_S_M', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'M', x: -6.15 },
  { id: 'SHOW_S_H', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'H', x: -4.1 },

  { id: 'SHOW_W_L', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'L', x: -2.05 },
  { id: 'SHOW_W_M', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'M', x: 0.0 },
  { id: 'SHOW_W_H', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'H', x: 2.05 },

  { id: 'SHOW_R_L', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'L', x: 4.1 },
  { id: 'SHOW_R_M', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'M', x: 6.15 },
  { id: 'SHOW_R_H', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'H', x: 8.2 }
];

const Z_MIN = -4.8;
const Z_MAX = 3.2; // 8.0m travel = 2/3 of the 12.0m short side
const TURN_RATE = 6.5;

const STANDING_TIMINGS = {
  L: { holdDuration: 1.0, waitDuration: 0.45 },
  M: { holdDuration: 0.75, waitDuration: 0.35 },
  H: { holdDuration: 0.55, waitDuration: 0.25 }
};

/**
 * Poses Show tab: visual unit-test showcase with 9 synchronized mannequins
 * (3 S/Sb, 3 W/Wb, 3 R/Rb across L/M/H ball speeds) inheriting Aesthetics settings.
 */
export class PosesShowTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld }) {
    this.id = 'poses-show';
    this.label = 'Poses Show';
    this.managesSimulation = true;

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;

    this.actors = [];
  }

  mount(container) {
    container.innerHTML = '';
  }

  unmount() {}

  onActivate() {
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);

    if (this.actors.length === 0) {
      this.#createShowcaseActors();
    }

    for (const actor of this.actors) {
      actor.mannequin.setVisible(true);
      actor.ball.setEnabled(true);
      actor.mannequin.syncAestheticsFrom(this.primaryMannequin);
    }

    this.onReset();
  }

  onDeactivate() {
    for (const actor of this.actors) {
      actor.mannequin.setVisible(false);
      actor.ball.setEnabled(false);
    }

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    for (const actor of this.actors) {
      const { spec, mannequin, ball } = actor;
      mannequin.syncAestheticsFrom(this.primaryMannequin);
      mannequin.rootPosition.set(spec.x, 0, Z_MIN);
      mannequin.heading = 0;
      mannequin.poseController.reset(spec.basePose);
      mannequin.update(0);
      ball.reset();

      actor.phase = 'outbound';
      actor.actionDoneOnLap = false;
      actor.trapToggle = 0;
      actor.timer = 0;
    }
  }

  getCameraTarget() {
    return this.actors[4]?.mannequin.rootPosition || null;
  }

  onUpdate(dt) {
    for (const actor of this.actors) {
      if (actor.spec.group === 'S') {
        this.#updateStandingLane(actor, dt);
      } else {
        this.#updateMovingLane(actor, dt);
      }
      actor.mannequin.update(dt);
      actor.ball.update(dt);
    }
  }

  #createShowcaseActors() {
    const baseSpawn = Config.mannequins[0];
    this.actors = LANE_SPECS.map((spec) => {
      const spawnCfg = {
        ...baseSpawn,
        id: spec.id,
        name: spec.id,
        x: spec.x,
        z: Z_MIN,
        heading: 0,
        pose: spec.basePose,
        autoTurnAtBounds: false
      };

      const mannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, spawnCfg);
      const ball = new Ball(this.sceneRenderer.scene, this.physicsWorld);
      ball.setOwner(mannequin);

      return {
        spec,
        mannequin,
        ball,
        phase: 'outbound',
        actionDoneOnLap: false,
        trapToggle: 0,
        timer: 0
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

  #updateMovingLane(actor, dt) {
    const { spec, mannequin } = actor;
    const ctrl = mannequin.poseController;

    if (actor.phase === 'outbound') {
      mannequin.heading = 0;
      mannequin.rootPosition.x = spec.x;

      if (!actor.actionDoneOnLap && !ctrl.isTransitioning()) {
        const hasBall = ctrl.currentPose === spec.ballPose;
        const triggerZ = hasBall
          ? (spec.group === 'R' ? -3.2 : -2.4)
          : (spec.group === 'R' ? -4.5 : -3.0);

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

    if (actor.phase === 'turningToReturn') {
      mannequin.heading = Math.min(Math.PI, mannequin.heading + TURN_RATE * dt);
      mannequin.rootPosition.x = spec.x;
      if (mannequin.rootPosition.z > Z_MAX) mannequin.rootPosition.z = Z_MAX;
      if (mannequin.heading >= Math.PI - 0.001) {
        mannequin.heading = Math.PI;
        actor.phase = 'returning';
      }
      return;
    }

    if (actor.phase === 'returning') {
      mannequin.heading = Math.PI;
      mannequin.rootPosition.x = spec.x;

      if (mannequin.rootPosition.z <= Z_MIN && !ctrl.isTransitioning()) {
        mannequin.rootPosition.z = Z_MIN;
        actor.phase = 'turningToOutbound';
      }
      return;
    }

    if (actor.phase === 'turningToOutbound') {
      mannequin.heading += TURN_RATE * dt;
      mannequin.rootPosition.x = spec.x;
      if (mannequin.rootPosition.z < Z_MIN) mannequin.rootPosition.z = Z_MIN;
      if (mannequin.heading >= Math.PI * 2 - 0.001) {
        mannequin.heading = 0;
        mannequin.rootPosition.set(spec.x, 0, Z_MIN);
        actor.actionDoneOnLap = false;
        actor.phase = 'outbound';
      }
    }
  }
}
