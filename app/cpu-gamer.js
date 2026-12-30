import { TWO_PI } from './math.js';
import { Config } from './config.js';
import {
  estimatePassDistance,
  computeAssistedKickHeading,
  computeBallReceiveTarget,
  isReceiveTargetContested
} from './player.js';
import { worldToTeamNormalized } from './formations.js';
import { OffballAgentMover, buildMoverObstaclesNorm } from './offball-agent.js';

/**
 * Canonical high-level strategic FSM states for cpu-gamer-intent.
 * Possession intents: HOLD (consolidate), ADV (advance attack), SHOOT (finish on goal).
 * Out-of-possession intent: PRESS (immediate press).
 */
export const CPU_GAMER_INTENTS = {
  HOLD:      { id: 'HOLD',      code: 'H',  label: 'Hold Possession' },
  ADV:       { id: 'ADV',       code: 'A',  label: 'Advance Attack' },
  SHOOT:     { id: 'SHOOT',     code: 'S',  label: 'Shoot on Goal' },
  PRESS:     { id: 'PRESS',     code: 'P',  label: 'Immediate Press' },
  SET_PIECE: { id: 'SET_PIECE', code: 'SP', label: 'Set Piece' }
};

/**
 * Canonical low-level execution FSM states for cpu-gamer-actuator.
 */
export const CPU_GAMER_ACTUATOR_STATES = {
  RECEIVE:     { id: 'RECEIVE',     code: 'Rc', label: 'Receive Ball' },
  EVADE:       { id: 'EVADE',       code: 'Ev', label: 'Evade Pressure' },
  ADVANCE:     { id: 'ADVANCE',     code: 'Ad', label: 'Advance Dribble' },
  PASS:        { id: 'PASS',        code: 'Pa', label: 'Pass' },
  SHOOT_EXEC:  { id: 'SHOOT_EXEC',  code: 'Sh', label: 'Shoot' },
  SHOOT_SETUP: { id: 'SHOOT_SETUP', code: 'Su', label: 'Setup Shot' },
  SWITCH:      { id: 'SWITCH',      code: 'Sw', label: 'Switch Defender' },
  TACKLE:      { id: 'TACKLE',      code: 'Tk', label: 'Standing Tackle' },
  SLIDE:       { id: 'SLIDE',       code: 'Sl', label: 'Slide Tackle' },
  CHASE:       { id: 'CHASE',       code: 'Ch', label: 'Chase Ball' }
};

/**
 * Evaluates emergency Slide Tackle (TS / B out of possession) feasibility and urgency score
 * for `cpu-gamer-actuator` in PRESS:
 *   - Higher score as opposing carrier gets closer to our own goal,
 *   - Higher score as the number of outfield teammates between carrier and own goal decreases,
 *   - Sharp step penalty inside own penalty box to avoid giving away reckless penalties,
 *   - Geometry & legality lookahead along the tackler's slide glide (Agility-weighted).
 */
export function evaluateCpuSlideTackleScore({
  active,
  carrier,
  ballPos,
  teammates = [],
  teamSide = 1,
  fieldLength = 105,
  fieldWidth = 68,
  skillRating = 3
}) {
  const cCfg = Config.cpuGamer || {};
  const sCfg = Config.slideTackle || {};
  const side = teamSide || 1;
  const ownGoalX = -side * (fieldLength * 0.5);
  const ownGoalZ = 0;

  const distToOwnGoal = Math.hypot(carrier.x - ownGoalX, carrier.z - ownGoalZ);
  const goalProx = Math.max(0, Math.min(1, 1 - (distToOwnGoal - 10.0) / Math.max(20.0, fieldLength * 0.55)));

  // Count outfield teammates positioned closer to own goal than carrier within defensive corridor
  const carrierGoalDepth = (carrier.x - ownGoalX) * side;
  let coverCount = 0;
  for (const tm of teammates) {
    if (!tm || tm.isGk || tm.id === active.id) continue;
    const tmGoalDepth = (tm.x - ownGoalX) * side;
    if (tmGoalDepth < carrierGoalDepth - 0.5 && Math.abs(tm.z - carrier.z) <= 16.0) {
      coverCount++;
    }
  }
  const coverUrgency = coverCount === 0 ? 1.0 : coverCount === 1 ? 0.58 : coverCount === 2 ? 0.25 : 0.05;

  // Penalty-box step penalty (16.5 m x 40.32 m regulation box)
  const boxDepth = 16.5;
  const boxHalfW = 20.16;
  const inOwnPenaltyBox =
    (Math.abs(carrier.x - ownGoalX) <= boxDepth && Math.abs(carrier.z) <= boxHalfW) ||
    (Math.abs(active.x - ownGoalX) <= boxDepth && Math.abs(active.z) <= boxHalfW);
  const boxPenalty = inOwnPenaltyBox ? (cCfg.slideTackleBoxPenalty ?? 0.55) : 0.0;

  // Geometric intercept lookahead along tackler's current heading
  const reachR = Math.max(0.55, sCfg.reachRadius ?? 1.50);
  const fwdReach = sCfg.footForwardReach ?? 1.08;
  const prefSign = (active.preferredFoot === 'left') ? 1 : -1;
  const latReach = (sCfg.footLateralReach ?? 0.18) * prefSign;

  const sinH = Math.sin(active.heading || 0);
  const cosH = Math.cos(active.heading || 0);
  const aSpd = Math.abs(Number(active.speed) || 0);
  const slideTravel = aSpd < 0.6 ? 0.95 : aSpd < 2.6 ? 1.85 : aSpd < 5.2 ? 2.95 : 4.20;

  const cVx = Number(carrier.vx) || 0;
  const cVz = Number(carrier.vz) || 0;
  const cHead = typeof carrier.heading === 'number'
    ? carrier.heading
    : Math.atan2(-side, 0);
  const cFwdX = Math.sin(cHead);
  const cFwdZ = Math.cos(cHead);

  const sk = Math.max(1, Math.min(5, Number(skillRating) || 3));
  const uSkill = (sk - 1) / 4;
  const minSAdv = -0.20 + uSkill * 0.25;      // -0.20m (1★) -> +0.05m (5★)
  const maxApproachDeg = 142 - uSkill * 22;   // 142° (1★) -> 120° (5★)

  let bestGeom = -Infinity;
  const sampleTs = [0.16, 0.28, 0.42];
  for (const t of sampleTs) {
    const glideFrac = Math.min(1.0, t / 0.62);
    const ax = active.x + sinH * slideTravel * glideFrac;
    const az = active.z + cosH * slideTravel * glideFrac;
    const cx = carrier.x + cVx * t;
    const cz = carrier.z + cVz * t;
    const bx = (ballPos?.x ?? carrier.x) + cVx * t;
    const bz = (ballPos?.z ?? carrier.z) + cVz * t;

    const footX = ax + sinH * fwdReach + cosH * latReach;
    const footZ = az + cosH * fwdReach - sinH * latReach;
    const dBody = Math.hypot(footX - cx, footZ - cz);
    const dBall = Math.hypot(footX - bx, footZ - bz);
    if (Math.min(dBody, dBall) > reachR * 0.94) continue;

    const dxCT = ax - cx;
    const dzCT = az - cz;
    const dCT = Math.hypot(dxCT, dzCT);
    const approachDot = dCT > 1e-4
      ? Math.max(-1, Math.min(1, (dxCT * cFwdX + dzCT * cFwdZ) / dCT))
      : 0;
    const approachDeg = (Math.acos(approachDot) * 180) / Math.PI;
    if (approachDeg > maxApproachDeg) continue;

    const sAdv = (footX - cx) * cFwdX + (footZ - cz) * cFwdZ;
    if (sAdv < minSAdv) continue;

    const advNorm = Math.max(0, Math.min(1, (sAdv + 0.25) / 1.15));
    const frontFactor = (approachDot + 1.0) * 0.5;
    const agiBonus = 0.07 * ((active.agility ?? 3) - 3);
    const geom = Math.max(0, Math.min(1, 0.45 * advNorm + 0.35 * frontFactor + 0.20 + agiBonus));
    if (geom > bestGeom) bestGeom = geom;
  }

  const feasible = bestGeom > -Infinity;
  const geomQuality = feasible ? bestGeom : 0;
  const score = 0.42 * goalProx + 0.36 * coverUrgency + 0.32 * geomQuality - boxPenalty;
  const threshold = (cCfg.slideTackleThreshold ?? 0.78) + (uSkill - 0.5) * 0.10;

  return {
    feasible,
    shouldSlide: feasible && score >= threshold,
    score,
    threshold,
    goalProx,
    coverCount,
    coverUrgency,
    inOwnPenaltyBox,
    boxPenalty,
    geomQuality
  };
}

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
 * Estimates the optimal meeting point along a decelerating free-ball path using the shared
 * computeBallReceiveTarget helper (identical to offball-agent state R).
 */
function estimateBallMeetingPoint(playerPos, ballPos, ballVel, runnerSpeed, halfL, halfW) {
  const playerFacing = typeof playerPos?.facing === 'number'
    ? playerPos.facing
    : (typeof playerPos?.heading === 'number' ? playerPos.heading : null);
  return computeBallReceiveTarget({
    playerPos,
    playerHeading: playerFacing,
    playerHeight: Number.isFinite(playerPos?.height) ? playerPos.height : 1.80,
    runnerSpeed: runnerSpeed || (Config.poses?.jogging?.translationalSpeed ?? 4.0),
    ballPos,
    ballVel,
    halfL,
    halfW
  });
}

/**
 * Selects the best of 5 quantized pass charge levels ('veryShort' | 'short' | 'med' | 'long' | 'veryLong')
 * whose estimated low-pass travel distance best matches `targetDist` (m).
 */
function selectQuantizedPassLevel(targetDist, distMult = 1.12) {
  const cCfg = Config.cpuGamer || {};
  const pCfg = Config.player || {};
  const levels = cCfg.passChargeLevels || {
    veryShort: 0.08,
    short: 0.20,
    med: 0.36,
    long: 0.56,
    veryLong: 0.82
  };
  const minSpeed = pCfg.passMinSpeed ?? 8.0;
  const maxSpeed = pCfg.passMaxSpeed ?? 30.0;

  // Aim slightly past feet (~1.12x) or settle gently on running line (~1.03x)
  const desiredDist = Math.max(2.5, targetDist * distMult);
  let bestKey = 'veryShort';
  let bestCharge = levels.veryShort ?? 0.08;
  let bestErr = Infinity;

  for (const [key, charge] of Object.entries(levels)) {
    const speed = minSpeed + charge * (maxSpeed - minSpeed);
    const estDist = estimatePassDistance(speed, 0.0).totalDist;
    const err = Math.abs(estDist - desiredDist);
    if (err < bestErr) {
      bestErr = err;
      bestKey = key;
      bestCharge = charge;
    }
  }

  const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);
  return {
    level: bestKey,
    charge: bestCharge,
    durationSec: bestCharge * chargeDur
  };
}

/**
 * Selects the best of 5 quantized charge levels for a high lofted pass (loftFactor = 1.0)
 * matching the descending first-arc intercept at mid-body height (~48% of `targetHeight`) to `targetDist` (m).
 */
function selectQuantizedLoftPassLevel(targetDist, targetHeight = 1.80) {
  const cCfg = Config.cpuGamer || {};
  const pCfg = Config.player || {};
  const levels = cCfg.passChargeLevels || {
    veryShort: 0.08,
    short: 0.20,
    med: 0.36,
    long: 0.56,
    veryLong: 0.82
  };
  const minSpeed = pCfg.passMinSpeed ?? 8.0;
  const maxHighSpeed = pCfg.passMaxSpeedHigh ?? 44.0;
  const catchY = Math.max(0.45, Math.min(1.15, (Number(targetHeight) || 1.80) * 0.48));
  const desiredDist = Math.max(10.0, targetDist);

  let bestKey = 'long';
  let bestCharge = levels.long ?? 0.56;
  let bestErr = Infinity;

  for (const [key, charge] of Object.entries(levels)) {
    const speed = minSpeed + charge * (maxHighSpeed - minSpeed);
    const elevDeg = 34 * (0.35 + 0.65 * charge);
    const elevRad = (elevDeg * Math.PI) / 180;
    const est = estimatePassDistance(speed, elevRad, Config.ball?.freePhysics || {}, catchY);
    const effDist = est.descendCatchDist > 0.5 ? est.descendCatchDist : (est.firstBounceDist > 0.5 ? est.firstBounceDist : est.totalDist);
    const err = Math.abs(effDist - desiredDist);
    if (err < bestErr) {
      bestErr = err;
      bestKey = key;
      bestCharge = charge;
    }
  }

  const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);
  return {
    level: bestKey,
    charge: bestCharge,
    durationSec: bestCharge * chargeDur
  };
}

/**
 * Computes worst-case opponent interception time margin for a HIGH lofted pass:
 *   - Evaluates immediate takeoff block risk (s in [0.4m, 4.5m]) while the ball is still rising.
 *   - Evaluates a full 360-deg arrival race for EVERY opponent on the pitch toward the landing spot
 *     against the real aerial flight time (so opponents 6-12m away who can easily sprint to the drop
 *     zone during a ~2s flight are never ignored!).
 */
