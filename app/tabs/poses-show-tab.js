import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { SOUND_EVENTS } from '../sound.js';
import { createControlSection } from '../ui-helpers.js';

const SHOW_FIELD_LENGTH = 26.0;

const LANE_SPECS = [
  // Ball-interaction lanes (3 S/Sb, 3 W/Wb, 3 R/Rb across L/M/H speeds)
  { id: 'SHOW_S_L', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'L', x: -11.275 },
  { id: 'SHOW_S_M', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'M', x: -9.225 },
  { id: 'SHOW_S_H', mode: 'ball', group: 'S', basePose: 'standing', ballPose: 'standingBall', speed: 'H', x: -7.175 },

  { id: 'SHOW_W_L', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'L', x: -5.125 },
  { id: 'SHOW_W_M', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'M', x: -3.075 },
  { id: 'SHOW_W_H', mode: 'ball', group: 'W', basePose: 'walking',  ballPose: 'walkingBall',  speed: 'H', x: -1.025 },

  { id: 'SHOW_R_L', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'L', x: 1.025 },
  { id: 'SHOW_R_M', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'M', x: 3.075 },
  { id: 'SHOW_R_H', mode: 'ball', group: 'R', basePose: 'running',  ballPose: 'runningBall',  speed: 'H', x: 5.125 },

  // Fall & stand-up lanes (1 S, 1 W, 1 R alternating GF and GB)
  { id: 'SHOW_FALL_S', mode: 'fall', group: 'S', basePose: 'standing', x: 7.175 },
  { id: 'SHOW_FALL_W', mode: 'fall', group: 'W', basePose: 'walking',  x: 9.225 },
  { id: 'SHOW_FALL_R', mode: 'fall', group: 'R', basePose: 'running',  x: 11.275 }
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

      const section = createControlSection('Appearance');
      const btnGroup = document.createElement('div');
      btnGroup.className = 'flex flex-col gap-1.5';

      const randomizeBtn = document.createElement('button');
      randomizeBtn.type = 'button';
      randomizeBtn.textContent = 'Randomize Appearance';
      randomizeBtn.className =
        'w-full px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-white transition cursor-pointer';
      randomizeBtn.addEventListener('click', () => this.#randomizeAllAppearances());

      const uniformBtn = document.createElement('button');
      uniformBtn.type = 'button';
      uniformBtn.textContent = 'Uniform Appearance';
      uniformBtn.className =
        'w-full px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-200/80 hover:bg-slate-300/80 text-slate-700 transition cursor-pointer';
      uniformBtn.addEventListener('click', () => this.#applyUniformAppearance());

      btnGroup.appendChild(randomizeBtn);
      btnGroup.appendChild(uniformBtn);
      section.appendChild(btnGroup);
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
      mannequin.heading = 0;
      mannequin.poseController.reset(spec.basePose);
      mannequin.update(0);
      ball?.reset();

      actor.phase = 'outbound';
      actor.actionDoneOnLap = false;
      actor.trapToggle = 0;
      actor.fallToggle = 0;
      actor.timer = 0;
      actor.lastFallTr = null;
    }
  }

  #pickRandom(items) {
    return items[Math.floor(Math.random() * items.length)];
  }

  #buildRandomProfile() {
    const physique = {};
    for (const [paramKey, sizes] of Object.entries(Config.physiquePresets)) {
      physique[paramKey] = this.#pickRandom(Object.keys(sizes));
    }

    const headFeatures = {};
    for (const [featureKey, values] of Object.entries(Config.headFeaturePresets)) {
      headFeatures[featureKey] = this.#pickRandom(values);
    }

    const appearance = {
      skinColor: this.#pickRandom(Config.skinPalette).hex,
      hairColor: this.#pickRandom(Config.hairPalette).hex
    };

    const paletteHexes = Config.kitPalette.map((swatch) => swatch.hex);
    const shirtPrimary = this.#pickRandom(paletteHexes);
    const altPalette = paletteHexes.filter((hex) => hex !== shirtPrimary);
    const shirtSecondary = this.#pickRandom(altPalette.length > 0 ? altPalette : paletteHexes);
    const shirtTertiary = this.#pickRandom(altPalette.length > 0 ? altPalette : paletteHexes);

    const kit = {
      shirt: {
        model: this.#pickRandom(Object.keys(Config.shirtModels)),
        colors: [shirtPrimary, shirtSecondary, shirtTertiary]
      },
      shorts: {
        model: this.#pickRandom(Object.keys(Config.shortsModels)),
        color: this.#pickRandom(paletteHexes)
      },
      socks: {
        model: this.#pickRandom(Object.keys(Config.socksModels)),
        color: this.#pickRandom(paletteHexes)
      }
    };

    const preferredFoot = Math.random() < 0.5 ? 'left' : 'right';
    const minS = Config.sport.minStrength ?? 1;
    const maxS = Config.sport.maxStrength ?? 5;
    const strength = minS + Math.floor(Math.random() * (maxS - minS + 1));
    const minT = Config.sport.minTechnique ?? 1;
    const maxT = Config.sport.maxTechnique ?? 5;
    const technique = minT + Math.floor(Math.random() * (maxT - minT + 1));
    const minSp = Config.sport.minSpeed ?? 1;
    const maxSp = Config.sport.maxSpeed ?? 5;
    const speed = minSp + Math.floor(Math.random() * (maxSp - minSp + 1));
    const minSt = Config.sport.minStamina ?? 1;
    const maxSt = Config.sport.maxStamina ?? 5;
    const stamina = minSt + Math.floor(Math.random() * (maxSt - minSt + 1));
    const minAg = Config.sport.minAgility ?? 1;
    const maxAg = Config.sport.maxAgility ?? 5;
    const agility = minAg + Math.floor(Math.random() * (maxAg - minAg + 1));

    return { physique, headFeatures, appearance, kit, preferredFoot, strength, technique, speed, stamina, agility };
  }

  #randomizeAllAppearances() {
    this.isRandomized = true;
    for (const actor of this.actors) {
      actor.mannequin.syncAestheticsFrom(this.#buildRandomProfile());
      actor.ball?.update(0);
    }
  }

  #applyUniformAppearance() {
    this.isRandomized = false;
    for (const actor of this.actors) {
      actor.mannequin.syncAestheticsFrom(this.primaryMannequin);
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
    this.actors = LANE_SPECS.map((spec) => {
      const spawnCfg = {
        ...baseSpawn,
        id: spec.id,
        name: spec.id,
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
      mannequin.heading = 0;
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

    this.#updateShuttleTurnAndReturn(actor, dt);
  }

  #updateShuttleTurnAndReturn(actor, dt) {
    const { spec, mannequin } = actor;
    const ctrl = mannequin.poseController;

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
        mannequin.rootPosition.x = spec.x;
        actor.actionDoneOnLap = false;
        actor.phase = 'outbound';
      }
    }
  }
}
