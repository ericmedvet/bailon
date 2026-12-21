import { TWO_PI } from './math.js';
import { Config } from './config.js';
import {
  getFormation,
  worldToTeamNormalized,
  teamNormalizedToWorld,
  evaluateRoleNormalizedTarget
} from './formations.js';

/**
 * Canonical finite-state machine states for offball-agent-planner.
 */
export const OFFBALL_PLANNER_STATES = {
  TARGET: { id: 'TARGET', code: 'T', label: 'Target' }
};

function wrapOffballAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Computes offball-agent-planner decision frequency f_plan(I) in Hz linearly from
 * Intelligence rating I in [1..5] (1★ -> plannerFreqMinFactor * maxHz, 5★ -> maxHz).
 */
export function computeOffballPlannerFreqHz(intelligenceRating = Config.sport?.defaultIntelligence ?? 3) {
  const oCfg = Config.offballAgent || {};
  const sCfg = Config.sport || {};
  const maxHz = Math.max(0.2, oCfg.plannerFreqMaxHz ?? 2.0);
  const minFactor = Math.max(0.05, Math.min(1.0, oCfg.plannerFreqMinFactor ?? 0.25));
  const minI = sCfg.minIntelligence ?? 1;
  const maxI = sCfg.maxIntelligence ?? 5;
  const clamped = Math.max(minI, Math.min(maxI, Number(intelligenceRating) || 3));
  const u = (clamped - minI) / Math.max(1, maxI - minI);
  return Math.max(0.1, maxHz * (minFactor + u * (1.0 - minFactor)));
}

/**
 * Tactical off-ball planner (offball-agent-planner).
 *
 * Operates exclusively in team-relative normalized pitch coordinates (u, v) in [-1, 1]^2:
 *   - Observation O_plan = { ballNorm: { u, v }, hasTeamPossession, formationId, roleCode }
 *   - Action      A_plan = { u, v } in [-1, 1]^2 (normalized target position p*)
 *
 * Currently implemented as a single-state FSM (state 'T': evaluate tactical formation law).
 */
export class OffballAgentPlanner {
  constructor() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
  }

  get stateCode() {
    return OFFBALL_PLANNER_STATES[this.state]?.code || 'T';
  }

  reset() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
  }

  observeAndPlan({ ballNorm, hasTeamPossession, formationId, roleCode }) {
    const formation = getFormation(formationId);
    const role = formation.roles.find((r) => r.code === roleCode) || formation.roles[0];
    return evaluateRoleNormalizedTarget(role, Boolean(hasTeamPossession), ballNorm);
  }
}

/**
 * Motor target-tracker (offball-agent-mover).
 *
 * Operates exclusively in team-relative normalized pitch coordinates (side-invariant):
 *   - Observation O_move = { targetNorm: { u, v }, selfNorm: { u, v }, selfHeadingNorm }
 *     (stamina intentionally excluded; obstacle positions deferred)
 *   - Action      A_move = { dirNorm: { u, v } | null, sprint: boolean }
 */
export class OffballAgentMover {
  constructor() {
    this.isMoving = false;
  }

  reset() {
    this.isMoving = false;
  }

  observeAndMove(
    { targetNorm, selfNorm, selfHeadingNorm },
    { fieldLength = Config.fullField.length, fieldWidth = Config.fullField.width } = {}
  ) {
    const oCfg = Config.offballAgent || {};
    const stopR = oCfg.arriveStopRadius ?? 0.45;
    const resumeR = Math.max(stopR + 0.05, oCfg.arriveResumeRadius ?? 0.95);

    // Metric vector in team-relative axes (+u = toward opponent goal, +v = toward team right touchline)
    const duMeters = (targetNorm.u - selfNorm.u) * (fieldLength * 0.5);
    const dvMeters = (targetNorm.v - selfNorm.v) * (fieldWidth * 0.5);
    const dist = Math.hypot(duMeters, dvMeters);

    if (this.isMoving) {
      if (dist <= stopR) this.isMoving = false;
    } else if (dist >= resumeR) {
      this.isMoving = true;
    }

    if (!this.isMoving || dist < 1e-4) {
      return { dirNorm: null, sprint: false };
    }

    const dirU = duMeters / dist;
    const dirV = dvMeters / dist;
    const desiredHeadingNorm = Math.atan2(dirU, dirV);
    const angleErrDeg = (Math.abs(wrapOffballAngle(desiredHeadingNorm - selfHeadingNorm)) * 180) / Math.PI;

    const sprintDist = oCfg.sprintDistanceThreshold ?? 5.5;
    const maxTurnDeg = oCfg.sprintMaxTurnAngleDeg ?? 75;
    const sprint = dist >= sprintDist && angleErrDeg <= maxTurnDeg;

    return {
      dirNorm: { u: dirU, v: dirV },
      sprint
    };
  }
}

