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
  INTERCEPT: { id: 'INTERCEPT', code: 'I', label: 'Intercept Ball' },
  MARK:      { id: 'MARK',      code: 'M', label: 'Mark Opponent' },
  RECEIVE:   { id: 'RECEIVE',   code: 'R', label: 'Receive Ball' },
  LANE:      { id: 'LANE',      code: 'L', label: 'Passing Lane' }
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
 * Finite-state machine with deterministic total transition priority order:
 *   - Goalkeepers (isGk): T
 *   - Out of possession (!hasTeamPossession): B ~ I  >  M  >  T (direct defensive transitions)
 *   - In possession (hasTeamPossession):      R ~ L  >  T (with F *Free* planned next)
 * States:
 *   - T (Target, urgent=false): tactical formation law
 *   - B (Block, urgent=true): closest n non-GK teammates to opponent ball carrier (exit n+1)
 *   - I (Intercept, urgent=true): closest reachable non-GK teammate onto free-ball segment
 *   - M (Mark, urgent=false): Voronoi-closest non-GK teammate to an unmarked non-carrier opponent
 *     in the defensive mark zone, targeting a goal-side shadow position
 *   - R (Receive, urgent=true): first non-GK teammate along an incoming free ball's forward ray
 *     within receiveCorridorRadius (or closest teammate to a stopped free ball), targeting the
 *     estimated meeting point along the decelerating trajectory
 *   - L (Passing Lane, urgent=false): closest n non-GK teammates (excluding carrier, exit n+1)
 *     sliding along the circle centered at the ball carrier (radius >= d) to the closest in-bounds
 *     point whose passing segment C->Q stays >= d away from all opponents and other teammates.
 */
