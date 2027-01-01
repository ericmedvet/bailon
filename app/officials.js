import { TWO_PI } from './math.js';
import { Config } from './config.js';
import { MATCH_PHASES, RESTART_TYPES } from './match-rules.js';

function wrapOfficialAngleRad(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function clampOfficialVal(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function getOfficialSprintSpeed(mannequin) {
  const baseRun = Config.poses?.running?.translationalSpeed ?? 6.8;
  const speedIdx = Math.max(0, Math.min(4, Math.round((mannequin?.speed ?? 3) - 1)));
  const mult = Config.player?.runSpeedMultipliers?.[speedIdx] ?? 1.0;
  return baseRun * mult;
}

/**
 * Canonical FSM states for the main Referee (`RefereePlanner`).
 */
export const REFEREE_STATES = {
  FOLLOW:    { id: 'FOLLOW',    code: 'F',  label: 'Follow Play' },
  FREE_KICK: { id: 'FREE_KICK', code: 'FK', label: 'Free Kick' },
  THROW_IN:  { id: 'THROW_IN',  code: 'TI', label: 'Throw-In' },
  CORNER:    { id: 'CORNER',    code: 'CK', label: 'Corner Kick' },
  GOAL_KICK: { id: 'GOAL_KICK', code: 'GK', label: 'Goal Kick' },
  PENALTY:   { id: 'PENALTY',   code: 'PK', label: 'Penalty Kick' },
  KICKOFF:   { id: 'KICKOFF',   code: 'KO', label: 'Kickoff' }
};

/**
 * Canonical FSM states for Assistant Referees / Linesmen (`LinesmanPlanner`).
 */
export const LINESMAN_STATES = {
  FOLLOW:    { id: 'FOLLOW',    code: 'F',  label: 'Follow Last Defender' },
  KICKOFF:   { id: 'KICKOFF',   code: 'KO', label: 'Goal / Kickoff Run' },
  THROW_IN:  { id: 'THROW_IN',  code: 'TI', label: 'Signal Throw-In' },
  CORNER:    { id: 'CORNER',    code: 'CK', label: 'Signal Corner' },
  GOAL_KICK: { id: 'GOAL_KICK', code: 'GK', label: 'Signal Goal Kick' },
  PENALTY:   { id: 'PENALTY',   code: 'PK', label: 'Penalty Watch' },
  FREE_KICK: { id: 'FREE_KICK', code: 'FK', label: 'Free Kick Watch' }
};

// ============================================================================
// Referee Curved Diagonal Geometry
// Connects near-left corner (-X, +Z) to far-right corner (+X, -Z) along two
// smooth quadratic Bezier arcs bowing around the 9.15 m center circle:
//   - 'far'  arc (bowed toward -Z, away from camera) when advancing right (+X)
//   - 'near' arc (bowed toward +Z, toward camera)   when returning left (-X)
// ============================================================================

const REF_ARC_APEX_OFFSET = 12.0; // m from center (0,0), cleanly clearing the 9.15 m center circle

export function getRefereeArcControlPoints(arcName = 'far', fieldLength = 105, fieldWidth = 68) {
  const halfL = fieldLength * 0.5;
  const halfW = fieldWidth * 0.5;
  // Diagonal runs between opposite inner penalty-box corners (16.5 m depth x 20.16 m half-width):
  // near-left box corner (-X, +Z) to far-right box corner (+X, -Z) so referee stays tight with play.
  const boxX = Math.max(8.0, halfL - 16.5);
  const boxZ = Math.min(20.16, Math.max(10.5, halfW - 2.0));
  const p0 = { x: -boxX, z: +boxZ }; // near-left penalty-box corner (camera side +Z)
  const p2 = { x: +boxX, z: -boxZ }; // far-right penalty-box corner (far side -Z)

  const dx = p2.x - p0.x;
  const dz = p2.z - p0.z;
  const len = Math.hypot(dx, dz) || 1;
  // Unit normal pointing toward far side (-Z): (dz/len, -dx/len) has z-component = -dx/len < 0
  const nFarX = dz / len;
  const nFarZ = -dx / len;
  const sign = arcName === 'near' ? -1 : 1;
  // Quadratic Bezier midpoint at s=0.5 is 0.5 * P1 (since P0 + P2 = 0)
  const p1 = {
    x: sign * nFarX * (REF_ARC_APEX_OFFSET * 2),
    z: sign * nFarZ * (REF_ARC_APEX_OFFSET * 2)
  };
  return { p0, p1, p2 };
}

export function evaluateRefereeArcPoint(s, arcName = 'far', fieldLength = 105, fieldWidth = 68) {
  const t = clampOfficialVal(s, 0, 1);
  const u = 1 - t;
  const { p0, p1, p2 } = getRefereeArcControlPoints(arcName, fieldLength, fieldWidth);
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    z: u * u * p0.z + 2 * u * t * p1.z + t * t * p2.z
  };
}

/**
 * Finds the closest point on the chosen curved referee diagonal to `(px, pz)`.
 */
export function projectPointOntoRefereeArc(px, pz, arcName = 'far', fieldLength = 105, fieldWidth = 68) {
  const samples = 24;
  let bestS = 0.5;
  let bestDistSq = Infinity;
  let bestPt = null;

  for (let i = 0; i <= samples; i++) {
    const s = i / samples;
    const pt = evaluateRefereeArcPoint(s, arcName, fieldLength, fieldWidth);
    const dSq = (pt.x - px) * (pt.x - px) + (pt.z - pz) * (pt.z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestS = s;
      bestPt = pt;
    }
  }

  // Two local refinement sweeps
  let step = 1 / samples;
  for (let iter = 0; iter < 3; iter++) {
    step *= 0.4;
    for (const candS of [clampOfficialVal(bestS - step, 0, 1), clampOfficialVal(bestS + step, 0, 1)]) {
      const pt = evaluateRefereeArcPoint(candS, arcName, fieldLength, fieldWidth);
      const dSq = (pt.x - px) * (pt.x - px) + (pt.z - pz) * (pt.z - pz);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestS = candS;
        bestPt = pt;
      }
    }
  }

  return { x: bestPt.x, z: bestPt.z, s: bestS, dist: Math.sqrt(bestDistSq) };
}

/**
 * Finds the point within `maxRadius` meters of `(rx, rz)` that is closest to the specified
 * curved referee diagonal, maintaining a polite minimum clearance (`minClearance`) from the
 * restart spot itself and staying strictly inside pitch boundaries.
 */
