import { TWO_PI } from './math.js';
import { Config } from './config.js';
import { estimatePassDistance } from './player.js';

/**
 * Canonical high-level strategic FSM states for cpu-gamer-intent.
 * Minimal initial set: HOLD (in possession) and PRESS (out of possession).
 */
export const CPU_GAMER_INTENTS = {
  HOLD:  { id: 'HOLD',  code: 'H', label: 'Hold Possession' },
  PRESS: { id: 'PRESS', code: 'P', label: 'Immediate Press' }
};

/**
 * Canonical low-level execution FSM states for cpu-gamer-actuator.
 */
export const CPU_GAMER_ACTUATOR_STATES = {
  RECEIVE: { id: 'RECEIVE', code: 'Rc', label: 'Receive Ball' },
  EVADE:   { id: 'EVADE',   code: 'Ev', label: 'Evade Pressure' },
  PASS:    { id: 'PASS',    code: 'Pa', label: 'Pass' },
  SWITCH:  { id: 'SWITCH',  code: 'Sw', label: 'Switch Defender' },
  CHASE:   { id: 'CHASE',   code: 'Ch', label: 'Chase Ball' }
};

function wrapCpuAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Computes cpu-gamer-actuator decision frequency f_act(S) in Hz linearly from
 * CPU skill S in [1..5] (1★ -> actuatorFreqMinFactor * maxHz, 5★ -> maxHz).
 */
export function computeCpuGamerActuatorFreqHz(skillRating = Config.cpuGamer?.defaultSkill ?? 3) {
  const cCfg = Config.cpuGamer || {};
  const maxHz = Math.max(0.5, cCfg.actuatorFreqMaxHz ?? 6.0);
  const minFactor = Math.max(0.05, Math.min(1.0, cCfg.actuatorFreqMinFactor ?? 0.25));
  const clamped = Math.max(1, Math.min(5, Math.round(Number(skillRating) || 3)));
  const u = (clamped - 1) / 4;
  return Math.max(0.25, maxHz * (minFactor + u * (1.0 - minFactor)));
}

/**
 * Estimates the earliest meeting point along a decelerating free-ball rolling path
 * for a player moving at `runnerSpeed` (m/s).
 */
function estimateBallMeetingPoint(playerPos, ballPos, ballVel, runnerSpeed, halfL, halfW) {
  const bx = ballPos?.x || 0;
  const bz = ballPos?.z || 0;
  const vx = ballVel?.x || 0;
  const vz = ballVel?.z || 0;
  const speed = Math.hypot(vx, vz);

  if (speed < 0.45) {
    return { x: bx, z: bz };
  }

  const dirX = vx / speed;
  const dirZ = vz / speed;
  const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 4.0);
  const stopTime = speed / aRoll;
  const runV = Math.max(2.5, runnerSpeed || 5.25);

  let best = { x: bx, z: bz };
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const t = (stopTime * i) / steps;
    const s = speed * t - 0.5 * aRoll * t * t;
    const qx = Math.max(-halfL + 0.8, Math.min(halfL - 0.8, bx + dirX * s));
    const qz = Math.max(-halfW + 0.8, Math.min(halfW - 0.8, bz + dirZ * s));
    best = { x: qx, z: qz };
    const dist = Math.hypot(qx - playerPos.x, qz - playerPos.z);
    if (dist / runV <= t + 0.12) {
      return best;
    }
  }
  return best;
}

/**
 * Selects the best of 5 quantized pass charge levels ('veryShort' | 'short' | 'med' | 'long' | 'veryLong')
 * whose estimated low-pass travel distance best matches `targetDist` (m).
 */
function selectQuantizedPassLevel(targetDist) {
  const cCfg = Config.cpuGamer || {};
  const pCfg = Config.player || {};
  const levels = cCfg.passChargeLevels || {
    veryShort: 0.08,
    short: 0.20,
    med: 0.36,
    long: 0.56,
    veryLong: 0.82
  };
  const minSpeed = pCfg.passMinSpeed ?? 6.5;
  const maxSpeed = pCfg.passMaxSpeed ?? 22.0;

  // Aim slightly past the receiver (~1.12x) so ground passes arrive briskly
  const desiredDist = Math.max(2.5, targetDist * 1.12);
  let bestKey = 'veryShort';
  let bestCharge = levels.veryShort ?? 0.08;
  let bestErr = Infinity;

  for (const [key, charge] of Object.entries(levels)) {
    const speed = minSpeed + charge * (maxSpeed - minSpeed);
    const estDist = estimatePassDistance(speed, 0.02).totalDist;
    const err = Math.abs(estDist - desiredDist);
    if (err < bestErr) {
      bestErr = err;
      bestKey = key;
      bestCharge = charge;
    }
  }

  const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.375);
  return {
    level: bestKey,
    charge: bestCharge,
    durationSec: bestCharge * chargeDur
  };
}

