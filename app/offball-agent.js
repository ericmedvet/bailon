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
  TARGET:    { id: 'TARGET',    code: 'T', label: 'Target' },
  BLOCK:     { id: 'BLOCK',     code: 'B', label: 'Block Opponent' },
  INTERCEPT: { id: 'INTERCEPT', code: 'I', label: 'Intercept Ball' }
};

function wrapOffballAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function clampNormCoord(v) {
  return Math.max(-1, Math.min(1, v));
}

function computeRayPitchExit(u0, v0, dirU, dirV, halfL, halfW) {
  let sMax = Infinity;
  if (Math.abs(dirU) > 1e-6) {
    const boundU = dirU > 0 ? halfL : -halfL;
    const su = (boundU - u0) / dirU;
    if (su >= 0 && su < sMax) sMax = su;
  }
  if (Math.abs(dirV) > 1e-6) {
    const boundV = dirV > 0 ? halfW : -halfW;
    const sv = (boundV - v0) / dirV;
    if (sv >= 0 && sv < sMax) sMax = sv;
  }
  return Number.isFinite(sMax) ? Math.max(0, sMax) : 0;
}

function computeNearestOpponentRayHit(u0, v0, dirU, dirV, opponents, receiverR, halfL, halfW) {
  let bestS = Infinity;
  const rSq = receiverR * receiverR;
  for (const opp of opponents) {
    const cu = opp.posNorm.u * halfL;
    const cv = opp.posNorm.v * halfW;
    const ox = cu - u0;
    const oz = cv - v0;
    const proj = ox * dirU + oz * dirV;
    if (proj <= 0) continue;
    const dSq = ox * ox + oz * oz;
    const perpSq = dSq - proj * proj;
    if (perpSq > rSq) continue;
    const halfChord = Math.sqrt(Math.max(0, rSq - perpSq));
    const sEnter = proj - halfChord;
    // Ignore the kicker standing right at s = 0 inside their own receiver radius
    if (sEnter > 0.25 && sEnter < bestS) {
      bestS = sEnter;
    }
  }
  return bestS;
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
 *   - Observation O_plan = {
 *       ballNorm: { u, v },
 *       ballVelNorm: { u, v },        // horizontal velocity (m/s) along team (+u, +v) axes
 *       hasTeamPossession: boolean,
 *       ballCarrierNorm: { u, v } | null,
 *       formationId: string,
 *       roleCode: string,
 *       isGk: boolean,
 *       selfId: string,
 *       selfNorm: { u, v },
 *       teammates: [{ id, posNorm, isGk, sprintSpeed }],
 *       opponents: [{ id, posNorm, isGk }]
 *     }
 *   - Action A_plan = { targetNorm: { u, v }, urgent: boolean }
 *     (normalized target position p* in [-1, 1]^2 + binary urgency flag: false in T, true in B/I)
 *
 * Finite-state machine with base state T (Target, urgent=false) and defensive states B
 * (Block opponent ball carrier, urgent=true) and I (Intercept free ball, urgent=true).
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

  observeAndPlan(
    {
      ballNorm,
      ballVelNorm = { u: 0, v: 0 },
      hasTeamPossession = false,
      ballCarrierNorm = null,
      formationId,
      roleCode,
      isGk = false,
      selfId = '',
      teammates = [],
      opponents = []
    },
    { fieldLength = Config.fullField.length, fieldWidth = Config.fullField.width } = {}
  ) {
    const formation = getFormation(formationId);
    const role = formation.roles.find((r) => r.code === roleCode) || formation.roles[0];
    const halfL = fieldLength * 0.5;
    const halfW = fieldWidth * 0.5;
    const oCfg = Config.offballAgent || {};

    // Goalkeepers and teams in possession always stay in base tactical state T (urgent = false)
    if (isGk || hasTeamPossession) {
      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      return {
        targetNorm: evaluateRoleNormalizedTarget(role, Boolean(hasTeamPossession), ballNorm),
        urgent: false
      };
    }

    const outfieldTeammates = teammates.filter((tm) => !tm.isGk);

    // -------------------------------------------------------------------------
    // Case 1: Opponent player holds the ball -> evaluate state B (Block, urgent = true)
    // -------------------------------------------------------------------------
    if (ballCarrierNorm !== null) {
      if (this.state === OFFBALL_PLANNER_STATES.INTERCEPT.id) {
        this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      }

      const cu = ballCarrierNorm.u * halfL;
      const cv = ballCarrierNorm.v * halfW;
      const ranked = outfieldTeammates
        .map((tm) => ({
          id: tm.id,
          dist: Math.hypot(tm.posNorm.u * halfL - cu, tm.posNorm.v * halfW - cv)
        }))
        .sort((a, b) => (a.dist - b.dist) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

      const myRank = ranked.findIndex((entry) => entry.id === selfId) + 1; // 1-indexed (0 if not found)
      const pressCount = Math.max(1, Math.round(oCfg.blockPressCount ?? 1));
      const exitRank = pressCount + 1;

      if (this.state === OFFBALL_PLANNER_STATES.BLOCK.id) {
        if (myRank === 0 || myRank > exitRank) {
          this.state = OFFBALL_PLANNER_STATES.TARGET.id;
        }
      } else if (myRank > 0 && myRank <= pressCount) {
        this.state = OFFBALL_PLANNER_STATES.BLOCK.id;
      }

      if (this.state === OFFBALL_PLANNER_STATES.BLOCK.id) {
        return {
          targetNorm: {
            u: clampNormCoord(ballCarrierNorm.u),
            v: clampNormCoord(ballCarrierNorm.v)
          },
          urgent: true
        };
      }

      return {
        targetNorm: evaluateRoleNormalizedTarget(role, false, ballNorm),
        urgent: false
      };
    }

    // -------------------------------------------------------------------------
    // Case 2: Ball is free (ballCarrierNorm === null) -> evaluate state I (Intercept, urgent = true)
    // -------------------------------------------------------------------------
    if (this.state === OFFBALL_PLANNER_STATES.BLOCK.id) {
      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    }

    const b0u = ballNorm.u * halfL;
    const b0v = ballNorm.v * halfW;
    const vU = ballVelNorm?.u || 0;
    const vV = ballVelNorm?.v || 0;
    const vMag = Math.hypot(vU, vV);

    let dirU = 1;
    let dirV = 0;
    let segLen = 0;

    if (vMag >= 0.5) {
      dirU = vU / vMag;
      dirV = vV / vMag;
      const receiverR = Math.max(0.5, oCfg.interceptReceiverRadius ?? 2.0);
      const sOpp = computeNearestOpponentRayHit(b0u, b0v, dirU, dirV, opponents, receiverR, halfL, halfW);
      const sPitch = computeRayPitchExit(b0u, b0v, dirU, dirV, halfL, halfW);
      const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 4.0);
      const sStop = (vMag * vMag) / (2 * aRoll);
      segLen = Number.isFinite(sOpp) ? Math.min(sOpp, sPitch) : Math.min(sPitch, sStop);
    }

    let bestReachable = null;
    for (const tm of outfieldTeammates) {
      const pu = tm.posNorm.u * halfL;
      const pv = tm.posNorm.v * halfW;
      const sProj = segLen > 0
        ? Math.max(0, Math.min(segLen, (pu - b0u) * dirU + (pv - b0v) * dirV))
        : 0;
      const qu = b0u + sProj * dirU;
      const qv = b0v + sProj * dirV;
      const dist = Math.hypot(pu - qu, pv - qv);
      const sprintSpeed = Math.max(1.0, tm.sprintSpeed || Config.poses.running.translationalSpeed || 5.25);

      const tPlayer = dist / sprintSpeed;
      const tBall = vMag < 0.5 ? Infinity : (sProj / vMag);
      if (tPlayer <= tBall) {
        if (
          !bestReachable ||
          dist < bestReachable.dist - 1e-6 ||
          (Math.abs(dist - bestReachable.dist) <= 1e-6 && tm.id < bestReachable.id)
        ) {
          bestReachable = { id: tm.id, dist, qu, qv };
        }
      }
    }

    if (bestReachable && bestReachable.id === selfId) {
      this.state = OFFBALL_PLANNER_STATES.INTERCEPT.id;
      return {
        targetNorm: {
          u: clampNormCoord(bestReachable.qu / halfL),
          v: clampNormCoord(bestReachable.qv / halfW)
        },
        urgent: true
      };
    }

    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    return {
      targetNorm: evaluateRoleNormalizedTarget(role, false, ballNorm),
      urgent: false
    };
  }
}