export function findRefereeRestartTarget(
  rx,
  rz,
  maxRadius,
  arcName = 'far',
  fieldLength = 105,
  fieldWidth = 68,
  minClearance = 5.5
) {
  const halfL = fieldLength * 0.5;
  const halfW = fieldWidth * 0.5;
  const limX = halfL - 2.0;
  const limZ = halfW - 2.0;

  const proj = projectPointOntoRefereeArc(rx, rz, arcName, fieldLength, fieldWidth);
  let tx = proj.x;
  let tz = proj.z;
  const dx = tx - rx;
  const dz = tz - rz;
  const dist = Math.hypot(dx, dz);

  if (dist > maxRadius) {
    tx = rx + (dx / dist) * maxRadius;
    tz = rz + (dz / dist) * maxRadius;
  } else if (dist < minClearance) {
    // Arc passes right over the restart spot: slide along the arc away from center/spot to keep clean spacing
    const stepDir = proj.s > 0.5 ? -0.10 : 0.10;
    const shifted = evaluateRefereeArcPoint(clampOfficialVal(proj.s + stepDir, 0, 1), arcName, fieldLength, fieldWidth);
    const sdx = shifted.x - rx;
    const sdz = shifted.z - rz;
    const sLen = Math.hypot(sdx, sdz) || 1;
    tx = rx + (sdx / sLen) * minClearance;
    tz = rz + (sdz / sLen) * minClearance;
  }

  return {
    x: clampOfficialVal(tx, -limX, limX),
    z: clampOfficialVal(tz, -limZ, limZ)
  };
}

/**
 * Computes whether a team's attacking direction (`+X` for Team A, `-X` for Team B) lies to the
 * LEFT (`refereePointLeft`) or RIGHT (`refereePointRight`) of an official facing `(fx, fz)`.
 */
export function chooseLateralPointPose(facingRad, restartTeam) {
  const attX = restartTeam === 'A' ? 1 : -1;
  // Local +X (left arm) in world coordinates is (cos(facing), -sin(facing))
  const leftDot = Math.cos(facingRad) * attX;
  return leftDot >= 0 ? 'refereePointLeft' : 'refereePointRight';
}

// ============================================================================
// Referee Planner FSM
// ============================================================================

export class RefereePlanner {
  constructor() {
    this.reset();
  }

  reset(fieldLength = 105, fieldWidth = 68) {
    this.state = REFEREE_STATES.FOLLOW;
    this.activeArc = 'far';
    this.anchorBallX = 0;
    const startPt = evaluateRefereeArcPoint(0.5, 'far', fieldLength, fieldWidth);
    this.lockedTarget = { x: startPt.x, z: startPt.z };
    this.isSprinting = false;
    this.targetWorld = { x: startPt.x, z: startPt.z };
    this.facingDirWorld = { x: 0, z: 1 };
    this.urgent = false;
    this.idlePose = 'refereeStanding';
    this.pendingGesture = null;
    this._lastStoppageKey = null;
    this._stoppageElapsed = 0;
  }

  get stateCode() {
    return this.state.code;
  }

  /**
   * Triggers a play-on emphatic "NO" wave gesture (e.g. after a clean, non-foul tackle).
   */
  requestWaveNo() {
    if (this.state.id === 'FOLLOW') {
      this.pendingGesture = { variant: 'waveNo' };
    }
  }

  consumeGesture() {
    const g = this.pendingGesture;
    this.pendingGesture = null;
    return g;
  }