/**
 * Computes minimum perpendicular distance from any opponent to the pass segment A->B
 * (considering opponents projecting between 12% and 106% of segment length).
 */
function computePassLaneClearance(ax, az, bx, bz, opponents) {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len <= 1e-4) return 0;
  const ux = dx / len;
  const uz = dz / len;

  let minClearance = Infinity;
  for (const opp of opponents) {
    const ox = opp.x - ax;
    const oz = opp.z - az;
    const proj = ox * ux + oz * uz;
    if (proj < len * 0.12 || proj > len * 1.06) continue;
    const perp = Math.abs(ox * (-uz) + oz * ux);
    if (perp < minClearance) minClearance = perp;
  }
  return minClearance;
}

/**
 * Level 1: High-level strategic FSM (`cpu-gamer-intent`).
 * Runs at low frequency f_intent <= f_act.
 * Minimal set: HOLD (team has possession) <-> PRESS (team does not have possession).
 */
export class CpuGamerIntent {
  constructor() {
    this.state = CPU_GAMER_INTENTS.PRESS.id;
  }

  get stateCode() {
    return CPU_GAMER_INTENTS[this.state]?.code || 'P';
  }

  reset(initialHasPossession = false) {
    this.state = initialHasPossession
      ? CPU_GAMER_INTENTS.HOLD.id
      : CPU_GAMER_INTENTS.PRESS.id;
  }

  observeAndDecide(obs) {
    this.state = obs.hasTeamPossession
      ? CPU_GAMER_INTENTS.HOLD.id
      : CPU_GAMER_INTENTS.PRESS.id;
    return this.state;
  }
}

/**
 * Level 2: Low-level execution FSM (`cpu-gamer-actuator`).
 * Runs at CPU skill-scaled frequency f_act(skill).
 * Translates the active intent + field observations into discrete/parameterized commands
 * for `cpu-gamer-presser` (direction, sprint, switch tap D, or quantized button press A/B).
 */
export class CpuGamerActuator {
  constructor() {
    this.state = CPU_GAMER_ACTUATOR_STATES.CHASE.id;
    this.passTargetId = null;
    this.passCooldownRemaining = 0;
    this.switchCooldownRemaining = 0;
    this.possessionHoldElapsed = 0;
    this._wasCarrier = false;
  }

  get stateCode() {
    return CPU_GAMER_ACTUATOR_STATES[this.state]?.code || 'Ch';
  }

  reset() {
    this.state = CPU_GAMER_ACTUATOR_STATES.CHASE.id;
    this.passTargetId = null;
    this.passCooldownRemaining = 0;
    this.switchCooldownRemaining = 0;
    this.possessionHoldElapsed = 0;
    this._wasCarrier = false;
  }

  tickTimers(dt, activeHasBall) {
    if (dt <= 0) return;
    if (this.passCooldownRemaining > 0) {
      this.passCooldownRemaining = Math.max(0, this.passCooldownRemaining - dt);
    }
    if (this.switchCooldownRemaining > 0) {
      this.switchCooldownRemaining = Math.max(0, this.switchCooldownRemaining - dt);
    }
    if (activeHasBall) {
      if (!this._wasCarrier) {
        this.possessionHoldElapsed = 0;
        const cd = Config.cpuGamer?.holdPassCooldown ?? 0.65;
        this.passCooldownRemaining = Math.max(this.passCooldownRemaining, cd * 0.65);
      } else {
        this.possessionHoldElapsed += dt;
      }
    } else {
      this.possessionHoldElapsed = 0;
      this.passTargetId = null;
    }
    this._wasCarrier = Boolean(activeHasBall);
  }

  #findBestHoldPassTarget(obs, halfL, halfW) {
    const cCfg = Config.cpuGamer || {};
    const maxDist = Math.max(5.0, cCfg.holdPassMaxDist ?? 26.0);
    const minClearance = Math.max(0.5, cCfg.holdPassLaneClearance ?? 1.8);
    const active = obs.activePlayer;
    if (!active) return null;