/**
 * Motor target-tracker (offball-agent-mover).
 *
 * Operates exclusively in team-relative normalized pitch coordinates (side-invariant):
 *   - Observation O_move = { targetNorm: { u, v }, urgent: boolean, selfNorm: { u, v }, selfHeadingNorm }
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
    { targetNorm, urgent = false, selfNorm, selfHeadingNorm },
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

    const sprintDist = oCfg.sprintDistanceThreshold ?? 2.0;
    const maxTurnDeg = oCfg.sprintMaxTurnAngleDeg ?? 45;
    // Always walk while turning past maxTurnDeg (prevents tight-radius orbiting even when urgent);
    // urgent actions (B, I) bypass only the sprintDistanceThreshold once aligned.
    const sprint = angleErrDeg <= maxTurnDeg && (Boolean(urgent) || dist >= sprintDist);

    return {
      dirNorm: { u: dirU, v: dirV },
      sprint
    };
  }
}

/**
 * Composite per-player off-ball autonomous controller (offball-agent).
 *
 * Wraps an OffballAgentPlanner (cadence f_plan(I)) and an OffballAgentMover (cadence f_move,
 * f_plan <= f_move <= f_sim) with Zero-Order Hold (ZOH) between ticks and handles the
 * simulator <-> team-normalized coordinate boundary so neither internal layer ever sees
 * world coordinates or pitch side.
 */
