import { TWO_PI } from './math.js';
import { Config } from './config.js';
import { evaluateRoleWorldTarget } from './formations.js';

/**
 * Canonical finite-state machine states for the low-level off-ball agent (cpu-low).
 */
export const CPU_LOW_STATES = {
  REACH_TARGET: { id: 'REACH_TARGET', code: 'T', label: 'Reach Target' }
};

function wrapCpuLowAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Low-level per-player off-ball FSM controller (cpu-low).
 * Produces the exact same InputState structure as KeyboardInputProvider / GamepadInputProvider
 * so every CPU-controlled player flows through PlayerController and obeys Speed, Agility,
 * Stamina, and pose-transition constraints identically to a human player.
 */
export class CpuLowAgent {
  constructor({ teamId = 'A', teamSide = 1, role = null } = {}) {
    this.teamId = teamId;
    this.teamSide = teamSide;
    this.role = role;
    this.state = CPU_LOW_STATES.REACH_TARGET.id;
    this.targetPos = { x: 0, z: 0 };
    this.isMoving = false;
  }

  get stateCode() {
    return CPU_LOW_STATES[this.state]?.code || 'T';
  }

  setRole(role) {
    this.role = role;
  }

  reset(initialTarget = null) {
    this.state = CPU_LOW_STATES.REACH_TARGET.id;
    this.isMoving = false;
    if (initialTarget) {
      this.targetPos.x = initialTarget.x;
      this.targetPos.z = initialTarget.z;
    }
  }

  /**
   * Updates the FSM target from the formation law and computes an InputState for PlayerController.
   */
  computeInput({
    mannequin,
    playerController = null,
    hasTeamPossession = false,
    ballWorldPos = { x: 0, z: 0 },
    fieldLength = Config.fullField.length,
    fieldWidth = Config.fullField.width
  }) {
    if (!this.role || !mannequin) {
      return { moveX: 0, moveZ: 0, hasMove: false, pass: false, shoot: false, sprint: false };
    }

    // 1. Update tactical target position from the 4-factor formation law
    const nextTarget = evaluateRoleWorldTarget({
      role: this.role,
      teamSide: this.teamSide,
      hasTeamPossession,
      ballWorldPos,
      fieldLength,
      fieldWidth
    });
    this.targetPos.x = nextTarget.x;
    this.targetPos.z = nextTarget.z;

    // 2. Execute current FSM state (currently REACH_TARGET)
    const cCfg = Config.cpuLow || {};
    const stopR = cCfg.arriveStopRadius ?? 0.45;
    const resumeR = Math.max(stopR + 0.05, cCfg.arriveResumeRadius ?? 0.95);

    const dx = this.targetPos.x - mannequin.rootPosition.x;
    const dz = this.targetPos.z - mannequin.rootPosition.z;
    const dist = Math.hypot(dx, dz);

    if (this.isMoving) {
      if (dist <= stopR) this.isMoving = false;
    } else if (dist >= resumeR) {
      this.isMoving = true;
    }

    if (!this.isMoving || dist < 1e-4) {
      // Face the ball smoothly while standing in S at the target
      const bdx = ballWorldPos.x - mannequin.rootPosition.x;
      const bdz = ballWorldPos.z - mannequin.rootPosition.z;
      const faceHeading = Math.hypot(bdx, bdz) > 0.25
        ? Math.atan2(bdx, bdz)
        : (this.teamSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);

      return {
        moveX: 0,
        moveZ: 0,
        hasMove: false,
        faceHeading,
        pass: false,
        shoot: false,
        sprint: false
      };
    }

    const ux = dx / dist;
    const uz = dz / dist;
    const targetHeading = Math.atan2(ux, uz);
    const angleErrDeg = (Math.abs(wrapCpuLowAngle(targetHeading - mannequin.heading)) * 180) / Math.PI;

    const sprintDist = cCfg.sprintDistanceThreshold ?? 5.5;
    const staminaReserve = cCfg.sprintStaminaReserve ?? 0.25;
    const maxTurnDeg = cCfg.sprintMaxTurnAngleDeg ?? 75;

    const staminaOk = playerController
      ? (!playerController.isExhausted && playerController.stamina >= staminaReserve)
      : true;
    const wantsSprint = dist >= sprintDist && staminaOk && angleErrDeg <= maxTurnDeg;

    return {
      moveX: ux,
      moveZ: uz,
      hasMove: true,
      pass: false,
      shoot: false,
      sprint: wantsSprint
    };
  }
}