  observeAndPlan(obs, { fieldLength = 105, fieldWidth = 68, dt = 0.1 } = {}) {
    const halfL = fieldLength * 0.5;
    const bx = obs.ballPos?.x ?? 0;
    const bz = obs.ballPos?.z ?? 0;
    const sx = obs.selfPos?.x ?? 0;
    const sz = obs.selfPos?.z ?? 0;
    const phase = obs.matchPhase || MATCH_PHASES.LIVE;
    const restartType = obs.restartType || null;
    const restartTeam = obs.restartTeam || 'A';
    const restartPos = obs.restartPos || { x: bx, z: bz };

    // Arc selection with hysteresis: 'far' (-Z) when moving right (+X), 'near' (+Z) when returning left (-X)
    const arcSwitchHyst = 6.0;
    if (bx > this.anchorBallX + arcSwitchHyst) {
      this.activeArc = 'far';
      this.anchorBallX = bx;
    } else if (bx < this.anchorBallX - arcSwitchHyst) {
      this.activeArc = 'near';
      this.anchorBallX = bx;
    }

    // Track stoppage entry for one-shot signaling transitions
    const isStopped = phase !== MATCH_PHASES.LIVE;
    const stoppageKey = isStopped
      ? `${restartType}:${restartTeam}:${Math.round(restartPos.x)}:${Math.round(restartPos.z)}`
      : null;
    const enteredNewStoppage = Boolean(stoppageKey && stoppageKey !== this._lastStoppageKey);
    if (enteredNewStoppage) {
      this._lastStoppageKey = stoppageKey;
      this._stoppageElapsed = 0;
    } else if (isStopped) {
      this._stoppageElapsed += Math.max(0, dt || 0);
    } else {
      this._lastStoppageKey = null;
      this._stoppageElapsed = 0;
    }

    // Always prefer facing the ball (or restart spot during stoppages)
    const lookX = isStopped ? restartPos.x : bx;
    const lookZ = isStopped ? restartPos.z : bz;
    const ldx = lookX - sx;
    const ldz = lookZ - sz;
    const lLen = Math.hypot(ldx, ldz);
    const faceToBall = lLen > 0.25 ? { x: ldx / lLen, z: ldz / lLen } : this.facingDirWorld;

    // -------------------------------------------------------------------------
    // 1. LIVE PLAY -> FOLLOW
    // -------------------------------------------------------------------------
    if (!isStopped) {
      this.state = REFEREE_STATES.FOLLOW;
      this.idlePose = 'refereeStanding';

      const proj = projectPointOntoRefereeArc(bx, bz, this.activeArc, fieldLength, fieldWidth);
      let candX = proj.x;
      let candZ = proj.z;

      // Stay comfortably out of immediate ball/duel radius (~6.5 m) by sliding slightly along the arc
      const candBallDist = Math.hypot(candX - bx, candZ - bz);
      if (candBallDist < 6.5) {
        const shiftS = clampOfficialVal(proj.s + (proj.s > 0.5 ? -0.10 : 0.10), 0.02, 0.98);
        const shifted = evaluateRefereeArcPoint(shiftS, this.activeArc, fieldLength, fieldWidth);
        candX = shifted.x;
        candZ = shifted.z;
      }

      // Movement hysteresis: stay calmly at lockedTarget until arc target shifts >= 3.2 m
      // or the live ball comes too close (< 4.5 m) to the referee.
      const shiftDist = Math.hypot(candX - this.lockedTarget.x, candZ - this.lockedTarget.z);
      const selfBallDist = Math.hypot(bx - sx, bz - sz);
      if (shiftDist >= 3.2 || selfBallDist < 4.5) {
        this.lockedTarget = { x: candX, z: candZ };
      }

      this.targetWorld = { x: this.lockedTarget.x, z: this.lockedTarget.z };
      this.facingDirWorld = faceToBall;

      // Referee sprints when the ball is far away (>= 25 m, exit hysteresis <= 18 m)
      if (!this.isSprinting && selfBallDist >= 25.0) {
        this.isSprinting = true;
      } else if (this.isSprinting && selfBallDist <= 18.0) {
        this.isSprinting = false;
      }
      this.urgent = this.isSprinting;
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 2. STOPPAGE / RESTART STATES
    // -------------------------------------------------------------------------
    this.isSprinting = false;
    const distToBall = Math.hypot(restartPos.x - sx, restartPos.z - sz);
    this.urgent = distToBall >= 25.0;

    if (restartType === RESTART_TYPES.FREE_KICK) {
      this.state = REFEREE_STATES.FREE_KICK;
      this.targetWorld = findRefereeRestartTarget(restartPos.x, restartPos.z, 10.0, this.activeArc, fieldLength, fieldWidth);
      if (enteredNewStoppage) {
        this.pendingGesture = { variant: 'point' };
      }
      const attX = restartTeam === 'A' ? 1 : -1;
      const showSignal = phase !== MATCH_PHASES.RESTART_READY && this._stoppageElapsed < 3.4;
      if (showSignal) {
        this.idlePose = 'refereePointing';
        this.facingDirWorld = { x: attX, z: 0 };
      } else {
        this.idlePose = 'refereeStanding';
        this.facingDirWorld = faceToBall;
      }
      return this.getDecision();
    }

    if (restartType === RESTART_TYPES.THROW_IN) {
      this.state = REFEREE_STATES.THROW_IN;
      this.targetWorld = findRefereeRestartTarget(restartPos.x, restartPos.z, 20.0, this.activeArc, fieldLength, fieldWidth);
      this.facingDirWorld = faceToBall;
      const faceAngle = Math.atan2(faceToBall.x, faceToBall.z);
      // Point laterally (RPL / RPR) in the restarting team's attacking direction while facing the throw-in spot
      this.idlePose = phase === MATCH_PHASES.RESTART_READY
        ? 'refereeStanding'
        : chooseLateralPointPose(faceAngle, restartTeam);
      return this.getDecision();
    }

    if (restartType === RESTART_TYPES.CORNER) {
      this.state = REFEREE_STATES.CORNER;
      this.targetWorld = findRefereeRestartTarget(restartPos.x, restartPos.z, 20.0, this.activeArc, fieldLength, fieldWidth);
      if (enteredNewStoppage) {
        this.pendingGesture = { variant: 'point' };
      }
      this.facingDirWorld = faceToBall;
      this.idlePose = (phase !== MATCH_PHASES.RESTART_READY && this._stoppageElapsed < 3.0)
        ? 'refereePointing'
        : 'refereeStanding';
      return this.getDecision();
    }

    if (restartType === RESTART_TYPES.GOAL_KICK) {
      this.state = REFEREE_STATES.GOAL_KICK;
      this.targetWorld = findRefereeRestartTarget(restartPos.x, restartPos.z, 20.0, this.activeArc, fieldLength, fieldWidth);
      if (enteredNewStoppage) {
        this.pendingGesture = { variant: 'point' };
      }
      this.facingDirWorld = faceToBall;
      this.idlePose = (phase !== MATCH_PHASES.RESTART_READY && this._stoppageElapsed < 3.0)
        ? 'refereePointing'
        : 'refereeStanding';
      return this.getDecision();
    }

    if (restartType === RESTART_TYPES.PENALTY) {
      this.state = REFEREE_STATES.PENALTY;
      // Stand near the far-side edge of the penalty area watching the penalty spot & encroachment arc
      const defendingSide = restartTeam === 'A' ? -1 : 1; // -1 -> +X goal, +1 -> -X goal
      const penWatchX = -defendingSide * (halfL - 17.5);
      const penWatchZ = -11.5;
      this.targetWorld = { x: penWatchX, z: penWatchZ };
      this.facingDirWorld = faceToBall;
      this.idlePose = (phase === MATCH_PHASES.STOPPAGE_DRIFT && this._stoppageElapsed < 2.2)
        ? 'refereePointing'
        : 'refereeStanding';
      return this.getDecision();
    }

    // KICKOFF (start of match or post-goal)
    this.state = REFEREE_STATES.KICKOFF;
    this.targetWorld = { x: -3.0, z: -11.5 };
    this.facingDirWorld = faceToBall;
    this.idlePose = 'refereeStanding';
    return this.getDecision();
  }

  getDecision() {
    return {
      state: this.state,
      targetWorld: { ...this.targetWorld },
      urgent: this.urgent,
      facingDirWorld: this.facingDirWorld ? { ...this.facingDirWorld } : null,
      idlePose: this.idlePose,
      activeArc: this.activeArc
    };
  }
}

// ============================================================================
// Linesman (Assistant Referee) Planner FSM — mirrored across the two halves!
//   sideSign = +1 (AR1): covers right half x in [0, +halfL] along near touchline z = +halfW + 1.0
//   sideSign = -1 (AR2): covers left  half x in [-halfL, 0] along far  touchline z = -halfW - 1.0
// ============================================================================

const LINESMAN_TOUCHLINE_OFFSET = 1.45; // m outside the touchline (z = sideSign * (halfW + 1.45))
const LINESMAN_MIN_OUTSIDE_OFFSET = 0.90; // hard guard keeping linesman well clear of the white line
const LINESMAN_SETPIECE_CLEARANCE_X = 2.20; // m longitudinal clearance from throw-in / near-corner taker

export class LinesmanPlanner {
  constructor(sideSign = 1) {
    this.sideSign = sideSign >= 0 ? 1 : -1;
    this.reset();
  }

  reset(fieldLength = 105, fieldWidth = 68) {
    const halfL = fieldLength * 0.5;
    const halfW = fieldWidth * 0.5;
    this.state = LINESMAN_STATES.FOLLOW;
    this.lineZ = this.sideSign * (halfW + LINESMAN_TOUCHLINE_OFFSET);
    this.inwardFacing = { x: 0, z: -this.sideSign };
    this.targetWorld = { x: this.sideSign * (halfL * 0.35), z: this.lineZ };
    this.facingDirWorld = { ...this.inwardFacing };
    this.urgent = false;
    this.preferJog = false;
    this.idlePose = 'refereeStanding';
    this.isFrontalSprint = false;
    this.pendingGesture = null;
    this._lastStoppageKey = null;
    this._stoppageElapsed = 0;
    this._kickoffRunActive = false;
    this._kickoffRunTimer = 0;
  }

  get stateCode() {
    return this.state.code;
  }

  consumeGesture() {
    const g = this.pendingGesture;
    this.pendingGesture = null;
    return g;
  }