    let best = null;
    for (const tm of obs.teammates) {
      if (tm.id === active.id) continue;
      const rawDx = tm.x - active.x;
      const rawDz = tm.z - active.z;
      const rawDist = Math.hypot(rawDx, rawDz);
      if (rawDist < 3.0 || rawDist > maxDist) continue;

      // Predict teammate's near-future position from observable velocity (vx, vz) only (no offball target peeking)
      const estBallAvgSpeed = Math.max(7.5, Math.min(16.0, 6.8 + rawDist * 0.42));
      const leadTime = Math.min(0.55, 0.18 + (rawDist / estBallAvgSpeed) * 0.55);
      const leadX = Math.max(-halfL + 1.5, Math.min(halfL - 1.5, tm.x + (tm.vx || 0) * leadTime));
      const leadZ = Math.max(-halfW + 1.5, Math.min(halfW - 1.5, tm.z + (tm.vz || 0) * leadTime));

      const dx = leadX - active.x;
      const dz = leadZ - active.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.8 || dist > maxDist + 3.0) continue;

      const laneClear = computePassLaneClearance(active.x, active.z, leadX, leadZ, obs.opponents);
      if (laneClear < minClearance) continue;

      // Nearest opponent to predicted reception point (safety of receiver)
      let recSpace = 20.0;
      for (const opp of obs.opponents) {
        const d = Math.hypot(opp.x - leadX, opp.z - leadZ);
        if (d < recSpace) recSpace = d;
      }
      if (recSpace < 1.5) continue;

      // Prefer sweet-spot distance (~11 m), open lane, open receiver, and outfield over GK
      const distPenalty = Math.abs(dist - 11.0) / 14.0;
      const laneBonus = Math.min(1.5, (laneClear - minClearance) * 0.25);
      const spaceBonus = Math.min(1.5, recSpace * 0.20);
      const gkPenalty = tm.isGk ? 1.25 : 0.0;
      // Bonus if already nearly facing the target (faster, cleaner pass release)
      const aimAngle = Math.atan2(dx, dz);
      const turnPenalty = Math.abs(wrapCpuAngle(aimAngle - active.heading)) * 0.28;