export class OffballAgent {
  constructor({ planner = new OffballAgentPlanner(), mover = new OffballAgentMover() } = {}) {
    this.planner = planner;
    this.mover = mover;

    this.targetNorm = { u: 0, v: 0 };
    this.targetUrgent = false;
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
    this.targetUrgent = false;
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
    ballVelWorld = { x: 0, z: 0 },
    ballCarrierWorldPos = null,
    teamSide = 1,
    hasTeamPossession = false,
    formationId,
    roleCode,
    isGk = false,
    selfId = '',
    teammatesWorld = [],
    opponentsWorld = [],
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

    // 1. Planner tick (lower frequency f_plan(I); ZOH holds targetNorm between ticks)
    if (!this._initialized || this._plannerAccum >= plannerPeriod) {
      this._plannerAccum = this._initialized ? (this._plannerAccum % plannerPeriod) : 0;
      const ballNorm = worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth);
      const ballVelNorm = {
        u: teamSide * (ballVelWorld?.x || 0),
        v: teamSide * (ballVelWorld?.z || 0)
      };
      const ballCarrierNorm = ballCarrierWorldPos
        ? worldToTeamNormalized(ballCarrierWorldPos, teamSide, fieldLength, fieldWidth)
        : null;
      const selfNorm = worldToTeamNormalized(worldPos, teamSide, fieldLength, fieldWidth);

      const teammates = teammatesWorld.map((tm) => ({
        id: tm.id,
        posNorm: worldToTeamNormalized(tm.worldPos, teamSide, fieldLength, fieldWidth),
        isGk: Boolean(tm.isGk),
        sprintSpeed: tm.sprintSpeed
      }));
      const opponents = opponentsWorld.map((opp) => ({
        id: opp.id,
        posNorm: worldToTeamNormalized(opp.worldPos, teamSide, fieldLength, fieldWidth),
        isGk: Boolean(opp.isGk)
      }));

      const plan = this.planner.observeAndPlan(
        {
          ballNorm,
          ballVelNorm,
          hasTeamPossession,
          ballCarrierNorm,
          formationId,
          roleCode,
          isGk,
          selfId,
          selfNorm,
          teammates,
          opponents
        },
        { fieldLength, fieldWidth }
      );
      this.targetNorm = plan.targetNorm;
      this.targetUrgent = Boolean(plan.urgent);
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
          urgent: this.targetUrgent,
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