  #computeSecondDeepestDefenderX(players, fieldLength) {
    const halfL = fieldLength * 0.5;
    // Right half (+1) is defended by Team B; left half (-1) is defended by Team A
    const defendingTeam = this.sideSign > 0 ? 'B' : 'A';
    const defenders = (players || []).filter((p) => p.teamId === defendingTeam);
    if (defenders.length === 0) return this.sideSign * (halfL * 0.35);

    const sorted = defenders
      .map((p) => ({ x: p.x ?? 0, depth: this.sideSign * (p.x ?? 0) }))
      .sort((a, b) => b.depth - a.depth);
    const secondDeepest = sorted.length >= 2 ? sorted[1] : sorted[0];
    const lo = this.sideSign > 0 ? 0 : -halfL;
    const hi = this.sideSign > 0 ? halfL : 0;
    return clampOfficialVal(secondDeepest.x, lo, hi);
  }

  #applyLateralVsFrontalHysteresis(selfX, targetX) {
    const dx = Math.abs(targetX - selfX);
    if (!this.isFrontalSprint && dx > 8.0) {
      this.isFrontalSprint = true;
    } else if (this.isFrontalSprint && dx < 4.5) {
      this.isFrontalSprint = false;
    }
    this.urgent = this.isFrontalSprint;
    this.facingDirWorld = this.isFrontalSprint ? null : { ...this.inwardFacing };
  }

  observeAndPlan(obs, { fieldLength = 105, fieldWidth = 68, dt = 0.1 } = {}) {
    const halfL = fieldLength * 0.5;
    const halfW = fieldWidth * 0.5;
    this.lineZ = this.sideSign * (halfW + LINESMAN_TOUCHLINE_OFFSET);
    this.inwardFacing = { x: 0, z: -this.sideSign };

    const sx = obs.selfPos?.x ?? 0;
    const phase = obs.matchPhase || MATCH_PHASES.LIVE;
    const stoppageReason = obs.stoppageReason || null;
    const restartType = obs.restartType || null;
    const restartTeam = obs.restartTeam || 'A';
    const restartPos = obs.restartPos || { x: 0, z: 0 };
    const players = obs.players || [];

    const isStopped = phase !== MATCH_PHASES.LIVE;
    const stoppageKey = isStopped
      ? `${stoppageReason || restartType}:${restartType}:${restartTeam}:${Math.round(restartPos.x)}:${Math.round(restartPos.z)}`
      : null;
    const enteredNewStoppage = Boolean(stoppageKey && stoppageKey !== this._lastStoppageKey);
    if (enteredNewStoppage) {
      this._lastStoppageKey = stoppageKey;
      this._stoppageElapsed = 0;
      this._kickoffRunActive = false;
      this._kickoffRunTimer = 0;
    } else if (isStopped) {
      this._stoppageElapsed += Math.max(0, dt || 0);
    } else {
      this._lastStoppageKey = null;
      this._stoppageElapsed = 0;
      this._kickoffRunActive = false;
      this._kickoffRunTimer = 0;
    }

    const defLineX = this.#computeSecondDeepestDefenderX(players, fieldLength);
    this.preferJog = false;

    // -------------------------------------------------------------------------
    // 1. LIVE PLAY -> FOLLOW 2nd-deepest defender
    // -------------------------------------------------------------------------
    if (!isStopped) {
      this.state = LINESMAN_STATES.FOLLOW;
      this.idlePose = 'refereeStanding';
      this.targetWorld = { x: defLineX, z: this.lineZ };
      this.#applyLateralVsFrontalHysteresis(sx, defLineX);
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 2. GOAL / KICKOFF: jog (J) toward halfway line with PT (flag raised horizontal 3s),
    //    then immediately resume tracking the 2nd-deepest defender!
    // -------------------------------------------------------------------------
    if (restartType === RESTART_TYPES.KICKOFF) {
      // Trigger the midfield confirmation jog on GOAL stoppage (for the AR on the goal's half,
      // or if neither is far from midfield, for the scoring half AR)
      if (enteredNewStoppage && stoppageReason === 'GOAL') {
        const scoredInMyHalf =
          (restartTeam === 'B' && this.sideSign > 0) ||
          (restartTeam === 'A' && this.sideSign < 0);
        if (scoredInMyHalf) {
          this._kickoffRunActive = true;
          this._kickoffRunTimer = 0;
          this.pendingGesture = { variant: 'point' };
        }
      }

      if (this._kickoffRunActive) {
        this._kickoffRunTimer += Math.max(0, dt || 0);
        if (this._kickoffRunTimer >= 3.55 || Math.abs(sx) <= 1.2) {
          this._kickoffRunActive = false;
        }
      }

      if (this._kickoffRunActive) {
        this.state = LINESMAN_STATES.KICKOFF;
        this.targetWorld = { x: 0, z: this.lineZ };
        this.urgent = false;
        this.preferJog = true;
        // Face forward along the touchline toward midfield so J -> J (PT) runs cleanly with flag extended
        this.facingDirWorld = null;
        this.idlePose = 'refereeStanding';
        return this.getDecision();
      }

      // After PT run completes (or on non-goal kickoff / other half AR): track 2nd-deepest defender
      this.state = LINESMAN_STATES.FOLLOW;
      this.idlePose = 'refereeStanding';
      this.targetWorld = { x: defLineX, z: this.lineZ };
      this.#applyLateralVsFrontalHysteresis(sx, defLineX);
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 3. THROW-IN (on this linesman's touchline & half) — keep >= 2 m clear of the taker!
    // -------------------------------------------------------------------------
    if (restartType === RESTART_TYPES.THROW_IN) {
      const sameTouchline = Math.sign(restartPos.z) === this.sideSign;
      const inMyHalf = this.sideSign * restartPos.x >= -2.5;
      if (sameTouchline && inMyHalf) {
        this.state = LINESMAN_STATES.THROW_IN;
        const lo = this.sideSign > 0 ? 0 : -halfL;
        const hi = this.sideSign > 0 ? halfL : 0;
        // Stand >= 2.2 m longitudinally away from the throw-in spot (toward midfield unless very close to halfway)
        const awayDir = Math.abs(restartPos.x) > 4.0 ? -this.sideSign : this.sideSign;
        const tx = clampOfficialVal(restartPos.x + awayDir * LINESMAN_SETPIECE_CLEARANCE_X, lo, hi);
        this.targetWorld = { x: tx, z: this.lineZ };
        this.#applyLateralVsFrontalHysteresis(sx, tx);
        if (enteredNewStoppage) {
          this.pendingGesture = { variant: 'flagUp' };
        }
        const inwardAngle = Math.atan2(this.inwardFacing.x, this.inwardFacing.z);
        this.idlePose = phase === MATCH_PHASES.RESTART_READY
          ? 'refereeStanding'
          : chooseLateralPointPose(inwardAngle, restartTeam);
        return this.getDecision();
      }
    }

    // -------------------------------------------------------------------------
    // 4. CORNER KICK (on this linesman's goal line) — keep >= 2 m clear of near-side corner taker!
    // -------------------------------------------------------------------------
    if (restartType === RESTART_TYPES.CORNER && Math.sign(restartPos.x) === this.sideSign) {
      this.state = LINESMAN_STATES.CORNER;
      const sameTouchline = Math.sign(restartPos.z) === this.sideSign;
      const cornerX = sameTouchline
        ? this.sideSign * (halfL - LINESMAN_SETPIECE_CLEARANCE_X)
        : this.sideSign * (halfL - 0.3);
      this.targetWorld = { x: cornerX, z: this.lineZ };
      this.#applyLateralVsFrontalHysteresis(sx, cornerX);
      if (enteredNewStoppage) {
        this.pendingGesture = { variant: 'flagCorner' };
      }
      this.idlePose = 'refereeStanding';
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 5. GOAL KICK (on this linesman's goal line)
    // -------------------------------------------------------------------------
    if (restartType === RESTART_TYPES.GOAL_KICK && Math.sign(restartPos.x) === this.sideSign) {
      this.state = LINESMAN_STATES.GOAL_KICK;
      const sixYardX = this.sideSign * (halfL - 5.5);
      this.targetWorld = { x: sixYardX, z: this.lineZ };
      this.#applyLateralVsFrontalHysteresis(sx, sixYardX);
      this.idlePose = phase === MATCH_PHASES.RESTART_READY
        ? 'refereeStanding'
        : 'refereePointing';
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 6. PENALTY (in this linesman's half)
    // -------------------------------------------------------------------------
    if (restartType === RESTART_TYPES.PENALTY && Math.sign(restartPos.x) === this.sideSign) {
      this.state = LINESMAN_STATES.PENALTY;
      const goalLineX = this.sideSign * halfL;
      this.targetWorld = { x: goalLineX, z: this.lineZ };
      this.#applyLateralVsFrontalHysteresis(sx, goalLineX);
      this.idlePose = 'refereeStanding';
      return this.getDecision();
    }

    // -------------------------------------------------------------------------
    // 7. FREE KICK / Events in opposite half -> keep tracking 2nd-deepest defender
    // -------------------------------------------------------------------------
    this.state = restartType === RESTART_TYPES.FREE_KICK ? LINESMAN_STATES.FREE_KICK : LINESMAN_STATES.FOLLOW;
    this.idlePose = 'refereeStanding';
    this.targetWorld = { x: defLineX, z: this.lineZ };
    this.#applyLateralVsFrontalHysteresis(sx, defLineX);
    return this.getDecision();
  }

  getDecision() {
    return {
      state: this.state,
      targetWorld: { ...this.targetWorld },
      urgent: this.urgent,
      preferJog: this.preferJog,
      facingDirWorld: this.facingDirWorld ? { ...this.facingDirWorld } : null,
      idlePose: this.idlePose
    };
  }
}

// ============================================================================
// OfficialMover — generous CPA obstacle avoidance & 3-regime gait tracking
// ============================================================================

export class OfficialMover {
  constructor() {
    this.reset();
  }

  reset() {
    this.stopped = true;
    this.lastCommand = {
      moveX: 0,
      moveZ: 0,
      hasMove: false,
      sprint: false,
      facingDirX: 0,
      facingDirZ: 0,
      hasFacingDir: false,
      idlePose: 'refereeStanding'
    };
  }

  computeCommand({
    targetWorld,
    urgent = false,
    preferJog = false,
    facingDirWorld = null,
    idlePose = 'refereeStanding',
    selfPos,
    selfSpeed = 0,
    obstacles = [],
    avoidRadius = 7.0,
    avoidMargin = 1.65,
    sidelineSideSign = 0,
    sidelineMinAbsZ = 0
  }) {
    const sx = selfPos?.x ?? 0;
    const sz = selfPos?.z ?? 0;
    const tx = targetWorld?.x ?? sx;
    const tz = targetWorld?.z ?? sz;

    const dx = tx - sx;
    const dz = tz - sz;
    const dist = Math.hypot(dx, dz);

    const stopRad = 0.55;
    const resumeRad = 1.10;
    if (this.stopped) {
      if (dist >= resumeRad) this.stopped = false;
    } else if (dist <= stopRad) {
      this.stopped = true;
    }

    const hasFace = Boolean(
      facingDirWorld &&
      Number.isFinite(facingDirWorld.x) &&
      Number.isFinite(facingDirWorld.z) &&
      Math.hypot(facingDirWorld.x, facingDirWorld.z) > 1e-4
    );
    const fLen = hasFace ? Math.hypot(facingDirWorld.x, facingDirWorld.z) : 1;
    const fdx = hasFace ? facingDirWorld.x / fLen : 0;
    const fdz = hasFace ? facingDirWorld.z / fLen : 0;

    if (this.stopped) {
      this.lastCommand = {
        moveX: 0,
        moveZ: 0,
        hasMove: false,
        sprint: false,
        facingDirX: fdx,
        facingDirZ: fdz,
        hasFacingDir: hasFace,
        idlePose
      };
      return this.lastCommand;
    }

    let dirX = dx / Math.max(1e-5, dist);
    let dirZ = dz / Math.max(1e-5, dist);

    // Generous predictive CPA obstacle avoidance around players, other officials & goalposts
    const estSpeed = Math.max(1.8, selfSpeed || (urgent ? 6.0 : 3.6));
    const svx = dirX * estSpeed;
    const svz = dirZ * estSpeed;
    const timeHorizon = 1.6;
    let avoidX = 0;
    let avoidZ = 0;

    for (const obs of obstacles) {
      if (!obs) continue;
      const ox = obs.x ?? 0;
      const oz = obs.z ?? 0;
      const rx = sx - ox;
      const rz = sz - oz;
      const currDist = Math.hypot(rx, rz);
      if (currDist > avoidRadius || currDist < 1e-4) continue;

      const ovx = obs.vx ?? 0;
      const ovz = obs.vz ?? 0;
      const rvx = svx - ovx;
      const rvz = svz - ovz;
      const rvSq = rvx * rvx + rvz * rvz;
      const tCpa = rvSq > 1e-4
        ? clampOfficialVal(-(rx * rvx + rz * rvz) / rvSq, 0, timeHorizon)
        : 0;
      const cpaX = rx + rvx * tCpa;
      const cpaZ = rz + rvz * tCpa;
      const cpaDist = Math.hypot(cpaX, cpaZ);

      const reqClearance = obs.isGoalpost ? 1.35 : avoidMargin;
      if (cpaDist < reqClearance) {
        const urgency = (reqClearance - cpaDist) / reqClearance;
        const timeW = 1 - (tCpa / (timeHorizon + 0.35));
        let pushX, pushZ;
        if (cpaDist > 0.08) {
          pushX = cpaX / cpaDist;
          pushZ = cpaZ / cpaDist;
        } else {
          // Head-on tie-breaker: peel smoothly perpendicular to desired heading
          pushX = -dirZ;
          pushZ = dirX;
        }
        const weight = 2.4 * urgency * (0.45 + 0.55 * timeW);
        avoidX += pushX * weight;
        avoidZ += pushZ * weight;
      }
    }

    if (Math.hypot(avoidX, avoidZ) > 1e-4) {
      // Linesmen must NEVER be steered inside the pitch across their touchline by obstacle avoidance!
      if (sidelineSideSign !== 0 && sidelineMinAbsZ > 0) {
        if (sidelineSideSign * avoidZ < 0 && sidelineSideSign * sz <= sidelineMinAbsZ + 0.65) {
          avoidZ = 0;
        }
      }
      const bx = dirX + avoidX;
      const bz = dirZ + avoidZ;
      const bLen = Math.hypot(bx, bz);
      if (bLen > 1e-4) {
        dirX = bx / bLen;
        dirZ = bz / bLen;
      }
    }

    // Hard touchline lane guard for linesmen: never command movement inward past sidelineMinAbsZ
    if (sidelineSideSign !== 0 && sidelineMinAbsZ > 0) {
      if (sidelineSideSign * sz <= sidelineMinAbsZ + 0.25 && sidelineSideSign * dirZ < 0) {
        dirZ = 0;
        const xLen = Math.abs(dirX);
        if (xLen > 1e-4) dirX = Math.sign(dirX);
      }
    }

    // 3-regime gait selection: W (< 2.5 m), J (default / preferJog), R (only when urgent === true)
    const walkThresh = preferJog ? 0.8 : 2.6;
    let mag;
    let sprint = false;
    if (urgent && dist >= 4.0) {
      mag = 1.0;
      sprint = true;
    } else if (preferJog || dist >= walkThresh) {
      mag = 0.92; // triggers Jogging (above stickJogThreshold = 0.80)
    } else {
      mag = 0.55; // triggers Walking
    }

    this.lastCommand = {
      moveX: dirX * mag,
      moveZ: dirZ * mag,
      hasMove: true,
      sprint,
      facingDirX: fdx,
      facingDirZ: fdz,
      hasFacingDir: hasFace,
      idlePose
    };
    return this.lastCommand;
  }
}

// ============================================================================
// OfficialController — drives an official Mannequin (RS/RP/RPL/RPR + PT/NO/FU/FC)
// ============================================================================

const OFFICIAL_IDLE_POSES = new Set([
  'refereeStanding',
  'refereePointing',
  'refereePointLeft',
  'refereePointRight'
]);

const OFFICIAL_GESTURE_CURVES = new Set([
  'officialPoint',
  'officialWaveNo',
  'officialFlagUp',
  'officialFlagCorner'
]);

export class OfficialController {
  constructor(mannequin, { brakeReverseAngleDeg = 105 } = {}) {
    this.mannequin = mannequin;
    this.brakeReverseAngleRad = (brakeReverseAngleDeg * Math.PI) / 180;
    this._lastOmniQuad = 'F';
  }

  reset() {
    this._lastOmniQuad = 'F';
  }

  #getTurnRate(poseName) {
    const pCfg = Config.player || {};
    const agi = Math.max(1, Math.min(5, Number(this.mannequin.agility) || 3));
    const minF = pCfg.agilityTurnMinFactorNoBall ?? 0.60;
    const agiFactor = minF + ((agi - 1) / 4) * (1 - minF);
    if (poseName === 'running') return (pCfg.turnRateRunMax ?? 2.1) * agiFactor;
    if (poseName.startsWith('jogging')) return (pCfg.turnRateJogMax ?? 5.0) * agiFactor;
    if (poseName.startsWith('walking')) return (pCfg.turnRateWalkMax ?? 8.5) * agiFactor;
    return (pCfg.turnRateStandMax ?? 18.0) * agiFactor;
  }

  #selectOmniQuadrant(deltaRad) {
    const deg = (deltaRad * 180) / Math.PI;
    const absDeg = Math.abs(deg);
    const h = 10;
    if (this._lastOmniQuad === 'F' && absDeg <= 45 + h) return 'F';
    if (this._lastOmniQuad === 'B' && absDeg >= 135 - h) return 'B';
    if (this._lastOmniQuad === 'L' && deg >= 45 - h && deg <= 135 + h) return 'L';
    if (this._lastOmniQuad === 'R' && deg <= -45 + h && deg >= -135 - h) return 'R';
    if (absDeg <= 45) return 'F';
    if (absDeg >= 135) return 'B';
    return deg > 0 ? 'L' : 'R';
  }

  #tryTriggerGesture(variant, wantFaceRad = null) {
    const ctrl = this.mannequin.poseController;
    if (!variant || ctrl.isTransitioning()) return false;
    const cur = ctrl.currentPose;
    const selfCfg = Config.transitions[`${cur}->${cur}`];
    if (!selfCfg) return false;
    if (variant === 'point' && (selfCfg.pointVariant || selfCfg.customCurve === 'officialPoint')) {
      // Never fire a moving horizontal point (PT) while facing the wrong way:
      // wait until body facing is aligned within ±25° of the intended signal direction!
      if (wantFaceRad !== null) {
        const alignErr = Math.abs(wrapOfficialAngleRad(this.mannequin.facing - wantFaceRad));
        if (alignErr > 0.44) return false;
      }
      return ctrl.requestPose(cur, { variant: 'point' });
    }
    if (variant === 'waveNo' && (selfCfg.waveNoVariant || selfCfg.customCurve === 'officialWaveNo')) {
      return ctrl.requestPose(cur, { variant: 'waveNo' });
    }
    if (variant === 'flagUp' && selfCfg.flagUpVariant) {
      return ctrl.requestPose(cur, { variant: 'flagUp' });
    }
    if (variant === 'flagCorner' && selfCfg.flagCornerVariant) {
      return ctrl.requestPose(cur, { variant: 'flagCorner' });
    }
    return false;
  }

  update(dt, command, pendingGesture = null) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const cur = ctrl.currentPose;
    const tr = ctrl.transition;

    // 1. Automatic recovery from accidental ground falls (e.g. player collision)
    if (!tr && (cur === 'groundBack' || cur === 'groundFront')) {
      if (ctrl.canTransitionTo('standing')) {
        ctrl.requestPose('standing');
      }
      return false;
    }

    const activeCurve = tr?.customCurve || null;
    const isInGesture = Boolean(tr && OFFICIAL_GESTURE_CURVES.has(activeCurve));

    // 2. Determine target movement pose & desired facing
    const hasMove = Boolean(command?.hasMove);
    const hasFace = Boolean(command?.hasFacingDir);
    const desiredIdle = OFFICIAL_IDLE_POSES.has(command?.idlePose) ? command.idlePose : 'refereeStanding';

    let desiredPose = desiredIdle;
    let targetFacing = m.facing;

    if (hasMove) {
      const moveHeading = Math.atan2(command.moveX, command.moveZ);
      const stickMag = Math.hypot(command.moveX, command.moveZ);
      const jogThresh = Config.player?.stickJogThreshold ?? 0.80;
      const useSprint = Boolean(command.sprint);
      const useJog = !useSprint && stickMag >= jogThresh;

      // Brake-to-pivot on sharp direction reversals while sprinting/jogging forward (or when launching
      // into sprint from standing facing the wrong way): prevents wide U-turn arcs (essential so
      // linesmen stop cleanly on the touchline, pivot in RS, and sprint back without ever stepping onto the pitch!).
      const headingErrFromFacing = Math.abs(wrapOfficialAngleRad(moveHeading - m.facing));
      const isForwardFast = cur === 'running' || cur === 'jogging';
      const needsBrakePivot =
        (isForwardFast && headingErrFromFacing > this.brakeReverseAngleRad) ||
        (useSprint && OFFICIAL_IDLE_POSES.has(cur) && headingErrFromFacing > (Math.PI * 0.35));

      if (needsBrakePivot) {
        desiredPose = 'refereeStanding';
        targetFacing = moveHeading;
        this._lastOmniQuad = 'F';
      } else if (useSprint) {
        desiredPose = 'running';
        targetFacing = moveHeading;
        this._lastOmniQuad = 'F';
      } else if (hasFace) {
        const wantFace = Math.atan2(command.facingDirX, command.facingDirZ);
        const relMove = wrapOfficialAngleRad(moveHeading - wantFace);
        const quad = this.#selectOmniQuadrant(relMove);
        this._lastOmniQuad = quad;
        const family = useJog ? 'jogging' : 'walking';
        if (quad === 'F') {
          desiredPose = family;
          targetFacing = moveHeading;
        } else if (quad === 'L') {
          desiredPose = `${family}Left`;
          targetFacing = wrapOfficialAngleRad(moveHeading - Math.PI * 0.5);
        } else if (quad === 'R') {
          desiredPose = `${family}Right`;
          targetFacing = wrapOfficialAngleRad(moveHeading + Math.PI * 0.5);
        } else {
          desiredPose = `${family}Back`;
          targetFacing = wrapOfficialAngleRad(moveHeading - Math.PI);
        }
      } else {
        desiredPose = useJog ? 'jogging' : 'walking';
        targetFacing = moveHeading;
        this._lastOmniQuad = 'F';
      }
    } else if (hasFace) {
      targetFacing = Math.atan2(command.facingDirX, command.facingDirZ);
    }

    // 3. Smooth facing rotation (respected during movement, idle, and PT/NO gestures!)
    //    During an active officialPoint (PT) with an explicit signal direction (hasFace),
    //    keep facing locked onto the signaled direction rather than drifting with moveHeading.
    const wantFaceRad = hasFace ? Math.atan2(command.facingDirX, command.facingDirZ) : null;
    if (activeCurve === 'officialPoint' && wantFaceRad !== null) {
      targetFacing = wantFaceRad;
    }
    const trMaxTurn = tr?.maxTurnRate;
    const poseMaxTurn = Config.poses[cur]?.maxTurnRate;
    const hardCap = Number.isFinite(trMaxTurn) ? trMaxTurn : (Number.isFinite(poseMaxTurn) ? poseMaxTurn : Infinity);
    const maxRate = Math.min(this.#getTurnRate(cur), hardCap);
    if (dt > 0 && maxRate > 0) {
      const diff = wrapOfficialAngleRad(targetFacing - m.facing);
      const maxStep = maxRate * dt;
      m.facing = wrapOfficialAngleRad(m.facing + clampOfficialVal(diff, -maxStep, maxStep));
    }

    if (tr && !isInGesture) {
      return false;
    }

    // 4. One-shot gesture trigger if requested & current pose supports it (and aligned for PT)
    if (pendingGesture?.variant && !tr) {
      if (this.#tryTriggerGesture(pendingGesture.variant, wantFaceRad)) {
        return true; // gesture consumed!
      }
    }

    // 5. Pose transition toward desiredPose (do not interrupt an active gesture)
    if (!tr && cur !== desiredPose) {
      if (ctrl.canTransitionTo(desiredPose)) {
        ctrl.requestPose(desiredPose);
      } else if (ctrl.canTransitionTo('refereeStanding')) {
        ctrl.requestPose('refereeStanding');
      } else if (ctrl.canTransitionTo('standing')) {
        ctrl.requestPose('standing');
      }
    }
    return false;
  }
}

// ============================================================================
// High-Level Composed Official Agents (RefereeAgent & LinesmanAgent)
// ============================================================================

export class RefereeAgent {
  constructor(mannequin) {
    this.mannequin = mannequin;
    this.planner = new RefereePlanner();
    this.mover = new OfficialMover();
    this.controller = new OfficialController(mannequin);
    this._plannerAccum = 0;
    this._moverAccum = 0;
    this._pendingGesture = null;
    this._pendingGestureTtl = 0;
    this.atTarget = true;
  }

  reset(fieldLength = 105, fieldWidth = 68) {
    this.planner.reset(fieldLength, fieldWidth);
    this.mover.reset();
    this.controller.reset();
    this._plannerAccum = Infinity;
    this._moverAccum = Infinity;
    this._pendingGesture = null;
    this._pendingGestureTtl = 0;
    this.atTarget = true;
  }

  requestWaveNo() {
    this.planner.requestWaveNo();
  }

  step(dt, obs, { fieldLength = 105, fieldWidth = 68 } = {}) {
    const safeDt = Math.max(0, dt || 0);
    const planPeriod = 1 / 6;  // 6 Hz tactical planner
    const movePeriod = 1 / 15; // 15 Hz motor mover

    this._plannerAccum = Number.isFinite(this._plannerAccum) ? this._plannerAccum + safeDt : planPeriod;
    this._moverAccum = Number.isFinite(this._moverAccum) ? this._moverAccum + safeDt : movePeriod;

    const selfPos = { x: this.mannequin.rootPosition.x, z: this.mannequin.rootPosition.z };
    if (this._plannerAccum >= planPeriod) {
      this._plannerAccum %= planPeriod;
      this.planner.observeAndPlan({ ...obs, selfPos }, { fieldLength, fieldWidth, dt: planPeriod });
      const g = this.planner.consumeGesture();
      if (g) {
        this._pendingGesture = g;
        this._pendingGestureTtl = 1.6;
      }
    }
    if (this._pendingGesture) {
      this._pendingGestureTtl -= safeDt;
      if (this._pendingGestureTtl <= 0) {
        this._pendingGesture = null;
        this._pendingGestureTtl = 0;
      }
    }

    const dec = this.planner.getDecision();
    const distToTarget = Math.hypot(dec.targetWorld.x - selfPos.x, dec.targetWorld.z - selfPos.z);
    const curPose = this.mannequin.poseController.currentPose;
    const isGrounded = curPose === 'groundBack' || curPose === 'groundFront';
    this.atTarget = !isGrounded && distToTarget <= 2.0;

    if (this._moverAccum >= movePeriod) {
      this._moverAccum %= movePeriod;
      this.mover.computeCommand({
        targetWorld: dec.targetWorld,
        urgent: dec.urgent,
        preferJog: false,
        facingDirWorld: dec.facingDirWorld,
        idlePose: dec.idlePose,
        selfPos,
        selfSpeed: Math.hypot(this.mannequin.lastTranslationalSpeed || 0, this.mannequin.lastLateralSpeed || 0),
        obstacles: obs.obstacles || []
      });
    }

    const consumed = this.controller.update(safeDt, this.mover.lastCommand, this._pendingGesture);
    if (consumed) {
      this._pendingGesture = null;
    }
    return dec;
  }

  getR3Status() {
    return {
      atTarget: this.atTarget,
      x: this.mannequin.rootPosition.x,
      z: this.mannequin.rootPosition.z,
      target: { ...this.planner.targetWorld },
      stateCode: this.planner.stateCode
    };
  }
}

export class LinesmanAgent {
  constructor(mannequin, sideSign = 1) {
    this.mannequin = mannequin;
    this.sideSign = sideSign >= 0 ? 1 : -1;
    this.planner = new LinesmanPlanner(this.sideSign);
    this.mover = new OfficialMover();
    this.controller = new OfficialController(mannequin);
    this._plannerAccum = 0;
    this._moverAccum = 0;
    this._pendingGesture = null;
  }

  reset(fieldLength = 105, fieldWidth = 68) {
    this.planner.reset(fieldLength, fieldWidth);
    this.mover.reset();
    this.controller.reset();
    this._plannerAccum = Infinity;
    this._moverAccum = Infinity;
    this._pendingGesture = null;
  }

  step(dt, obs, { fieldLength = 105, fieldWidth = 68 } = {}) {
    const safeDt = Math.max(0, dt || 0);
    const planPeriod = 1 / 8;  // 8 Hz crisp offside-line tracking
    const movePeriod = 1 / 15;

    this._plannerAccum = Number.isFinite(this._plannerAccum) ? this._plannerAccum + safeDt : planPeriod;
    this._moverAccum = Number.isFinite(this._moverAccum) ? this._moverAccum + safeDt : movePeriod;

    const selfPos = { x: this.mannequin.rootPosition.x, z: this.mannequin.rootPosition.z };
    if (this._plannerAccum >= planPeriod) {
      this._plannerAccum %= planPeriod;
      this.planner.observeAndPlan({ ...obs, selfPos }, { fieldLength, fieldWidth, dt: planPeriod });
      const g = this.planner.consumeGesture();
      if (g) this._pendingGesture = g;
    }

    const dec = this.planner.getDecision();
    if (this._moverAccum >= movePeriod) {
      this._moverAccum %= movePeriod;
      this.mover.computeCommand({
        targetWorld: dec.targetWorld,
        urgent: dec.urgent,
        preferJog: dec.preferJog,
        facingDirWorld: dec.facingDirWorld,
        idlePose: dec.idlePose,
        selfPos,
        selfSpeed: Math.hypot(this.mannequin.lastTranslationalSpeed || 0, this.mannequin.lastLateralSpeed || 0),
        obstacles: obs.obstacles || [],
        sidelineSideSign: this.sideSign,
        sidelineMinAbsZ: fieldWidth * 0.5 + LINESMAN_MIN_OUTSIDE_OFFSET
      });
    }

    const consumed = this.controller.update(safeDt, this.mover.lastCommand, this._pendingGesture);
    if (consumed) {
      this._pendingGesture = null;
    }
    return dec;
  }
}

export { getOfficialSprintSpeed };

function officialColorContrastDist(hexA, hexB) {
  const r1 = (hexA >> 16) & 255, g1 = (hexA >> 8) & 255, b1 = hexA & 255;
  const r2 = (hexB >> 16) & 255, g2 = (hexB >> 8) & 255, b2 = hexB & 255;
  const rMean = 0.5 * (r1 + r2);
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  );
}

/**
 * Derives a high-contrast solid match-official kit (referee & assistant referees):
 * defaults to classic all-black whenever black has strong perceptual contrast against both
 * teams' shirt colors; otherwise selects the neon jersey among fluorescent yellow (0xeaff00),
 * fluorescent pink (0xff2d95), and fluorescent cyan (0x00e5ff) with the highest overall
 * contrast against both teams' kits (paired with black shorts & socks).
 */
export function deriveOfficialKit(teamAKit = null, teamBKit = null) {
  const usedHexes = new Set();
  const collectShirtHexes = (kit) => {
    if (!kit) return;
    if (Array.isArray(kit.shirt?.colors)) {
      kit.shirt.colors.forEach((h) => { if (typeof h === 'number') usedHexes.add(h); });
    }
    if (Array.isArray(kit.shirtColors)) {
      kit.shirtColors.forEach((cid) => {
        const entry = Config.kitPalette.find((c) => c.id === cid);
        if (entry) usedHexes.add(entry.hex);
      });
    }
  };
  collectShirtHexes(teamAKit);
  collectShirtHexes(teamBKit);

  const blackHex = 0x18181b;
  const usedArr = Array.from(usedHexes);
  const scoreContrast = (candHex) => {
    if (usedArr.length === 0) return { minD: Infinity, totalScore: Infinity };
    let minD = Infinity;
    let sumD = 0;
    for (const u of usedArr) {
      const d = officialColorContrastDist(candHex, u);
      if (d < minD) minD = d;
      sumD += d;
    }
    // Balance worst-case separation with overall contrast across all kit colors
    return { minD, totalScore: minD + 0.35 * (sumD / usedArr.length) };
  };

  const blackScore = scoreContrast(blackHex);
  if (blackScore.minD >= 180) {
    return {
      shirt:  { model: 'solid', colors: [blackHex, blackHex, blackHex] },
      shorts: { model: 'long',  color: blackHex },
      socks:  { model: 'long',  color: blackHex }
    };
  }

  // Fluorescent fallback trio: fluo yellow, fluo pink, fluo cyan
  const fluoCandidates = [0xeaff00, 0xff2d95, 0x00e5ff];
  let bestHex = fluoCandidates[0];
  let bestTotal = -1;
  for (const cand of fluoCandidates) {
    const { totalScore } = scoreContrast(cand);
    if (totalScore > bestTotal) {
      bestTotal = totalScore;
      bestHex = cand;
    }
  }

  return {
    shirt:  { model: 'solid', colors: [bestHex, bestHex, bestHex] },
    shorts: { model: 'long',  color: blackHex },
    socks:  { model: 'long',  color: blackHex }
  };
}