export class OffballAgentPlanner {
  constructor() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
    this.lastLaneAngle = null;
  }

  get stateCode() {
    return OFFBALL_PLANNER_STATES[this.state]?.code || 'T';
  }

  reset() {
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
    this.lastLaneAngle = null;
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

    const selfEntry = candidates[myRank - 1];
    const pu = selfEntry.tm.posNorm.u * halfL;
    const pv = selfEntry.tm.posNorm.v * halfW;
    const clearD = Math.max(1.0, oCfg.laneClearanceDistance ?? 3.5);
    const radius = Math.max(clearD, selfEntry.dist);
    const baseAngle = selfEntry.dist > 1e-4 ? Math.atan2(pv - cv, pu - cu) : 0;

    // Gather all obstacles (opponents + other outfield teammates, excluding self and carrier)
    const obstacles = [];
    for (const opp of opponents) {
      obstacles.push({ x: opp.posNorm.u * halfL, z: opp.posNorm.v * halfW });
    }
    for (const tm of outfieldTeammates) {
      if (tm.id === selfId || tm.id === carrierId) continue;
      obstacles.push({ x: tm.posNorm.u * halfL, z: tm.posNorm.v * halfW });
    }

    const margin = 1.5;
    const maxU = Math.max(1.0, halfL - margin);
    const maxV = Math.max(1.0, halfW - margin);

    const evaluateAngle = (ang) => {
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const qu = cu + radius * cosA;
      const qv = cv + radius * sinA;
      if (Math.abs(qu) > maxU || Math.abs(qv) > maxV) return null;

      let minDist = Infinity;
      for (const obs of obstacles) {
        const ox = obs.x - cu;
        const oz = obs.z - cv;
        const proj = ox * cosA + oz * sinA;
        // Obstacles strictly behind the carrier (proj <= 0) do not block the passing lane
        // and are mathematically guaranteed to be >= radius >= clearD away from Q.
        if (proj <= 0) continue;
        const sClamped = Math.min(radius, proj);
        const d = Math.hypot(ox - sClamped * cosA, oz - sClamped * sinA);
        if (d < minDist) minDist = d;
      }

      return { ang, qu, qv, minDist, forwardBias: cosA };
    };

    const scoreTie = (cand) => {
      let score = cand.forwardBias * 0.25;
      if (wasInLane && this.lastLaneAngle !== null) {
        const diff = Math.abs(wrapOffballAngle(cand.ang - this.lastLaneAngle));
        score -= diff * 0.4;
      }
      return score;
    };

    // Search symmetrically outward from current angle (0, +/-5 deg, +/-10 deg, ... +/-180 deg)
    const stepRad = (5 * Math.PI) / 180;
    const halfSteps = 36;
    let bestFallback = null;
    let chosen = null;

    const considerFallback = (cand) => {
      if (!cand) return;
      if (
        !bestFallback ||
        cand.minDist > bestFallback.minDist + 1e-4 ||
        (Math.abs(cand.minDist - bestFallback.minDist) <= 1e-4 && scoreTie(cand) > scoreTie(bestFallback))
      ) {
        bestFallback = cand;
      }
    };

    const c0 = evaluateAngle(baseAngle);
    considerFallback(c0);
    if (c0 && c0.minDist >= clearD) {
      chosen = c0;
    } else {
      for (let k = 1; k <= halfSteps; k++) {
        const delta = k * stepRad;
        const cp = evaluateAngle(wrapOffballAngle(baseAngle + delta));
        const cm = k < halfSteps ? evaluateAngle(wrapOffballAngle(baseAngle - delta)) : null;
        considerFallback(cp);
        considerFallback(cm);

        const pOk = Boolean(cp && cp.minDist >= clearD);
        const mOk = Boolean(cm && cm.minDist >= clearD);
        if (pOk && mOk) {
          chosen = scoreTie(cp) >= scoreTie(cm) ? cp : cm;
          break;
        } else if (pOk) {
          chosen = cp;
          break;
        } else if (mOk) {
          chosen = cm;
          break;
        }
      }
    }

    const finalPick = chosen || bestFallback;
    if (!finalPick) return null;

    return {
      angle: finalPick.ang,
      targetNorm: {
        u: clampNormCoord(finalPick.qu / halfL),
        v: clampNormCoord(finalPick.qv / halfW)
      }
    };
  }

  #evaluateReceive(selfId, outfieldTeammates, ballNorm, ballVelNorm, halfL, halfW, oCfg) {
    const b0u = ballNorm.u * halfL;
    const b0v = ballNorm.v * halfW;
    const vU = ballVelNorm?.u || 0;
    const vV = ballVelNorm?.v || 0;
    const vMag = Math.hypot(vU, vV);

    // Nearly stationary loose ball in team possession -> closest non-GK teammate collects it
    if (vMag < 0.5) {
      let closest = null;
      for (const tm of outfieldTeammates) {
        const d = Math.hypot(tm.posNorm.u * halfL - b0u, tm.posNorm.v * halfW - b0v);
        if (
          !closest ||
          d < closest.d - 1e-6 ||
          (Math.abs(d - closest.d) <= 1e-6 && tm.id < closest.id)
        ) {
          closest = { id: tm.id, d };
        }
      }
      if (!closest || closest.id !== selfId) return null;
      return {
        targetNorm: {
          u: clampNormCoord(ballNorm.u),
          v: clampNormCoord(ballNorm.v)
        }
      };
    }

    // Moving free ball -> first non-GK teammate along forward ray within receiveCorridorRadius
    const dirU = vU / vMag;
    const dirV = vV / vMag;
    const corridorR = Math.max(0.5, oCfg.receiveCorridorRadius ?? 3.0);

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

    // Estimate earliest meeting point b(t*) along the decelerating rolling trajectory
    const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 4.0);
    const sStop = (vMag * vMag) / (2 * aRoll);
    const sPitch = computeRayPitchExit(b0u, b0v, dirU, dirV, halfL, halfW);
    const sMax = Math.max(0, Math.min(sStop, sPitch));
    const disc = Math.max(0, vMag * vMag - 2 * aRoll * sMax);
    const tMax = sMax > 0 ? Math.max(0, (vMag - Math.sqrt(disc)) / aRoll) : 0;
    const sprintSpeed = Math.max(1.0, winner.tm.sprintSpeed || Config.poses.running.translationalSpeed || 5.25);

    const ballSAt = (t) => Math.min(sMax, vMag * t - 0.5 * aRoll * t * t);
    const marginAt = (t) => {
      const s = ballSAt(t);
      const bx = b0u + s * dirU;
      const bz = b0v + s * dirV;
      return Math.hypot(bx - winner.pu, bz - winner.pv) - sprintSpeed * t;
    };

    let meetS = Math.min(sMax, winner.sProj);
    if (tMax > 1e-4) {
      const samples = 20;
      let tLo = 0;
      let tHi = -1;
      for (let i = 1; i <= samples; i++) {
        const ti = (tMax * i) / samples;
        if (marginAt(ti) <= 0) {
          tHi = ti;
          tLo = (tMax * (i - 1)) / samples;
          break;
        }
      }
      if (tHi >= 0) {
        for (let iter = 0; iter < 8; iter++) {
          const mid = 0.5 * (tLo + tHi);
          if (marginAt(mid) <= 0) tHi = mid;
          else tLo = mid;
        }
        meetS = ballSAt(tHi);
      } else if (sMax < winner.sProj) {
        // Short pass comes to rest before reaching the player -> meet it at its stopping point
        meetS = sMax;
      }
    }

    const tu = b0u + meetS * dirU;
    const tv = b0v + meetS * dirV;
    return {
      targetNorm: {
        u: clampNormCoord(tu / halfL),
        v: clampNormCoord(tv / halfW)
      }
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

    // Priority 0: Goalkeepers always stay in base state T (urgent = false)
    if (isGk) {
      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      this.markedOpponentId = null;
      this.lastLaneAngle = null;
      return {
        targetNorm: evaluateRoleNormalizedTarget(role, Boolean(hasTeamPossession), ballNorm),
        urgent: false
      };
    }

    const outfieldTeammates = teammates.filter((tm) => !tm.isGk);

    // =========================================================================
    // IN POSSESSION (hasTeamPossession === true): R ~ L > T (F planned next)
    // =========================================================================
    if (hasTeamPossession) {
      this.markedOpponentId = null;
      if (ballCarrierNorm === null) {
        this.lastLaneAngle = null;
        const recPlan = this.#evaluateReceive(
          selfId,
          outfieldTeammates,
          ballNorm,
          ballVelNorm,
          halfL,
          halfW,
          oCfg
        );
        if (recPlan) {
          this.state = OFFBALL_PLANNER_STATES.RECEIVE.id;
          return {
            targetNorm: recPlan.targetNorm,
            urgent: true
          };
        }
      } else {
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
            urgent: false
          };
        }
      }
      this.state = OFFBALL_PLANNER_STATES.TARGET.id;
      this.lastLaneAngle = null;
      return {
        targetNorm: evaluateRoleNormalizedTarget(role, true, ballNorm),
        urgent: false
      };
    }

    this.lastLaneAngle = null;

    // -------------------------------------------------------------------------
    // Priority 1a: State B (Block opponent ball carrier, urgent = true) when ballCarrierNorm != null
    // -------------------------------------------------------------------------
    if (ballCarrierNorm !== null) {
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

      if (blockActive) {
        this.state = OFFBALL_PLANNER_STATES.BLOCK.id;
        this.markedOpponentId = null;
        return {
          targetNorm: {
            u: clampNormCoord(ballCarrierNorm.u),
            v: clampNormCoord(ballCarrierNorm.v)
          },
          urgent: true
        };
      }
    } else {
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
        this.markedOpponentId = null;
        return {
          targetNorm: {
            u: clampNormCoord(bestReachable.qu / halfL),
            v: clampNormCoord(bestReachable.qv / halfW)
          },
          urgent: true
        };
      }
    }

    // -------------------------------------------------------------------------
    // Priority 2: State M (Mark unmarked opponent in defensive zone, urgent = false)
    // -------------------------------------------------------------------------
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
        urgent: false
      };
    }

    // -------------------------------------------------------------------------
    // Priority 3: Fallback base state T (Target, urgent = false)
    // -------------------------------------------------------------------------
    this.state = OFFBALL_PLANNER_STATES.TARGET.id;
    this.markedOpponentId = null;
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