      const score = laneBonus + spaceBonus - distPenalty - gkPenalty - turnPenalty;
      if (!best || score > best.score) {
        best = { tm, leadX, leadZ, dx, dz, dist, aimAngle, score };
      }
    }
    return best;
  }

  #computeEvadeCommand(obs, halfL, halfW) {
    const cCfg = Config.cpuGamer || {};
    const evadeRadius = Math.max(2.0, cCfg.holdEvadeMinDist ?? 9.0);
    const active = obs.activePlayer;

    let rx = 0;
    let rz = 0;
    let nearestOppDist = Infinity;

    for (const opp of obs.opponents) {
      const dx = active.x - opp.x;
      const dz = active.z - opp.z;
      const dist = Math.hypot(dx, dz);
      if (dist < nearestOppDist) nearestOppDist = dist;
      if (dist > 1e-4 && dist < evadeRadius) {
        const weight = Math.pow((evadeRadius - dist) / evadeRadius, 1.5);
        rx += (dx / dist) * weight;
        rz += (dz / dist) * weight;
      }
    }

    // Soft inward pitch-boundary margin so carrier never dribbles into touchlines/corners
    const margin = 5.5;
    if (active.x > halfL - margin) rx -= ((active.x - (halfL - margin)) / margin) * 1.6;
    if (active.x < -halfL + margin) rx += (((-halfL + margin) - active.x) / margin) * 1.6;
    if (active.z > halfW - margin) rz -= ((active.z - (halfW - margin)) / margin) * 1.6;
    if (active.z < -halfW + margin) rz += (((-halfW + margin) - active.z) / margin) * 1.6;

    // Subtle bias toward open midfield when not strongly pushed, avoiding own goal mouth
    const ownGoalX = -obs.teamSide * halfL;
    if (Math.abs(active.x - ownGoalX) < 12.0) {
      rx += obs.teamSide * 0.45;
    }

    const rLen = Math.hypot(rx, rz);
    if (rLen < 0.08 && nearestOppDist > evadeRadius) {
      return { moveX: 0, moveZ: 0, hasMove: false, sprint: false, switchTap: false, press: null };
    }

    let dirX;
    let dirZ;
    if (rLen >= 0.08) {
      dirX = rx / rLen;
      dirZ = rz / rLen;
    } else {
      dirX = Math.sin(active.heading);
      dirZ = Math.cos(active.heading);
    }

    const targetHeading = Math.atan2(dirX, dirZ);
    const headingErr = Math.abs(wrapCpuAngle(targetHeading - active.heading));
    // Allow sprinting away under real pressure so carriers naturally run (Rb) as well as walk (Wb)
    const sprint = nearestOppDist < 5.5 && headingErr <= (Math.PI * 0.28);

    return {
      moveX: dirX,
      moveZ: dirZ,
      hasMove: true,
      sprint,
      switchTap: false,
      press: null
    };
  }

  observeAndAct(intent, obs, presserBusy = false) {
    const active = obs.activePlayer;
    if (!active) {
      return { moveX: 0, moveZ: 0, hasMove: false, sprint: false, switchTap: false, press: null };
    }

    const halfL = (obs.fieldLength ?? Config.fullField.length) * 0.5;
    const halfW = (obs.fieldWidth ?? Config.fullField.width) * 0.5;
    const cCfg = Config.cpuGamer || {};

    // While presser is physically holding A/B, keep current pass/shoot state undisturbed
    if (presserBusy) {
      return null;
    }

    // =========================================================================
    // INTENT: HOLD (in possession)
    // =========================================================================
    if (intent === CPU_GAMER_INTENTS.HOLD.id) {
      // 1. Free ball in team possession (e.g. pass in flight -> receive!)
      if (!obs.activeHasBall) {
        this.state = CPU_GAMER_ACTUATOR_STATES.RECEIVE.id;
        this.passTargetId = null;
        const meet = estimateBallMeetingPoint(
          active,
          obs.ballPos,
          obs.ballVel,
          active.sprintSpeed,
          halfL,
          halfW
        );
        const dx = meet.x - active.x;
        const dz = meet.z - active.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= 0.35) {
          return { moveX: 0, moveZ: 0, hasMove: false, sprint: false, switchTap: false, press: null };
        }
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const headingErr = Math.abs(wrapCpuAngle(Math.atan2(dirX, dirZ) - active.heading));
        return {
          moveX: dirX,
          moveZ: dirZ,
          hasMove: true,
          sprint: dist > 1.8 && headingErr <= (Math.PI * 0.28),
          switchTap: false,
          press: null
        };
      }

      // 2. Active player has ball -> decide PASS vs EVADE
      let nearestOppDist = Infinity;
      for (const opp of obs.opponents) {
        const d = Math.hypot(opp.x - active.x, opp.z - active.z);
        if (d < nearestOppDist) nearestOppDist = d;
      }

      const pressureDist = Math.max(1.0, cCfg.holdPassPressureDist ?? 8.5);
      const wantsCirculationPass = this.possessionHoldElapsed >= 1.2;
      const underPressure = nearestOppDist <= pressureDist;
      const canPassNow = this.passCooldownRemaining <= 0;

      if (canPassNow && (underPressure || wantsCirculationPass || this.state === CPU_GAMER_ACTUATOR_STATES.PASS.id)) {
        const bestTarget = this.#findBestHoldPassTarget(obs, halfL, halfW);
        if (bestTarget) {
          this.state = CPU_GAMER_ACTUATOR_STATES.PASS.id;
          this.passTargetId = bestTarget.tm.id;

          const dirX = bestTarget.dx / bestTarget.dist;
          const dirZ = bestTarget.dz / bestTarget.dist;
          const aimErr = Math.abs(wrapCpuAngle(bestTarget.aimAngle - active.heading));
          const maxPreTurnRad = (18 * Math.PI) / 180;
          const currentlySprinting = (active.speed || 0) > 3.2;
          const currentlyStanding = (active.speed || 0) < 0.35;

          // Turn cleanly within ±18 deg of receiver before pressing A (eliminates sin-clamp error & unintended loft)
          if (aimErr > maxPreTurnRad) {
            return {
              moveX: dirX,
              moveZ: dirZ,
              hasMove: true,
              sprint: currentlySprinting && aimErr <= (65 * Math.PI) / 180,
              switchTap: false,
              press: null
            };
          }

          // Quantized 5-level pass command -> preserve current gait (Sb, Wb, or Rb) through charge & release
          const quant = selectQuantizedPassLevel(bestTarget.dist);
          this.passCooldownRemaining = Math.max(0.15, cCfg.holdPassCooldown ?? 0.45);
          return {
            moveX: dirX,
            moveZ: dirZ,
            hasMove: !currentlyStanding,
            sprint: currentlySprinting,
            switchTap: false,
            press: {
              button: 'pass',
              level: quant.level,
              durationSec: quant.durationSec,
              aimX: dirX,
              aimZ: dirZ
            }
          };
        }
      }

      // 3. Fallback in HOLD: evade nearby pressure
      this.state = CPU_GAMER_ACTUATOR_STATES.EVADE.id;
      this.passTargetId = null;
      return this.#computeEvadeCommand(obs, halfL, halfW);
    }

    // =========================================================================
    // INTENT: PRESS (out of possession)
    // =========================================================================
    this.passTargetId = null;
    const chaseTarget = obs.ballCarrierPos
      ? { x: obs.ballCarrierPos.x, z: obs.ballCarrierPos.z }
      : estimateBallMeetingPoint(active, obs.ballPos, obs.ballVel, active.sprintSpeed, halfL, halfW);

    const activeDistToBall = Math.hypot(obs.ballPos.x - active.x, obs.ballPos.z - active.z);

    // 1. Check if a closer outfield teammate should take over via manual switch (D)
    const switchMargin = Math.max(0.5, cCfg.pressSwitchMargin ?? 2.5);
    if (!obs.teamHasBallControl && this.switchCooldownRemaining <= 0) {
      let closestDist = Infinity;
      let closestId = null;
      for (const tm of obs.teammates) {
        if (tm.isGk) continue;
        const d = Math.hypot(obs.ballPos.x - tm.x, obs.ballPos.z - tm.z);
        if (d < closestDist) {
          closestDist = d;
          closestId = tm.id;
        }
      }
      if (closestId && closestId !== active.id && (activeDistToBall - closestDist) >= switchMargin) {
        this.state = CPU_GAMER_ACTUATOR_STATES.SWITCH.id;
        this.switchCooldownRemaining = Math.max(0.2, cCfg.pressSwitchCooldown ?? 0.55);
        const dx = chaseTarget.x - active.x;
        const dz = chaseTarget.z - active.z;
        const dist = Math.hypot(dx, dz);
        return {
          moveX: dist > 0.2 ? dx / dist : 0,
          moveZ: dist > 0.2 ? dz / dist : 0,
          hasMove: dist > 0.2,
          sprint: false,
          switchTap: true,
          press: null
        };
      }
    }

    // 2. Chase opponent carrier (or free ball)
    this.state = CPU_GAMER_ACTUATOR_STATES.CHASE.id;
    const dx = chaseTarget.x - active.x;
    const dz = chaseTarget.z - active.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.35) {
      return { moveX: 0, moveZ: 0, hasMove: false, sprint: false, switchTap: false, press: null };
    }
    const dirX = dx / dist;
    const dirZ = dz / dist;
    const headingErr = Math.abs(wrapCpuAngle(Math.atan2(dirX, dirZ) - active.heading));
    const sprint = dist > 1.6 && headingErr <= (Math.PI * 0.28);

    return {
      moveX: dirX,
      moveZ: dirZ,
      hasMove: true,
      sprint,
      switchTap: false,
      press: null
    };
  }
}