function computeLoftInterceptionTimeMargin(ax, az, launchHeading, launchSpeed, elevRad, passDist, opponents, minReceiveTime = 0) {
  if (!opponents || opponents.length === 0 || passDist <= 5.0) return Infinity;
  const ux = Math.sin(launchHeading);
  const uz = Math.cos(launchHeading);
  const est = estimatePassDistance(launchSpeed, elevRad);
  const flightTime = Math.max(
    0.35,
    est.firstBounceTime > 0.1
      ? est.firstBounceTime
      : (passDist / Math.max(8.0, launchSpeed * Math.cos(elevRad)))
  );
  const receiveTime = Math.max(flightTime, Number(minReceiveTime) || 0);
  const horizSpeed0 = Math.max(4.0, launchSpeed * Math.cos(elevRad));
  const takeoffZoneMax = 4.5;
  const landX = ax + ux * passDist;
  const landZ = az + uz * passDist;
  const reach = 1.05;
  const oppTurnRateEst = 5.5;

  let minMargin = Infinity;
  for (const opp of opponents) {
    const oppSpeed = Math.max(3.0, opp.sprintSpeed || 5.5);

    // 1. Takeoff block risk while ball is still low (< ~2.4m)
    const ox = opp.x - ax;
    const oz = opp.z - az;
    const s = ox * ux + oz * uz;
    if (s >= 0.4 && s <= takeoffZoneMax) {
      const qx = ax + ux * s;
      const qz = az + uz * s;
      const perp = Math.hypot(opp.x - qx, opp.z - qz);
      const effDist = Math.max(0, perp - reach);
      let turnT = 0;
      if (effDist > 0.20 && typeof opp.heading === 'number') {
        const angToQ = Math.atan2(qx - opp.x, qz - opp.z);
        turnT = Math.abs(wrapCpuAngle(angToQ - opp.heading)) / oppTurnRateEst;
      }
      const tBallTakeoff = s / horizSpeed0;
      const tOppTakeoff = (effDist / oppSpeed) + turnT;
      const takeoffMargin = tOppTakeoff - tBallTakeoff;
      if (takeoffMargin < minMargin) minMargin = takeoffMargin;
    }

    // 2. Full 360-deg landing-zone arrival race for every opponent toward (landX, landZ)
    const dLand = Math.hypot(opp.x - landX, opp.z - landZ);
    const effLandDist = Math.max(0, dLand - reach);
    let turnLandT = 0;
    if (effLandDist > 0.20 && typeof opp.heading === 'number') {
      const angToLand = Math.atan2(landX - opp.x, landZ - opp.z);
      turnLandT = Math.abs(wrapCpuAngle(angToLand - opp.heading)) / oppTurnRateEst;
    }
    const tOppLand = (effLandDist / oppSpeed) + turnLandT;
    const landMargin = tOppLand - receiveTime;
    if (landMargin < minMargin) minMargin = landMargin;
  }
  return minMargin;
}

/**
 * Computes minimum opponent arrival-time margin `min(t_opp(Q) - tTeammate)` at a future
 * running-line meeting point Q = (qx, qz), ensuring the teammate wins the race to Q even
 * when the ball arrives up to ~1.0 s before the teammate.
 */
function computePointArrivalRaceMargin(qx, qz, teammateArriveTime, opponents, reach = 0.95) {
  if (!opponents || opponents.length === 0) return Infinity;
  const oppTurnRateEst = 5.5;
  let minMargin = Infinity;
  for (const opp of opponents) {
    const d = Math.hypot(opp.x - qx, opp.z - qz);
    const effDist = Math.max(0, d - reach);
    const oppSpeed = Math.max(3.0, opp.sprintSpeed || 5.5);
    let turnT = 0;
    if (effDist > 0.20 && typeof opp.heading === 'number') {
      const angToQ = Math.atan2(qx - opp.x, qz - opp.z);
      turnT = Math.abs(wrapCpuAngle(angToQ - opp.heading)) / oppTurnRateEst;
    }
    const margin = (effDist / oppSpeed) + turnT - teammateArriveTime;
    if (margin < minMargin) minMargin = margin;
  }
  return minMargin;
}

/**
 * Computes receiver openness score s_open in [0, 1] based on clear space around the expected
 * reception spot (rx, rz), independent of the pass line itself:
 *   0.0 when an opponent is within 1.5 m, scaling linearly to 1.0 at >= 10.0 m clear space.
 */
function computeReceiverOpennessScore(rx, rz, opponents) {
  if (!opponents || opponents.length === 0) return 1.0;
  let minOppDist = Infinity;
  for (const opp of opponents) {
    const d = Math.hypot(opp.x - rx, opp.z - rz);
    if (d < minOppDist) minOppDist = d;
  }
  return Math.max(0, Math.min(1.0, (minOppDist - 1.5) / 8.5));
}

/**
 * Computes worst-case opponent interception time margin min(t_opp - t_ball) in seconds along the
 * assisted pass trajectory segment (ax, az) -> distance `passDist` along `launchHeading` at `launchSpeed`:
 *   - Accounts for opponent lateral distance (minus ~0.95 m control reach), opponent sprint speed,
 *     and opponent turning time toward the closest interception point Q on the pass line.
 *   - Returns <= 0 if any opponent can reach Q before the ball arrives (certain interception).
 */
function computeInterceptionTimeMargin(ax, az, launchHeading, launchSpeed, passDist, opponents) {
  if (!opponents || opponents.length === 0 || passDist <= 0.5) return Infinity;
  const ux = Math.sin(launchHeading);
  const uz = Math.cos(launchHeading);
  const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
  const v0 = Math.max(2.0, launchSpeed || 6.5);
  const sStop = (v0 * v0) / (2 * aRoll);
  const reach = 0.95;
  const oppTurnRateEst = 5.5;

  let minMargin = Infinity;
  for (const opp of opponents) {
    const ox = opp.x - ax;
    const oz = opp.z - az;
    const s = ox * ux + oz * uz;
    // Ignore opponents behind the passer or well beyond the receiver
    if (s < 0.4 || s > passDist + 1.2) continue;

    const qx = ax + ux * s;
    const qz = az + uz * s;
    const perp = Math.hypot(opp.x - qx, opp.z - qz);

    // Ball arrival time at projection s along decelerating path
    const sClamped = Math.min(s, sStop);
    const disc = Math.max(0, v0 * v0 - 2 * aRoll * sClamped);
    const tBall = (v0 - Math.sqrt(disc)) / aRoll;

    // Opponent arrival time to Q: travel beyond control reach + turning time toward Q
    const effDist = Math.max(0, perp - reach);
    const oppSpeed = Math.max(3.0, opp.sprintSpeed || 5.5);
    let turnT = 0;
    if (effDist > 0.20 && typeof opp.heading === 'number') {
      const angToQ = Math.atan2(qx - opp.x, qz - opp.z);
      turnT = Math.abs(wrapCpuAngle(angToQ - opp.heading)) / oppTurnRateEst;
    }
    const tOpp = (effDist / oppSpeed) + turnT;

    const margin = tOpp - tBall;
    if (margin < minMargin) minMargin = margin;
  }
  return minMargin;
}

/**
 * Computes shooting-lane clarity score s_lane in [0, 1] along a fast driven shot ray from
 * (ax, az) toward goal target (tx, tz) at estimated speed `shotSpeed`:
 *   - Outfield blockers use tight blocking reach (0.75 m) against real ball flight time s / shotSpeed.
 *   - Opposing goalkeeper uses wider dive/reach envelope (1.85 m), naturally making open corners
 *     outscore a GK-covered center target!
 */
function computeShotLaneScore(ax, az, aimHeading, shotSpeed, shotDist, opponents) {
  if (!opponents || opponents.length === 0 || shotDist <= 0.5) return 1.0;
  const ux = Math.sin(aimHeading);
  const uz = Math.cos(aimHeading);
  const v = Math.max(12.0, shotSpeed || 26.0);
  const oppTurnRateEst = 5.5;
  const safeMarginSec = 0.35;

  let minMargin = Infinity;
  for (const opp of opponents) {
    const ox = opp.x - ax;
    const oz = opp.z - az;
    const s = ox * ux + oz * uz;
    if (s < 0.35 || s > shotDist + 0.8) continue;

    const qx = ax + ux * s;
    const qz = az + uz * s;
    const perp = Math.hypot(opp.x - qx, opp.z - qz);
    const tBall = s / v;

    const reach = opp.isGk ? 1.35 : 0.78;
    const effDist = Math.max(0, perp - reach);
    const oppSpeed = Math.max(3.0, opp.isGk ? 3.8 : (opp.sprintSpeed || 5.5));
    const reactionDelay = effDist > 0.05 ? (opp.isGk ? 0.25 : 0.18) : 0;
    let turnT = 0;
    if (!opp.isGk && effDist > 0.15 && typeof opp.heading === 'number') {
      const angToQ = Math.atan2(qx - opp.x, qz - opp.z);
      turnT = Math.abs(wrapCpuAngle(angToQ - opp.heading)) / oppTurnRateEst;
    }
    const tOpp = reactionDelay + (effDist / oppSpeed) + turnT;
    const margin = tOpp - tBall;
    if (margin < minMargin) minMargin = margin;
  }

  if (minMargin <= 0) return 0;
  return Math.min(1.0, minMargin / safeMarginSec);
}

/**
 * Level 1: High-level strategic FSM (`cpu-gamer-intent`).
 * Runs at low frequency f_intent <= f_act.
 * States: PRESS (out of possession), HOLD (consolidate), ADV (advance attack), SHOOT (finish on goal).
 */
export class CpuGamerIntent {
  constructor() {
    this.state = CPU_GAMER_INTENTS.PRESS.id;
    this.stateElapsed = 0;
    this.shootRecycleCooldown = 0;
    this._hadPossession = false;
  }

  get stateCode() {
    return CPU_GAMER_INTENTS[this.state]?.code || 'P';
  }

  reset(initialHasPossession = false) {
    this.state = initialHasPossession
      ? CPU_GAMER_INTENTS.HOLD.id
      : CPU_GAMER_INTENTS.PRESS.id;
    this.stateElapsed = 0;
    this.shootRecycleCooldown = 0;
    this._hadPossession = Boolean(initialHasPossession);
  }

  tickTimers(dt) {
    if (dt > 0) {
      this.stateElapsed += dt;
      if (this.shootRecycleCooldown > 0) {
        this.shootRecycleCooldown = Math.max(0, this.shootRecycleCooldown - dt);
      }
    }
  }

  observeAndDecide(obs) {
    if (obs.restartLocked) {
      if (this.state !== CPU_GAMER_INTENTS.SET_PIECE.id) {
        this.state = CPU_GAMER_INTENTS.SET_PIECE.id;
        this.stateElapsed = 0;
      }
      this.shootRecycleCooldown = 0;
      this._hadPossession = true;
      return this.state;
    }

    if (!obs.hasTeamPossession) {
      if (this.state !== CPU_GAMER_INTENTS.PRESS.id) {
        this.state = CPU_GAMER_INTENTS.PRESS.id;
        this.stateElapsed = 0;
      }
      this.shootRecycleCooldown = 0;
      this._hadPossession = false;
      return this.state;
    }

    const cCfg = Config.cpuGamer || {};
    const teamSide = obs.teamSide || 1;
    const halfL = Math.max(10.0, (obs.fieldLength ?? Config.fullField.length) * 0.5);
    const bx = obs.ballPos?.x || 0;
    const bz = obs.ballPos?.z || 0;
    const ballU = (bx * teamSide) / halfL; // -1 own goal .. +1 opponent goal

    const oppGoalX = teamSide * halfL;
    const distToGoal = Math.hypot(oppGoalX - bx, bz);
    const dxToGoalLine = (oppGoalX - bx) * teamSide;
    const shootMaxDist = Math.max(12.0, cCfg.shootIntentMaxDist ?? 26.0);
    const shootExitDist = Math.max(shootMaxDist + 2.0, cCfg.shootIntentExitDist ?? 30.0);
    const shootTimeout = Math.max(1.2, cCfg.shootSetupTimeoutSec ?? 3.0);
    const isGkCarrier = Boolean(obs.activePlayer?.isGk);

    // Valid shooting corridor: inside shootIntentMaxDist and not pinned on the byline/corner flag
    const inShootZone =
      !isGkCarrier &&
      distToGoal <= shootMaxDist &&
      dxToGoalLine >= 2.0 &&
      Math.abs(bz) <= 19.0;
    const stillInShootZone =
      !isGkCarrier &&
      distToGoal <= shootExitDist &&
      dxToGoalLine >= 1.2 &&
      Math.abs(bz) <= 22.0;

    let oppsAhead = 0;
    let nearestOppToBall = Infinity;
    for (const opp of (obs.opponents || [])) {
      const d = Math.hypot(opp.x - bx, opp.z - bz);
      if (d < nearestOppToBall) nearestOppToBall = d;
      if (!opp.isGk) {
        const oppU = (opp.x * teamSide) / halfL;
        if (oppU > ballU + 0.04) oppsAhead++;
      }
    }

    const counterMaxOpps = Math.max(0, Math.round(cCfg.advCounterMaxOppsAhead ?? 4));
    const minDwell = Math.max(0.2, cCfg.intentMinDwellSec ?? 2.0);
    const holdMaxDur = Math.max(0.4, cCfg.holdMaxDurationSec ?? 2.8);
    const enterBallU = Number.isFinite(cCfg.advEnterBallU) ? cCfg.advEnterBallU : -0.15;
    const retreatBallU = Number.isFinite(cCfg.advRetreatBallU) ? cCfg.advRetreatBallU : -0.32;
    const isCounterSpace = oppsAhead <= counterMaxOpps && (obs.opponents?.length || 0) >= 2;

    // 0. Immediate entry into SHOOT whenever in shooting range (unless briefly recycling after stalled setup)
    if (inShootZone && this.shootRecycleCooldown <= 0 && this.state !== CPU_GAMER_INTENTS.SHOOT.id) {
      this._hadPossession = true;
      this.state = CPU_GAMER_INTENTS.SHOOT.id;
      this.stateElapsed = 0;
      return this.state;
    }

    // 1. Fresh possession recovery (or just exited SET_PIECE) outside shooting range
    if (
      !this._hadPossession ||
      this.state === CPU_GAMER_INTENTS.PRESS.id ||
      this.state === CPU_GAMER_INTENTS.SET_PIECE.id
    ) {
      this._hadPossession = true;
      this.state = (ballU >= 0.0 || isCounterSpace)
        ? CPU_GAMER_INTENTS.ADV.id
        : CPU_GAMER_INTENTS.HOLD.id;
      this.stateElapsed = 0;
      return this.state;
    }

    // 2. SHOOT exit: moved outside shooting range, or setup stalled too long -> recycle via ADV (allowing a pass)
    if (this.state === CPU_GAMER_INTENTS.SHOOT.id) {
      if (!stillInShootZone) {
        this.state = CPU_GAMER_INTENTS.ADV.id;
        this.stateElapsed = 0;
      } else if (this.stateElapsed >= shootTimeout) {
        this.state = CPU_GAMER_INTENTS.ADV.id;
        this.stateElapsed = 0;
        this.shootRecycleCooldown = 1.6;
      }
      return this.state;
    }

    // 3. HOLD -> ADV
    if (this.state === CPU_GAMER_INTENTS.HOLD.id) {
      const canSwitch = this.stateElapsed >= minDwell;
      const progressedCleanly = canSwitch && ballU >= enterBallU && nearestOppToBall >= 4.0;
      const consolidationDone = this.stateElapsed >= holdMaxDur;
      if (isCounterSpace || progressedCleanly || consolidationDone) {
        this.state = CPU_GAMER_INTENTS.ADV.id;
        this.stateElapsed = 0;
      }
      return this.state;
    }

    // 4. ADV -> HOLD
    if (this.state === CPU_GAMER_INTENTS.ADV.id) {
      if (this.stateElapsed >= minDwell && ballU < retreatBallU && nearestOppToBall < 6.0 && !isCounterSpace) {
        this.state = CPU_GAMER_INTENTS.HOLD.id;
        this.stateElapsed = 0;
      }
      return this.state;
    }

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
    this.tackleCooldownRemaining = 0;
    this.slideCooldownRemaining = 0;
    this.possessionHoldElapsed = 0;
    this.restartWaitElapsed = 0;
    this._wasCarrier = false;
    this._lastChaseSide = 0; // +1 = carrier left, -1 = carrier right, 0 = none
    this._lockedSetPiecePlan = null; // Locked target plan during SET_PIECE (prevents left/right corner ping-pong)
  }

