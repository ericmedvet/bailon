import { TWO_PI } from './math.js';
import { Config } from './config.js';
import { computeBallReceiveTarget, isReceiveTargetContested, estimateCurvedPassChordDir } from './player.js';
import { selectBestGkDiveForShot } from './collisions.js';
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
  TARGET:    { id: 'TARGET',    code: 'T',   label: 'Target' },
  BLOCK:     { id: 'BLOCK',     code: 'B',   label: 'Block Opponent' },
  INTERCEPT: { id: 'INTERCEPT', code: 'I',   label: 'Intercept Ball' },
  CLOSE:     { id: 'CLOSE',     code: 'C',   label: 'Close Carrier' },
  MARK:      { id: 'MARK',      code: 'M',   label: 'Mark Opponent' },
  RECEIVE:   { id: 'RECEIVE',   code: 'R',   label: 'Receive Ball' },
  DEEP_RUN:  { id: 'DEEP_RUN',  code: 'D',   label: 'Deep Run' },
  LANE:      { id: 'LANE',      code: 'L',   label: 'Passing Lane' },
  FREE:      { id: 'FREE',      code: 'F',   label: 'Get Free' },
  GK_GUARD:  { id: 'GK_GUARD',  code: 'GKG', label: 'GK Guard Goal' },
  GK_SWEEP:  { id: 'GK_SWEEP',  code: 'GKW', label: 'GK Box Sweep' },
  GK_CLAIM:  { id: 'GK_CLAIM',  code: 'GKC', label: 'GK 6-Yard Claim' },
  GK_DIVE:   { id: 'GK_DIVE',   code: 'GKD', label: 'GK Dive Save' }
};

/**
 * Predicts whether a free 3D ball is heading toward a team's own goal (`goalX = -teamSide * halfL`)
 * and returns the exact 3D crossing point at `gkPlaneX`, remaining `flightTime`, and speed at crossing.
 * Integrates exact drag, gravity, and turf bounce physics matching `Ball.#stepFreePhysics`.
 */
export function predictBallAtGoalPlane({
  ballWorldPos,
  ballVelWorld,
  ballSpin = 0,
  teamSide = 1,
  fieldLength = Config.fullField.length,
  fieldWidth = Config.fullField.width,
  gkPlaneX = null
}) {
  if (!ballWorldPos || !ballVelWorld) return null;
  const halfL = fieldLength * 0.5;
  const ownGoalX = -teamSide * halfL;
  const planeX = Number.isFinite(gkPlaneX) ? gkPlaneX : (-teamSide * (halfL - 0.90));
  const towardGoalSign = -teamSide; // +1 if defending +X goal, -1 if defending -X goal

  const velToward = (ballVelWorld.x || 0) * towardGoalSign;
  if (velToward < 4.0) return null;

  const distToGoal = (ownGoalX - ballWorldPos.x) * towardGoalSign;
  if (distToGoal < 0.25 || distToGoal > 46.0) return null;

  const fp = Config.ball?.freePhysics || {};
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const airDrag = Math.max(0, fp.airDrag ?? 0.40);
  const rollFric = Math.max(0.2, fp.rollingFriction ?? 8.0);
  const rest = Math.max(0, Math.min(0.95, fp.groundRestitution ?? 0.62));
  const bounceFric = Math.max(0.2, Math.min(1.0, fp.groundBounceFriction ?? 0.84));
  const bounceSpinDamp = Math.max(0, Math.min(1.0, fp.bounceSpinDamping ?? 0.65));
  const stopVy = fp.bounceStopVy ?? 0.38;
  const r = Config.ball?.radius ?? 0.11;

  let x = ballWorldPos.x;
  let y = Math.max(r, Number.isFinite(ballWorldPos.y) ? ballWorldPos.y : r);
  let z = ballWorldPos.z;
  let vx = ballVelWorld.x || 0;
  let vy = ballVelWorld.y || 0;
  let vz = ballVelWorld.z || 0;
  let w = Number.isFinite(ballSpin) ? ballSpin : 0;

  const dt = 0.02;
  const dragStep = Math.exp(-airDrag * dt);
  const halfGoalW = (Config.goals?.width ?? 7.32) * 0.5;
  const goalH = Config.goals?.height ?? 2.44;

  let interceptAtPlane = null;
  let goalCrossing = null;

  for (let i = 1; i <= 105; i++) {
    const px = x, py = y, pz = z;
    const isAirborne = y > r + 0.015 || Math.abs(vy) > 0.05;
    if (isAirborne) {
      vx *= dragStep;
      vy *= dragStep;
      vz *= dragStep;
      vy -= g * dt;
    } else {
      const sp = Math.hypot(vx, vz);
      if (sp > 1e-4) {
        const nextSp = Math.max(0, sp - rollFric * dt);
        const s = nextSp / sp;
        vx *= s;
        vz *= s;
      }
      vy = 0;
    }
    if (Math.abs(w) > 1e-4) {
      const dTheta = w * dt;
      const c = Math.cos(dTheta);
      const sn = Math.sin(dTheta);
      const nvx = vx * c + vz * sn;
      const nvz = -vx * sn + vz * c;
      vx = nvx;
      vz = nvz;
    }

    x += vx * dt;
    y += vy * dt;
    z += vz * dt;

    if (y < r) {
      y = r;
      if (Math.abs(vy) > stopVy) {
        vy = -vy * rest;
        vx *= bounceFric;
        vz *= bounceFric;
        w *= bounceSpinDamp;
      } else {
        vy = 0;
      }
    }

    const prevDistPlane = (planeX - px) * towardGoalSign;
    const currDistPlane = (planeX - x) * towardGoalSign;
    if (!interceptAtPlane && prevDistPlane >= 0 && currDistPlane <= 0) {
      const frac = Math.max(0, Math.min(1, prevDistPlane / Math.max(1e-5, prevDistPlane - currDistPlane)));
      interceptAtPlane = {
        x: planeX,
        y: Math.max(r, py + (y - py) * frac),
        z: pz + (z - pz) * frac,
        flightTime: (i - 1 + frac) * dt,
        speedAtPlane: Math.hypot(vx, vy, vz)
      };
    }

    const prevDistGoal = (ownGoalX - px) * towardGoalSign;
    const currDistGoal = (ownGoalX - x) * towardGoalSign;
    if (prevDistGoal >= 0 && currDistGoal <= 0) {
      const frac = Math.max(0, Math.min(1, prevDistGoal / Math.max(1e-5, prevDistGoal - currDistGoal)));
      goalCrossing = {
        x: ownGoalX,
        y: Math.max(r, py + (y - py) * frac),
        z: pz + (z - pz) * frac,
        t: (i - 1 + frac) * dt
      };
      break;
    }

    if (vx * towardGoalSign < 0.8 || Math.abs(z) > fieldWidth * 0.5 + 3.0) break;
  }

  if (!interceptAtPlane) return null;
  const checkPt = goalCrossing || interceptAtPlane;
  const onTarget = Math.abs(checkPt.z) <= halfGoalW + 1.8 && checkPt.y <= goalH + 1.0;
  if (!onTarget) return null;

  return {
    interceptPoint: { x: interceptAtPlane.x, y: interceptAtPlane.y, z: interceptAtPlane.z },
    flightTime: interceptAtPlane.flightTime,
    speedAtPlane: interceptAtPlane.speedAtPlane,
    goalCrossing,
    onTarget: true
  };
}

function wrapOffballAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function clampNormCoord(v) {
  return Math.max(-1, Math.min(1, v));
}

function distPointToSegment2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-8) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz));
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
  const maxHz = Math.max(0.2, oCfg.plannerFreqMaxHz ?? 5.0);
  const minFactor = Math.max(0.05, Math.min(1.0, oCfg.plannerFreqMinFactor ?? 0.25));
  const minI = sCfg.minIntelligence ?? 1;
  const maxI = sCfg.maxIntelligence ?? 5;
  const clamped = Math.max(minI, Math.min(maxI, Number(intelligenceRating) || 3));
  const u = (clamped - minI) / Math.max(1, maxI - minI);
  return Math.max(0.1, maxHz * (minFactor + u * (1.0 - minFactor)));
}

function computeUnitDirNorm(fromNorm, toNorm, halfL, halfW, minDist = 0.25) {
  if (!fromNorm || !toNorm) return null;
  const du = (toNorm.u - fromNorm.u) * halfL;
  const dv = (toNorm.v - fromNorm.v) * halfW;
  const d = Math.hypot(du, dv);
  if (d < minDist) return null;
  return { u: du / d, v: dv / d };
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
 *       opponents: [{ id, posNorm, velNorm, speed, isGk }]
 *     }
 *   - Action A_plan = { targetNorm: { u, v }, urgent: boolean, poseHint: string | null }
 *     (normalized target position p* in [-1, 1]^2, binary urgency flag: false in T/C/M/L/F, true in B/I/R/D,
 *      and optional semantic posture hint: 'call' during the opening 2.0 s of D -> RC, else null)
 *
 * Finite-state machine with deterministic total transition priority order:
 *   - Goalkeepers (isGk): T
 *   - Out of possession (!hasTeamPossession): B ~ I  >  C  >  M  >  T (direct defensive transitions)
 *   - In possession (hasTeamPossession):      R  >  D  >  L  >  F  >  T (direct offensive transitions)
 * States:
 *   - T (Target, urgent=false): tactical formation law
 *   - B (Block, urgent=true): closest n non-GK teammates to opponent ball carrier (exit n+1)
 *   - I (Intercept, urgent=true): closest reachable non-GK teammate onto free-ball segment
 *   - C (Close, urgent=false): single front defender between an own-half advancing carrier and own goal,
 *     stepping up along the carrier->goal segment at <90° angle (W/J) to confront the carrier head-on
 *   - M (Mark, urgent=false): Voronoi-closest non-GK teammate to an unmarked non-carrier opponent
 *     in the defensive mark zone, targeting a goal-side shadow position
 *   - R (Receive, urgent=true): first non-GK teammate along an incoming free ball's forward ray
 *     within receiveCorridorRadius (or closest teammate to a stopped free ball), targeting the
 *     estimated meeting point along the decelerating trajectory
 *   - D (Deep Run, urgent=true, poseHint='call' for first 2.0 s): single decentralized consensus winner
 *     in the opponent half (onside, within deepRunMaxCarrierDist) with >= 15 m of in-bounds pitch and
 *     an opponent-free 20° cone ahead; locks a 20 m target along the direction maximizing clearance
 *     (breaking ties perpendicular to the opponent goal line) until arrival, timeout, block, or loss
 *   - L (Passing Lane, urgent=false): closest n non-GK teammates (excluding carrier, exit n+1)
 *     positioned on rank-tiered concentric circles around the ball carrier (9 m, 14 m, 20 m, +6 m)
 *     at the closest in-bounds angular bisector whose half-gap to nearest players P', P'' is >= laneMinAngleDeg
 *     (or the widest in-bounds bisector when crowded)
 *   - F (Free, urgent=false): active when marked by a settled nearest opponent A1 (< freeMarkedDistance,
 *     speed < freeMarkerMaxSpeed) while within freeTacticMaxDistance of natural T target; peels off
 *     to the deeper legal (in-bounds & onside) point N at distance d from A1 perpendicular to A2-A1,
 *     falling back to A2 if neither perpendicular point is legal.
 */