/**
 * Composite per-player off-ball autonomous controller (offball-agent).
 *
 * Wraps an OffballAgentPlanner (cadence f_plan) and an OffballAgentMover (cadence f_move,
 * f_plan <= f_move <= f_sim) with Zero-Order Hold (ZOH) between ticks and handles the
 * simulator <-> team-normalized coordinate boundary so neither internal layer ever sees
 * world coordinates or pitch side.
 */
export class OffballAgent {
  constructor({ planner = new OffballAgentPlanner(), mover = new OffballAgentMover() } = {}) {
    this.planner = planner;
    this.mover = mover;

    this.targetNorm = { u: 0, v: 0 };
    this.targetWorld = { x: 0, z: 0 };
    this.heldAction = { dirNorm: null, sprint: false };

    this._plannerAccum = 0;
    this._moverAccum = 0;
    this._initialized = false;
  }

  get stateCode() {
    return this.planner.stateCode;
  }

  reset(
    initialTargetWorld = null,
    {
      teamSide = 1,
      intelligence = Config.sport?.defaultIntelligence ?? 3,
      fieldLength = Config.fullField.length,
      fieldWidth = Config.fullField.width
    } = {}
  ) {
    this.planner.reset();
    this.mover.reset();
    this.heldAction = { dirNorm: null, sprint: false };

    // Lightly stagger initial phase so all 22 agents do not tick planner/mover on the exact same frame
    const oCfg = Config.offballAgent || {};
    const pFreq = computeOffballPlannerFreqHz(intelligence);
    const mFreq = Math.max(pFreq, oCfg.moverFreqHz ?? 15.0);
    const pPeriod = 1 / pFreq;
    const mPeriod = 1 / mFreq;
    this._plannerAccum = Math.random() * pPeriod;
    this._moverAccum = Math.random() * mPeriod;

    if (initialTargetWorld) {
      this.targetWorld.x = initialTargetWorld.x;
      this.targetWorld.z = initialTargetWorld.z;
      this.targetNorm = worldToTeamNormalized(initialTargetWorld, teamSide, fieldLength, fieldWidth);
      this._initialized = true;
    } else {
      this._initialized = false;
    }
  }

  /**
   * Advances planner and mover clocks by `dt`, performs simulator <-> team-normalized transforms
   * at the boundary, and returns a standard PlayerController InputState (direction/idle + sprint).
   */
  stepWorld(dt, {
    worldPos,
    worldHeading,
    ballWorldPos,
    teamSide = 1,
    hasTeamPossession = false,
    formationId,
    roleCode,
    intelligence = Config.sport?.defaultIntelligence ?? 3,
    fieldLength = Config.fullField.length,
    fieldWidth = Config.fullField.width
  }) {
    const oCfg = Config.offballAgent || {};
    const plannerFreq = computeOffballPlannerFreqHz(intelligence);
    const moverFreq = Math.max(plannerFreq, oCfg.moverFreqHz ?? 15.0);
    const plannerPeriod = 1 / plannerFreq;
    const moverPeriod = 1 / moverFreq;

    const safeDt = Math.max(0, dt || 0);
    this._plannerAccum += safeDt;
    this._moverAccum += safeDt;

    // 1. Planner tick (lower frequency f_plan; ZOH holds targetNorm between ticks)
    if (!this._initialized || this._plannerAccum >= plannerPeriod) {
      this._plannerAccum = this._initialized ? (this._plannerAccum % plannerPeriod) : 0;
      const ballNorm = worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth);
      this.targetNorm = this.planner.observeAndPlan({
        ballNorm,
        hasTeamPossession,
        formationId,
        roleCode
      });
      const tw = teamNormalizedToWorld(this.targetNorm, teamSide, fieldLength, fieldWidth);
      this.targetWorld.x = tw.x;
      this.targetWorld.z = tw.z;
    }

    // 2. Mover tick (higher frequency f_move; ZOH holds heldAction between ticks)
    if (!this._initialized || this._moverAccum >= moverPeriod) {
      this._moverAccum = this._initialized ? (this._moverAccum % moverPeriod) : 0;
      const selfNorm = worldToTeamNormalized(worldPos, teamSide, fieldLength, fieldWidth);
      const selfHeadingNorm = teamSide >= 0
        ? wrapOffballAngle(worldHeading)
        : wrapOffballAngle(worldHeading + Math.PI);
      this.heldAction = this.mover.observeAndMove(
        {
          targetNorm: this.targetNorm,
          selfNorm,
          selfHeadingNorm
        },
        { fieldLength, fieldWidth }
      );
      this._initialized = true;
    }

    // 3. Transform team-normalized motor action (d, sprint) back to world InputState
    if (!this.heldAction.dirNorm) {
      return {
        moveX: 0,
        moveZ: 0,
        hasMove: false,
        pass: false,
        shoot: false,
        sprint: false
      };
    }

    return {
      moveX: teamSide * this.heldAction.dirNorm.u,
      moveZ: teamSide * this.heldAction.dirNorm.v,
      hasMove: true,
      pass: false,
      shoot: false,
      sprint: Boolean(this.heldAction.sprint)
    };
  }
}