  get stateCode() {
    return CPU_GAMER_ACTUATOR_STATES[this.state]?.code || 'Ch';
  }

  reset() {
    this.state = CPU_GAMER_ACTUATOR_STATES.CHASE.id;
    this.passTargetId = null;
    this.passCooldownRemaining = 0;
    this.switchCooldownRemaining = 0;
    this.tackleCooldownRemaining = 0;
    this.slideCooldownRemaining = 0;
    this.possessionHoldElapsed = 0;
    this.restartWaitElapsed = 0;
    this._wasCarrier = false;
    this._lastChaseSide = 0;
    this._lockedSetPiecePlan = null;
  }

  tickTimers(dt, activeHasBall, restartLocked = false) {
    if (dt <= 0) return;
    if (this.passCooldownRemaining > 0) {
      this.passCooldownRemaining = Math.max(0, this.passCooldownRemaining - dt);
    }
    if (this.switchCooldownRemaining > 0) {
      this.switchCooldownRemaining = Math.max(0, this.switchCooldownRemaining - dt);
    }
    if (this.tackleCooldownRemaining > 0) {
      this.tackleCooldownRemaining = Math.max(0, this.tackleCooldownRemaining - dt);
    }
    if (this.slideCooldownRemaining > 0) {
      this.slideCooldownRemaining = Math.max(0, this.slideCooldownRemaining - dt);
    }
    if (restartLocked && activeHasBall) {
      this.restartWaitElapsed += dt;
    } else {
      this.restartWaitElapsed = 0;
      this._lockedSetPiecePlan = null;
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

  #findBestPassTarget(obs, halfL, halfW, nearestOppDist = Infinity, biasOverrides = null, opts = {}) {
    const cCfg = Config.cpuGamer || {};
    const pCfg = Config.player || {};
    const lowMinDist = Math.max(2.0, cCfg.holdPassMinDist ?? 5.0);
    const lowMaxDist = Math.max(lowMinDist + 2.0, cCfg.holdPassMaxDist ?? 30.0);
    const highMinDist = Math.max(12.0, cCfg.holdLoftMinDist ?? 22.0);
    const highMaxDist = Math.max(highMinDist + 10.0, cCfg.holdLoftMaxDist ?? 75.0);
    const minLoftOppDist = Math.max(1.0, cCfg.holdLoftMinOppDist ?? 2.2);
    const safeMarginSec = Math.max(0.2, cCfg.holdPassSafeMarginSec ?? 1.0);
    const baseMinScore = Math.max(0, Math.min(1, cCfg.holdPassMinScore ?? 0.55));
    const minScore = Number.isFinite(opts.minScoreOverride) ? opts.minScoreOverride : baseMinScore;
    const lowBias = Number.isFinite(biasOverrides?.low)
      ? biasOverrides.low
      : (Number.isFinite(cCfg.holdLowPassBias) ? cCfg.holdLowPassBias : 0.0);
    const highBias = Number.isFinite(biasOverrides?.high)
      ? biasOverrides.high
      : (Number.isFinite(cCfg.holdHighPassBias) ? cCfg.holdHighPassBias : -0.10);
    const fwdBonus = Number.isFinite(opts.progress?.fwdBonus) ? opts.progress.fwdBonus : 0.0;
    const backPenalty = Number.isFinite(opts.progress?.backPenalty) ? opts.progress.backPenalty : 0.0;
    const teamSide = obs.teamSide || 1;
    const minPassSpeed = pCfg.passMinSpeed ?? 8.0;
    const maxPassSpeed = pCfg.passMaxSpeed ?? 30.0;
    const maxHighPassSpeed = pCfg.passMaxSpeedHigh ?? 44.0;
    const active = obs.activePlayer;
    if (!active) return null;

    const originX = Number.isFinite(opts.origin?.x) ? opts.origin.x : active.x;
    const originZ = Number.isFinite(opts.origin?.z) ? opts.origin.z : active.z;
    const originPos = { x: originX, z: originZ };
    const allowHigh = opts.allowHigh !== false;
    const maxAimCone = opts.maxAimCone || null;
    const minLaneScore = Number.isFinite(opts.minLaneScore) ? opts.minLaneScore : 0.22;
    const evalOpponents = opts.opponentsOverride || obs.opponents;

    const computeProgressTerm = (leadX) => {
      if (fwdBonus === 0 && backPenalty === 0) return 0;
      const dxFwd = (leadX - originX) * teamSide;
      if (dxFwd >= 0) {
        return Math.min(1.0, dxFwd / 18.0) * fwdBonus;
      }
      return -Math.min(1.0, (-dxFwd) / 18.0) * backPenalty;
    };

    const otherTeammates = obs.teammates.filter((tm) => tm.id !== active.id);
    const frontalConeCos = Math.cos(((Config.collisions?.ballFrontalConeDeg ?? 65) * Math.PI) / 180);
    const canLoftNow = allowHigh && nearestOppDist >= minLoftOppDist;

    let best = null;
    for (const tm of otherTeammates) {
      const rawDx = tm.x - originX;
      const rawDz = tm.z - originZ;
      const rawDist = Math.hypot(rawDx, rawDz);

      // ---- Candidate A: LOW ground pass ([holdPassMinDist, holdPassMaxDist]) ----
      if (rawDist >= lowMinDist && rawDist <= lowMaxDist) {
        const tvx = tm.vx || 0;
        const tvz = tm.vz || 0;
        const tSpeed = Math.hypot(tvx, tvz);
        let leadX = tm.x;
        let leadZ = tm.z;
        if (!tm.isBraking && tSpeed > 0.25) {
          const estBallAvgSpeed = Math.max(7.5, Math.min(16.0, 6.8 + rawDist * 0.42));
          const leadT = Math.min(0.24, 0.08 + (rawDist / estBallAvgSpeed) * 0.28);
          const awayDot = ((tvx * rawDx) + (tvz * rawDz)) / (tSpeed * rawDist);
          const leadScale = awayDot > 0.65 ? 0.20 : (awayDot > 0.35 ? 0.55 : 1.0);
          const leadDist = Math.min(1.10, tSpeed * leadT * leadScale);
          leadX = Math.max(-halfL + 1.5, Math.min(halfL - 1.5, tm.x + (tvx / tSpeed) * leadDist));
          leadZ = Math.max(-halfW + 1.5, Math.min(halfW - 1.5, tm.z + (tvz / tSpeed) * leadDist));
        }

        const dx = leadX - originX;
        const dz = leadZ - originZ;
        const dist = Math.hypot(dx, dz);
        if (dist >= lowMinDist * 0.85 && dist <= lowMaxDist + 4.0) {
          const aimAngle = Math.atan2(dx, dz);
          const insideAimCone = !maxAimCone ||
            Math.abs(wrapCpuAngle(aimAngle - maxAimCone.heading)) <= maxAimCone.maxAngleRad;
          if (insideAimCone) {
            const quant = selectQuantizedPassLevel(dist);
            const rawSpeed = minPassSpeed + quant.charge * (maxPassSpeed - minPassSpeed);

            const assisted = computeAssistedKickHeading({
              action: 'pass',
              rawHeading: aimAngle,
              lockedHeading: aimAngle,
              kickerPos: originPos,
              totalSpeed: rawSpeed,
              elevRad: 0.02,
              loftFactor: 0.0,
              minSpeed: minPassSpeed,
              maxSpeed: maxPassSpeed,
              technique: active.technique ?? (Config.sport?.defaultTechnique ?? 3),
              teammates: otherTeammates
            });
            const launchHeading = assisted.heading;
            const launchSpeed = assisted.speed ?? rawSpeed;
            const evalDist = assisted.targetDist > 0.5 ? assisted.targetDist : dist;

            // 1. s_ease (0..1): 1.0 on [5m, 20m], linear falloff outside
            let sEase;
            if (evalDist >= 5.0 && evalDist <= 20.0) {
              sEase = 1.0;
            } else if (evalDist < 5.0) {
              sEase = Math.max(0, evalDist / 5.0);
            } else {
              const upperSpan = Math.max(6.0, (lowMaxDist + 8.0) - 20.0);
              sEase = Math.max(0, 1.0 - (evalDist - 20.0) / upperSpan);
            }

            // 2. s_lane (0..1): time-based interception safety along assisted ground trajectory
            const minMargin = computeInterceptionTimeMargin(
              originX,
              originZ,
              launchHeading,
              launchSpeed,
              evalDist,
              evalOpponents
            );
            const sLane = minMargin > 0 ? Math.min(1.0, minMargin / safeMarginSec) : 0;
            if (sLane >= minLaneScore) {

              // 3. s_open (0..1): clear space around receiver independent of the pass line
              const sOpen = computeReceiverOpennessScore(leadX, leadZ, evalOpponents);

              // 4. s_recv (0..1): receiver frontal orientation (facing) toward incoming ball
              let sRecv = 0.85;
              const tmFacing = typeof tm.facing === 'number' ? tm.facing : tm.heading;
              if (typeof tmFacing === 'number') {
                const passDirX = Math.sin(launchHeading);
                const passDirZ = Math.cos(launchHeading);
                const tmFwdX = Math.sin(tmFacing);
                const tmFwdZ = Math.cos(tmFacing);
                const faceDot = tmFwdX * (-passDirX) + tmFwdZ * (-passDirZ);
                if (faceDot >= frontalConeCos) {
                  sRecv = 1.0;
                } else {
                  const u = Math.max(0, (faceDot + 1.0) / (frontalConeCos + 1.0));
                  sRecv = 0.15 + 0.85 * u;
                }
              }

              // Heavy penalty on risky back-passes to own GK whenever ANY opponent is closer to
              // the GK than the passer OR within 10 m of the GK (prevents reckless GK passes).
              let gkPenalty = 0;
              if (tm.isGk && evalOpponents && evalOpponents.length > 0) {
                let riskyGkPass = false;
                for (const opp of evalOpponents) {
                  const dOppGk = Math.hypot(opp.x - tm.x, opp.z - tm.z);
                  if (dOppGk < rawDist || dOppGk <= 10.0) {
                    riskyGkPass = true;
                    break;
                  }
                }
                if (riskyGkPass) {
                  gkPenalty = -0.55;
                }
              }

              const progressTerm = computeProgressTerm(leadX);
              const dxFwd = (leadX - originX) * teamSide;
              const score = 0.15 * sEase + 0.45 * sLane + 0.25 * sOpen + 0.15 * sRecv + lowBias + progressTerm + gkPenalty;
              if (!best || score > best.score) {
                best = {
                  type: 'low', tm, leadX, leadZ, dx, dz, dxFwd, dist: evalDist, aimAngle, quant,
                  score, sEase, sLane, sOpen, sRecv, progressTerm
                };
              }
            }
          }
        }
      }

      // ---- Candidate B: HIGH lofted pass ([holdLoftMinDist, holdLoftMaxDist], never to own GK!) ----
      if (canLoftNow && !tm.isGk && rawDist >= highMinDist && rawDist <= highMaxDist) {
        const leadTime = 0.45;
        const leadX = Math.max(-halfL + 1.5, Math.min(halfL - 1.5, tm.x + (tm.vx || 0) * leadTime));
        const leadZ = Math.max(-halfW + 1.5, Math.min(halfW - 1.5, tm.z + (tm.vz || 0) * leadTime));

        const dx = leadX - originX;
        const dz = leadZ - originZ;
        const dist = Math.hypot(dx, dz);
        if (dist >= highMinDist && dist <= highMaxDist + 4.0) {
          const aimAngle = Math.atan2(dx, dz);
          const quant = selectQuantizedLoftPassLevel(dist, tm.height ?? 1.80);
          const rawSpeed = minPassSpeed + quant.charge * (maxHighPassSpeed - minPassSpeed);
          const elevDeg = 34 * (0.35 + 0.65 * quant.charge);
          const elevRad = (elevDeg * Math.PI) / 180;

          const assisted = computeAssistedKickHeading({
            action: 'pass',
            rawHeading: aimAngle,
            lockedHeading: aimAngle,
            kickerPos: originPos,
            totalSpeed: rawSpeed,
            elevRad,
            loftFactor: 1.0,
            minSpeed: minPassSpeed,
            maxSpeed: maxHighPassSpeed,
            technique: active.technique ?? (Config.sport?.defaultTechnique ?? 3),
            teammates: otherTeammates
          });
          const launchHeading = assisted.heading;
          const launchSpeed = assisted.speed ?? rawSpeed;
          const evalDist = assisted.targetDist > 0.5 ? assisted.targetDist : dist;

          // 1. s_ease (0..1): 1.0 on [30m, 50m], linear taper to 0 at 15m and holdLoftMaxDist (75m)
          let sEase;
          if (evalDist >= 30.0 && evalDist <= 50.0) {
            sEase = 1.0;
          } else if (evalDist < 30.0) {
            sEase = Math.max(0, (evalDist - 15.0) / 15.0);
          } else {
            sEase = Math.max(0, 1.0 - (evalDist - 50.0) / Math.max(5.0, highMaxDist - 50.0));
          }

          // 2. s_lane (0..1): takeoff block + full 360-deg landing-zone arrival race against flight time
          const minMargin = computeLoftInterceptionTimeMargin(
            originX,
            originZ,
            launchHeading,
            launchSpeed,
            elevRad,
            evalDist,
            evalOpponents
          );
          const sLane = minMargin > 0 ? Math.min(1.0, minMargin / safeMarginSec) : 0;
          if (sLane >= minLaneScore) {

            // 3. s_open (0..1): clear space around receiver independent of the pass line
            const sOpen = computeReceiverOpennessScore(leadX, leadZ, evalOpponents);

            // 4. s_recv (0..1): receiver frontal orientation (facing) toward incoming ball
            let sRecv = 0.85;
            const tmFacing = typeof tm.facing === 'number' ? tm.facing : tm.heading;
            if (typeof tmFacing === 'number') {
              const passDirX = Math.sin(launchHeading);
              const passDirZ = Math.cos(launchHeading);
              const tmFwdX = Math.sin(tmFacing);
              const tmFwdZ = Math.cos(tmFacing);
              const faceDot = tmFwdX * (-passDirX) + tmFwdZ * (-passDirZ);
              if (faceDot >= frontalConeCos) {
                sRecv = 1.0;
              } else {
                const u = Math.max(0, (faceDot + 1.0) / (frontalConeCos + 1.0));
                sRecv = 0.15 + 0.85 * u;
              }
            }

            const progressTerm = computeProgressTerm(leadX);
            const dxFwd = (leadX - originX) * teamSide;
            const score = 0.15 * sEase + 0.45 * sLane + 0.25 * sOpen + 0.15 * sRecv + highBias + progressTerm;
            if (!best || score > best.score) {
              best = {
                type: 'high', tm, leadX, leadZ, dx, dz, dxFwd, dist: evalDist, aimAngle, quant,
                score, sEase, sLane, sOpen, sRecv, progressTerm
              };
            }
          }
        }
      }

      // ---- Candidates C & D: Running-line through-ball passes (LOW-LEAD & HIGH-LEAD) ----
      // For any actively running non-GK teammate (J/R/RC), estimate meeting point Q along their
      // velocity vector where the ball arrives/settles up to ~1.0 s BEFORE the teammate reaches Q.
      const runVx = tm.vx || 0;
      const runVz = tm.vz || 0;
      const runSpeed = Math.hypot(runVx, runVz);
      if (!tm.isGk && !tm.isBraking && runSpeed >= 2.8) {
        const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
        const runFwdX = runVx / runSpeed;
        const runFwdZ = runVz / runSpeed;
        const pitchMargin = 1.8;

        const scoreRecvAtArrival = (launchHeading, vBallAtTm) => {
          const relVx = Math.sin(launchHeading) * vBallAtTm - runVx;
          const relVz = Math.cos(launchHeading) * vBallAtTm - runVz;
          const relMag = Math.hypot(relVx, relVz);
          const faceDot = relMag > 1e-4
            ? (runFwdX * (-relVx / relMag) + runFwdZ * (-relVz / relMag))
            : 1.0;
          if (faceDot >= frontalConeCos) return 1.0;
          const u = Math.max(0, (faceDot + 1.0) / (frontalConeCos + 1.0));
          return 0.15 + 0.85 * u;
        };

        // ---- Candidate C: LOW running-line through-ball (ball arrives/settles <= ~1.0 s before runner) ----
        for (const tCand of [0.85, 1.25, 1.65, 2.05, 2.45]) {
          const qx = Math.max(-halfL + pitchMargin, Math.min(halfL - pitchMargin, tm.x + runVx * tCand));
          const qz = Math.max(-halfW + pitchMargin, Math.min(halfW - pitchMargin, tm.z + runVz * tCand));
          const runStepDist = Math.hypot(qx - tm.x, qz - tm.z);
          const tTmActual = runStepDist / runSpeed;
          const dx = qx - originX;
          const dz = qz - originZ;
          const dist = Math.hypot(dx, dz);

          if (runStepDist < 2.8 || dist < lowMinDist || dist > lowMaxDist) continue;

          const aimAngle = Math.atan2(dx, dz);
          const insideAimCone = !maxAimCone ||
            Math.abs(wrapCpuAngle(aimAngle - maxAimCone.heading)) <= maxAimCone.maxAngleRad;
          if (!insideAimCone) continue;

          const quant = selectQuantizedPassLevel(dist, 1.03);
          const rawSpeed = minPassSpeed + quant.charge * (maxPassSpeed - minPassSpeed);
          const assisted = computeAssistedKickHeading({
            action: 'pass',
            rawHeading: aimAngle,
            lockedHeading: aimAngle,
            kickerPos: originPos,
            totalSpeed: rawSpeed,
            elevRad: 0.02,
            loftFactor: 0.0,
            minSpeed: minPassSpeed,
            maxSpeed: maxPassSpeed,
            technique: active.technique ?? (Config.sport?.defaultTechnique ?? 3),
            teammates: otherTeammates,
            fieldLength: halfL * 2,
            fieldWidth: halfW * 2
          });
          const launchHeading = assisted.heading;
          const launchSpeed = assisted.speed ?? rawSpeed;
          const evalDist = assisted.targetDist > 0.5 ? assisted.targetDist : dist;
          const sStopLaunch = Math.max(1.0, estimatePassDistance(launchSpeed, 0.0).totalDist);
          const aEff = (launchSpeed * launchSpeed) / (2 * sStopLaunch);
          const tBallArrive = (launchSpeed - Math.sqrt(Math.max(0, launchSpeed * launchSpeed - 2 * aEff * Math.min(evalDist, sStopLaunch)))) / aEff;
          const leadGapSec = tTmActual - tBallArrive;

          // Require launch speed to reach Q (using exact drag+turf stopping distance) and ball to arrive ahead of runner by up to ~1.05 s
          if (sStopLaunch < evalDist * 0.90 || leadGapSec < -0.20 || leadGapSec > 1.05) continue;

          let sEase;
          if (evalDist >= 5.0 && evalDist <= 22.0) {
            sEase = 1.0;
          } else if (evalDist < 5.0) {
            sEase = Math.max(0, evalDist / 5.0);
          } else {
            const upperSpan = Math.max(6.0, (lowMaxDist + 8.0) - 22.0);
            sEase = Math.max(0, 1.0 - (evalDist - 22.0) / upperSpan);
          }

          const pathMargin = computeInterceptionTimeMargin(
            originX,
            originZ,
            launchHeading,
            launchSpeed,
            evalDist,
            evalOpponents
          );
          const raceMargin = computePointArrivalRaceMargin(qx, qz, tTmActual, evalOpponents, 0.95);
          const minMargin = Math.min(pathMargin, raceMargin);
          const sLane = minMargin > 0 ? Math.min(1.0, minMargin / safeMarginSec) : 0;
          if (sLane < minLaneScore) continue;

          const sOpen = computeReceiverOpennessScore(qx, qz, evalOpponents);
          const vBallAtTm = Math.max(0, launchSpeed - aRoll * tTmActual);
          const sRecv = scoreRecvAtArrival(launchHeading, vBallAtTm);
          const progressTerm = computeProgressTerm(qx);
          const dxFwd = (qx - originX) * teamSide;
          // Mild projection-uncertainty discount (-0.05) so safe open feet-passes win on ties,
          // while through-balls into open/forward space (higher s_open, s_recv, progressTerm) win decisively.
          const score = 0.15 * sEase + 0.45 * sLane + 0.25 * sOpen + 0.15 * sRecv + lowBias + progressTerm - 0.05;
          if (!best || score > best.score) {
            best = {
              type: 'low', isLead: true, tm, leadX: qx, leadZ: qz, dx, dz, dxFwd, dist: evalDist, aimAngle, quant,
              score, sEase, sLane, sOpen, sRecv, progressTerm
            };
          }
        }

        // ---- Candidate D: HIGH lofted running-line through-ball (ball drops <= ~1.0 s before runner) ----
        if (canLoftNow) {
          for (const tCand of [1.20, 1.70, 2.20, 2.70]) {
            const qx = Math.max(-halfL + pitchMargin, Math.min(halfL - pitchMargin, tm.x + runVx * tCand));
            const qz = Math.max(-halfW + pitchMargin, Math.min(halfW - pitchMargin, tm.z + runVz * tCand));
            const runStepDist = Math.hypot(qx - tm.x, qz - tm.z);
            const tTmActual = runStepDist / runSpeed;
            const dx = qx - originX;
            const dz = qz - originZ;
            const dist = Math.hypot(dx, dz);

            if (runStepDist < 3.2 || dist < highMinDist || dist > highMaxDist) continue;

            const aimAngle = Math.atan2(dx, dz);
            const quant = selectQuantizedLoftPassLevel(dist, tm.height ?? 1.80);
            const rawSpeed = minPassSpeed + quant.charge * (maxHighPassSpeed - minPassSpeed);
            const elevDeg = 34 * (0.35 + 0.65 * quant.charge);
            const elevRad = (elevDeg * Math.PI) / 180;

            const assisted = computeAssistedKickHeading({
              action: 'pass',
              rawHeading: aimAngle,
              lockedHeading: aimAngle,
              kickerPos: originPos,
              totalSpeed: rawSpeed,
              elevRad,
              loftFactor: 1.0,
              minSpeed: minPassSpeed,
              maxSpeed: maxHighPassSpeed,
              technique: active.technique ?? (Config.sport?.defaultTechnique ?? 3),
              teammates: otherTeammates,
              fieldLength: halfL * 2,
              fieldWidth: halfW * 2
            });
            const launchHeading = assisted.heading;
            const launchSpeed = assisted.speed ?? rawSpeed;
            const evalDist = assisted.targetDist > 0.5 ? assisted.targetDist : dist;
            const estLaunch = estimatePassDistance(launchSpeed, elevRad, Config.ball?.freePhysics || {}, (tm.height ?? 1.80) * 0.48);
            const flightLaunch = estLaunch.descendCatchTime > 0.15
              ? estLaunch.descendCatchTime
              : (estLaunch.firstBounceTime > 0.15 ? estLaunch.firstBounceTime : (evalDist / Math.max(8.0, launchSpeed * Math.cos(elevRad))));
            const leadGapSec = tTmActual - flightLaunch;

            if (leadGapSec < -0.20 || leadGapSec > 1.05) continue;

            let sEase;
            if (evalDist >= 26.0 && evalDist <= 50.0) {
              sEase = 1.0;
            } else if (evalDist < 26.0) {
              sEase = Math.max(0, (evalDist - 15.0) / 11.0);
            } else {
              sEase = Math.max(0, 1.0 - (evalDist - 50.0) / Math.max(5.0, highMaxDist - 50.0));
            }

            const minMargin = computeLoftInterceptionTimeMargin(
              originX,
              originZ,
              launchHeading,
              launchSpeed,
              elevRad,
              evalDist,
              evalOpponents,
              tTmActual
            );
            const sLane = minMargin > 0 ? Math.min(1.0, minMargin / safeMarginSec) : 0;
            if (sLane < minLaneScore) continue;

            const sOpen = computeReceiverOpennessScore(qx, qz, evalOpponents);
            const airDrag = Config.ball?.freePhysics?.airDrag ?? 0.40;
            const postLandDt = Math.max(0, tTmActual - flightLaunch);
            const horizAtDrop = launchSpeed * Math.cos(elevRad) * Math.exp(-airDrag * flightLaunch) * 0.80;
            const vBallAtTm = Math.max(0, horizAtDrop - aRoll * postLandDt);
            const sRecv = scoreRecvAtArrival(launchHeading, vBallAtTm);
            const progressTerm = computeProgressTerm(qx);
            const dxFwd = (qx - originX) * teamSide;
            const score = 0.15 * sEase + 0.45 * sLane + 0.25 * sOpen + 0.15 * sRecv + highBias + progressTerm - 0.05;
            if (!best || score > best.score) {
              best = {
                type: 'high', isLead: true, tm, leadX: qx, leadZ: qz, dx, dz, dxFwd, dist: evalDist, aimAngle, quant,
                score, sEase, sLane, sOpen, sRecv, progressTerm
              };
            }
          }
        }
      }
    }

    if (!best || best.score < minScore) return null;
    return best;
  }

  #computeDribbleCommand(obs, halfL, halfW, { goalAttractWeight = 0 } = {}) {
    const cCfg = Config.cpuGamer || {};
    const evadeRadius = Math.max(2.0, cCfg.holdEvadeMinDist ?? 9.0);
    const active = obs.activePlayer;
    const teamSide = obs.teamSide || 1;

    let rx = 0;
    let rz = 0;
    let nearestOppDist = Infinity;
    let nearestOppFrontDist = Infinity;

    // Goal-attraction vector in ADV: drives carrier toward the opponent penalty area / goal mouth
    // while opponent repulsion naturally weaves around defenders ahead.
    const oppGoalX = teamSide * halfL;
    const distToGoalLine = Math.abs(oppGoalX - active.x);
    const aimGoalX = distToGoalLine > 16.0 ? (teamSide * (halfL - 10.0)) : (teamSide * (halfL - 2.5));
    const gdx = aimGoalX - active.x;
    const gdz = 0 - active.z;
    const gDist = Math.hypot(gdx, gdz);
    const goalDirX = gDist > 0.2 ? (gdx / gDist) : teamSide;
    const goalDirZ = gDist > 0.2 ? (gdz / gDist) : 0;

    if (goalAttractWeight > 0 && gDist > 2.0) {
      rx += goalDirX * goalAttractWeight;
      rz += goalDirZ * goalAttractWeight;
    }

    for (const opp of obs.opponents) {
      const dx = active.x - opp.x;
      const dz = active.z - opp.z;
      const dist = Math.hypot(dx, dz);
      if (dist < nearestOppDist) nearestOppDist = dist;
      // Track opponents positioned ahead along the attacking path (for ADV open-lane sprinting)
      if (goalAttractWeight > 0 && dist > 1e-4) {
        const aheadDot = ((-dx) / dist) * goalDirX + ((-dz) / dist) * goalDirZ;
        if (aheadDot > 0.35 && dist < nearestOppFrontDist) {
          nearestOppFrontDist = dist;
        }
      }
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
    const ownGoalX = -teamSide * halfL;
    if (Math.abs(active.x - ownGoalX) < 12.0) {
      rx += teamSide * 0.45;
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
    const sprintPressureEscape = nearestOppDist < 5.5 && headingErr <= (Math.PI * 0.28);
    const sprintOpenAdvance = goalAttractWeight > 0 && gDist > 5.0 && nearestOppFrontDist > 4.5 && headingErr <= (Math.PI * 0.22);
    const sprint = sprintPressureEscape || sprintOpenAdvance;

    return {
      moveX: dirX,
      moveZ: dirZ,
      hasMove: true,
      sprint,
      switchTap: false,
      press: null
    };
  }

  /**
   * Evaluates 3 candidate goal targets (center, leftCorner, rightCorner) on the opponent goal line:
   *   score = 0.25 * s_dist + 0.45 * s_angle + 0.30 * s_lane
   * Returns the top-scoring option (even if below shootMinScore, so SHOOT_SETUP knows the best angle).
   */
  #findBestShotTarget(obs, halfL) {
    const cCfg = Config.cpuGamer || {};
    const pCfg = Config.player || {};
    const active = obs.activePlayer;
    if (!active) return null;

    const teamSide = obs.teamSide || 1;
    const goalX = teamSide * halfL;
    const halfInnerW = (Config.goals?.innerWidth ?? 7.32) * 0.5;
    const cornerOffset = Math.max(0.8, halfInnerW - 0.65); // ~3.01 m inside each post
    const maxShotDist = Math.max(20.0, cCfg.shootMaxDist ?? 32.0);
    const minSpeed = pCfg.shootMinSpeed ?? 10.0;
    const maxSpeedTable = pCfg.shootMaxSpeedByStrength || [25.0, 27.5, 30.0, 32.5, 35.0];
    const refMaxSpeed = maxSpeedTable[2] ?? 30.0;
    const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);

    const targets = [
      { id: 'center',      x: goalX, z: 0.0 },
      { id: 'leftCorner',  x: goalX, z: -cornerOffset },
      { id: 'rightCorner', x: goalX, z:  cornerOffset }
    ];

    let best = null;
    for (const tgt of targets) {
      const dx = tgt.x - active.x;
      const dz = tgt.z - active.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.2 || dist > maxShotDist + 4.0) continue;

      const aimAngle = Math.atan2(dx, dz);
      const aimDiff = wrapCpuAngle(aimAngle - active.heading);

      // Distance-scaled quick shot charge (punchy driven finish: 0.38 near goal -> 0.78 at 26m)
      const charge = Math.max(0.38, Math.min(0.78, 0.35 + (dist / 26.0) * 0.43));
      const estShotSpeed = minSpeed + charge * (refMaxSpeed - minSpeed);

      // 1. s_dist (0..1): 1.0 inside 16m penalty box, linear taper down to 0 at shootMaxDist (32m)
      const sDist = dist <= 16.0
        ? 1.0
        : Math.max(0, 1.0 - (dist - 16.0) / Math.max(4.0, maxShotDist - 16.0));

      // 2. s_angle (0..1): geometric viewing angle onto the goal mouth (1.0 central -> 0.0 on byline)
      const forwardCos = Math.max(0, ((goalX - active.x) * teamSide) / dist);
      const sAngle = Math.pow(forwardCos, 0.70);

      // 3. s_lane (0..1): shooting lane clarity against outfield blockers & wider-reach opposing GK
      const sLane = computeShotLaneScore(active.x, active.z, aimAngle, estShotSpeed, dist, obs.opponents);

      const score = 0.25 * sDist + 0.45 * sAngle + 0.30 * sLane;
      if (!best || score > best.score) {
        best = {
          targetId: tgt.id,
          x: tgt.x,
          z: tgt.z,
          dx,
          dz,
          dist,
          aimAngle,
          aimDiff,
          charge,
          durationSec: charge * chargeDur,
          score,
          sDist,
          sAngle,
          sLane
        };
      }
    }
    return best;
  }

  /**
   * SHOOT_SETUP (Su): moves the carrier cleanly into a better shooting angle or laterally around a
   * close blocker to unlock an immediate shot in SHOOT_EXEC (Sh).
   */
  #computeShootSetupCommand(obs, halfL, halfW, bestShot, minScore) {
    const active = obs.activePlayer;
    const teamSide = obs.teamSide || 1;
    const oppGoalX = teamSide * halfL;

    // Case 1: Shot score & lane are ALREADY playable, carrier just needs to face within ±shootAimConeDeg -> turn directly!
    if (bestShot && bestShot.sLane > 0 && bestShot.score >= minScore) {
      const len = Math.max(1e-4, Math.hypot(bestShot.dx, bestShot.dz));
      return {
        moveX: bestShot.dx / len,
        moveZ: bestShot.dz / len,
        moveMag: 0.55, // Wb pivot / controlled turn without overshooting into a defender
        hasMove: true,
        sprint: false,
        switchTap: false,
        press: null
      };
    }

    // Case 2: Angle too tight or shooting lane blocked -> drive toward central penalty spot while
    // sidestepping laterally away from the closest defender blocking the goal line.
    const pocketX = teamSide * (halfL - 11.5);
    const pocketZ = Math.max(-5.0, Math.min(5.0, active.z * 0.35));
    const pdx = pocketX - active.x;
    const pdz = pocketZ - active.z;
    const pDist = Math.hypot(pdx, pdz);
    let rx = pDist > 0.3 ? (pdx / pDist) * 1.15 : teamSide * 0.8;
    let rz = pDist > 0.3 ? (pdz / pDist) * 1.15 : 0;

    // Lateral unblocking nudge around any outfield opponent standing between carrier and goal
    const gdx = oppGoalX - active.x;
    const gdz = -active.z;
    const gLen = Math.max(0.1, Math.hypot(gdx, gdz));
    const gUx = gdx / gLen;
    const gUz = gdz / gLen;
    const latX = -gUz;
    const latZ = gUx;

    let nearestBlocker = null;
    for (const opp of (obs.opponents || [])) {
      if (opp.isGk) continue;
      const ox = opp.x - active.x;
      const oz = opp.z - active.z;
      const s = ox * gUx + oz * gUz;
      if (s <= 0.2 || s > gLen) continue;
      const signedLat = ox * latX + oz * latZ;
      if (Math.abs(signedLat) < 2.2 && (!nearestBlocker || s < nearestBlocker.s)) {
        nearestBlocker = { s, signedLat };
      }
    }
    if (nearestBlocker) {
      // Sidestep to the side opposite the blocker (or toward center z=0 if dead-on)
      const sideSign = Math.abs(nearestBlocker.signedLat) > 0.25
        ? -Math.sign(nearestBlocker.signedLat)
        : (active.z > 0 ? -1 : 1);
      rx += latX * sideSign * 1.35;
      rz += latZ * sideSign * 1.35;
    }

    // Standard close-range opponent repulsion & pitch margin
    for (const opp of (obs.opponents || [])) {
      const dx = active.x - opp.x;
      const dz = active.z - opp.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1e-4 && dist < 4.5) {
        const w = Math.pow((4.5 - dist) / 4.5, 1.5) * 0.9;
        rx += (dx / dist) * w;
        rz += (dz / dist) * w;
      }
    }
    const margin = 3.5;
    if (active.x > halfL - margin) rx -= ((active.x - (halfL - margin)) / margin) * 1.8;
    if (active.x < -halfL + margin) rx += (((-halfL + margin) - active.x) / margin) * 1.8;
    if (active.z > halfW - margin) rz -= ((active.z - (halfW - margin)) / margin) * 1.8;
    if (active.z < -halfW + margin) rz += (((-halfW + margin) - active.z) / margin) * 1.8;

    const rLen = Math.hypot(rx, rz);
    const dirX = rLen > 0.08 ? (rx / rLen) : gUx;
    const dirZ = rLen > 0.08 ? (rz / rLen) : gUz;
    return {
      moveX: dirX,
      moveZ: dirZ,
      moveMag: 1.0, // crisp Jb cut to open the shooting lane quickly
      hasMove: true,
      sprint: false,
      switchTap: false,
      press: null
    };
  }

  observeAndAct(intent, obs, presserBusy = false, biasOverrides = null, skillRating = 3) {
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
    // INTENT: SET_PIECE (SP) — Dedicated deadlock-free execution in locked Sb
    // Locks the target plan ONCE (corner for PENALTY/close FK, teammate for other restarts)
    // so tiny GK/taker micro-movements can NEVER cause left/right target ping-pong!
    // =========================================================================
    if (obs.restartLocked && obs.activeHasBall) {
      this.passCooldownRemaining = 0;

      // 1. Lock set-piece plan once upon entering RESTART_READY
      if (!this._lockedSetPiecePlan) {
        const isPenalty = obs.restartType === 'PENALTY';
        const isFreeKick = obs.restartType === 'FREE_KICK';
        const teamSide = obs.teamSide || 1;
        const oppGoalX = teamSide * halfL;
        const halfInnerW = (Config.goals?.innerWidth ?? 7.32) * 0.5;
        const cornerOffset = Math.max(0.8, halfInnerW - 0.65);

        if (isPenalty) {
          // Pick the open corner opposite the defending GK (deterministic tie-break via preferredFoot)
          const oppGk = (obs.opponents || []).find((o) => o.isGk) || null;
          let cornerZ;
          if (oppGk && Math.abs(oppGk.z) > 0.15) {
            cornerZ = oppGk.z > 0 ? -cornerOffset : cornerOffset;
          } else {
            cornerZ = (active.preferredFoot === 'left') ? -cornerOffset : cornerOffset;
          }
          this._lockedSetPiecePlan = {
            kind: 'shoot',
            targetId: cornerZ < 0 ? 'leftCorner' : 'rightCorner',
            targetX: oppGoalX,
            targetZ: cornerZ,
            durationSec: 0.26
          };
        } else if (isFreeKick) {
          const distToGoal = Math.hypot(oppGoalX - active.x, 0 - active.z);
          const maxFkShotDist = Math.max(20.0, cCfg.shootIntentMaxDist ?? 26.0);
          const fkPlayableAngle = Math.abs(oppGoalX - active.x) > 3.0;
          if (distToGoal <= maxFkShotDist && fkPlayableAngle) {
            const bestShot = this.#findBestShotTarget(obs, halfL);
            const minShotScore = Math.max(0.1, Math.min(0.95, cCfg.shootMinScore ?? 0.45));
            if (bestShot && bestShot.score >= minShotScore) {
              const outfieldOpps = (obs.opponents || []).filter((o) => !o.isGk);
              const estSpd = (Config.player?.shootMinSpeed ?? 10.0) +
                (bestShot.charge ?? 0.65) * ((Config.player?.shootMaxSpeedByStrength?.[2] ?? 30.0) - (Config.player?.shootMinSpeed ?? 10.0));
              const fkOutfieldClear = computeShotLaneScore(
                active.x, active.z, bestShot.aimAngle, estSpd, bestShot.dist, outfieldOpps
              ) > 0.25;
              if (fkOutfieldClear) {
                this._lockedSetPiecePlan = {
                  kind: 'shoot',
                  targetId: bestShot.targetId,
                  targetX: bestShot.x,
                  targetZ: bestShot.z,
                  durationSec: bestShot.durationSec
                };
              }
            }
          }
        }

        // If not shooting, choose & lock the best passing teammate (with guaranteed fallback after 0.75 s)
        if (!this._lockedSetPiecePlan) {
          const isGoalKickOrCorner = obs.restartType === 'GOAL_KICK' || obs.restartType === 'CORNER';
          const progressCfg = isGoalKickOrCorner
            ? { fwdBonus: 0.25, backPenalty: 0.35 }
            : null;
          let bestTarget = this.#findBestPassTarget(
            obs,
            halfL,
            halfW,
            Infinity,
            biasOverrides,
            {
              minScoreOverride: 0.32,
              minLaneScore: 0.12,
              progress: progressCfg
            }
          );

          if (!bestTarget && this.restartWaitElapsed >= 0.75) {
            const others = (obs.teammates || []).filter((tm) => tm.id !== active.id);
            let fallbackBest = null;
            for (const tm of others) {
              const dx = tm.x - active.x;
              const dz = tm.z - active.z;
              const dist = Math.hypot(dx, dz);
              if (dist < 3.5) continue;
              const sOpen = computeReceiverOpennessScore(tm.x, tm.z, obs.opponents);
              const fwdPref = isGoalKickOrCorner ? Math.max(0, ((dx * (obs.teamSide || 1)) / 30.0)) * 0.45 : 0;
              const distPref = dist <= 32.0 ? 0.25 : 0.10;
              let gkFallbackPen = 0;
              if (tm.isGk && obs.opponents) {
                for (const opp of obs.opponents) {
                  const dOppGk = Math.hypot(opp.x - tm.x, opp.z - tm.z);
                  if (dOppGk < dist || dOppGk <= 10.0) {
                    gkFallbackPen = -0.80;
                    break;
                  }
                }
              }
              const sc = sOpen + fwdPref + distPref + gkFallbackPen;
              if (!fallbackBest || sc > fallbackBest.sc) {
                const useHigh = dist > 26.0 && !tm.isGk;
                fallbackBest = {
                  sc,
                  type: useHigh ? 'high' : 'low',
                  tm,
                  dist,
                  quant: useHigh ? selectQuantizedLoftPassLevel(dist, tm.height ?? 1.80) : selectQuantizedPassLevel(dist)
                };
              }
            }
            bestTarget = fallbackBest;
          }

          if (bestTarget) {
            this._lockedSetPiecePlan = {
              kind: 'pass',
              tmId: bestTarget.tm.id,
              type: bestTarget.type,
              targetX: bestTarget.tm.x,
              targetZ: bestTarget.tm.z,
              height: bestTarget.tm.height ?? 1.80
            };
          }
        }
      }

      // 2. Execute the locked set-piece plan: rotate cleanly in place, then fire B (shoot) or A (pass)
      const plan = this._lockedSetPiecePlan;
      if (plan) {
        let tx = plan.targetX;
        let tz = plan.targetZ;
        if (plan.kind === 'pass') {
          const liveTm = (obs.teammates || []).find((t) => t.id === plan.tmId);
          if (liveTm) {
            tx = liveTm.x;
            tz = liveTm.z;
          }
        }

        const dx = tx - active.x;
        const dz = tz - active.z;
        const dist = Math.max(1e-4, Math.hypot(dx, dz));
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const aimAngle = Math.atan2(dx, dz);
        const aimDiff = wrapCpuAngle(aimAngle - active.heading);
        const maxPreTurnRad = (22 * Math.PI) / 180;
        const forceFireNow = this.restartWaitElapsed >= 1.6;

        if (Math.abs(aimDiff) > maxPreTurnRad && !forceFireNow) {
          this.state = plan.kind === 'shoot'
            ? CPU_GAMER_ACTUATOR_STATES.SHOOT_SETUP.id
            : CPU_GAMER_ACTUATOR_STATES.PASS.id;
          this.passTargetId = plan.kind === 'pass' ? plan.tmId : null;
          return {
            moveX: dirX,
            moveZ: dirZ,
            hasMove: true,
            sprint: false,
            switchTap: false,
            press: null
          };
        }

        // Aligned (or safety timeout reached) -> fire immediately & clear locked plan!
        this._lockedSetPiecePlan = null;

        if (plan.kind === 'shoot') {
          this.state = CPU_GAMER_ACTUATOR_STATES.SHOOT_EXEC.id;
          this.passTargetId = null;
          const maxKickAimRad = ((Config.player?.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;
          const uLeft = Math.max(-0.95, Math.min(0.95, aimDiff / maxKickAimRad));
          const uFwd = Math.sqrt(Math.max(0.05, 1.0 - uLeft * uLeft));
          const fwdX = Math.sin(active.heading);
          const fwdZ = Math.cos(active.heading);
          const leftX = Math.cos(active.heading);
          const leftZ = -Math.sin(active.heading);
          const aimStickX = uFwd * fwdX + uLeft * leftX;
          const aimStickZ = uFwd * fwdZ + uLeft * leftZ;
          return {
            moveX: aimStickX,
            moveZ: aimStickZ,
            hasMove: false,
            sprint: false,
            switchTap: false,
            press: {
              button: 'shoot',
              level: plan.targetId,
              durationSec: plan.durationSec,
              aimX: aimStickX,
              aimZ: aimStickZ
            }
          };
        }

        this.state = CPU_GAMER_ACTUATOR_STATES.PASS.id;
        this.passTargetId = plan.tmId;
        const quant = plan.type === 'high'
          ? selectQuantizedLoftPassLevel(dist, plan.height ?? 1.80)
          : selectQuantizedPassLevel(dist);
        if (plan.type === 'high') {
          const maxAimRad = ((Config.player?.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;
          const uLeft = Math.max(-0.45, Math.min(0.45, aimDiff / maxAimRad));
          const uFwd = -Math.sqrt(Math.max(0.1, 1.0 - uLeft * uLeft));
          const fwdX = Math.sin(active.heading);
          const fwdZ = Math.cos(active.heading);
          const leftX = Math.cos(active.heading);
          const leftZ = -Math.sin(active.heading);
          return {
            moveX: dirX,
            moveZ: dirZ,
            hasMove: false,
            sprint: false,
            switchTap: false,
            press: {
              button: 'pass',
              level: quant.level,
              durationSec: quant.durationSec,
              aimX: uFwd * fwdX + uLeft * leftX,
              aimZ: uFwd * fwdZ + uLeft * leftZ
            }
          };
        }

        return {
          moveX: dirX,
          moveZ: dirZ,
          hasMove: false,
          sprint: false,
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

      // Wait briefly in place facing pitch center until fallback timer triggers
      const toCenterLen = Math.max(1e-4, Math.hypot(-active.x, -active.z));
      return {
        moveX: -active.x / toCenterLen,
        moveZ: -active.z / toCenterLen,
        hasMove: true,
        sprint: false,
        switchTap: false,
        press: null
      };
    }

    // =========================================================================
    // INTENT: SHOOT (finish on goal: Sh instant shot vs. Su setup shooting angle)
    // =========================================================================
    if (intent === CPU_GAMER_INTENTS.SHOOT.id) {
      if (!obs.activeHasBall) {
        this.state = CPU_GAMER_ACTUATOR_STATES.RECEIVE.id;
        this.passTargetId = null;
        const meet = estimateBallMeetingPoint(
          active,
          obs.ballPos,
          obs.ballVel,
          Config.poses?.jogging?.translationalSpeed ?? 4.0,
          halfL,
          halfW
        );
        const contested = isReceiveTargetContested({
          selfPos: active,
          meetPos: meet,
          ballPos: obs.ballPos,
          ballVel: obs.ballVel,
          opponents: obs.opponents
        });
        return {
          moveTarget: { x: meet.x, z: meet.z, urgent: contested },
          moveX: 0,
          moveZ: 0,
          moveMag: 0,
          hasMove: false,
          sprint: false,
          switchTap: false,
          press: null
        };
      }

      const minShotScore = Math.max(0.1, Math.min(0.95, cCfg.shootMinScore ?? 0.45));
      const maxAimConeRad = ((cCfg.shootAimConeDeg ?? 42) * Math.PI) / 180;
      const bestShot = this.#findBestShotTarget(obs, halfL);

      // Fire immediately in SHOOT_EXEC (Sh) as soon as score clears threshold, lane isn't dead-blocked, & within aim cone!
      if (bestShot && bestShot.sLane > 0 && bestShot.score >= minShotScore && Math.abs(bestShot.aimDiff) <= maxAimConeRad) {
        this.state = CPU_GAMER_ACTUATOR_STATES.SHOOT_EXEC.id;
        this.passTargetId = null;

        // Forward-hemisphere stick aim (low/mid-low driven shot under the crossbar):
        // uLeft = aimDiff / maxKickAimAngleRad, uFwd = +sqrt(1 - uLeft^2)
        const maxKickAimRad = ((Config.player?.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;
        const uLeft = Math.max(-0.95, Math.min(0.95, bestShot.aimDiff / maxKickAimRad));
        const uFwd = Math.sqrt(Math.max(0.05, 1.0 - uLeft * uLeft));
        const fwdX = Math.sin(active.heading);
        const fwdZ = Math.cos(active.heading);
        const leftX = Math.cos(active.heading);
        const leftZ = -Math.sin(active.heading);
        const aimStickX = uFwd * fwdX + uLeft * leftX;
        const aimStickZ = uFwd * fwdZ + uLeft * leftZ;
        const currentlyStanding = (active.speed || 0) < 0.35;

        return {
          moveX: aimStickX,
          moveZ: aimStickZ,
          hasMove: !currentlyStanding,
          sprint: false,
          switchTap: false,
          press: {
            button: 'shoot',
            level: bestShot.targetId,
            durationSec: bestShot.durationSec,
            aimX: aimStickX,
            aimZ: aimStickZ
          }
        };
      }

      // Otherwise enter SHOOT_SETUP (Su) to turn into angle or step laterally into a clear lane
      this.state = CPU_GAMER_ACTUATOR_STATES.SHOOT_SETUP.id;
      this.passTargetId = null;
      return this.#computeShootSetupCommand(obs, halfL, halfW, bestShot, minShotScore);
    }

    // =========================================================================
    // POSSESSION INTENTS: HOLD (consolidate) & ADV (advance attack)
    // Shared parameterized Pass (Pa) and Dribble (Ev / Ad) mechanics!
    // =========================================================================
    const isAdv = intent === CPU_GAMER_INTENTS.ADV.id;
    if (intent === CPU_GAMER_INTENTS.HOLD.id || isAdv) {
      const progressConfig = isAdv
        ? {
            fwdBonus: Number.isFinite(cCfg.advPassFwdBonus) ? cCfg.advPassFwdBonus : 0.20,
            backPenalty: Number.isFinite(cCfg.advPassBackPenalty) ? cCfg.advPassBackPenalty : 0.45
          }
        : null;

      // 1. Free ball in team possession: either arm a two-stage LOW first-touch pass (Pa) or receive (Rc)
      if (!obs.activeHasBall) {
        const meet = estimateBallMeetingPoint(
          active,
          obs.ballPos,
          obs.ballVel,
          Config.poses?.jogging?.translationalSpeed ?? 4.0,
          halfL,
          halfW
        );
        const contested = isReceiveTargetContested({
          selfPos: active,
          meetPos: meet,
          ballPos: obs.ballPos,
          ballVel: obs.ballVel,
          opponents: obs.opponents
        });

        const pCfg = Config.player || {};
        const chargeRange = pCfg.firstTouchChargeRange ?? 6.0;
        const maxHeight = pCfg.firstTouchMaxHeight ?? 1.35;
        const bx = obs.ballPos?.x || 0;
        const by = obs.ballPos?.y || 0;
        const bz = obs.ballPos?.z || 0;
        const vx = obs.ballVel?.x || 0;
        const vz = obs.ballVel?.z || 0;
        const ballSpeed = Math.hypot(vx, vz);
        const ballDist = Math.hypot(bx - active.x, bz - active.z);
        const closingSpeed = ballDist > 0.1
          ? (((active.x - bx) * vx + (active.z - bz) * vz) / ballDist)
          : 0;

        if (
          this.passCooldownRemaining <= 0 &&
          ballSpeed >= 1.2 &&
          by <= maxHeight &&
          ballDist >= 0.70 &&
          ballDist <= chargeRange - 0.15 &&
          closingSpeed > 0.5
        ) {
          // Compute ball arrival time BEFORE scoring first-touch lanes, and project opponent motion
          // forward to the actual strike instant (tBallToMeet + strike lead) so closing defenders
          // stepping into the pass lane are never missed!
          const dBallToMeet = Math.hypot(meet.x - bx, meet.z - bz);
          const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
          const disc = Math.max(0, ballSpeed * ballSpeed - 2 * aRoll * dBallToMeet);
          const tBallToMeet = by > 0.35
            ? (dBallToMeet / Math.max(1.5, ballSpeed))
            : ((ballSpeed - Math.sqrt(disc)) / aRoll);

          const projT = Math.min(0.55, Math.max(0.08, tBallToMeet + 0.12));
          const futureOpponents = (obs.opponents || []).map((opp) => ({
            ...opp,
            x: Math.max(-halfL, Math.min(halfL, opp.x + (opp.vx || 0) * projT)),
            z: Math.max(-halfW, Math.min(halfW, opp.z + (opp.vz || 0) * projT))
          }));

          let nearestOppAtMeet = Infinity;
          for (const opp of futureOpponents) {
            const d = Math.hypot(opp.x - meet.x, opp.z - meet.z);
            if (d < nearestOppAtMeet) nearestOppAtMeet = d;
          }
          const pressureDist = Math.max(1.0, cCfg.holdPassPressureDist ?? 8.5);
          const baseMinScore = Math.max(0, Math.min(1, cCfg.holdPassMinScore ?? 0.55));
          const ftBias = Number.isFinite(cCfg.holdFirstTouchBias) ? cCfg.holdFirstTouchBias : -0.20;
          const underPressureAtMeet = nearestOppAtMeet <= pressureDist;
          // Option B: under pressure, discharge first-touch at normal threshold; in open space, require a particularly high score
          const ftMinScore = underPressureAtMeet
            ? baseMinScore
            : Math.max(0.05, Math.min(0.95, baseMinScore - ftBias));

          const dPlayerToMeet = Math.hypot(meet.x - active.x, meet.z - active.z);
          const resumeR = Config.offballAgent?.arriveResumeRadius ?? 0.95;
          const aimLockRange = pCfg.firstTouchAimLockRange ?? 2.2;
          const approachHeading = (ballDist > aimLockRange && dPlayerToMeet >= resumeR)
            ? Math.atan2(meet.x - active.x, meet.z - active.z)
            : active.heading;

          const bestFt = this.#findBestPassTarget(
            obs,
            halfL,
            halfW,
            nearestOppAtMeet,
            biasOverrides,
            {
              origin: meet,
              allowHigh: false, // low first-touch passes only for now
              maxAimCone: { heading: approachHeading, maxAngleRad: (55 * Math.PI) / 180 },
              minScoreOverride: ftMinScore,
              minLaneScore: 0.30, // require a clear lane (>= 0.30s margin after strike-time projection) for one-touch passes
              opponentsOverride: futureOpponents,
              progress: progressConfig
            }
          );

          if (bestFt) {
            const quant = bestFt.quant || selectQuantizedPassLevel(bestFt.dist);
            if (tBallToMeet <= quant.durationSec + 0.45) {
              // Linearize stick aim in approachHeading frame (uLeft = aimDiff / maxKickAimRad,
              // uFwd = +sqrt(1 - uLeft^2)) so PlayerController produces zero sin-compression error!
              const maxKickAimRad = ((Config.player?.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;
              const aimDiff = wrapCpuAngle(bestFt.aimAngle - approachHeading);
              const uLeft = Math.max(-0.98, Math.min(0.98, aimDiff / maxKickAimRad));
              const uFwd = Math.sqrt(Math.max(0.05, 1.0 - uLeft * uLeft));
              const fwdX = Math.sin(approachHeading);
              const fwdZ = Math.cos(approachHeading);
              const leftX = Math.cos(approachHeading);
              const leftZ = -Math.sin(approachHeading);
              const aimStickX = uFwd * fwdX + uLeft * leftX;
              const aimStickZ = uFwd * fwdZ + uLeft * leftZ;

              this.state = CPU_GAMER_ACTUATOR_STATES.PASS.id;
              this.passTargetId = bestFt.tm.id;
              this.passCooldownRemaining = Math.max(0.25, cCfg.holdPassCooldown ?? 0.45);
              return {
                moveTarget: { x: meet.x, z: meet.z, urgent: contested },
                moveX: 0,
                moveZ: 0,
                moveMag: 0,
                hasMove: false,
                sprint: false,
                switchTap: false,
                press: {
                  button: 'pass',
                  firstTouch: true,
                  level: quant.level,
                  durationSec: quant.durationSec,
                  aimX: aimStickX,
                  aimZ: aimStickZ
                }
              };
            }
          }
        }

        this.state = CPU_GAMER_ACTUATOR_STATES.RECEIVE.id;
        this.passTargetId = null;
        return {
          moveTarget: { x: meet.x, z: meet.z, urgent: contested },
          moveX: 0,
          moveZ: 0,
          moveMag: 0,
          hasMove: false,
          sprint: false,
          switchTap: false,
          press: null
        };
      }

      // 2. Active player has ball -> decide PASS (Pa) vs DRIBBLE (Ev in HOLD / Ad in ADV)
      let nearestOppDist = Infinity;
      for (const opp of obs.opponents) {
        const d = Math.hypot(opp.x - active.x, opp.z - active.z);
        if (d < nearestOppDist) nearestOppDist = d;
      }

      const pressureDist = Math.max(1.0, cCfg.holdPassPressureDist ?? 8.5);
      const wantsCirculationPass = this.possessionHoldElapsed >= 1.2;
      const underPressure = nearestOppDist <= pressureDist;
      const canPassNow = this.passCooldownRemaining <= 0;
      const openAdvPassMin = Math.max(0.55, Math.min(0.95, cCfg.advOpenPassMinScore ?? 0.72));

      if (
        canPassNow &&
        (isAdv || underPressure || wantsCirculationPass || this.state === CPU_GAMER_ACTUATOR_STATES.PASS.id)
      ) {
        const bestTarget = this.#findBestPassTarget(
          obs,
          halfL,
          halfW,
          nearestOppDist,
          biasOverrides,
          { progress: progressConfig }
        );

        // In ADV when not under pressure and still fresh on the ball, carry forward in Ad unless
        // a clearly strong forward pass (>= advOpenPassMinScore, dxFwd > 2m) opens up!
        const shouldExecutePass = Boolean(
          bestTarget &&
          (!isAdv ||
            underPressure ||
            wantsCirculationPass ||
            this.state === CPU_GAMER_ACTUATOR_STATES.PASS.id ||
            (bestTarget.score >= openAdvPassMin && (bestTarget.dxFwd || 0) > 2.0))
        );

        if (shouldExecutePass) {
          this.state = CPU_GAMER_ACTUATOR_STATES.PASS.id;
          this.passTargetId = bestTarget.tm.id;

          const rawLen = Math.max(1e-4, Math.hypot(bestTarget.dx, bestTarget.dz));
          const dirX = bestTarget.dx / rawLen;
          const dirZ = bestTarget.dz / rawLen;
          const aimDiff = wrapCpuAngle(bestTarget.aimAngle - active.heading);
          const aimErr = Math.abs(aimDiff);
          const maxPreTurnRad = (18 * Math.PI) / 180;
          const currentlySprinting = (active.speed || 0) > 3.2;
          const currentlyStanding = (active.speed || 0) < 0.35;

          // Turn cleanly within ±18 deg of receiver before pressing A (eliminates sin-clamp error & unintended loft)
          if (aimErr > maxPreTurnRad) {
            return {
              moveX: dirX,
              moveZ: dirZ,
              hasMove: true,
              sprint: bestTarget.type === 'low' && currentlySprinting && aimErr <= (65 * Math.PI) / 180,
              switchTap: false,
              press: null
            };
          }

          this.passCooldownRemaining = Math.max(0.15, cCfg.holdPassCooldown ?? 0.45);

          if (bestTarget.type === 'high') {
            // Pull stick opposite to lockedHeading during A hold -> loftFactor ~ 1.0 (HIGH aerial pass)
            // while keeping subtle lateral trim uLeft = aimDiff / maxAimRad so rawHeading points straight at target!
            const maxAimRad = ((Config.player?.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;
            const uLeft = Math.max(-0.45, Math.min(0.45, aimDiff / maxAimRad));
            const uFwd = -Math.sqrt(Math.max(0.1, 1.0 - uLeft * uLeft));
            const fwdX = Math.sin(active.heading);
            const fwdZ = Math.cos(active.heading);
            const leftX = Math.cos(active.heading);
            const leftZ = -Math.sin(active.heading);
            const loftStickX = uFwd * fwdX + uLeft * leftX;
            const loftStickZ = uFwd * fwdZ + uLeft * leftZ;
            const quant = bestTarget.quant || selectQuantizedLoftPassLevel(bestTarget.dist);

            return {
              moveX: dirX,
              moveZ: dirZ,
              hasMove: !currentlyStanding,
              sprint: false,
              switchTap: false,
              press: {
                button: 'pass',
                level: quant.level,
                durationSec: quant.durationSec,
                aimX: loftStickX,
                aimZ: loftStickZ
              }
            };
          }

          // Quantized 5-level ground pass command -> preserve current gait (Sb, Wb, Jb, or Rb) through charge & release
          const quant = bestTarget.quant || selectQuantizedPassLevel(bestTarget.dist);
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

      // 3. Fallback in HOLD / ADV: evade pressure (Ev) or advance dribble toward opponent goal (Ad)
      this.state = isAdv
        ? CPU_GAMER_ACTUATOR_STATES.ADVANCE.id
        : CPU_GAMER_ACTUATOR_STATES.EVADE.id;
      this.passTargetId = null;
      const goalAttractWeight = isAdv
        ? Math.max(0.1, cCfg.advGoalAttractWeight ?? 1.15)
        : 0;
      return this.#computeDribbleCommand(obs, halfL, halfW, { goalAttractWeight });
    }

    // =========================================================================
    // INTENT: PRESS (out of possession)
    // =========================================================================
    this.passTargetId = null;

    // Locate opposing ball carrier (if any) once for both side-approach Ch and standing tackle Tk
    let oppCarrier = null;
    let oppCarrierDistToBall = Infinity;
    if (obs.ballCarrierPos && !obs.teamHasBallControl) {
      if (obs.ballCarrierId) {
        oppCarrier = (obs.opponents || []).find((o) => o.id === obs.ballCarrierId) || null;
        if (oppCarrier) {
          oppCarrierDistToBall = Math.hypot(
            oppCarrier.x - obs.ballCarrierPos.x,
            oppCarrier.z - obs.ballCarrierPos.z
          );
        }
      }
      if (!oppCarrier) {
        for (const opp of (obs.opponents || [])) {
          const d = Math.hypot(opp.x - obs.ballCarrierPos.x, opp.z - obs.ballCarrierPos.z);
          if (d < oppCarrierDistToBall) {
            oppCarrierDistToBall = d;
            oppCarrier = opp;
          }
        }
      }
    }

    // Side-approach chase target: pick the closer of the two points 0.80 m at ±60° ahead-lateral
    // from the opposing carrier's direction (with mild side hysteresis so a centered chaser does not oscillate).
    let chaseTarget;
    if (obs.ballCarrierPos && !obs.teamHasBallControl) {
      const cX = oppCarrier ? oppCarrier.x : obs.ballCarrierPos.x;
      const cZ = oppCarrier ? oppCarrier.z : obs.ballCarrierPos.z;
      const cVx = Number(oppCarrier?.vx) || 0;
      const cVz = Number(oppCarrier?.vz) || 0;
      const cVelMag = Math.hypot(cVx, cVz);
      let cFwdX;
      let cFwdZ;
      if (cVelMag > 0.35) {
        cFwdX = cVx / cVelMag;
        cFwdZ = cVz / cVelMag;
      } else if (typeof oppCarrier?.heading === 'number') {
        cFwdX = Math.sin(oppCarrier.heading);
        cFwdZ = Math.cos(oppCarrier.heading);
      } else {
        cFwdX = -(obs.teamSide || 1);
        cFwdZ = 0;
      }
      // Left perpendicular of carrier forward vector: (cFwdZ, -cFwdX)
      const cLeftX = cFwdZ;
      const cLeftZ = -cFwdX;
      const dxCA = active.x - cX;
      const dzCA = active.z - cZ;
      const distCA = Math.hypot(dxCA, dzCA);
      const alongCA = dxCA * cFwdX + dzCA * cFwdZ; // < 0 means chaser is behind carrier
      const latCA = dxCA * cLeftX + dzCA * cLeftZ;
      const closelyBehindSpine = distCA < 2.4 && alongCA < -0.4 && Math.abs(latCA) < 0.85;

      // Wide ±60° ahead-lateral offset (1.10 m -> +0.55 m fwd, ±0.95 m lat) stays well clear of
      // the ~0.56 m capsule clash radius while remaining inside Tk reach; when directly behind the
      // carrier's spine at close range, flare slightly wider (1.25 m lat) to clear the back cleanly.
      const sideRadius = 1.10;
      const fwdOff = closelyBehindSpine ? 0.15 : (sideRadius * 0.5);                // 0.55 m normal
      const latOff = closelyBehindSpine ? 1.25 : (sideRadius * Math.sqrt(3) * 0.5); // 0.953 m normal

      const pLeft = {
        x: Math.max(-halfL, Math.min(halfL, cX + cFwdX * fwdOff + cLeftX * latOff)),
        z: Math.max(-halfW, Math.min(halfW, cZ + cFwdZ * fwdOff + cLeftZ * latOff))
      };
      const pRight = {
        x: Math.max(-halfL, Math.min(halfL, cX + cFwdX * fwdOff - cLeftX * latOff)),
        z: Math.max(-halfW, Math.min(halfW, cZ + cFwdZ * fwdOff - cLeftZ * latOff))
      };

      const dLeft = Math.hypot(pLeft.x - active.x, pLeft.z - active.z);
      const dRight = Math.hypot(pRight.x - active.x, pRight.z - active.z);
      const sideHyst = 0.25;
      let chosenSide;
      if (this._lastChaseSide === 1 && dLeft <= dRight + sideHyst) {
        chosenSide = 1;
      } else if (this._lastChaseSide === -1 && dRight <= dLeft + sideHyst) {
        chosenSide = -1;
      } else {
        chosenSide = dLeft <= dRight ? 1 : -1;
      }
      this._lastChaseSide = chosenSide;
      chaseTarget = chosenSide > 0 ? pLeft : pRight;
    } else {
      this._lastChaseSide = 0;
      chaseTarget = obs.ballCarrierPos
        ? { x: obs.ballCarrierPos.x, z: obs.ballCarrierPos.z }
        : estimateBallMeetingPoint(active, obs.ballPos, obs.ballVel, active.sprintSpeed, halfL, halfW);
    }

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

    // 2. Standing Tackle (Tk) against an opponent ball carrier within reach:
    //    evaluates right & left tackling legs via extended-foot advancement projection sAdv and
    //    emits the exact same A tap + stick deflection as human-gamer (skill scales foul discipline).
    if (
      obs.ballCarrierPos &&
      !obs.teamHasBallControl &&
      !obs.activeHasBall &&
      this.tackleCooldownRemaining <= 0
    ) {
      const carrier = oppCarrier;
      const carrierDistToBall = oppCarrierDistToBall;

      if (carrier && carrierDistToBall <= 1.25) {
        const tCfg = Config.tackle || {};
        const reachR = Math.max(0.45, tCfg.reachRadius ?? 0.92);
        const fwdReach = tCfg.footForwardReach ?? 0.68;
        const latReach = tCfg.footLateralReach ?? 0.30;

        // Evaluate both instantaneous position (t=0) and strike-entry lookahead (t=0.10 s) so
        // mid-skill actuators (e.g. 3★ at 3.75 Hz = 267 ms ticks) do not skip past the strike window!
        const sinH = Math.sin(active.heading || 0);
        const cosH = Math.cos(active.heading || 0);
        const aSpd = Math.abs(Number(active.speed) || 0);
        const aVx = Number.isFinite(active.vx) ? active.vx : (sinH * aSpd);
        const aVz = Number.isFinite(active.vz) ? active.vz : (cosH * aSpd);
        const cVx = Number(carrier.vx) || 0;
        const cVz = Number(carrier.vz) || 0;
        const cHead = typeof carrier.heading === 'number'
          ? carrier.heading
          : Math.atan2(-(obs.teamSide || 1), 0);
        const cFwdX = Math.sin(cHead);
        const cFwdZ = Math.cos(cHead);

        const distNow = Math.hypot(carrier.x - active.x, carrier.z - active.z);
        const leadT = 0.10;
        const predAx = active.x + aVx * leadT;
        const predAz = active.z + aVz * leadT;
        const predCx = carrier.x + cVx * leadT;
        const predCz = carrier.z + cVz * leadT;
        const distPred = Math.hypot(predCx - predAx, predCz - predAz);

        if (Math.min(distNow, distPred) <= fwdReach + reachR + 0.35) {
          // Skill-scaled discipline aligned with raised rear-foul thresholds:
          // 5★ waits for clean legal angle/sAdv; 1★ lunges more recklessly
          const sk = Math.max(1, Math.min(5, Number(skillRating) || 3));
          const uSkill = (sk - 1) / 4; // 0 at 1★ -> 1 at 5★
          const minSAdv = -0.30 + uSkill * 0.25;     // -0.30m (1★) -> -0.05m (5★)
          const maxApproachDeg = 150 - uSkill * 22;  // 150° (1★) -> 128° (5★)

          const natFoot = active.preferredFoot || 'right';
          let bestSide = null;
          let bestScore = -Infinity;

          const samples = [
            { ax: active.x, az: active.z, cx: carrier.x, cz: carrier.z, bx: obs.ballPos.x, bz: obs.ballPos.z },
            { ax: predAx,   az: predAz,   cx: predCx,    cz: predCz,    bx: obs.ballPos.x + cVx * leadT, bz: obs.ballPos.z + cVz * leadT }
          ];

          for (const smp of samples) {
            const dxCT = smp.ax - smp.cx;
            const dzCT = smp.az - smp.cz;
            const dCT = Math.hypot(dxCT, dzCT);
            const approachDot = dCT > 1e-4
              ? Math.max(-1, Math.min(1, (dxCT * cFwdX + dzCT * cFwdZ) / dCT))
              : 0;
            const approachDeg = (Math.acos(approachDot) * 180) / Math.PI;
            if (approachDeg > maxApproachDeg) continue;

            for (const side of ['right', 'left']) {
              const sideSign = side === 'left' ? 1 : -1;
              const footX = smp.ax + sinH * fwdReach + cosH * latReach * sideSign;
              const footZ = smp.az + cosH * fwdReach - sinH * latReach * sideSign;
              const dBody = Math.hypot(footX - smp.cx, footZ - smp.cz);
              const dBall = Math.hypot(footX - smp.bx, footZ - smp.bz);
              if (Math.min(dBody, dBall) > reachR * 0.96) continue;

              const sAdv = (footX - smp.cx) * cFwdX + (footZ - smp.cz) * cFwdZ;
              if (sAdv < minSAdv) continue;

              const candScore = sAdv + (side === natFoot ? 0.08 : 0) - 0.15 * Math.min(dBody, dBall);
              if (candScore > bestScore) {
                bestScore = candScore;
                bestSide = side;
              }
            }
          }

          if (bestSide) {
            this.state = CPU_GAMER_ACTUATOR_STATES.TACKLE.id;
            this.tackleCooldownRemaining = 0.65;
            // Emit exact Option 1 stick angle selecting bestSide (0° for natural foot, ±28° for explicit R/L)
            const sideOffsetRad = bestSide === natFoot
              ? 0
              : (bestSide === 'left' ? (28 * Math.PI) / 180 : -(28 * Math.PI) / 180);
            const aimAngle = (active.heading || 0) + sideOffsetRad;
            const aimX = Math.sin(aimAngle);
            const aimZ = Math.cos(aimAngle);

            return {
              moveX: aimX,
              moveZ: aimZ,
              hasMove: true,
              sprint: false,
              switchTap: false,
              press: {
                button: 'pass',
                tackle: true,
                level: bestSide,
                durationSec: 0.04,
                aimX,
                aimZ
              }
            };
          }
        }
      }
    }

    // 2b. Emergency Slide Tackle (Sl -> B out of possession) when TK couldn't reach:
    //     higher urgency near own goal and with fewer covering teammates, sharp step penalty inside own penalty box.
    if (
      obs.ballCarrierPos &&
      !obs.teamHasBallControl &&
      !obs.activeHasBall &&
      !active.isGk &&
      this.tackleCooldownRemaining <= 0 &&
      this.slideCooldownRemaining <= 0 &&
      oppCarrier &&
      oppCarrierDistToBall <= 1.25
    ) {
      const distToCarrier = Math.hypot(oppCarrier.x - active.x, oppCarrier.z - active.z);
      if (distToCarrier >= 1.05 && distToCarrier <= 4.4) {
        const evalSlide = evaluateCpuSlideTackleScore({
          active,
          carrier: oppCarrier,
          ballPos: obs.ballPos,
          teammates: obs.teammates,
          teamSide: obs.teamSide,
          fieldLength: obs.fieldLength,
          fieldWidth: obs.fieldWidth,
          skillRating
        });
        if (evalSlide.shouldSlide) {
          this.state = CPU_GAMER_ACTUATOR_STATES.SLIDE.id;
          this.slideCooldownRemaining = 1.65;
          this.tackleCooldownRemaining = 0.85;
          const aimX = Math.sin(active.heading || 0);
          const aimZ = Math.cos(active.heading || 0);
          return {
            moveX: aimX,
            moveZ: aimZ,
            hasMove: true,
            sprint: false,
            switchTap: false,
            press: {
              button: 'shoot',
              tackle: true,
              level: 'slide',
              durationSec: 0.06,
              aimX,
              aimZ
            }
          };
        }
      }
    }

    // 3. Chase opponent carrier (or free ball) via shared OffballAgentMover (urgent = true -> W/J/R + stop-and-pivot)
    this.state = CPU_GAMER_ACTUATOR_STATES.CHASE.id;
    return {
      moveTarget: { x: chaseTarget.x, z: chaseTarget.z, urgent: true },
      moveX: 0,
      moveZ: 0,
      moveMag: 0,
      hasMove: false,
      sprint: false,
      switchTap: false,
      press: null
    };
  }
}

/**
 * Level 3: Deterministic non-FSM button/timer driver (`cpu-gamer-presser`).
 * Runs at simulation frequency f_sim and converts discrete/parameterized commands from
 * `cpu-gamer-actuator` (and shared `OffballAgentMover`) into exact `InputProvider`-compatible
 * booleans & stick vectors:
 *   - ZOH on (moveX, moveZ, moveMag, hasMove, sprint) between actuator/mover ticks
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
    this.holdMoveMag = 0;
    this.holdHasMove = false;
    this.holdSprint = false;
    this.activePress = null; // { button: 'pass'|'shoot', firstTouch, level, remainingSec, aimX, aimZ }
    this.postFirstTouchAim = null; // { aimX, aimZ, remainingSec } while PlayerController.pendingFirstTouch awaits strike
    this.pendingSwitchTap = false;
  }

  get isHoldingButton() {
    return this.activePress !== null;
  }

  get isHoldingFirstTouch() {
    return Boolean(this.activePress?.firstTouch);
  }

  cancelPress() {
    this.activePress = null;
    this.postFirstTouchAim = null;
  }

  setMovement({ moveX = 0, moveZ = 0, moveMag = null, hasMove = false, sprint = false } = {}) {
    this.holdMoveX = moveX || 0;
    this.holdMoveZ = moveZ || 0;
    this.holdHasMove = Boolean(hasMove);
    this.holdMoveMag = this.holdHasMove
      ? (Number.isFinite(moveMag) ? moveMag : 1.0)
      : 0;
    this.holdSprint = Boolean(sprint);
  }

  applyCommand(cmd) {
    if (!cmd) return;
    if (!cmd.moveTarget) {
      this.setMovement(cmd);
    }
    if (cmd.switchTap) {
      this.pendingSwitchTap = true;
    }
    if (cmd.press && !this.activePress) {
      this.postFirstTouchAim = null;
      this.activePress = {
        button: cmd.press.button,
        firstTouch: Boolean(cmd.press.firstTouch),
        tackle: Boolean(cmd.press.tackle),
        level: cmd.press.level || 'short',
        remainingSec: Math.max(0.03, cmd.press.durationSec || 0.08),
        aimX: cmd.press.aimX ?? this.holdMoveX,
        aimZ: cmd.press.aimZ ?? this.holdMoveZ
      };
    }
  }

  step(dt, { canHoldKick = true, canHoldFirstTouch = false, firstTouchAimLocked = false } = {}) {
    const switchPlayer = this.pendingSwitchTap;
    this.pendingSwitchTap = false;

    if (this.activePress) {
      const isFt = Boolean(this.activePress.firstTouch);
      const isTackle = Boolean(this.activePress.tackle);
      const allowed = isTackle ? !canHoldKick : (isFt ? canHoldFirstTouch : canHoldKick);
      if (!allowed) {
        this.activePress = null;
      } else {
        const btn = this.activePress.button;
        const aimX = this.activePress.aimX;
        const aimZ = this.activePress.aimZ;
        this.activePress.remainingSec -= Math.max(0, dt);

        if (this.activePress.remainingSec <= 0) {
          // Release button on this frame (PlayerController fires kick on pass/shoot falling edge)
          this.activePress = null;
          if (isFt) {
            this.postFirstTouchAim = {
              aimX,
              aimZ,
              remainingSec: Config.player?.firstTouchReleaseBuffer ?? 0.75
            };
          }
          // Stage 1 release (not yet aim-locked): keep steering onto the ball; aim-locked / possession: aim stick!
          const useAimStick = !isFt || firstTouchAimLocked;
          return {
            moveX: useAimStick ? aimX : this.holdMoveX,
            moveZ: useAimStick ? aimZ : this.holdMoveZ,
            moveMag: useAimStick ? 1.0 : this.holdMoveMag,
            hasMove: useAimStick ? true : this.holdHasMove,
            pass: false,
            shoot: false,
            sprint: false,
            switchPlayer
          };
        }

        // Two-stage first-touch charge: Stage 1 (> aimLockRange) steers with mover; Stage 2 (<= aimLockRange) aims kick!
        const useAimStick = !isFt || firstTouchAimLocked;
        return {
          moveX: useAimStick ? aimX : this.holdMoveX,
          moveZ: useAimStick ? aimZ : this.holdMoveZ,
          moveMag: useAimStick ? 1.0 : this.holdMoveMag,
          hasMove: useAimStick ? true : this.holdHasMove,
          pass: btn === 'pass',
          shoot: btn === 'shoot',
          sprint: false,
          switchPlayer
        };
      }
    }

    // Post-release follow-through for buffered first-touch kicks: steer with mover until aimLockRange, then point stick at aim!
    if (this.postFirstTouchAim) {
      this.postFirstTouchAim.remainingSec -= Math.max(0, dt);
      if (!canHoldFirstTouch || this.postFirstTouchAim.remainingSec <= 0) {
        this.postFirstTouchAim = null;
      } else if (firstTouchAimLocked) {
        return {
          moveX: this.postFirstTouchAim.aimX,
          moveZ: this.postFirstTouchAim.aimZ,
          moveMag: 1.0,
          hasMove: true,
          pass: false,
          shoot: false,
          sprint: false,
          switchPlayer
        };
      }
    }

    return {
      moveX: this.holdMoveX,
      moveZ: this.holdMoveZ,
      moveMag: this.holdMoveMag,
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
 *   3. shared `OffballAgentMover` (target-tracking motor layer at cadence f_move for Rc & Ch)
 *   4. `cpu-gamer-presser`  (non-FSM button/timer driver, simulation cadence f_sim)
 *
 * Emits the exact same InputProvider action space as `human-gamer`:
 *   { moveX, moveZ, moveMag, hasMove, pass, shoot, sprint, switchPlayer }
 */
export class CpuGamer {
  constructor(skill = Config.cpuGamer?.defaultSkill ?? 3) {
    this.skill = Math.max(1, Math.min(5, Math.round(Number(skill) || 3)));
    this.lowPassBias = null;  // null -> fall back to Config.cpuGamer.holdLowPassBias
    this.highPassBias = null; // null -> fall back to Config.cpuGamer.holdHighPassBias
    this.intent = new CpuGamerIntent();
    this.actuator = new CpuGamerActuator();
    this.mover = new OffballAgentMover();
    this.presser = new CpuGamerPresser();
    this._intentAccum = Infinity;
    this._actuatorAccum = Infinity;
    this._moverAccum = Infinity;
    this._activeMoveTarget = null; // { x, z, urgent } | null
    this._lastActivePlayerId = null;
  }

  setSkill(skill) {
    this.skill = Math.max(1, Math.min(5, Math.round(Number(skill) || 3)));
  }

  setPassBiases({ low = undefined, high = undefined } = {}) {
    if (low !== undefined) {
      this.lowPassBias = low === null ? null : Number(low);
    }
    if (high !== undefined) {
      this.highPassBias = high === null ? null : Number(high);
    }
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
    this.mover.reset();
    this.presser.reset();
    this._intentAccum = Infinity;
    this._actuatorAccum = Infinity;
    this._moverAccum = Infinity;
    this._activeMoveTarget = null;
    this._lastActivePlayerId = null;
    this._wasRestartLocked = false;
  }

  step(dt, obs) {
    const actHz = computeCpuGamerActuatorFreqHz(this.skill);
    const intentHz = Math.min(actHz, Math.max(0.25, Config.cpuGamer?.intentFreqHz ?? 2.0));
    const moverHz = Math.max(actHz, Config.offballAgent?.moverFreqHz ?? 15.0);
    const intentPeriod = 1 / intentHz;
    const actPeriod = 1 / actHz;
    const moverPeriod = 1 / moverHz;

    const active = obs.activePlayer;
    if (active && active.id !== this._lastActivePlayerId) {
      this._lastActivePlayerId = active.id;
      this.mover.reset();
      this.presser.cancelPress();
      this.actuator.passCooldownRemaining = 0;
      this._moverAccum = Infinity;
    }

    // Immediate intent & actuator tick on entering/exiting SET_PIECE (restartLocked edge)
    const nowRestartLocked = Boolean(obs.restartLocked);
    if (nowRestartLocked !== this._wasRestartLocked) {
      this._wasRestartLocked = nowRestartLocked;
      this._intentAccum = Infinity;
      this._actuatorAccum = Infinity;
    }

    this.intent.tickTimers(dt);
    this.actuator.tickTimers(dt, Boolean(obs.activeHasBall), Boolean(obs.restartLocked));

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
      const cmd = this.actuator.observeAndAct(
        this.intent.state,
        obs,
        this.presser.isHoldingButton,
        { low: this.lowPassBias, high: this.highPassBias },
        this.skill
      );
      if (cmd) {
        if (cmd.moveTarget) {
          this._activeMoveTarget = cmd.moveTarget;
          this._moverAccum = Infinity; // track updated moving target right away
        } else {
          this._activeMoveTarget = null;
          this.mover.reset();
        }
        this.presser.applyCommand(cmd);
      }
    }

    // 3. Shared OffballAgentMover tracking at f_move for moving-target states (Rc, Ch, and two-stage first-touch Pa)
    const blockMoverForPossessionHold = this.presser.isHoldingButton && !this.presser.isHoldingFirstTouch;
    this._moverAccum += dt;
    if (this._activeMoveTarget && active && !blockMoverForPossessionHold && this._moverAccum >= moverPeriod) {
      this._moverAccum = Number.isFinite(this._moverAccum)
        ? (this._moverAccum % moverPeriod)
        : 0;
      const fieldLength = obs.fieldLength ?? Config.fullField.length;
      const fieldWidth = obs.fieldWidth ?? Config.fullField.width;
      const teamSide = obs.teamSide ?? 1;
      const selfNorm = worldToTeamNormalized({ x: active.x, z: active.z }, teamSide, fieldLength, fieldWidth, false);
      const targetNorm = worldToTeamNormalized(this._activeMoveTarget, teamSide, fieldLength, fieldWidth, false);
      const ballNorm = obs.ballPos
        ? worldToTeamNormalized(obs.ballPos, teamSide, fieldLength, fieldWidth, false)
        : null;
      const selfHeadingNorm = teamSide >= 0
        ? wrapCpuAngle(active.heading)
        : wrapCpuAngle(active.heading + Math.PI);

      // Exclude ONLY the chased opposing ball carrier in Ch so the defender closes in directly
      // (while still steering around all other players & goalposts; Rc avoids everyone!)
      let excludeCarrierId = null;
      if (
        this.actuator.state === CPU_GAMER_ACTUATOR_STATES.CHASE.id &&
        !obs.hasTeamPossession &&
        obs.ballCarrierPos
      ) {
        if (obs.ballCarrierId) {
          excludeCarrierId = obs.ballCarrierId;
        } else if (obs.opponents) {
          let bestDist = 0.65;
          for (const opp of obs.opponents) {
            const d = Math.hypot((opp.x || 0) - obs.ballCarrierPos.x, (opp.z || 0) - obs.ballCarrierPos.z);
            if (d < bestDist) {
              bestDist = d;
              excludeCarrierId = opp.id;
            }
          }
        }
      }

      const obstaclesNorm = buildMoverObstaclesNorm({
        selfId: active.id || '',
        teammatesWorld: obs.teammates || [],
        opponentsWorld: obs.opponents || [],
        excludeObstacleId: excludeCarrierId,
        teamSide,
        fieldLength,
        fieldWidth,
        goalSides: obs.goalSides || [-1, 1]
      });

      const moveAct = this.mover.observeAndMove(
        {
          targetNorm,
          urgent: Boolean(this._activeMoveTarget.urgent),
          selfNorm,
          selfHeadingNorm,
          selfSpeed: Math.abs(Number(active.speed) || 0),
          ballNorm,
          obstaclesNorm
        },
        { fieldLength, fieldWidth }
      );

      if (!moveAct.dirNorm) {
        this.presser.setMovement({ moveX: 0, moveZ: 0, moveMag: 0, hasMove: false, sprint: false });
      } else {
        this.presser.setMovement({
          moveX: teamSide * moveAct.dirNorm.u,
          moveZ: teamSide * moveAct.dirNorm.v,
          moveMag: moveAct.moveMag ?? 1.0,
          hasMove: true,
          sprint: Boolean(moveAct.sprint)
        });
      }
    }

    // 4. Step cpu-gamer-presser at simulation frequency f_sim (supporting two-stage first-touch hold & aim-lock)
    const pCfg = Config.player || {};
    const cancelRange = Math.max((pCfg.firstTouchChargeRange ?? 6.0) + 1.5, pCfg.firstTouchCancelRange ?? 7.5);
    const aimLockRange = pCfg.firstTouchAimLockRange ?? 2.2;
    const ballDist = active && obs.ballPos
      ? Math.hypot((obs.ballPos.x || 0) - active.x, (obs.ballPos.z || 0) - active.z)
      : Infinity;
    const closingSpeed = active && obs.ballPos && obs.ballVel && ballDist > 0.1
      ? (((active.x - (obs.ballPos.x || 0)) * (obs.ballVel.x || 0) + (active.z - (obs.ballPos.z || 0)) * (obs.ballVel.z || 0)) / ballDist)
      : 0;
    const canHoldFirstTouch = !obs.activeHasBall && ballDist <= cancelRange && closingSpeed > -0.5;
    const firstTouchAimLocked = ballDist <= aimLockRange;

    return this.presser.step(dt, {
      canHoldKick: Boolean(obs.activeHasBall),
      canHoldFirstTouch,
      firstTouchAimLocked
    });
  }
}