export class OffballAgentPlanner {
  constructor() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
    this.lastLaneAngle = null;
    this.deepRunTargetNorm = null;
    this.deepRunElapsed = 0;
    this.deepRunCooldown = 0;
  }

  get stateCode() {
    return OFFBALL_PLANNER_STATES[this.state]?.code || 'T';
  }

  reset() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
    this.lastLaneAngle = null;
    this.deepRunTargetNorm = null;
    this.deepRunElapsed = 0;
    this.deepRunCooldown = 0;
  }

  tickTimers(dt) {
    if (!(dt > 0)) return;
    if (this.state === OFFBALL_PLANNER_STATES.DEEP_RUN.id && this.deepRunTargetNorm) {
      this.deepRunElapsed += dt;
    }
    if (this.deepRunCooldown > 0) {
      this.deepRunCooldown = Math.max(0, this.deepRunCooldown - dt);
    }
  }

  #clearDeepRun(applyCooldown = false, oCfg = Config.offballAgent || {}) {
    if (applyCooldown && this.deepRunTargetNorm) {
      this.deepRunCooldown = Math.max(this.deepRunCooldown, oCfg.deepRunCooldownSec ?? 2.0);
    }
    this.deepRunTargetNorm = null;
    this.deepRunElapsed = 0;
  }

  #findBestOpenCorridorForPlayer(pu, pv, opponents, halfL, halfW, oCfg) {
    const checkDist = Math.max(4.0, oCfg.deepRunCheckDist ?? 15.0);
    const targetDist = Math.max(checkDist, oCfg.deepRunTargetDist ?? 20.0);
    const coneHalfRad = (((oCfg.deepRunConeDeg ?? 20) * 0.5) * Math.PI) / 180;
    const cosHalfCone = Math.cos(coneHalfRad);
    const fanMaxDeg = Math.max(0, Math.min(75, oCfg.deepRunFanMaxDeg ?? 45));
    const clearanceCap = Math.max(3.0, oCfg.deepRunClearanceCap ?? 15.0);
    const margin = 1.5;
    const maxU = Math.max(1.0, halfL - margin);
    const maxV = Math.max(1.0, halfW - margin);

    const oppMetrics = (opponents || []).map((o) => ({
      u: o.posNorm.u * halfL,
      v: o.posNorm.v * halfW
    }));

    let best = null;
    for (let deg = -fanMaxDeg; deg <= fanMaxDeg + 1e-6; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const dirU = Math.cos(rad);
      const dirV = Math.sin(rad);

      const sPitch = computeRayPitchExit(pu, pv, dirU, dirV, maxU, maxV);
      if (sPitch < checkDist - 1e-4) continue;

      let coneBlocked = false;
      for (const om of oppMetrics) {
        const ox = om.u - pu;
        const oz = om.v - pv;
        const d = Math.hypot(ox, oz);
        if (d > 1e-4 && d <= checkDist) {
          if ((ox * dirU + oz * dirV) / d >= cosHalfCone) {
            coneBlocked = true;
            break;
          }
        }
      }
      if (coneBlocked) continue;

      const segLen = Math.min(targetDist, sPitch);
      const eu = pu + dirU * segLen;
      const ev = pv + dirV * segLen;

      let clearance = clearanceCap;
      for (const om of oppMetrics) {
        const dSeg = distPointToSegment2D(om.u, om.v, pu, pv, eu, ev);
        if (dSeg < clearance) clearance = dSeg;
      }

      const absDeg = Math.abs(deg);
      if (
        !best ||
        clearance > best.clearance + 1e-4 ||
        (Math.abs(clearance - best.clearance) <= 1e-4 && absDeg < best.absDeg - 1e-4)
      ) {
        best = {
          deg,
          absDeg,
          dirU,
          dirV,
          clearance,
          targetNorm: {
            u: clampNormCoord(eu / halfL),
            v: clampNormCoord(ev / halfW)
          }
        };
      }
    }
    return best;
  }

  #evaluateDeepRun(selfId, selfNorm, outfieldTeammates, opponents, ballNorm, ballCarrierNorm, halfL, halfW, oCfg, inSetPiece = false) {
    if (inSetPiece) {
      this.#clearDeepRun(false, oCfg);
      return null;
    }

    const callDur = Math.max(0.2, oCfg.deepRunCallDurationSec ?? 2.0);
    const maxDur = Math.max(callDur, oCfg.deepRunMaxDurationSec ?? 3.8);
    const arriveDist = Math.max(0.5, oCfg.deepRunArriveDist ?? 1.5);
    const blockDist = Math.max(1.5, oCfg.deepRunBlockDist ?? 4.0);
    const maxCarrierDist = Math.max(15.0, oCfg.deepRunMaxCarrierDist ?? 55.0);

    // 1. Continuation of an already-locked Deep Run (D) until arrival, timeout, or frontal block
    if (this.state === OFFBALL_PLANNER_STATES.DEEP_RUN.id && this.deepRunTargetNorm) {
      const pu = (selfNorm?.u ?? 0) * halfL;
      const pv = (selfNorm?.v ?? 0) * halfW;
      const tu = this.deepRunTargetNorm.u * halfL;
      const tv = this.deepRunTargetNorm.v * halfW;
      const remU = tu - pu;
      const remV = tv - pv;
      const distToTarget = Math.hypot(remU, remV);

      let blockedAhead = false;
      if (distToTarget > 0.25) {
        const dirU = remU / distToTarget;
        const dirV = remV / distToTarget;
        const blockCos = Math.cos((35 * Math.PI) / 180);
        for (const opp of (opponents || [])) {
          const ox = opp.posNorm.u * halfL - pu;
          const oz = opp.posNorm.v * halfW - pv;
          const d = Math.hypot(ox, oz);
          if (d > 1e-4 && d < blockDist && (ox * dirU + oz * dirV) / d >= blockCos) {
            blockedAhead = true;
            break;
          }
        }
      }

      if (distToTarget <= arriveDist || this.deepRunElapsed >= maxDur || blockedAhead) {
        this.#clearDeepRun(true, oCfg);
        return null;
      }

      return {
        targetNorm: { u: this.deepRunTargetNorm.u, v: this.deepRunTargetNorm.v },
        poseHint: this.deepRunElapsed < callDur ? 'call' : null
      };
    }

    // 2. Fresh entry into D: only when a teammate controls the ball and local cooldown expired
    if (!ballCarrierNorm || this.deepRunCooldown > 0) return null;

    const cu = ballCarrierNorm.u * halfL;
    const cv = ballCarrierNorm.v * halfW;

    // Single-coordinate offside line (same convention as Free F)
    const oppUs = (opponents || []).map((o) => o.posNorm.u).sort((x, y) => y - x);
    const secondLastOppU = oppUs.length >= 2 ? oppUs[1] : (oppUs[0] ?? 1.0);
    const offsideU = Math.max(0, ballNorm.u, secondLastOppU);

    // Decentralized deterministic consensus over all eligible non-GK, non-carrier teammates
    let winner = null;
    for (const tm of outfieldTeammates) {
      if (tm.isGk) continue;
      if (tm.posNorm.u < 0.0 || tm.posNorm.u > offsideU + 1e-4) continue;

      const pu = tm.posNorm.u * halfL;
      const pv = tm.posNorm.v * halfW;
      const distCarrier = Math.hypot(pu - cu, pv - cv);
      if (distCarrier <= 0.35 || distCarrier > maxCarrierDist) continue;

      const corridor = this.#findBestOpenCorridorForPlayer(pu, pv, opponents, halfL, halfW, oCfg);
      if (!corridor) continue;

      // Primary: corridor clearance; mild attacking-depth bias breaks clear-space ties toward more advanced runners
      const score = corridor.clearance + 1.5 * tm.posNorm.u;
      if (
        !winner ||
        score > winner.score + 1e-4 ||
        (Math.abs(score - winner.score) <= 1e-4 && tm.id < winner.id)
      ) {
        winner = { id: tm.id, score, corridor };
      }
    }

    if (!winner || winner.id !== selfId) return null;

    // Commit and lock the 20 m corridor target upon entering D
    this.deepRunTargetNorm = {
      u: winner.corridor.targetNorm.u,
      v: winner.corridor.targetNorm.v
    };
    this.deepRunElapsed = 0;
    return {
      targetNorm: { u: this.deepRunTargetNorm.u, v: this.deepRunTargetNorm.v },
      poseHint: 'call'
    };
  }

  #evaluateLane(selfId, outfieldTeammates, opponents, ballCarrierNorm, halfL, halfW, oCfg) {
    const cu = ballCarrierNorm.u * halfL;
    const cv = ballCarrierNorm.v * halfW;

    // Exclude the ball carrier teammate (within 0.35 m of ballCarrierNorm) from ranking
    const candidates = [];
    let carrierId = null;
    for (const tm of outfieldTeammates) {
      const dist = Math.hypot(tm.posNorm.u * halfL - cu, tm.posNorm.v * halfW - cv);
      if (dist <= 0.35 && carrierId === null) {
        carrierId = tm.id;
        continue;
      }
      candidates.push({ tm, id: tm.id, dist });
    }

    candidates.sort((a, b) => (a.dist - b.dist) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const myRank = candidates.findIndex((entry) => entry.id === selfId) + 1;
    const supportCount = Math.max(1, Math.round(oCfg.laneSupportCount ?? 2));
    const exitRank = supportCount + 1;
    const wasInLane = this.state === OFFBALL_PLANNER_STATES.LANE.id;
    const laneActive = wasInLane
      ? (myRank > 0 && myRank <= exitRank)
      : (myRank > 0 && myRank <= supportCount);
    if (!laneActive) return null;

    // Concentric circle radius by 1-indexed proximity rank: 1st -> 9m, 2nd -> 14m, 3rd -> 20m, +6m beyond
    const radii = oCfg.laneRingRadii || [9.0, 14.0, 20.0];
    const radius = myRank <= radii.length
      ? radii[myRank - 1]
      : radii[radii.length - 1] + (myRank - radii.length) * 6.0;

    const selfEntry = candidates[myRank - 1];
    const pu = selfEntry.tm.posNorm.u * halfL;
    const pv = selfEntry.tm.posNorm.v * halfW;
    const baseAngle = selfEntry.dist > 1e-4 ? Math.atan2(pv - cv, pu - cu) : 0;

    const radialLimit = radius + Math.max(0.5, oCfg.laneRadialMargin ?? 3.0);
    const minAngleRad = ((oCfg.laneMinAngleDeg ?? 25) * Math.PI) / 180;
    const margin = 1.5;
    const maxU = Math.max(1.0, halfL - margin);
    const maxV = Math.max(1.0, halfW - margin);

    const isInBounds = (ang) => {
      const qu = cu + radius * Math.cos(ang);
      const qv = cv + radius * Math.sin(ang);
      return Math.abs(qu) <= maxU + 1e-4 && Math.abs(qv) <= maxV + 1e-4;
    };

    // 1. Collect polar angles of all relevant nearby players (both teams, excluding self & carrier)
    const blockAngles = [];
    for (const opp of opponents) {
      const ox = opp.posNorm.u * halfL - cu;
      const oz = opp.posNorm.v * halfW - cv;
      const r = Math.hypot(ox, oz);
      if (r > 1e-4 && r <= radialLimit) {
        blockAngles.push(Math.atan2(oz, ox));
      }
    }
    for (const tm of outfieldTeammates) {
      if (tm.id === selfId || tm.id === carrierId) continue;
      const ox = tm.posNorm.u * halfL - cu;
      const oz = tm.posNorm.v * halfW - cv;
      const r = Math.hypot(ox, oz);
      if (r > 1e-4 && r <= radialLimit) {
        blockAngles.push(Math.atan2(oz, ox));
      }
    }

    // 2. Insert exact circle-vs-pitch-boundary intersection angles so every gap between adjacent
    //    sorted angles is either 100% in-bounds or 100% out-of-bounds.
    for (const boundU of [-maxU, maxU]) {
      const dx = boundU - cu;
      if (Math.abs(dx) < radius - 1e-6) {
        const dz = Math.sqrt(radius * radius - dx * dx);
        blockAngles.push(Math.atan2(dz, dx), Math.atan2(-dz, dx));
      }
    }
    for (const boundV of [-maxV, maxV]) {
      const dz = boundV - cv;
      if (Math.abs(dz) < radius - 1e-6) {
        const dx = Math.sqrt(radius * radius - dz * dz);
        blockAngles.push(Math.atan2(dz, dx), Math.atan2(dz, -dx));
      }
    }

    // Completely unobstructed in-bounds ring -> stay on current angle at concentric radius R
    if (blockAngles.length === 0) {
      const qu = cu + radius * Math.cos(baseAngle);
      const qv = cv + radius * Math.sin(baseAngle);
      return {
        angle: baseAngle,
        targetNorm: {
          u: clampNormCoord(qu / halfL),
          v: clampNormCoord(qv / halfW)
        }
      };
    }

    // 3. Sort & deduplicate angles (O(K log K), K <= 28) and evaluate all in-bounds angular bisectors
    blockAngles.sort((a, b) => a - b);
    const sorted = [blockAngles[0]];
    for (let i = 1; i < blockAngles.length; i++) {
      if (blockAngles[i] - sorted[sorted.length - 1] > 1e-5) {
        sorted.push(blockAngles[i]);
      }
    }

    let bestQualifying = null; // Closest in-bounds bisector with halfGap >= minAngleRad (Option 1)
    let bestWidest = null;     // Fallback: widest in-bounds bisector when no gap meets minAngleRad

    const count = sorted.length;
    for (let i = 0; i < count; i++) {
      const a0 = sorted[i];
      const a1 = i + 1 < count ? sorted[i + 1] : (sorted[0] + TWO_PI);
      const gapWidth = a1 - a0;
      if (gapWidth <= 1e-5) continue;

      const halfGap = gapWidth * 0.5;
      const midAng = wrapOffballAngle(a0 + halfGap);
      if (!isInBounds(midAng)) continue;

      const rawTravel = Math.abs(wrapOffballAngle(midAng - baseAngle));
      const continuityBonus = (wasInLane && this.lastLaneAngle !== null)
        ? Math.max(0, 0.10 - Math.abs(wrapOffballAngle(midAng - this.lastLaneAngle)) * 0.15)
        : 0;
      const travelCost = rawTravel - continuityBonus;
      const cand = { ang: midAng, halfGap, travelCost, forwardBias: Math.cos(midAng) };

      if (halfGap >= minAngleRad) {
        if (
          !bestQualifying ||
          cand.travelCost < bestQualifying.travelCost - 1e-4 ||
          (Math.abs(cand.travelCost - bestQualifying.travelCost) <= 1e-4 && cand.halfGap > bestQualifying.halfGap)
        ) {
          bestQualifying = cand;
        }
      }

      if (
        !bestWidest ||
        cand.halfGap > bestWidest.halfGap + 1e-4 ||
        (Math.abs(cand.halfGap - bestWidest.halfGap) <= 1e-4 && cand.travelCost < bestWidest.travelCost)
      ) {
        bestWidest = cand;
      }
    }

    const chosen = bestQualifying || bestWidest;
    const finalAng = chosen ? chosen.ang : baseAngle;
    const qu = Math.max(-maxU, Math.min(maxU, cu + radius * Math.cos(finalAng)));
    const qv = Math.max(-maxV, Math.min(maxV, cv + radius * Math.sin(finalAng)));

    return {
      angle: finalAng,
      targetNorm: {
        u: clampNormCoord(qu / halfL),
        v: clampNormCoord(qv / halfW)
      }
    };
  }

  #evaluateReceive(selfId, outfieldTeammates, opponents, ballNorm, ballVelNorm, halfL, halfW, oCfg, { ballPosY = 0.11, selfHeight = 1.80, ballSpin = 0 } = {}) {
    const b0u = ballNorm.u * halfL;
    const b0v = ballNorm.v * halfW;
    const vU = ballVelNorm?.u || 0;
    const vV = ballVelNorm?.v || 0;
    const vY = Number.isFinite(ballVelNorm?.y) ? ballVelNorm.y : 0;
    const vMag = Math.hypot(vU, vV);

    const oppMetrics = (opponents || []).map((opp) => ({
      x: opp.posNorm.u * halfL,
      z: opp.posNorm.v * halfW
    }));

    // Nearly stationary loose ball in team possession -> closest non-GK teammate collects it
    if (vMag < 0.5) {
      let closest = null;
      for (const tm of outfieldTeammates) {
        const pu = tm.posNorm.u * halfL;
        const pv = tm.posNorm.v * halfW;
        const d = Math.hypot(pu - b0u, pv - b0v);
        if (
          !closest ||
          d < closest.d - 1e-6 ||
          (Math.abs(d - closest.d) <= 1e-6 && tm.id < closest.id)
        ) {
          closest = { id: tm.id, pu, pv, d };
        }
      }
      if (!closest || closest.id !== selfId) return null;
      const urgent = isReceiveTargetContested({
        selfPos: { x: closest.pu, z: closest.pv },
        meetPos: { x: b0u, z: b0v },
        ballPos: { x: b0u, z: b0v },
        ballVel: { x: 0, z: 0 },
        opponents: oppMetrics
      });
      return {
        targetNorm: {
          u: clampNormCoord(ballNorm.u),
          v: clampNormCoord(ballNorm.v)
        },
        urgent
      };
    }

    // Moving free ball -> first non-GK teammate along forward ray (or curved chord when spinning) within receiveCorridorRadius
    let dirU = vU / vMag;
    let dirV = vV / vMag;
    if (Math.abs(ballSpin) > 0.05) {
      const chord = estimateCurvedPassChordDir({ x: b0u, y: ballPosY, z: b0v }, { x: vU, y: vY, z: vV }, ballSpin);
      if (chord && chord.dist > 0.5) {
        dirU = chord.dirX;
        dirV = chord.dirZ;
      }
    }
    const corridorR = Math.max(0.5, oCfg.receiveCorridorRadius ?? 5.0);

    let winner = null;
    for (const tm of outfieldTeammates) {
      const pu = tm.posNorm.u * halfL;
      const pv = tm.posNorm.v * halfW;
      const sProj = (pu - b0u) * dirU + (pv - b0v) * dirV;
      // Forward ray only (sProj > 0.25 excludes players behind the ball, including the passer)
      if (sProj <= 0.25) continue;

      const qu = b0u + sProj * dirU;
      const qv = b0v + sProj * dirV;
      const perpDist = Math.hypot(pu - qu, pv - qv);
      if (perpDist > corridorR) continue;

      if (
        !winner ||
        sProj < winner.sProj - 1e-6 ||
        (Math.abs(sProj - winner.sProj) <= 1e-6 && perpDist < winner.perpDist - 1e-6) ||
        (Math.abs(sProj - winner.sProj) <= 1e-6 && Math.abs(perpDist - winner.perpDist) <= 1e-6 && tm.id < winner.id)
      ) {
        winner = { tm, id: tm.id, pu, pv, sProj, perpDist };
      }
    }

    if (!winner || winner.id !== selfId) return null;

    // Shared optimal receive meeting point (same helper as cpu-gamer state Rc):
    // respects receiver height on airborne balls so short (XS/S) players target the real drop window.
    const jogSpeed = Config.poses?.jogging?.translationalSpeed ?? 4.0;
    const meet = computeBallReceiveTarget({
      playerPos: { x: winner.pu, z: winner.pv },
      playerHeading: null,
      playerHeight: selfHeight,
      runnerSpeed: jogSpeed,
      ballPos: { x: b0u, y: ballPosY, z: b0v },
      ballVel: { x: vU, y: vY, z: vV },
      ballSpin,
      halfL,
      halfW
    });
    const urgent = isReceiveTargetContested({
      selfPos: { x: winner.pu, z: winner.pv },
      meetPos: meet,
      ballPos: { x: b0u, y: ballPosY, z: b0v },
      ballVel: { x: vU, y: vY, z: vV },
      opponents: oppMetrics
    });
    return {
      targetNorm: {
        u: clampNormCoord(meet.x / halfL),
        v: clampNormCoord(meet.z / halfW)
      },
      urgent
    };
  }

  #evaluateMark(selfId, outfieldTeammates, opponents, ballCarrierNorm, halfL, halfW, oCfg) {
    const markDist = Math.max(0.4, oCfg.markDistance ?? 2.0);
    const zoneFrac = Math.max(0.05, Math.min(0.95, oCfg.markZoneFraction ?? 0.30));
    const zoneU = -1 + 2 * zoneFrac;
    const exitHyst = Math.max(0, oCfg.markZoneExitHysteresis ?? 0.04);
    const offsetRatio = Math.max(0.2, Math.min(0.9, oCfg.markGoalOffsetRatio ?? 0.55));

    const selfTm = outfieldTeammates.find((tm) => tm.id === selfId);
    if (!selfTm) return null;

    const currentlyMarking = this.state === OFFBALL_PLANNER_STATES.MARK.id;
    let bestCandidate = null;

    for (const opp of opponents) {
      if (opp.isGk) continue;

      // Exclude the opponent ball carrier (handled by state B, not man-marking M)
      if (ballCarrierNorm !== null) {
        const carrierDist = Math.hypot(
          (opp.posNorm.u - ballCarrierNorm.u) * halfL,
          (opp.posNorm.v - ballCarrierNorm.v) * halfW
        );
        if (carrierDist <= 0.35) continue;
      }

      // Defensive longitudinal zone check with small exit hysteresis for the currently marked opponent
      const maxU = (currentlyMarking && opp.id === this.markedOpponentId)
        ? (zoneU + exitHyst)
        : zoneU;
      if (opp.posNorm.u > maxU) continue;

      const ou = opp.posNorm.u * halfL;
      const ov = opp.posNorm.v * halfW;

      // Check whether any OTHER non-GK teammate already marks this opponent (< markDist),
      // while simultaneously finding the unique closest non-GK teammate (Variant B Voronoi partition).
      let markedByOther = false;
      let closestTmId = null;
      let closestDist = Infinity;
      let selfDist = Infinity;

      for (const tm of outfieldTeammates) {
        const d = Math.hypot(tm.posNorm.u * halfL - ou, tm.posNorm.v * halfW - ov);
        if (tm.id === selfId) {
          selfDist = d;
        } else if (d < markDist) {
          markedByOther = true;
          break;
        }
        if (
          d < closestDist - 1e-6 ||
          (Math.abs(d - closestDist) <= 1e-6 && (closestTmId === null || tm.id < closestTmId))
        ) {
          closestDist = d;
          closestTmId = tm.id;
        }
      }

      if (markedByOther || closestTmId !== selfId) continue;

      // Mild stickiness (-0.15 m) toward the already-marked opponent prevents rapid swaps on ties
      const score = selfDist - (currentlyMarking && opp.id === this.markedOpponentId ? 0.15 : 0);
      if (
        !bestCandidate ||
        score < bestCandidate.score - 1e-6 ||
        (Math.abs(score - bestCandidate.score) <= 1e-6 && opp.id < bestCandidate.opp.id)
      ) {
        bestCandidate = { opp, ou, ov, score };
      }
    }

    if (!bestCandidate) return null;

    // Goal-side shadow marking policy: offset toward own goal (-halfL, 0) so the defender stays
    // goal-side of the attacker without body-colliding into them.
    const gu = -halfL - bestCandidate.ou;
    const gv = 0 - bestCandidate.ov;
    const gDist = Math.hypot(gu, gv);
    const offsetMeters = Math.max(0.65, Math.min(1.50, markDist * offsetRatio));
    const step = gDist > 1e-4 ? Math.min(offsetMeters, gDist * 0.5) : 0;
    const tu = bestCandidate.ou + (gDist > 1e-4 ? (gu / gDist) * step : 0);
    const tv = bestCandidate.ov + (gDist > 1e-4 ? (gv / gDist) * step : 0);

    return {
      opponentId: bestCandidate.opp.id,
      targetNorm: {
        u: Math.max(-0.98, Math.min(0.98, tu / halfL)),
        v: Math.max(-0.98, Math.min(0.98, tv / halfW))
      }
    };
  }

  #evaluateFree(selfNorm, ballNorm, tacticTargetNorm, opponents, halfL, halfW, oCfg) {
    if (!selfNorm || !opponents || opponents.length === 0) return null;

    const markedDist = Math.max(0.5, oCfg.freeMarkedDistance ?? 2.5);
    const markerMaxSpeed = Math.max(0.2, oCfg.freeMarkerMaxSpeed ?? 2.5);
    const tacticMaxDist = Math.max(0.5, oCfg.freeTacticMaxDistance ?? 3.0);
    const peelDist = Math.max(1.0, oCfg.freePeelDistance ?? 5.0);

    const pu = selfNorm.u * halfL;
    const pv = selfNorm.v * halfW;

    // Exit F back to T once the player has drifted beyond freeTacticMaxDistance from natural T target
    const distToTactic = Math.hypot(
      pu - tacticTargetNorm.u * halfL,
      pv - tacticTargetNorm.v * halfW
    );
    if (distToTactic > tacticMaxDist) return null;

    // Locate nearest opponent A1
    let a1 = null;
    let distA1 = Infinity;
    for (const opp of opponents) {
      const d = Math.hypot(opp.posNorm.u * halfL - pu, opp.posNorm.v * halfW - pv);
      if (
        d < distA1 - 1e-6 ||
        (Math.abs(d - distA1) <= 1e-6 && (!a1 || opp.id < a1.id))
      ) {
        distA1 = d;
        a1 = opp;
      }
    }
    if (!a1) return null;

    const wasFree = this.state === OFFBALL_PLANNER_STATES.FREE.id;
    if (wasFree) {
      // Gentle stay hysteresis on marker distance so the peel-off run completes smoothly
      if (distA1 >= markedDist * 1.6) return null;
    } else {
      const a1Speed = Number(a1.speed) || 0;
      if (distA1 >= markedDist || a1Speed >= markerMaxSpeed) return null;
    }

    const a1u = a1.posNorm.u * halfL;
    const a1v = a1.posNorm.v * halfW;

    // Locate A2: opponent closest to marker A1 (excluding A1 itself)
    let a2 = null;
    let distA2 = Infinity;
    for (const opp of opponents) {
      if (opp.id === a1.id) continue;
      const d = Math.hypot(opp.posNorm.u * halfL - a1u, opp.posNorm.v * halfW - a1v);
      if (
        d < distA2 - 1e-6 ||
        (Math.abs(d - distA2) <= 1e-6 && (!a2 || opp.id < a2.id))
      ) {
        distA2 = d;
        a2 = opp;
      }
    }

    // Unit direction along A2 - A1 (fallback lateral axis if < 2 opponents or coincident)
    let dirU = 0;
    let dirV = 1;
    if (a2) {
      const dx = a2.posNorm.u * halfL - a1u;
      const dz = a2.posNorm.v * halfW - a1v;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4) {
        dirU = dx / len;
        dirV = dz / len;
      }
    }

    // Two candidate points N1, N2 at distance peelDist from A1 perpendicular to A2 - A1
    const candidates = [
      { mu: a1u - dirV * peelDist, mv: a1v + dirU * peelDist },
      { mu: a1u + dirV * peelDist, mv: a1v - dirU * peelDist }
    ];

    // Single-coordinate offside line: u_offside = max(0, ball_u, 2nd-closest opponent to opponent goal line)
    const oppUs = opponents.map((o) => o.posNorm.u).sort((x, y) => y - x);
    const secondLastOppU = oppUs.length >= 2 ? oppUs[1] : (oppUs[0] ?? 1.0);
    const offsideU = Math.max(0, ballNorm.u, secondLastOppU);

    const boundMargin = 1.0;
    const maxU = Math.max(1.0, halfL - boundMargin);
    const maxV = Math.max(1.0, halfW - boundMargin);

    const valid = [];
    for (const cand of candidates) {
      const inBounds = Math.abs(cand.mu) <= maxU && Math.abs(cand.mv) <= maxV;
      const nu = cand.mu / halfL;
      const nv = cand.mv / halfW;
      const onside = nu <= offsideU + 1e-6;
      if (inBounds && onside) {
        valid.push({ nu, nv, distSelf: Math.hypot(cand.mu - pu, cand.mv - pv) });
      }
    }

    if (valid.length === 2) {
      // Both legal -> pick the one closer to opponent goal line (+u); tie-break closer to self
      valid.sort((x, y) => (y.nu - x.nu) || (x.distSelf - y.distSelf));
      return {
        targetNorm: {
          u: clampNormCoord(valid[0].nu),
          v: clampNormCoord(valid[0].nv)
        }
      };
    }

    if (valid.length === 1) {
      return {
        targetNorm: {
          u: clampNormCoord(valid[0].nu),
          v: clampNormCoord(valid[0].nv)
        }
      };
    }

    // Neither perpendicular point is legal (out-of-bounds / offside) -> fall back to A2 position
    const fallback = a2 ? a2.posNorm : a1.posNorm;
    return {
      targetNorm: {
        u: clampNormCoord(fallback.u),
        v: clampNormCoord(fallback.v)
      }
    };
  }

  observeAndPlan(
    {
      ballNorm,
      ballPosY = 0.11,
      ballVelNorm = { u: 0, v: 0, y: 0 },
      ballSpin = 0,
      hasTeamPossession = false,
      ballCarrierNorm = null,
      carrierGkInHands = false,
      formationId,
      roleCode,
      isGk = false,
      selfId = '',
      selfHeight = 1.80,
      selfNorm = null,
      teammates = [],
      opponents = []
    },
    { fieldLength = Config.fullField.length, fieldWidth = Config.fullField.width, inSetPiece = false, disabledStates = null } = {}
  ) {
    const formation = getFormation(formationId);
    const role = formation.roles.find((r) => r.code === roleCode) || formation.roles[0];
    const halfL = fieldLength * 0.5;
    const halfW = fieldWidth * 0.5;
    const oCfg = Config.offballAgent || {};
    const isDisabled = (code) => {
      if (disabledStates && typeof disabledStates.has === 'function' && disabledStates.has(code)) return true;
      if (inSetPiece && code === 'D') return true;
      return false;
    };

    // Priority 0: Goalkeepers always stay in base state T (urgent = false) and always face the ball
    const resolvedSelfNorm = selfNorm || teammates.find((tm) => tm.id === selfId)?.posNorm || null;
    const faceBallDir = computeUnitDirNorm(resolvedSelfNorm, ballNorm, halfL, halfW);
    const faceCarrierOrBallDir = computeUnitDirNorm(resolvedSelfNorm, ballCarrierNorm || ballNorm, halfL, halfW);
    const computeTargetFacingDir = (tNorm) => {
      const maxFaceDist = Math.max(0, oCfg.targetFacingMaxDistance ?? 12.0);
      if (!resolvedSelfNorm || !tNorm || maxFaceDist <= 0.01) return null;
      const distToTarget = Math.hypot((tNorm.u - resolvedSelfNorm.u) * halfL, (tNorm.v - resolvedSelfNorm.v) * halfW);
      return distToTarget <= maxFaceDist ? faceBallDir : null;
    };

    if (isGk) {
      this.markedOpponentId = null;
      this.lastLaneAngle = null;
      this.#clearDeepRun(false, oCfg);

      const ballU = ballNorm.u * halfL;
      const ballV = ballNorm.v * halfW;
      const ownGoalU = -halfL;
      const distBallToGoal = Math.hypot(ballU - ownGoalU, ballV);
      const ballSpeed2D = Math.hypot(ballVelNorm?.u || 0, ballVelNorm?.v || 0);

      // 0) Teammate back-pass reception (R): when free ball's last touch was our own team
      //    and it is heading into / resting in own penalty area with GK as the intended receiver,
      //    enter clean Receive (R) state instead of rushing/smothering!
      if (hasTeamPossession && !ballCarrierNorm && !inSetPiece && !isDisabled('R') && resolvedSelfNorm) {
        const selfU = resolvedSelfNorm.u * halfL;
        const selfV = resolvedSelfNorm.v * halfW;
        const distSelfBall = Math.hypot(selfU - ballU, selfV - ballV);
        const movingToGoal = (ballVelNorm?.u || 0) < -1.2;
        const inOwnBox = ballU <= ownGoalU + 16.5 && Math.abs(ballV) <= 20.16;
        let closerOutfieldTm = false;
        for (const tm of teammates) {
          if (tm.id === selfId || tm.isGk) continue;
          const dTm = Math.hypot(tm.posNorm.u * halfL - ballU, tm.posNorm.v * halfW - ballV);
          if (dTm < distSelfBall - 1.2) {
            closerOutfieldTm = true;
            break;
          }
        }
        if ((inOwnBox || (movingToGoal && distBallToGoal <= 28.0)) && !closerOutfieldTm) {
          const recv = computeBallReceiveTarget({
            playerPos: { x: selfU, z: selfV },
            ballPos: { x: ballU, y: ballPosY, z: ballV },
            ballVel: { x: ballVelNorm?.u || 0, y: ballVelNorm?.y || 0, z: ballVelNorm?.v || 0 },
            ballSpin,
            playerHeight: selfHeight,
            fieldLength,
            fieldWidth
          });
          const meetNorm = {
            u: clampNormCoord((recv?.x ?? ballU) / halfL),
            v: clampNormCoord((recv?.z ?? ballV) / halfW)
          };
          const contested = isReceiveTargetContested({
            meetPos: { x: meetNorm.u * halfL, z: meetNorm.v * halfW },
            playerPos: { x: selfU, z: selfV },
            ballPos: { x: ballU, z: ballV },
            ballSpeed: ballSpeed2D,
            opponents: (opponents || []).map((o) => ({
              x: o.posNorm.u * halfL,
              z: o.posNorm.v * halfW,
              sprintSpeed: o.sprintSpeed || 6.5
            }))
          });
          this.state = OFFBALL_PLANNER_STATES.RECEIVE.id;
          return {
            targetNorm: meetNorm,
            urgent: Boolean(contested),
            facingDirNorm: contested ? null : faceBallDir,
            poseHint: null,
            gkReady: false
          };
        }
      }

      // 1) GK 6-Yard Claim (GKC): ball inside own 6-yard box (5.5m x 18.32m) ONLY when opponent-held or
      //    loose out-of-possession (NEVER when a teammate controls the ball or passed it back!).
      const inOwnSixYardBox =
        ballU <= ownGoalU + 5.5 &&
        Math.abs(ballV) <= 9.16;
      if (!hasTeamPossession && inOwnSixYardBox && !inSetPiece && !isDisabled('I')) {
        this.state = OFFBALL_PLANNER_STATES.GK_CLAIM.id;
        return {
          targetNorm: {
            u: clampNormCoord(ballNorm.u),
            v: clampNormCoord(ballNorm.v)
          },
          urgent: true,
          facingDirNorm: faceBallDir,
          poseHint: null,
          gkReady: false
        };
      }

      // 2) GK Box Sweep (GKW): slow uncontested free ball inside own penalty box when GK is closest teammate
      const inOwnPenaltyBox =
        ballU <= ownGoalU + 16.5 &&
        Math.abs(ballV) <= 20.16;
      if (
        !hasTeamPossession &&
        !ballCarrierNorm &&
        !inSetPiece &&
        !isDisabled('I') &&
        inOwnPenaltyBox &&
        ballSpeed2D < 4.5 &&
        resolvedSelfNorm
      ) {
        const selfDistBall = Math.hypot(resolvedSelfNorm.u * halfL - ballU, resolvedSelfNorm.v * halfW - ballV);
        let closerTeammate = false;
        for (const tm of teammates) {
          if (tm.id === selfId || tm.isGk) continue;
          const dTm = Math.hypot(tm.posNorm.u * halfL - ballU, tm.posNorm.v * halfW - ballV);
          if (dTm < selfDistBall - 0.8) {
            closerTeammate = true;
            break;
          }
        }
        if (!closerTeammate && selfDistBall > 0.45) {
          this.state = OFFBALL_PLANNER_STATES.GK_SWEEP.id;
          return {
            targetNorm: {
              u: clampNormCoord(ballNorm.u),
              v: clampNormCoord(ballNorm.v)
            },
            urgent: true,
            facingDirNorm: faceBallDir,
            poseHint: null,
            gkReady: false
          };
        }
      }

      // 2) GK Guard Goal (GKG): active goal-bisector positioning in GK ready stance when defending near own goal
      if (!hasTeamPossession && (distBallToGoal <= 40.0 || inSetPiece)) {
        const rayU = ballU - ownGoalU;
        const rayV = ballV;
        const rayLen = Math.max(1e-4, Math.hypot(rayU, rayV));
        // Step off the goal line along the ball-to-goal bisector to narrow the shooting angle
        const stepOut = inSetPiece
          ? 0.90
          : Math.max(1.05, Math.min(4.2, distBallToGoal * 0.14));
        const guardU = ownGoalU + Math.min(4.6, Math.max(0.85, (rayU / rayLen) * stepOut));
        const guardV = Math.max(-3.15, Math.min(3.15, (rayV / rayLen) * stepOut));

        this.state = OFFBALL_PLANNER_STATES.GK_GUARD.id;
        return {
          targetNorm: {
            u: clampNormCoord(guardU / halfL),
            v: clampNormCoord(guardV / halfW)
          },
          urgent: false,
          facingDirNorm: faceBallDir,
          poseHint: null,
          gkReady: true
        };
      }

      // 3) Fallback GK base state T when team has possession or ball is far upfield
      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      return {
        targetNorm: evaluateRoleNormalizedTarget(role, Boolean(hasTeamPossession), ballNorm),
        urgent: false,
        facingDirNorm: faceBallDir,
        poseHint: null,
        gkReady: false
      };
    }

    const outfieldTeammates = teammates.filter((tm) => !tm.isGk);

    // =========================================================================
    // IN POSSESSION (hasTeamPossession === true): R > D > L > F > T
    // =========================================================================
    if (hasTeamPossession) {
      this.markedOpponentId = null;

      // Priority 1: R (Receive free ball)
      if (ballCarrierNorm === null && !isDisabled('R')) {
        this.lastLaneAngle = null;
        const recPlan = this.#evaluateReceive(
          selfId,
          outfieldTeammates,
          opponents,
          ballNorm,
          ballVelNorm,
          halfL,
          halfW,
          oCfg,
          { ballPosY, selfHeight, ballSpin }
        );
        if (recPlan) {
          this.#clearDeepRun(false, oCfg);
          this.state = OFFBALL_PLANNER_STATES.RECEIVE.id;
          return {
            targetNorm: recPlan.targetNorm,
            urgent: Boolean(recPlan.urgent),
            facingDirNorm: recPlan.urgent ? null : faceBallDir,
            poseHint: null
          };
        }
      }

      // Priority 2: D (Deep Run into open opponent-half corridor; D > L)
      if (isDisabled('D')) {
        this.#clearDeepRun(false, oCfg);
      } else {
        const deepRunPlan = this.#evaluateDeepRun(
          selfId,
          resolvedSelfNorm,
          outfieldTeammates,
          opponents,
          ballNorm,
          ballCarrierNorm,
          halfL,
          halfW,
          oCfg,
          false
        );
        if (deepRunPlan) {
          this.lastLaneAngle = null;
          this.state = OFFBALL_PLANNER_STATES.DEEP_RUN.id;
          return {
            targetNorm: deepRunPlan.targetNorm,
            urgent: true,
            facingDirNorm: null,
            poseHint: deepRunPlan.poseHint
          };
        }
      }

      // Priority 3: L (Passing Lane support rings around ball carrier)
      if (ballCarrierNorm !== null && !isDisabled('L')) {
        const lanePlan = this.#evaluateLane(
          selfId,
          outfieldTeammates,
          opponents,
          ballCarrierNorm,
          halfL,
          halfW,
          oCfg
        );
        if (lanePlan) {
          this.state = OFFBALL_PLANNER_STATES.LANE.id;
          this.lastLaneAngle = lanePlan.angle;
          return {
            targetNorm: lanePlan.targetNorm,
            urgent: false,
            facingDirNorm: faceCarrierOrBallDir,
            poseHint: null
          };
        }
      }

      this.lastLaneAngle = null;
      const tacticTargetNorm = evaluateRoleNormalizedTarget(role, true, ballNorm);
      if (!isDisabled('F')) {
        const freePlan = this.#evaluateFree(
          resolvedSelfNorm,
          ballNorm,
          tacticTargetNorm,
          opponents,
          halfL,
          halfW,
          oCfg
        );
        if (freePlan) {
          this.state = OFFBALL_PLANNER_STATES.FREE.id;
          return {
            targetNorm: freePlan.targetNorm,
            urgent: false,
            facingDirNorm: faceCarrierOrBallDir,
            poseHint: null
          };
        }
      }

      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      return {
        targetNorm: tacticTargetNorm,
        urgent: false,
        facingDirNorm: computeTargetFacingDir(tacticTargetNorm),
        poseHint: null
      };
    }

    this.lastLaneAngle = null;
    this.#clearDeepRun(false, oCfg);

    // -------------------------------------------------------------------------
    // Priority 1a: State B (Block opponent ball carrier, urgent = true) when ballCarrierNorm != null
    //   NEVER charge into an opposing goalkeeper holding the ball in hands (GCLb/GCRb/GSb/GWb)!
    // -------------------------------------------------------------------------
    let blockExcludedIds = null;
    if (ballCarrierNorm !== null) {
      if (!carrierGkInHands && !isDisabled('B')) {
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
        const wasBlocking = this.state === OFFBALL_PLANNER_STATES.BLOCK.id;
        const blockActive = wasBlocking
          ? (myRank > 0 && myRank <= exitRank)
          : (myRank > 0 && myRank <= pressCount);

        blockExcludedIds = new Set(ranked.slice(0, pressCount).map((e) => e.id));

        if (blockActive) {
          this.state = OFFBALL_PLANNER_STATES.BLOCK.id;
          this.markedOpponentId = null;

          // Lead target up to ~2.0 m ahead of a fast-running opposing ball carrier so the pressing
          // defender steps squarely IN FRONT of their running line instead of arriving behind them.
          let targetU = cu;
          let targetV = cv;
          let carrier = null;
          let bestCarrierDist = 1.35;
          for (const opp of (opponents || [])) {
            const d = Math.hypot(opp.posNorm.u * halfL - cu, opp.posNorm.v * halfW - cv);
            if (d < bestCarrierDist) {
              bestCarrierDist = d;
              carrier = opp;
            }
          }
          if (carrier?.velNorm) {
            const cVu = carrier.velNorm.u || 0;
            const cVv = carrier.velNorm.v || 0;
            const cSpeed = Math.hypot(cVu, cVv);
            if (cSpeed >= 1.2) {
              const speedFrac = Math.max(0, Math.min(1, (cSpeed - 1.2) / 4.3));
              const baseLead = 2.0 * speedFrac;
              const selfDist = resolvedSelfNorm
                ? Math.hypot(resolvedSelfNorm.u * halfL - cu, resolvedSelfNorm.v * halfW - cv)
                : 10.0;
              const distFade = Math.max(0.25, Math.min(1.0, (selfDist - 0.6) / 1.9));
              const leadDist = baseLead * distFade;
              targetU = cu + (cVu / cSpeed) * leadDist;
              targetV = cv + (cVv / cSpeed) * leadDist;
            }
          }

          return {
            targetNorm: {
              u: clampNormCoord(targetU / halfL),
              v: clampNormCoord(targetV / halfW)
            },
            urgent: true,
            facingDirNorm: null,
            poseHint: null
          };
        }
      }

      // -----------------------------------------------------------------------
      // Priority 1c: State C (Close / Step-Up on own-half advancing carrier, urgent = false)
      //   Disabled when the opposing goalkeeper holds the ball in hands.
      // -----------------------------------------------------------------------
      if (!carrierGkInHands && !isDisabled('C')) {
        const closePlan = this.#evaluateClose(
          selfId,
          outfieldTeammates,
          opponents,
          ballCarrierNorm,
          blockExcludedIds,
          halfL,
          halfW,
          oCfg
        );
        if (closePlan) {
          this.state = OFFBALL_PLANNER_STATES.CLOSE.id;
          this.markedOpponentId = null;
          return {
            targetNorm: closePlan.targetNorm,
            urgent: false,
            facingDirNorm: faceCarrierOrBallDir,
            poseHint: null
          };
        }
      }
    } else if (!isDisabled('I')) {
      // -----------------------------------------------------------------------
      // Priority 1b: State I (Intercept free ball, urgent = true) when ballCarrierNorm == null
      // -----------------------------------------------------------------------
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
        const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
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
        this.markedOpponentId = null;
        return {
          targetNorm: {
            u: clampNormCoord(bestReachable.qu / halfL),
            v: clampNormCoord(bestReachable.qv / halfW)
          },
          urgent: true,
          facingDirNorm: null,
          poseHint: null
        };
      }
    }

    // -------------------------------------------------------------------------
    // Priority 2: State M (Mark unmarked opponent in defensive zone, urgent = false)
    // -------------------------------------------------------------------------
    if (!isDisabled('M')) {
      const markPlan = this.#evaluateMark(
        selfId,
        outfieldTeammates,
        opponents,
        ballCarrierNorm,
        halfL,
        halfW,
        oCfg
      );
      if (markPlan) {
        this.state = OFFBALL_PLANNER_STATES.MARK.id;
        this.markedOpponentId = markPlan.opponentId;
        return {
          targetNorm: markPlan.targetNorm,
          urgent: false,
          facingDirNorm: faceBallDir,
          poseHint: null
        };
      }
    }

    // -------------------------------------------------------------------------
    // Priority 3: Fallback base state T (Target, urgent = false)
    // -------------------------------------------------------------------------
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
    let defTargetNorm = evaluateRoleNormalizedTarget(role, false, ballNorm);
    // Keep a respectful standoff (>= 6.5 m) away from an opposing GK holding the ball in hands
    if (carrierGkInHands && ballCarrierNorm !== null) {
      const tu = defTargetNorm.u * halfL;
      const tv = defTargetNorm.v * halfW;
      const cu = ballCarrierNorm.u * halfL;
      const cv = ballCarrierNorm.v * halfW;
      const du = tu - cu;
      const dv = tv - cv;
      const d = Math.hypot(du, dv);
      const minClear = 6.5;
      if (d < minClear) {
        let dirU = d > 0.25 ? (du / d) : -1;
        let dirV = d > 0.25 ? (dv / d) : 0;
        // Bias retreat toward own goal (-u) so attackers never back into the endline
        dirU = dirU * 0.65 - 0.35;
        const dLen = Math.max(1e-4, Math.hypot(dirU, dirV));
        defTargetNorm = {
          u: clampNormCoord((cu + (dirU / dLen) * minClear) / halfL),
          v: clampNormCoord((cv + (dirV / dLen) * minClear) / halfW)
        };
      }
    }
    return {
      targetNorm: defTargetNorm,
      urgent: false,
      facingDirNorm: computeTargetFacingDir(defTargetNorm),
      poseHint: null
    };
  }

  /**
   * State C (Close / Step-Up, urgent = false):
   * Activates when the opposing ball carrier is inside our own half (u <= 0, exit hysteresis +0.05)
   * and advancing toward our own goal (-halfL, 0). Among non-GK teammates NOT already pressing in B
   * who lie between the carrier and own goal along the carrier->goal segment, selects the single best
   * stepping-up defender minimizing (d_perp + closeDepthWeight * s) and targets a point ahead of them
   * along the segment (s* < s) so they confront the carrier head-on (< 90° angle) in W/J.
   */
  #evaluateClose(selfId, outfieldTeammates, opponents, ballCarrierNorm, blockExcludedIds, halfL, halfW, oCfg) {
    if (!ballCarrierNorm || !opponents || opponents.length === 0) return null;

    const wasClosing = this.state === OFFBALL_PLANNER_STATES.CLOSE.id;
    const maxCarrierU = wasClosing ? 0.05 : 0.0;
    if (ballCarrierNorm.u > maxCarrierU) return null;

    const cu = ballCarrierNorm.u * halfL;
    const cv = ballCarrierNorm.v * halfW;

    // Locate the opposing ball carrier in opponents to read their linear velocity vector
    let carrier = null;
    let bestCarrierDist = 1.35;
    for (const opp of opponents) {
      const d = Math.hypot(opp.posNorm.u * halfL - cu, opp.posNorm.v * halfW - cv);
      if (d < bestCarrierDist) {
        bestCarrierDist = d;
        carrier = opp;
      }
    }
    if (!carrier || !carrier.velNorm) return null;

    const cVu = carrier.velNorm.u || 0;
    const cVv = carrier.velNorm.v || 0;
    const cSpeed = Math.hypot(cVu, cVv);
    const minSpeed = wasClosing ? 0.8 : (oCfg.closeCarrierMinSpeed ?? 1.2);
    if (cSpeed < minSpeed) return null;

    // Vector from carrier to our own goal center (-halfL, 0)
    const goalU = -halfL;
    const goalV = 0;
    const gU = goalU - cu;
    const gV = goalV - cv;
    const segLen = Math.hypot(gU, gV);
    if (segLen < 2.5) return null;

    const dirGU = gU / segLen;
    const dirGV = gV / segLen;
    const coneDeg = (oCfg.closeGoalConeDeg ?? 60) + (wasClosing ? 10 : 0);
    const align = (cVu * dirGU + cVv * dirGV) / cSpeed;
    if (align < Math.cos((coneDeg * Math.PI) / 180)) return null;

    const maxCorridor = Math.max(2.0, oCfg.closeMaxCorridorDist ?? 14.0);
    const depthWeight = Math.max(0.0, oCfg.closeDepthWeight ?? 0.35);

    let best = null;
    const minCloseS = wasClosing ? 0.2 : 1.5;
    for (const tm of outfieldTeammates) {
      if (blockExcludedIds && blockExcludedIds.has(tm.id)) continue;
      const pu = tm.posNorm.u * halfL;
      const pv = tm.posNorm.v * halfW;
      const dx = pu - cu;
      const dz = pv - cv;
      // Longitudinal projection s along carrier -> own goal segment (stay hysteresis down to 0.2 m
      // so the closing defender never drops coverage and turns away right at 1.5 m from the carrier!)
      const s = dx * dirGU + dz * dirGV;
      if (s < minCloseS || s > segLen - 1.0) continue;

      const dPerp = Math.abs(dx * (-dirGV) + dz * dirGU);
      if (dPerp > maxCorridor) continue;

      const score = dPerp + depthWeight * s;
      if (
        !best ||
        score < best.score - 1e-6 ||
        (Math.abs(score - best.score) <= 1e-6 && tm.id < best.id)
      ) {
        best = { id: tm.id, s, dPerp, score };
      }
    }

    if (!best || best.id !== selfId) return null;

    // Compute kinematic-intercept step-up point sStar along carrier -> own-goal segment:
    // find the earliest sStar in [sMin, sMax] where the closing defender (at jogging pace vClose)
    // reaches the carrier's line at least `leadMarginSec` BEFORE the carrier advancing at vAlong,
    // keeping sStar <= best.s - 0.35 so the defender always steps forward (< 90° frontal angle).
    const vAlong = Math.max(0.5, cVu * dirGU + cVv * dirGV);
    const vClose = Config.poses?.jogging?.translationalSpeed ?? 4.0;
    const leadMarginSec = 0.45;
    const sMax = Math.max(1.0, best.s - 0.35);
    const sMin = Math.min(sMax, 2.0);

    let lo = sMin;
    let hi = sMax;
    const arrivesInTime = (sCand) => {
      const tCarrier = sCand / vAlong;
      const tDef = Math.hypot(best.s - sCand, best.dPerp) / vClose;
      return (tDef + leadMarginSec) <= tCarrier;
    };

    let sStar;
    if (arrivesInTime(lo)) {
      sStar = lo;
    } else if (!arrivesInTime(hi)) {
      // Fast carrier very close: step directly onto the perpendicular line slightly ahead of self
      sStar = hi;
    } else {
      for (let it = 0; it < 12; it++) {
        const mid = 0.5 * (lo + hi);
        if (arrivesInTime(mid)) hi = mid;
        else lo = mid;
      }
      sStar = hi;
    }

    const tu = cu + dirGU * sStar;
    const tv = cv + dirGV * sStar;

    return {
      targetNorm: {
        u: clampNormCoord(tu / halfL),
        v: clampNormCoord(tv / halfW)
      }
    };
  }
}