/**
 * Level 3: Deterministic non-FSM button/timer driver (`cpu-gamer-presser`).
 * Runs at simulation frequency f_sim and converts discrete/parameterized commands from
 * `cpu-gamer-actuator` into exact `InputProvider`-compatible booleans & stick vectors:
 *   - ZOH on (moveX, moveZ, hasMove, sprint) between actuator ticks
 *   - Exact physical hold-and-release timer on A (pass) / B (shoot) — zero cheating
 *   - Single-frame edge impulse on D (switchPlayer)
 */
export class CpuGamerPresser {
  constructor() {
    this.reset();
  }

  reset() {
    this.holdMoveX = 0;
    this.holdMoveZ = 0;
    this.holdHasMove = false;
    this.holdSprint = false;
    this.activePress = null; // { button: 'pass'|'shoot', level, remainingSec, aimX, aimZ }
    this.pendingSwitchTap = false;
  }

  get isHoldingButton() {
    return this.activePress !== null;
  }

  cancelPress() {
    this.activePress = null;
  }

  applyCommand(cmd) {
    if (!cmd) return;
    this.holdMoveX = cmd.moveX || 0;
    this.holdMoveZ = cmd.moveZ || 0;
    this.holdHasMove = Boolean(cmd.hasMove);
    this.holdSprint = Boolean(cmd.sprint);
    if (cmd.switchTap) {
      this.pendingSwitchTap = true;
    }
    if (cmd.press && !this.activePress) {
      this.activePress = {
        button: cmd.press.button,
        level: cmd.press.level || 'short',
        remainingSec: Math.max(0.03, cmd.press.durationSec || 0.08),
        aimX: cmd.press.aimX ?? this.holdMoveX,
        aimZ: cmd.press.aimZ ?? this.holdMoveZ
      };
    }
  }