/**
 * Builds the team-normalized obstacle list (nearby players with linear velocity vectors
 * plus static goalposts) for OffballAgentMover's predictive collision-avoidance steering.
 */
export function buildMoverObstaclesNorm({
  selfId = '',
  teammatesWorld = [],
  opponentsWorld = [],
  excludeObstacleId = null,
  carrierObstacleId = null,
  carrierClearance = null,
  teamSide = 1,
  fieldLength = Config.fullField.length,
  fieldWidth = Config.fullField.width,
  goalSides = [-1, 1]
} = {}) {
  const obstacles = [];
  const pushPlayer = (p) => {
    if (!p || p.id === selfId || (excludeObstacleId && p.id === excludeObstacleId)) return;
    const wp = p.worldPos || (Number.isFinite(p.x) && Number.isFinite(p.z) ? p : null);
    if (!wp) return;
    const vx = Number.isFinite(p.vx) ? p.vx : 0;
    const vz = Number.isFinite(p.vz) ? p.vz : 0;
    const obs = {
      posNorm: worldToTeamNormalized(wp, teamSide, fieldLength, fieldWidth, false),
      velNorm: { u: teamSide * vx, v: teamSide * vz },
      isGoalpost: false
    };
    if (carrierObstacleId && p.id === carrierObstacleId && Number.isFinite(carrierClearance)) {
      obs.radius = carrierClearance;
    }
    obstacles.push(obs);
  };
  for (const tm of teammatesWorld) pushPlayer(tm);
  for (const opp of opponentsWorld) pushPlayer(opp);

  const gCfg = Config.goals;
  if (gCfg && goalSides && goalSides.length > 0) {
    const halfW = Math.max(1, fieldWidth * 0.5);
    const postZ = (gCfg.innerWidth ?? 7.32) * 0.5 + (gCfg.postRadius ?? 0.06);
    const postV = postZ / halfW;
    for (const side of goalSides) {
      const postU = teamSide * side;
      obstacles.push(
        { posNorm: { u: postU, v: -postV }, velNorm: { u: 0, v: 0 }, isGoalpost: true },
        { posNorm: { u: postU, v:  postV }, velNorm: { u: 0, v: 0 }, isGoalpost: true }
      );
    }
  }
  return obstacles;
}

/**
 * Motor target-tracker (offball-agent-mover).
 *
 * Operates exclusively in team-relative normalized pitch coordinates (side-invariant):
 *   - Observation O_move = {
 *       targetNorm: { u, v }, urgent: boolean,
 *       selfNorm: { u, v }, selfHeadingNorm, selfSpeed,
 *       ballNorm, obstaclesNorm: [{ posNorm, velNorm, isGoalpost? }]
 *     }
 *   - Action      A_move = { dirNorm: { u, v } | null, moveMag: number, sprint: boolean }
 */
export class OffballAgentMover {
  constructor() {
    this.isMoving = false;
    this.isFacingBall = false;
    this._alignedAtTarget = false;
  }

  reset() {
    this.isMoving = false;
    this.isFacingBall = false;
    this._alignedAtTarget = false;
  }

  observeAndMove(
    {
      targetNorm,
      urgent = false,
      facingDirNorm = null,
      supportsFacing = false,
      selfNorm,
      selfHeadingNorm,
      selfSpeed = 0,
      ballNorm = null,
      obstaclesNorm = null
    },
    { fieldLength = Config.fullField.length, fieldWidth = Config.fullField.width } = {}
  ) {
    const oCfg = Config.offballAgent || {};
    const isUrgent = Boolean(urgent);
    const stopR = oCfg.arriveStopRadius ?? 0.45;
    const baseResumeR = isUrgent
      ? (stopR + 0.05)
      : Math.max(stopR + 0.05, oCfg.arriveResumeRadius ?? 0.95);
    // Allow small forward drift (~0.45 m) produced while pivoting in W (when supportsFacing === false)
    const resumeR = (!supportsFacing && !isUrgent && this._alignedAtTarget) ? (baseResumeR + 0.45) : baseResumeR;

    // Metric vector in team-relative axes (+u = toward opponent goal, +v = toward team right touchline)
    const halfL = fieldLength * 0.5;
    const halfW = fieldWidth * 0.5;
    const duMeters = (targetNorm.u - selfNorm.u) * halfL;
    const dvMeters = (targetNorm.v - selfNorm.v) * halfW;
    const dist = Math.hypot(duMeters, dvMeters);

    if (this.isMoving) {
      if (dist <= stopR) {
        this.isMoving = false;
        this._alignedAtTarget = false;
      }
    } else if (dist >= resumeR) {
      this.isMoving = true;
      this.isFacingBall = false;
      this._alignedAtTarget = false;
    }

    if (!this.isMoving || dist < 1e-4) {
      if (supportsFacing) {
        this.isFacingBall = false;
        const settledFacing = !isUrgent
          ? (facingDirNorm || computeUnitDirNorm(selfNorm, ballNorm, halfL, halfW, 0.35))
          : null;
        return { dirNorm: null, moveMag: 0, sprint: false, facingDirNorm: settledFacing };
      }

      // Legacy human-gamer-parity settled ball-facing alignment (e.g. CpuGamer Rc):
      // turn gently via W (moveMag = 0.40) to face the ball whenever misaligned (>20° start, <=8° stop).
      if (!isUrgent && ballNorm && typeof selfHeadingNorm === 'number') {
        const bdu = (ballNorm.u - selfNorm.u) * halfL;
        const bdv = (ballNorm.v - selfNorm.v) * halfW;
        const ballDist = Math.hypot(bdu, bdv);
        if (ballDist > 0.35) {
          const ballDirU = bdu / ballDist;
          const ballDirV = bdv / ballDist;
          const desiredBallHeading = Math.atan2(ballDirU, ballDirV);
          const ballAngleErrDeg = (Math.abs(wrapOffballAngle(desiredBallHeading - selfHeadingNorm)) * 180) / Math.PI;
          const faceStartDeg = 20;
          const faceStopDeg = 8;

          if (this.isFacingBall) {
            if (ballAngleErrDeg <= faceStopDeg) {
              this.isFacingBall = false;
            }
          } else if (ballAngleErrDeg > faceStartDeg) {
            this.isFacingBall = true;
            this._alignedAtTarget = true;
          }

          if (this.isFacingBall) {
            return {
              dirNorm: { u: ballDirU, v: ballDirV },
              moveMag: 0.40,
              sprint: false,
              facingDirNorm: null
            };
          }
        } else {
          this.isFacingBall = false;
        }
      } else {
        this.isFacingBall = false;
      }
      return { dirNorm: null, moveMag: 0, sprint: false, facingDirNorm: null };
    }

    this.isFacingBall = false;
    const baseDirU = duMeters / dist;
    const baseDirV = dvMeters / dist;
    const walkDist = oCfg.walkDistanceThreshold ?? 1.25;
    const shouldWalk = !isUrgent && dist < walkDist;

    // Predictive linear-trajectory obstacle avoidance (Closest Point of Approach within avoidRadius = 5m)
    let dirU = baseDirU;
    let dirV = baseDirV;
    const avoidRadius = oCfg.avoidRadius ?? 5.0;
    if (avoidRadius > 0.1 && obstaclesNorm && obstaclesNorm.length > 0) {
      const horizonSec = Math.max(0.3, oCfg.avoidHorizonSec ?? 1.8);
      const playerClear = Math.max(0.5, oCfg.avoidPlayerClearance ?? 1.05);
      const postClear = Math.max(0.35, oCfg.avoidPostClearance ?? 0.65);

      const nominalSpeed = isUrgent ? 6.0 : (shouldWalk ? 1.56 : 4.0);
      const vSelfEst = Math.max(Math.abs(Number(selfSpeed) || 0), nominalSpeed);
      const vSelfU = baseDirU * vSelfEst;
      const vSelfV = baseDirV * vSelfEst;
      const tMax = Math.min(horizonSec, dist / Math.max(0.5, vSelfEst));

      // Orthogonal basis vector to baseDir (consistent handedness across both teamSides)
      const perpU = -baseDirV;
      const perpV = baseDirU;
      const hasHeading = typeof selfHeadingNorm === 'number';
      const curHeadU = hasHeading ? Math.sin(selfHeadingNorm) : baseDirU;
      const curHeadV = hasHeading ? Math.cos(selfHeadingNorm) : baseDirV;

      let avoidU = 0;
      let avoidV = 0;
      let minCloseDist = Infinity;

      for (const obs of obstaclesNorm) {
        if (!obs?.posNorm) continue;
        const ru = (obs.posNorm.u - selfNorm.u) * halfL;
        const rv = (obs.posNorm.v - selfNorm.v) * halfW;
        const distNow = Math.hypot(ru, rv);
        if (distNow > avoidRadius) continue;

        const clearR = obs.radius ?? (obs.isGoalpost ? postClear : playerClear);
        const obsVu = obs.velNorm?.u || 0;
        const obsVv = obs.velNorm?.v || 0;

        // Relative velocity of obstacle in self's planned linear motion frame
        const relVu = obsVu - vSelfU;
        const relVv = obsVv - vSelfV;
        const relV2 = relVu * relVu + relVv * relVv;

        let tCpa = 0;
        if (relV2 > 1e-4) {
          tCpa = -(ru * relVu + rv * relVv) / relV2;
          if (tCpa < 0) tCpa = 0;
          else if (tCpa > tMax) tCpa = tMax;
        }

        const fwdProjNow = ru * baseDirU + rv * baseDirV;
        // Already behind desired path and not encroaching
        if (tCpa <= 1e-4 && fwdProjNow < -0.15 && distNow >= clearR) continue;
        // Beyond the destination along our path and not encroaching
        if (!obs.isGoalpost && fwdProjNow > dist + 0.5 && distNow >= clearR) continue;

        // Predicted relative position at encounter instant tCpa
        const rCpaU = ru + relVu * tCpa;
        const rCpaV = rv + relVv * tCpa;
        const dCpa = Math.hypot(rCpaU, rCpaV);
        if (dCpa >= clearR) continue;

        const penFrac = (clearR - dCpa) / clearR;
        const timeUrg = 1.0 - 0.65 * (tCpa / horizonSec);
        const distUrg = 1.0 - 0.55 * (distNow / avoidRadius);
        const targetFade = (obs.isGoalpost || distNow < clearR * 0.9)
          ? 1.0
          : Math.max(0.25, Math.min(1.0, (dist - 0.50) / 1.10));
        const weight = (0.55 + 1.45 * penFrac) * timeUrg * distUrg * targetFade;

        // Choose consistent pass-around side:
        //   1) If CPA is laterally offset (>12cm), steer to the opposite open side.
        //   2) If near-exact crossing encounter, tuck behind a crossing runner (opposite obs lateral vel).
        //   3) If head-on/stationary, preserve current heading lean or use deterministic right-hand rule (-1).
        const latCpa = rCpaU * perpU + rCpaV * perpV;
        let passSide;
        if (Math.abs(latCpa) > 0.12) {
          passSide = latCpa > 0 ? -1 : 1;
        } else {
          const obsLatV = obsVu * perpU + obsVv * perpV;
          if (Math.abs(obsLatV) > 0.6) {
            passSide = obsLatV > 0 ? -1 : 1;
          } else {
            const curLat = curHeadU * perpU + curHeadV * perpV;
            passSide = Math.abs(curLat) > 0.15 ? (curLat > 0 ? 1 : -1) : -1;
          }
        }

        let steerU = perpU * passSide;
        let steerV = perpV * passSide;

        // Add radial separation if already inside clearance disk
        if (distNow < clearR && distNow > 1e-4) {
          const pushFrac = (clearR - distNow) / clearR;
          steerU += (-ru / distNow) * (0.85 * pushFrac);
          steerV += (-rv / distNow) * (0.85 * pushFrac);
          const sLen = Math.hypot(steerU, steerV);
          if (sLen > 1e-4) {
            steerU /= sLen;
            steerV /= sLen;
          }
        }

        avoidU += steerU * weight;
        avoidV += steerV * weight;
        if (distNow < minCloseDist) minCloseDist = distNow;
      }

      if (Math.hypot(avoidU, avoidV) > 1e-4) {
        const combU = baseDirU + avoidU;
        const combV = baseDirV + avoidV;
        const combLen = Math.hypot(combU, combV);
        if (combLen > 1e-4) {
          const baseAngle = Math.atan2(baseDirU, baseDirV);
          const combAngle = Math.atan2(combU / combLen, combV / combLen);
          const maxDeflectRad = ((minCloseDist < 0.85 ? 105 : 75) * Math.PI) / 180;
          const delta = Math.max(
            -maxDeflectRad,
            Math.min(maxDeflectRad, wrapOffballAngle(combAngle - baseAngle))
          );
          const finalAngle = baseAngle + delta;
          dirU = Math.sin(finalAngle);
          dirV = Math.cos(finalAngle);
        }
      }
    }

    const desiredHeadingNorm = Math.atan2(dirU, dirV);
    const angleErrDeg = (Math.abs(wrapOffballAngle(desiredHeadingNorm - selfHeadingNorm)) * 180) / Math.PI;
    const sprintTurnDeg = oCfg.sprintMaxTurnAngleDeg ?? 30;

    // 3-regime motor policy (W / J / R); sharp reversals (> reverseStopAngleDeg) while in J/R are
    // handled uniformly inside PlayerController via automatic brake-to-S stop-and-pivot.
    //   - R (sprint = true, moveMag = 1.0): ONLY when urgent == true AND aligned within narrow sprintMaxTurnAngleDeg.
    //   - W (sprint = false, moveMag = 0.40 < stickJogThreshold): ONLY when !urgent AND close target (< walkDistanceThreshold).
    //   - J (sprint = false, moveMag = 1.0): default cruising gait in all other cases.
    const sprint = isUrgent && angleErrDeg <= sprintTurnDeg;
    const moveMag = shouldWalk ? 0.40 : 1.0;
    const outFacingDir = (supportsFacing && !isUrgent && !sprint && facingDirNorm)
      ? facingDirNorm
      : null;

    return {
      dirNorm: { u: dirU, v: dirV },
      moveMag,
      sprint,
      facingDirNorm: outFacingDir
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
    this.targetFacingDirNorm = null;
    this.targetPoseHint = null;
    this.targetGkReady = false;
    this.gkDiveTimer = 0;
    this.gkReactionAccum = 0;
    this.gkShotThreatActive = false;
    this.targetWorld = { x: 0, z: 0 };
    this.heldAction = { dirNorm: null, sprint: false, facingDirNorm: null };

    this._plannerAccum = 0;
    this._moverAccum = 0;
    this._initialized = false;
    this._lastCarrierGkInHands = false;
  }

  get stateCode() {
    if (this.gkDiveTimer > 0) return OFFBALL_PLANNER_STATES.GK_DIVE.code;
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
    this.targetFacingDirNorm = null;
    this.targetPoseHint = null;
    this.targetGkReady = false;
    this.gkDiveTimer = 0;
    this.gkReactionAccum = 0;
    this.gkShotThreatActive = false;
    this._lastCarrierGkInHands = false;
    this.heldAction = { dirNorm: null, sprint: false, facingDirNorm: null };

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
    worldFacing = null,
    selfSpeed = 0,
    ballWorldPos = null,
    ballVelWorld = { x: 0, z: 0 },
    ballSpin = 0,
    ballCarrierWorldPos = null,
    carrierGkInHands = false,
    fixedTargetWorld = null,
    fixedTargetUrgent = false,
    ignoreObstacles = false,
    targetPostProcess = null,
    disabledStates = null,
    teamSide = 1,
    hasTeamPossession = false,
    formationId,
    roleCode,
    isGk = false,
    selfId = '',
    selfHeight = 1.80,
    teammatesWorld = [],
    opponentsWorld = [],
    intelligence = Config.sport?.defaultIntelligence ?? 3,
    strength = Config.sport?.defaultStrength ?? 3,
    agility = Config.sport?.defaultAgility ?? 3,
    bodyDimensions = null,
    preferredFoot = 'right',
    isDiving = false,
    fieldLength = Config.fullField.length,
    fieldWidth = Config.fullField.width,
    goalSides = [-1, 1]
  }) {
    const oCfg = Config.offballAgent || {};
    const plannerFreq = computeOffballPlannerFreqHz(intelligence);
    const moverFreq = Math.max(plannerFreq, oCfg.moverFreqHz ?? 15.0);
    const plannerPeriod = 1 / plannerFreq;
    const moverPeriod = 1 / moverFreq;

    const safeDt = Math.max(0, dt || 0);
    this.planner.tickTimers(safeDt);
    this._plannerAccum += safeDt;
    this._moverAccum += safeDt;
    const nowCarrierGkInHands = Boolean(carrierGkInHands);
    if (nowCarrierGkInHands !== this._lastCarrierGkInHands) {
      this._lastCarrierGkInHands = nowCarrierGkInHands;
      // Trigger immediate replan when opposing GK catches/releases ball in hands so B/C exits with zero lag
      if (!isGk) {
        this._plannerAccum = Infinity;
      }
    }
    if (this.gkDiveTimer > 0) {
      this.gkDiveTimer = Math.max(0, this.gkDiveTimer - safeDt);
    }

    // 0. Dedicated GK reactive 3D shot interception & exact dive timing (high-frequency)
    let diveCode = null;
    let diveIsRushClaim = false;
    let gkShotSlideTargetWorld = null;
    if (
      isGk &&
      !isDiving &&
      !ballCarrierWorldPos &&
      !fixedTargetWorld &&
      !(disabledStates && typeof disabledStates.has === 'function' && disabledStates.has('I'))
    ) {
      const halfL = fieldLength * 0.5;
      const ownGoalX = -teamSide * halfL;
      const distFromGoal = (worldPos.x - ownGoalX) * teamSide;
      const clampedDepth = Math.max(0.65, Math.min(5.2, distFromGoal));
      const gkPlaneX = ownGoalX + teamSide * clampedDepth;

      const shotPred = predictBallAtGoalPlane({
        ballWorldPos,
        ballVelWorld,
        ballSpin,
        teamSide,
        fieldLength,
        fieldWidth,
        gkPlaneX
      });
      // Do not panic-dive on gentle teammate back-passes (let GK receive cleanly in R);
      // only dive on own-team free balls if it is a blistering >= 18 m/s own-goal threat!
      const isLiveShotThreat = Boolean(
        shotPred && (!hasTeamPossession || shotPred.speedAtPlane >= 18.0)
      );

      if (isLiveShotThreat) {
        const quality = Math.max(0.50, Math.min(1.50, Number(Config.goalkeeper?.quality) || 1.0));
        const agiU = (Math.max(1, Math.min(5, Number(agility) || 3)) - 1) / 4;
        const intU = (Math.max(1, Math.min(5, Number(intelligence) || 3)) - 1) / 4;
        const reactionDelay = Math.max(0.03, (0.11 - 0.06 * (0.6 * agiU + 0.4 * intU)) / Math.sqrt(quality));

        if (!this.gkShotThreatActive) {
          this.gkShotThreatActive = true;
          this.gkReactionAccum = 0;
        }
        this.gkReactionAccum += safeDt;

        const dGk = bodyDimensions || {
          totalHeight: selfHeight || 1.80,
          hipHeight: (selfHeight || 1.80) * 0.46,
          torsoDepth: 0.21,
          pelvisHeight: 0.14,
          chestHeight: 0.34,
          upperArmLength: 0.30,
          forearmLength: 0.28,
          thighLength: 0.40,
          shinLength: 0.38,
          footHeight: 0.06,
          shoulderOffset: 0.24,
          pelvisWidth: 0.34,
          hipOffset: 0.10,
          thighRadius: 0.075,
          upperArmRadius: 0.055,
          forearmRadius: 0.045
        };
        const effFacing = typeof worldFacing === 'number' ? worldFacing : worldHeading;
        const sel = selectBestGkDiveForShot({
          gkPos: { x: worldPos.x, z: worldPos.z },
          gkFacing: effFacing,
          interceptPoint: shotPred.interceptPoint,
          flightTime: shotPred.flightTime,
          strength,
          agility,
          bodyDimensions: dGk,
          preferredFoot
        });

        // Exact dive timing: wait for reactionDelay without triggering a premature GKS->GKR shuffle;
        // once reacted, either launch the dive right as flightTime <= contactTime + 0.08s or slide
        // laterally in GKL/GKR if the shot is still far/slow (prevents jumping too early on high lobs!).
        if (this.gkReactionAccum >= reactionDelay && sel.profile) {
          if (
            shotPred.flightTime <= sel.profile.contactTime + 0.08 &&
            shotPred.flightTime >= 0.02 &&
            sel.score < 2.45
          ) {
            diveCode = sel.code;
            this.gkDiveTimer = sel.profile.duration;
          } else if (shotPred.flightTime > sel.profile.contactTime + 0.08) {
            const halfGoalW = (Config.goals?.width ?? 7.32) * 0.5;
            gkShotSlideTargetWorld = {
              x: gkPlaneX,
              z: Math.max(-(halfGoalW - 0.15), Math.min(halfGoalW - 0.15, shotPred.interceptPoint.z))
            };
          }
        }
      } else {
        this.gkShotThreatActive = false;
        this.gkReactionAccum = 0;
      }
    } else if (isGk && !isDiving) {
      this.gkShotThreatActive = false;
      this.gkReactionAccum = 0;
    }

    // 0b. GK 6-Yard Claim (GKC) low frontal rush dive (CLS / CLM / CLL) onto opponent-held or
    //     contested free ball in 6-yard box (NEVER when own team holds possession or passed back!)
    if (
      isGk &&
      !isDiving &&
      !diveCode &&
      !fixedTargetWorld &&
      !hasTeamPossession &&
      ballWorldPos &&
      !(disabledStates && typeof disabledStates.has === 'function' && disabledStates.has('I'))
    ) {
      const halfL = fieldLength * 0.5;
      const ownGoalX = -teamSide * halfL;
      const ballDepthFromOwnGoal = (ballWorldPos.x - ownGoalX) * teamSide;
      const inOwnSixYard = ballDepthFromOwnGoal >= -0.2 && ballDepthFromOwnGoal <= 5.5 && Math.abs(ballWorldPos.z) <= 9.16;
      if (inOwnSixYard) {
        const dxB = ballWorldPos.x - worldPos.x;
        const dzB = ballWorldPos.z - worldPos.z;
        const distB = Math.hypot(dxB, dzB);
        const effFacing = typeof worldFacing === 'number' ? worldFacing : worldHeading;
        const angleToBall = distB > 1e-4 ? Math.abs(wrapOffballAngle(Math.atan2(dxB, dzB) - effFacing)) : 0;
        const quality = Math.max(0.50, Math.min(1.50, Number(Config.goalkeeper?.quality) || 1.0));
        const maxRushDiveDist = 3.1 * Math.sqrt(quality);
        if (distB >= 0.25 && distB <= maxRushDiveDist && angleToBall <= (58 * Math.PI) / 180) {
          diveCode = distB < 1.05 ? 'CLS' : (distB < 1.95 ? 'CLM' : 'CLL');
          diveIsRushClaim = true;
          this.gkDiveTimer = 1.05;
        }
      }
    }

    // 1. Planner tick (lower frequency f_plan(I); ZOH holds targetNorm between ticks)
    if (fixedTargetWorld) {
      this.planner.state = OFFBALL_PLANNER_STATES.TARGET.id;
      this.targetUrgent = Boolean(fixedTargetUrgent);
      this.targetPoseHint = null;
      this.targetGkReady = false;
      this.targetWorld.x = fixedTargetWorld.x;
      this.targetWorld.z = fixedTargetWorld.z;
      this.targetNorm = worldToTeamNormalized(fixedTargetWorld, teamSide, fieldLength, fieldWidth, false);
      if (!this.targetUrgent && ballWorldPos && worldPos) {
        const distFixed = Math.hypot(fixedTargetWorld.x - worldPos.x, fixedTargetWorld.z - worldPos.z);
        const maxFaceDist = Math.max(0, oCfg.targetFacingMaxDistance ?? 12.0);
        if (isGk || distFixed <= maxFaceDist) {
          const selfNormTmp = worldToTeamNormalized(worldPos, teamSide, fieldLength, fieldWidth, false);
          const ballNormTmp = worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth, false);
          this.targetFacingDirNorm = computeUnitDirNorm(selfNormTmp, ballNormTmp, fieldLength * 0.5, fieldWidth * 0.5);
        } else {
          this.targetFacingDirNorm = null;
        }
      } else {
        this.targetFacingDirNorm = null;
      }
    } else if (!this._initialized || this._plannerAccum >= plannerPeriod) {
      this._plannerAccum = (this._initialized && Number.isFinite(this._plannerAccum))
        ? (this._plannerAccum % plannerPeriod)
        : 0;
      const ballNorm = worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth);
      const ballPosY = Number.isFinite(ballWorldPos?.y) ? ballWorldPos.y : (Config.ball?.radius ?? 0.11);
      const ballVelNorm = {
        u: teamSide * (ballVelWorld?.x || 0),
        v: teamSide * (ballVelWorld?.z || 0),
        y: Number.isFinite(ballVelWorld?.y) ? ballVelWorld.y : 0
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
        velNorm: {
          u: teamSide * (Number(opp.vx) || 0),
          v: teamSide * (Number(opp.vz) || 0)
        },
        speed: Math.abs(Number(opp.speed) || 0),
        isGk: Boolean(opp.isGk)
      }));

      const plan = this.planner.observeAndPlan(
        {
          ballNorm,
          ballPosY,
          ballVelNorm,
          ballSpin,
          hasTeamPossession,
          ballCarrierNorm,
          carrierGkInHands: nowCarrierGkInHands,
          formationId,
          roleCode,
          isGk,
          selfId,
          selfHeight,
          selfNorm,
          teammates,
          opponents
        },
        { fieldLength, fieldWidth, inSetPiece: typeof targetPostProcess === 'function', disabledStates }
      );
      this.targetNorm = plan.targetNorm;
      this.targetUrgent = Boolean(plan.urgent);
      this.targetFacingDirNorm = plan.facingDirNorm || null;
      this.targetPoseHint = plan.poseHint || null;
      this.targetGkReady = Boolean(plan.gkReady);
      const tw = teamNormalizedToWorld(this.targetNorm, teamSide, fieldLength, fieldWidth);
      this.targetWorld.x = tw.x;
      this.targetWorld.z = tw.z;
    }

    // If GK is tracking an incoming slow/distant shot before dive timing triggers, slide smoothly onto its Z line
    if (gkShotSlideTargetWorld) {
      this.targetWorld.x = gkShotSlideTargetWorld.x;
      this.targetWorld.z = gkShotSlideTargetWorld.z;
      this.targetNorm = worldToTeamNormalized(this.targetWorld, teamSide, fieldLength, fieldWidth);
      this.targetUrgent = false;
      this.targetGkReady = true;
    }

    // Optional Match Rules R4 target projection (planner keeps running normally; target is projected into R4)
    let effectiveTargetNorm = this.targetNorm;
    let effectiveUrgent = this.targetUrgent;
    if (typeof targetPostProcess === 'function') {
      const projected = targetPostProcess({
        x: this.targetWorld.x,
        z: this.targetWorld.z,
        urgent: this.targetUrgent
      });
      if (projected) {
        this.targetWorld.x = projected.x;
        this.targetWorld.z = projected.z;
        effectiveTargetNorm = worldToTeamNormalized(this.targetWorld, teamSide, fieldLength, fieldWidth);
        this.targetNorm = effectiveTargetNorm;
        if (typeof projected.urgent === 'boolean') {
          effectiveUrgent = projected.urgent;
          this.targetUrgent = effectiveUrgent;
        }
      }
    }

    // 2. Mover tick (higher frequency f_move; ZOH holds heldAction between ticks)
    //    Uses unclamped normalized coordinates so players in the out-of-bounds apron compute true
    //    metric vectors back to touchline/corner restart spots instead of clamping onto the line!
    if (!this._initialized || this._moverAccum >= moverPeriod) {
      this._moverAccum = (this._initialized && Number.isFinite(this._moverAccum))
        ? (this._moverAccum % moverPeriod)
        : 0;
      const selfNorm = worldToTeamNormalized(worldPos, teamSide, fieldLength, fieldWidth, false);
      const ballNorm = ballWorldPos
        ? worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth, false)
        : null;
      const effWorldAngle = typeof worldFacing === 'number' ? worldFacing : worldHeading;
      const selfHeadingNorm = teamSide >= 0
        ? wrapOffballAngle(effWorldAngle)
        : wrapOffballAngle(effWorldAngle + Math.PI);
      // In defensive pressing states B and C, tighten CPA clearance around the opposing ball carrier
      // (0.65 m instead of 1.05 m) so off-ball defenders stay tight inside tackle range without opening
      // a wide lane for the carrier while still avoiding unintended violent head-on body collisions.
      let carrierObstacleId = null;
      let carrierClearance = null;
      if (
        !isGk &&
        ballCarrierWorldPos &&
        (this.planner.state === OFFBALL_PLANNER_STATES.BLOCK.id ||
          this.planner.state === OFFBALL_PLANNER_STATES.CLOSE.id)
      ) {
        let bestD = 1.25;
        for (const opp of opponentsWorld) {
          const wp = opp?.worldPos || opp;
          if (!wp) continue;
          const d = Math.hypot((wp.x || 0) - ballCarrierWorldPos.x, (wp.z || 0) - ballCarrierWorldPos.z);
          if (d < bestD) {
            bestD = d;
            carrierObstacleId = opp.id;
          }
        }
        if (carrierObstacleId) {
          carrierClearance = 0.65;
        }
      }

      const obstaclesNorm = ignoreObstacles
        ? null
        : buildMoverObstaclesNorm({
            selfId,
            teammatesWorld,
            opponentsWorld,
            excludeObstacleId: null,
            carrierObstacleId,
            carrierClearance,
            teamSide,
            fieldLength,
            fieldWidth,
            goalSides
          });
      this.heldAction = this.mover.observeAndMove(
        {
          targetNorm: effectiveTargetNorm,
          urgent: effectiveUrgent,
          facingDirNorm: this.targetFacingDirNorm,
          supportsFacing: true,
          selfNorm,
          selfHeadingNorm,
          selfSpeed,
          ballNorm,
          obstaclesNorm
        },
        { fieldLength, fieldWidth }
      );
      this._initialized = true;
    }

    // 3. Transform team-normalized motor action (d, moveMag, sprint, facingDir) back to world InputState
    const hasFacing = Boolean(this.heldAction.facingDirNorm);
    const facingX = hasFacing ? teamSide * this.heldAction.facingDirNorm.u : 0;
    const facingZ = hasFacing ? teamSide * this.heldAction.facingDirNorm.v : 0;
    const distToTargetWorld = Math.hypot(
      this.targetWorld.x - worldPos.x,
      this.targetWorld.z - worldPos.z
    );
    const gkReady = Boolean(isGk && this.targetGkReady && !effectiveUrgent && distToTargetWorld <= 4.5);

    if (!this.heldAction.dirNorm) {
      return {
        moveX: 0,
        moveZ: 0,
        moveMag: 0,
        hasMove: false,
        hasFacing,
        facingX,
        facingZ,
        pass: false,
        shoot: false,
        sprint: false,
        poseHint: null,
        gkReady,
        diveCode,
        diveIsRushClaim
      };
    }

    return {
      moveX: teamSide * this.heldAction.dirNorm.u,
      moveZ: teamSide * this.heldAction.dirNorm.v,
      moveMag: this.heldAction.moveMag ?? 1.0,
      hasMove: true,
      hasFacing,
      facingX,
      facingZ,
      pass: false,
      shoot: false,
      sprint: Boolean(this.heldAction.sprint),
      poseHint: this.targetPoseHint,
      gkReady,
      diveCode,
      diveIsRushClaim
    };
  }
}