  step(dt, { canHoldKick = true } = {}) {
    const switchPlayer = this.pendingSwitchTap;
    this.pendingSwitchTap = false;

    if (this.activePress) {
      if (!canHoldKick) {
        this.activePress = null;
      } else {
        const btn = this.activePress.button;
        const aimX = this.activePress.aimX;
        const aimZ = this.activePress.aimZ;
        this.activePress.remainingSec -= Math.max(0, dt);
        if (this.activePress.remainingSec <= 0) {
          // Release button on this frame (PlayerController fires kick on pass/shoot falling edge)
          this.activePress = null;
          return {
            moveX: aimX,
            moveZ: aimZ,
            hasMove: true,
            pass: false,
            shoot: false,
            sprint: false,
            switchPlayer
          };
        }
        return {
          moveX: aimX,
          moveZ: aimZ,
          hasMove: true,
          pass: btn === 'pass',
          shoot: btn === 'shoot',
          sprint: false,
          switchPlayer
        };
      }
    }

    return {
      moveX: this.holdMoveX,
      moveZ: this.holdMoveZ,
      hasMove: this.holdHasMove,
      pass: false,
      shoot: false,
      sprint: this.holdSprint,
      switchPlayer
    };
  }
}

/**
 * Complete CPU team gamer (`cpu-gamer`) composing:
 *   1. `cpu-gamer-intent`   (high-level strategy FSM, slow cadence f_intent)
 *   2. `cpu-gamer-actuator` (low-level execution FSM, skill-scaled cadence f_act)
 *   3. `cpu-gamer-presser`  (non-FSM button/timer driver, simulation cadence f_sim)
 *
 * Emits the exact same InputProvider action space as `human-gamer`:
 *   { moveX, moveZ, hasMove, pass, shoot, sprint, switchPlayer }
 */
export class CpuGamer {
  constructor(skill = Config.cpuGamer?.defaultSkill ?? 3) {
    this.skill = Math.max(1, Math.min(5, Math.round(Number(skill) || 3)));
    this.intent = new CpuGamerIntent();
    this.actuator = new CpuGamerActuator();
    this.presser = new CpuGamerPresser();
    this._intentAccum = Infinity;
    this._actuatorAccum = Infinity;
  }

  setSkill(skill) {
    this.skill = Math.max(1, Math.min(5, Math.round(Number(skill) || 3)));
  }

  get intentState() {
    return this.intent.state;
  }

  get intentCode() {
    return this.intent.stateCode;
  }

  get actuatorState() {
    return this.actuator.state;
  }

  get actuatorCode() {
    return this.actuator.stateCode;
  }

  get statusCode() {
    return `${this.intentCode}·${this.actuatorCode}`;
  }

  reset(initialHasPossession = false) {
    this.intent.reset(initialHasPossession);
    this.actuator.reset();
    this.presser.reset();
    this._intentAccum = Infinity;
    this._actuatorAccum = Infinity;
  }

  step(dt, obs) {
    const actHz = computeCpuGamerActuatorFreqHz(this.skill);
    const intentHz = Math.min(actHz, Math.max(0.25, Config.cpuGamer?.intentFreqHz ?? 2.0));
    const intentPeriod = 1 / intentHz;
    const actPeriod = 1 / actHz;

    this.actuator.tickTimers(dt, Boolean(obs.activeHasBall));

    // 1. Update cpu-gamer-intent at f_intent <= f_act
    this._intentAccum += dt;
    if (this._intentAccum >= intentPeriod) {
      this._intentAccum = Number.isFinite(this._intentAccum)
        ? (this._intentAccum % intentPeriod)
        : 0;
      this.intent.observeAndDecide(obs);
    }

    // 2. Update cpu-gamer-actuator at f_act(skill)
    this._actuatorAccum += dt;
    if (this._actuatorAccum >= actPeriod) {
      this._actuatorAccum = Number.isFinite(this._actuatorAccum)
        ? (this._actuatorAccum % actPeriod)
        : 0;
      const cmd = this.actuator.observeAndAct(this.intent.state, obs, this.presser.isHoldingButton);
      if (cmd) {
        this.presser.applyCommand(cmd);
      }
    }

    // 3. Step cpu-gamer-presser at simulation frequency f_sim
    return this.presser.step(dt, { canHoldKick: Boolean(obs.activeHasBall) });
  }
}
