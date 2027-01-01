import { TWO_PI, lerp } from './math.js';
import { Config } from './config.js';

/**
 * Declarative mapping from base locomotion pose + optional semantic `poseHint`
 * to a compatible specialized pose variant (e.g., running + 'call' -> runningCall).
 */
export const POSE_HINT_OVERRIDES = {
  running: {
    call: 'runningCall'
  }
};

function wrapPlayerAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Computes player angular turn rate (rad/s) from locomotion mode
 * (0: S/Sb/SJb, 1: W/Wb, 2: J/Jb, 3: R/Rb), ball possession (false -> 1.0, true -> per-mode ballPossessionTurnFactor*),
 * and Agility star rating (1★ -> agilityTurnMinFactorNoBall / agilityTurnMinFactorBall, 5★ -> 1.0).
 */
export function computePlayerTurnRate(modeIndex, hasBall, agilityRating = Config.sport?.defaultAgility ?? 3) {
  const pCfg = Config.player || {};
  const sCfg = Config.sport || {};
  const modeRates = [
    pCfg.turnRateStandMax ?? 18.0,
    pCfg.turnRateWalkMax ?? 8.5,
    pCfg.turnRateJogMax ?? 5.0,
    pCfg.turnRateRunMax ?? 2.1,
    pCfg.turnRateGkMax ?? 13.25
  ];
  const ballFactors = [
    pCfg.ballPossessionTurnFactorStand ?? 0.78,
    pCfg.ballPossessionTurnFactorWalk ?? 0.78,
    pCfg.ballPossessionTurnFactorJog ?? 0.56,
    pCfg.ballPossessionTurnFactorRun ?? 0.78,
    1.0
  ];
  const idx = Math.max(0, Math.min(modeRates.length - 1, Math.round(Number(modeIndex) || 0)));
  const baseModeRate = modeRates[idx];

  const minAg = sCfg.minAgility ?? 1;
  const maxAg = sCfg.maxAgility ?? 5;
  const clampedAg = Math.max(minAg, Math.min(maxAg, Number(agilityRating) || 3));
  const agU = (clampedAg - minAg) / Math.max(1, maxAg - minAg);
  const agMinFactor = hasBall
    ? (pCfg.agilityTurnMinFactorBall ?? 0.40)
    : (pCfg.agilityTurnMinFactorNoBall ?? 0.60);
  const agFactor = agMinFactor + agU * (1.0 - agMinFactor);

  const ballFactor = hasBall ? ballFactors[idx] : 1.0;
  return Math.max(0.5, baseModeRate * agFactor * ballFactor);
}

/**
 * Returns the pose- or transition-specific hard cap on angular heading rate (rad/s),
 * independent of Agility (0 on GF/GB and all fall/stand-up transitions, low >0 on kicks,
 * Infinity when unrestricted).
 */
export function getActiveMaxTurnRate(poseController) {
  if (!poseController) return Infinity;
  if (poseController.transition) {
    if (Number.isFinite(poseController.transition.maxTurnRate)) {
      return poseController.transition.maxTurnRate;
    }
    const key = `${poseController.transition.fromPose}->${poseController.transition.toPose}`;
    const trCfg = Config.transitions[key];
    if (trCfg && Number.isFinite(trCfg.maxTurnRate)) return trCfg.maxTurnRate;
  }
  const poseCfg = Config.poses[poseController.currentPose];
  if (poseCfg && Number.isFinite(poseCfg.maxTurnRate)) return poseCfg.maxTurnRate;
  return Infinity;
}

/**
 * Estimates horizontal travel distance (m) of a pass/kick launched at `totalSpeed` (m/s)
 * and elevation `elevRad` (rad) using the exact free-ball physics parameters
 * (airDrag, rollingFriction, groundRestitution, groundBounceFriction, gravity).
 */
export function estimatePassDistance(
  totalSpeed,
  elevRad = 0,
  fp = Config.ball?.freePhysics || {},
  targetCatchY = null
) {
  const speed = Math.max(0, Number(totalSpeed) || 0);
  const r = Config.ball?.radius ?? 0.11;
  if (speed <= 0.05) {
    return { totalDist: 0, firstBounceDist: 0, firstBounceTime: 0, descendCatchDist: 0, descendCatchTime: 0, maxHeight: r };
  }
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const airDrag = Math.max(0, fp.airDrag ?? 0.40);
  const rollFric = Math.max(0.2, fp.rollingFriction ?? 8.0);
  const rest = Math.max(0, Math.min(0.95, fp.groundRestitution ?? 0.62));
  const bounceFric = Math.max(0.2, Math.min(1.0, fp.groundBounceFriction ?? 0.84));
  const stopVy = fp.bounceStopVy ?? 0.38;
  const stopSpeed = fp.stopSpeed ?? 0.08;

  const clampedElev = Math.max(0, Math.min(Math.PI * 0.48, Number(elevRad) || 0));
  const catchY = Number.isFinite(targetCatchY) ? Math.max(r + 0.05, targetCatchY) : null;
  let x = 0;
  let y = r;
  let vx = speed * Math.cos(clampedElev);
  let vy = speed * Math.sin(clampedElev);
  let firstBounceDist = 0;
  let firstBounceTime = 0;
  let descendCatchDist = 0;
  let descendCatchTime = 0;
  let maxHeight = r;
  const dt = 1 / 60;
  const dragStep = Math.exp(-airDrag * dt);

  for (let i = 0; i < 600; i++) {
    const prevX = x;
    const prevY = y;
    vx *= dragStep;
    vy *= dragStep;
    vy -= g * dt;
    x += vx * dt;
    y += vy * dt;
    if (y > maxHeight) maxHeight = y;
    if (catchY !== null && firstBounceDist === 0 && descendCatchDist === 0 && vy < 0 && prevY >= catchY && y <= catchY) {
      const denom = Math.max(1e-5, prevY - y);
      const frac = Math.max(0, Math.min(1, (prevY - catchY) / denom));
      descendCatchDist = prevX + (x - prevX) * frac;
      descendCatchTime = (i + frac) * dt;
    }
    if (y <= r) {
      y = r;
      if (firstBounceDist === 0 && clampedElev > 0.02) {
        firstBounceDist = x;
        firstBounceTime = (i + 1) * dt;
      }
      if (vy < -stopVy) {
        vy = -vy * rest;
        vx *= bounceFric;
      } else {
        vy = 0;
        const dv = rollFric * dt;
        if (Math.abs(vx) <= dv + stopSpeed) {
          vx = 0;
          break;
        }
        vx -= Math.sign(vx) * dv;
      }
    }
  }

  return {
    totalDist: x,
    firstBounceDist,
    firstBounceTime,
    descendCatchDist: descendCatchDist > 0 ? descendCatchDist : firstBounceDist,
    descendCatchTime: descendCatchTime > 0 ? descendCatchTime : firstBounceTime,
    maxHeight
  };
}

/**
 * Computes deterministic aim-assist interpolation weight alpha_fix(T) in [0, 1]
 * linearly from Technique rating T in [1..5].
 */
export function computeAimAssistFixFactor(techniqueRating = Config.sport?.defaultTechnique ?? 3) {
  const pCfg = Config.player || {};
  const sCfg = Config.sport || {};
  const maxFix5s = Math.max(0, Math.min(1, pCfg.aimAssistMaxFix5s ?? 0.95));
  const minFactor1s = Math.max(0, Math.min(1, pCfg.aimAssistMinFactor1s ?? 0.40));
  const minT = sCfg.minTechnique ?? 1;
  const maxT = sCfg.maxTechnique ?? 5;
  const clamped = Math.max(minT, Math.min(maxT, Number(techniqueRating) || 3));
  const u = (clamped - minT) / Math.max(1, maxT - minT);
  return maxFix5s * (minFactor1s + u * (1.0 - minFactor1s));
}

/**
 * Computes deterministic pass-power assist interpolation weight beta_fix(T) in [0, 1]
 * linearly from Technique rating T in [1..5].
 */
export function computePassPowerAssistFixFactor(techniqueRating = Config.sport?.defaultTechnique ?? 3) {
  const pCfg = Config.player || {};
  const sCfg = Config.sport || {};
  const maxFix5s = Math.max(0, Math.min(1, pCfg.passPowerAssistMaxFix5s ?? 0.85));
  const minFactor1s = Math.max(0, Math.min(1, pCfg.passPowerAssistMinFactor1s ?? 0.40));
  const minT = sCfg.minTechnique ?? 1;
  const maxT = sCfg.maxTechnique ?? 5;
  const clamped = Math.max(minT, Math.min(maxT, Number(techniqueRating) || 3));
  const u = (clamped - minT) / Math.max(1, maxT - minT);
  return maxFix5s * (minFactor1s + u * (1.0 - minFactor1s));
}

/**
 * Computes pass launch elevation (rad) from normalized charge in [0, 1] and loftFactor in [0, 1]:
 *   - Low passes (loftFactor = 0): 0° up to 50% power, then linearly rising from 0° to 10° from 50% to 100%.
 *   - Blended smoothly up to 34° as loftFactor -> 1 (high lofted pass).
 */
export function computePassElevationRad(charge = 0, loftFactor = 0) {
  const c = Math.max(0, Math.min(1, Number(charge) || 0));
  const loft = Math.max(0, Math.min(1, Number(loftFactor) || 0));
  const lowElevDeg = c <= 0.5 ? 0 : ((c - 0.5) / 0.5) * 10;
  const maxElevDeg = 34;
  const elevDeg = lowElevDeg + (maxElevDeg - lowElevDeg) * (loft * (0.35 + 0.65 * c));
  return (elevDeg * Math.PI) / 180;
}

/**
 * Solves by monotone bisection for the ideal pass launch speed (m/s) within [minSpeed, maxSpeed]
 * to deliver the ball cleanly to a teammate at `targetDist` (m) with elevation `elevRad` and `loftFactor`:
 *   - Low ground passes (loftFactor ~ 0): targets stopping distance ~1.12 * targetDist (or 1.03 on lead).
 *   - High lofted passes (loftFactor -> 1): targets ground-level first bounce (`firstBounceDist` at feet,
 *     with a gentle 0.96 safety factor) so the ball drops cleanly to the receiver's feet instead of sailing
 *     over shorter players' heads or bouncing out over the touchline.
 */
export function solveIdealPassSpeed(
  targetDist,
  elevRad = 0,
  loftFactor = 0,
  minSpeed = 8.0,
  maxSpeed = 25.0,
  targetHeight = 1.80,
  groundDistMult = 1.12
) {
  const d = Math.max(0.5, Number(targetDist) || 0.5);
  const loBound = Math.max(1.0, Number(minSpeed) || 8.0);
  const hiBound = Math.max(loBound, Number(maxSpeed) || 25.0);
  const loft = Math.max(0, Math.min(1, Number(loftFactor) || 0));
  const isAerial = elevRad > 0.06 && loft > 0.12;
  const aerialWeight = isAerial ? Math.min(1, Math.max(0, (loft - 0.12) / 0.65)) : 0;

  const evalEffectiveDist = (spd) => {
    const est = estimatePassDistance(spd, elevRad, Config.ball?.freePhysics || {});
    if (!isAerial || est.firstBounceDist <= 0.1) {
      return est.totalDist;
    }
    return lerp(est.totalDist, est.firstBounceDist, aerialWeight);
  };

  const gMult = Math.max(0.95, Math.min(1.25, Number(groundDistMult) || 1.12));
  const desiredDist = isAerial
    ? lerp(d * gMult, d * 0.96, aerialWeight)
    : d * gMult;

  if (evalEffectiveDist(loBound) >= desiredDist) return loBound;
  if (evalEffectiveDist(hiBound) <= desiredDist) return hiBound;

  let lo = loBound;
  let hi = hiBound;
  for (let i = 0; i < 10; i++) {
    const mid = 0.5 * (lo + hi);
    if (evalEffectiveDist(mid) < desiredDist) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Computes deterministic shot-elevation assist interpolation weight gamma_fix(T) in [0, 1]
 * linearly from Technique rating T in [1..5].
 */
export function computeShotElevAssistFixFactor(techniqueRating = Config.sport?.defaultTechnique ?? 3) {
  const pCfg = Config.player || {};
  const sCfg = Config.sport || {};
  const maxFix5s = Math.max(0, Math.min(1, pCfg.shotElevAssistMaxFix5s ?? 0.90));
  const minFactor1s = Math.max(0, Math.min(1, pCfg.shotElevAssistMinFactor1s ?? 0.40));
  const minT = sCfg.minTechnique ?? 1;
  const maxT = sCfg.maxTechnique ?? 5;
  const clamped = Math.max(minT, Math.min(maxT, Number(techniqueRating) || 3));
  const u = (clamped - minT) / Math.max(1, maxT - minT);
  return maxFix5s * (minFactor1s + u * (1.0 - minFactor1s));
}

/**
 * Closed-form aerial ball height (m) at horizontal travel distance `targetDist` (m) under linear
 * air drag `airDrag` and gravity `g`, starting from kick contact height `y0` (~0.19 m).
 * Returns -Infinity if the ball cannot reach `targetDist` aerially (horizontal drag asymptote).
 */
export function estimateBallHeightAtDistance(
  totalSpeed,
  elevRad,
  targetDist,
  fp = Config.ball?.freePhysics || {}
) {
  const speed = Math.max(0.1, Number(totalSpeed) || 0.1);
  const d = Math.max(0, Number(targetDist) || 0);
  const r = Config.ball?.radius ?? 0.11;
  const y0 = r + 0.08;
  if (d <= 1e-4) return y0;

  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const k = Math.max(0, fp.airDrag ?? 0.40);
  const cosE = Math.cos(elevRad);
  const sinE = Math.sin(elevRad);
  const vx0 = speed * cosE;
  if (vx0 <= 1e-3) return -Infinity;

  if (k <= 1e-4) {
    const t = d / vx0;
    return y0 + speed * sinE * t - 0.5 * g * t * t;
  }

  const u = (k * d) / vx0;
  if (u >= 0.9995) return -Infinity;
  const t = -Math.log(1 - u) / k;
  return y0 + ((speed * sinE) / k + g / (k * k)) * u - (g / k) * t;
}

/**
 * Solves by monotone bisection for the maximum launch elevation (rad) in [minElevRad, maxElevRad]
 * whose aerial trajectory stays at or below `targetTopY` (m) when crossing `goalDist` (m).
 */
export function solveMaxGoalShotElevation(
  totalSpeed,
  goalDist,
  targetTopY,
  minElevRad = 0,
  maxElevRad = (30 * Math.PI) / 180
) {
  const loBound = Math.max(0, Number(minElevRad) || 0);
  const hiBound = Math.max(loBound, Number(maxElevRad) || ((30 * Math.PI) / 180));
  if (estimateBallHeightAtDistance(totalSpeed, hiBound, goalDist) <= targetTopY) return hiBound;
  if (estimateBallHeightAtDistance(totalSpeed, loBound, goalDist) >= targetTopY) return loBound;

  let lo = loBound;
  let hi = hiBound;
  for (let i = 0; i < 12; i++) {
    const mid = 0.5 * (lo + hi);
    if (estimateBallHeightAtDistance(totalSpeed, mid, goalDist) <= targetTopY) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Computes deterministic Technique-assisted kick release heading (and pass power / shot elevation assist):
 *   - Pass (A): selects the best teammate inside `passAssistConeDeg` minimizing
 *     J = 0.65 * (|dTheta| / cone) + 0.35 * (|dist - estDist| / max(8, estDist)),
 *     interpolates alpha_ball = alpha_stick + alpha_fix(T) * wrap(alpha_target - alpha_stick),
 *     and interpolates v_ball = v_raw + beta_fix(T) * (v_ideal - v_raw) toward the teammate's distance.
 *   - Shoot (B): when raw stick direction lies inside the goal mouth or outside by at most
 *     `shotAssistConeDeg`, pulls horizontal aim toward the nearest inset goal corner by alpha_fix(T),
 *     always enforces `shotLongRangeMinElevDeg` beyond `shotLongRangeDist` (capped under the crossbar),
 *     and pulls over-crossbar trajectories back under the bar proportionally to Technique gamma_fix(T).
 */
export function computeAssistedKickHeading({
  action,
  rawHeading,
  lockedHeading,
  kickerPos,
  totalSpeed,
  elevRad = 0,
  loftFactor = 0,
  minSpeed = Config.player?.passMinSpeed ?? 8.0,
  maxSpeed = Config.player?.passMaxSpeed ?? 25.0,
  technique = Config.sport?.defaultTechnique ?? 3,
  teammates = [],
  targetGoal = null,
  fieldLength = Config.fullField?.length ?? 105,
  fieldWidth = Config.fullField?.width ?? 68
}) {
  const pCfg = Config.player || {};
  const fix = computeAimAssistFixFactor(technique);
  const powerFix = computePassPowerAssistFixFactor(technique);
  const maxAnatomicalRad = (55 * Math.PI) / 180;
  const clampAnatomical = (h) => {
    const rel = wrapPlayerAngle(h - lockedHeading);
    return lockedHeading + Math.max(-maxAnatomicalRad, Math.min(maxAnatomicalRad, rel));
  };

  if (action === 'pass') {
    const coneDeg = Math.max(0, pCfg.passAssistConeDeg ?? 40);
    const coneRad = (coneDeg * Math.PI) / 180;
    const isAerial = elevRad > 0.06 && loftFactor > 0.12;
    const est = estimatePassDistance(totalSpeed, elevRad, Config.ball?.freePhysics || {});
    const estDist = (isAerial && est.firstBounceDist > 0.5) ? est.firstBounceDist : est.totalDist;

    if (coneRad <= 1e-4 || (fix <= 1e-4 && powerFix <= 1e-4) || !teammates || teammates.length === 0) {
      return {
        heading: rawHeading,
        angleRad: wrapPlayerAngle(rawHeading - lockedHeading),
        assisted: false,
        powerAssisted: false,
        elevAssisted: false,
        isLead: false,
        elevRad,
        speed: totalSpeed,
        targetId: null,
        targetDist: 0,
        estDist
      };
    }

    const dScale = Math.max(8.0, estDist);
    const halfL = Math.max(10.0, (Number(fieldLength) || 105) * 0.5);
    const halfW = Math.max(8.0, (Number(fieldWidth) || 68) * 0.5);

    let best = null;
    const evalCandidate = (tm, cx, cz, isLead) => {
      const dx = cx - kickerPos.x;
      const dz = cz - kickerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 0.5) return;
      const ang = Math.atan2(dx, dz);
      const errAng = Math.abs(wrapPlayerAngle(ang - rawHeading));
      if (errAng > coneRad) return;

      const normAng = errAng / coneRad;
      const normDist = Math.abs(dist - estDist) / dScale;
      const cost = 0.65 * normAng + 0.35 * normDist;
      if (!best || cost < best.cost - 1e-6) {
        best = {
          id: tm.id ?? null,
          ang,
          dist,
          cost,
          isLead,
          height: Number.isFinite(tm.height) ? tm.height : (Number.isFinite(tm.totalHeight) ? tm.totalHeight : 1.80)
        };
      }
    };

    for (const tm of teammates) {
      const baseX = tm.x ?? tm.pos?.x ?? 0;
      const baseZ = tm.z ?? tm.pos?.z ?? 0;
      const rawDist = Math.hypot(baseX - kickerPos.x, baseZ - kickerPos.z);
      if (rawDist <= 0.5) continue;

      const tvx = tm.vx ?? 0;
      const tvz = tm.vz ?? 0;
      const tSpeed = Math.hypot(tvx, tvz);

      // Unified running-line pass targeting (v = 0 naturally reduces to exact current feet position):
      //   - Stationary / braking / GK: evaluate exact current feet (baseX, baseZ).
      //   - Moving teammate: evaluate kinematic arrival intercept along (tvx, tvz) so the ball meets
      //     where their feet will actually be, plus forward through-ball horizons for active runners.
      const isStaticTarget = tm.isBraking || tm.isGk || tSpeed < 0.35;
      if (isStaticTarget) {
        evalCandidate(tm, baseX, baseZ, false);
      } else {
        const edgeMargin = isAerial ? 2.8 : 1.5;
        const estBallSpeed = isAerial
          ? Math.max(10.0, totalSpeed * Math.cos(elevRad) * 0.72)
          : Math.max(7.0, totalSpeed * 0.78);
        const estTravelT = Math.max(0.15, Math.min(2.2, rawDist / estBallSpeed));
        const awayDot = ((tvx * (baseX - kickerPos.x)) + (tvz * (baseZ - kickerPos.z))) / (tSpeed * rawDist);
        const leadScale = (tSpeed < 2.2 && awayDot > 0.65) ? 0.35 : 1.0;
        const ix = Math.max(-halfL + edgeMargin, Math.min(halfL - edgeMargin, baseX + tvx * estTravelT * leadScale));
        const iz = Math.max(-halfW + edgeMargin, Math.min(halfW - edgeMargin, baseZ + tvz * estTravelT * leadScale));
        evalCandidate(tm, ix, iz, tSpeed >= 2.2);

        if (tSpeed >= 2.5) {
          for (const tCand of [0.65, 1.10, 1.60, 2.15, 2.65]) {
            const qx = Math.max(-halfL + edgeMargin, Math.min(halfL - edgeMargin, baseX + tvx * tCand));
            const qz = Math.max(-halfW + edgeMargin, Math.min(halfW - edgeMargin, baseZ + tvz * tCand));
            if (Math.hypot(qx - baseX, qz - baseZ) < 1.8) continue;
            evalCandidate(tm, qx, qz, true);
          }
        }
      }
    }

    if (!best) {
      return {
        heading: rawHeading,
        angleRad: wrapPlayerAngle(rawHeading - lockedHeading),
        assisted: false,
        powerAssisted: false,
        elevAssisted: false,
        isLead: false,
        elevRad,
        speed: totalSpeed,
        targetId: null,
        targetDist: 0,
        estDist
      };
    }

    const blended = rawHeading + fix * wrapPlayerAngle(best.ang - rawHeading);
    const finalHeading = clampAnatomical(blended);

    let finalSpeed = totalSpeed;
    let powerAssisted = false;
    if (powerFix > 1e-4) {
      const hiSpeed = Math.max(maxSpeed, totalSpeed);
      const groundDistMult = best.isLead ? 1.03 : 1.12;
      const idealSpeed = solveIdealPassSpeed(best.dist, elevRad, loftFactor, minSpeed, hiSpeed, best.height, groundDistMult);
      finalSpeed = Math.max(minSpeed, Math.min(hiSpeed, totalSpeed + powerFix * (idealSpeed - totalSpeed)));
      powerAssisted = true;
    }

    return {
      heading: finalHeading,
      angleRad: wrapPlayerAngle(finalHeading - lockedHeading),
      assisted: fix > 1e-4,
      powerAssisted,
      elevAssisted: false,
      isLead: Boolean(best.isLead),
      elevRad,
      speed: finalSpeed,
      targetId: best.id,
      targetDist: best.dist,
      estDist
    };
  }

  // Shoot (B) assist toward opponent goal mouth (horizontal aim + vertical elevation)
  const coneDeg = Math.max(0, pCfg.shotAssistConeDeg ?? 40);
  const coneRad = (coneDeg * Math.PI) / 180;
  const elevFix = computeShotElevAssistFixFactor(technique);
  if (coneRad <= 1e-4 || !targetGoal) {
    return {
      heading: rawHeading,
      angleRad: wrapPlayerAngle(rawHeading - lockedHeading),
      assisted: false,
      powerAssisted: false,
      elevAssisted: false,
      elevRad,
      speed: totalSpeed,
      targetId: null,
      targetDist: 0,
      estDist: 0
    };
  }

  const goalX = targetGoal.x;
  const halfInnerW = Math.max(0.5, ((targetGoal.innerWidth ?? Config.goals?.innerWidth ?? 7.32) * 0.5) - 0.35);
  const angA = Math.atan2(goalX - kickerPos.x, -halfInnerW - kickerPos.z);
  const angB = Math.atan2(goalX - kickerPos.x,  halfInnerW - kickerPos.z);
  const span = wrapPlayerAngle(angB - angA);
  const mid = wrapPlayerAngle(angA + span * 0.5);
  const halfSpan = Math.abs(span) * 0.5;
  const offFromMid = wrapPlayerAngle(rawHeading - mid);

  const outsideErr = Math.max(0, Math.abs(offFromMid) - halfSpan);
  if (outsideErr > coneRad) {
    return {
      heading: rawHeading,
      angleRad: wrapPlayerAngle(rawHeading - lockedHeading),
      assisted: false,
      powerAssisted: false,
      elevAssisted: false,
      elevRad,
      speed: totalSpeed,
      targetId: null,
      targetDist: 0,
      estDist: 0
    };
  }

  let finalHeading = rawHeading;
  if (outsideErr > 0 && fix > 1e-4) {
    // Clamp ideal target to the nearest inset goal-mouth corner and interpolate deterministically by Technique
    const idealHeading = wrapPlayerAngle(mid + Math.sign(offFromMid) * halfSpan);
    const blended = rawHeading + fix * wrapPlayerAngle(idealHeading - rawHeading);
    finalHeading = clampAnatomical(blended);
  }

  // Distance along finalHeading to the opponent goal-line plane (x = goalX)
  const dxGoal = goalX - kickerPos.x;
  const sinH = Math.sin(finalHeading);
  let targetZAtGoal = 0;
  if (Math.abs(sinH) > 0.15 && Math.sign(sinH) === Math.sign(dxGoal)) {
    const projectedZ = kickerPos.z + (dxGoal / sinH) * Math.cos(finalHeading);
    targetZAtGoal = Math.max(-halfInnerW, Math.min(halfInnerW, projectedZ));
  }
  const goalDist = Math.max(1.0, Math.hypot(dxGoal, targetZAtGoal - kickerPos.z));

  // Shot elevation assist (same activation zone & fair across human and CPU):
  // 1. Long-range shots (>= shotLongRangeDist) always enforce at least shotLongRangeMinElevDeg
  //    (capped below the crossbar angle so they stay off the turf without sailing over).
  // 2. Shots whose aerial trajectory would cross the goal line above the crossbar clearance
  //    are pulled down toward the inset upper-frame target proportionally to Technique.
  const ballR = Config.ball?.radius ?? 0.11;
  const postR = Config.goals?.postRadius ?? 0.06;
  const innerH = targetGoal.innerHeight ?? Config.goals?.innerHeight ?? 2.44;
  const crossbarClearY = Math.max(1.2, innerH - ballR - postR - 0.05); // ~2.22 m (cleanly below bar)
  const targetTopY = Math.max(1.0, innerH - 0.45);                     // ~1.99 m (inset target, parallel to 0.35m post inset)
  const maxShotElevRad = (30 * Math.PI) / 180;

  const maxTargetElevRad = solveMaxGoalShotElevation(totalSpeed, goalDist, targetTopY, 0, maxShotElevRad);
  const longRangeDist = Math.max(4.0, pCfg.shotLongRangeDist ?? 16.0);
  const longRangeMinRad = ((pCfg.shotLongRangeMinElevDeg ?? 10) * Math.PI) / 180;

  let workingElevRad = elevRad;
  let elevAssisted = false;
  if (goalDist >= longRangeDist) {
    const floorRad = Math.min(longRangeMinRad, maxTargetElevRad);
    if (workingElevRad < floorRad) {
      workingElevRad = floorRad;
      elevAssisted = true;
    }
  }

  let finalElevRad = workingElevRad;
  const predY = estimateBallHeightAtDistance(totalSpeed, workingElevRad, goalDist);
  if (elevFix > 1e-4 && predY > crossbarClearY && workingElevRad > maxTargetElevRad) {
    finalElevRad = workingElevRad + elevFix * (maxTargetElevRad - workingElevRad);
    elevAssisted = true;
  }

  return {
    heading: finalHeading,
    angleRad: wrapPlayerAngle(finalHeading - lockedHeading),
    assisted: (fix > 1e-4) || elevAssisted,
    powerAssisted: false,
    elevAssisted,
    elevRad: finalElevRad,
    speed: totalSpeed,
    targetId: 'goal',
    targetDist: goalDist,
    estDist: 0
  };
}

/**
 * Selects the teammate most likely to receive a released free ball (used for automatic
 * gamer active-player switching in team possession):
 *   1. First eligible teammate along the ball's forward velocity ray (s > 0.25 m) within
 *      `receiveCorridorRadius` (matching offball state R).
 *   2. Fallback: teammate closest to the estimated ball stopping point (excluding kicker).
 *   3. Short-pass retention: if the ball's estimated stopping point lies within
 *      `keepKickerFraction` (default 33%) of the kicker->receiver distance, control stays on
 *      the kicker instead of switching away prematurely.
 */
export function selectProbableReceiver(
  ballPos,
  ballVel,
  teammates,
  {
    kickerId = null,
    ballSpin = 0,
    corridorRadius = Config.offballAgent?.receiveCorridorRadius ?? 5.0,
    keepKickerFraction = 1 / 3
  } = {}
) {
  const list = teammates || [];
  const kicker = kickerId != null ? (list.find((tm) => tm.id === kickerId) || null) : null;
  const eligible = list.filter((tm) => tm.id !== kickerId);
  if (eligible.length === 0) return kicker;

  const bx = ballPos?.x || 0;
  const bz = ballPos?.z || 0;
  const vx = ballVel?.x || 0;
  const vz = ballVel?.z || 0;
  const vHoriz = Math.hypot(vx, vz);

  let endX = bx;
  let endZ = bz;
  let chosen = null;

  if (vHoriz >= 0.5) {
    let dirX = vx / vHoriz;
    let dirZ = vz / vHoriz;
    const vy = ballVel?.y || 0;
    const spin = Number.isFinite(ballSpin) ? ballSpin : 0;
    if (Math.abs(spin) > 0.05) {
      const chord = estimateCurvedPassChordDir(ballPos, ballVel, spin);
      if (chord && chord.dist > 0.5) {
        dirX = chord.dirX;
        dirZ = chord.dirZ;
        endX = chord.endX;
        endZ = chord.endZ;
      }
    } else {
      const totalSpeed = Math.hypot(vHoriz, vy);
      const elevRad = Math.atan2(Math.max(0, vy), vHoriz);
      const stopDist = estimatePassDistance(totalSpeed, elevRad).totalDist;
      endX = bx + dirX * stopDist;
      endZ = bz + dirZ * stopDist;
    }

    let bestRay = null;
    for (const tm of eligible) {
      const px = tm.x ?? tm.pos?.x ?? 0;
      const pz = tm.z ?? tm.pos?.z ?? 0;
      const sProj = (px - bx) * dirX + (pz - bz) * dirZ;
      if (sProj <= 0.25) continue;
      const qx = bx + sProj * dirX;
      const qz = bz + sProj * dirZ;
      const perp = Math.hypot(px - qx, pz - qz);
      if (perp > corridorRadius) continue;
      if (
        !bestRay ||
        sProj < bestRay.sProj - 1e-6 ||
        (Math.abs(sProj - bestRay.sProj) <= 1e-6 && perp < bestRay.perp)
      ) {
        bestRay = { tm, sProj, perp };
      }
    }

    if (bestRay) {
      chosen = bestRay.tm;
    } else {
      // Fallback: teammate closest to estimated stopping point along trajectory
      let bestEnd = null;
      for (const tm of eligible) {
        const px = tm.x ?? tm.pos?.x ?? 0;
        const pz = tm.z ?? tm.pos?.z ?? 0;
        const d = Math.hypot(px - endX, pz - endZ);
        if (!bestEnd || d < bestEnd.d) bestEnd = { tm, d };
      }
      chosen = bestEnd ? bestEnd.tm : null;
    }
  } else {
    // Stationary / nearly stopped free ball -> closest teammate
    let closest = null;
    for (const tm of eligible) {
      const px = tm.x ?? tm.pos?.x ?? 0;
      const pz = tm.z ?? tm.pos?.z ?? 0;
      const d = Math.hypot(px - bx, pz - bz);
      if (!closest || d < closest.d) closest = { tm, d };
    }
    chosen = closest ? closest.tm : null;
  }

  // Keep control on the kicker if the estimated ball landing/stopping point stays within
  // keepKickerFraction (33%) of the kicker->receiver distance.
  if (chosen && kicker && keepKickerFraction > 0) {
    const kx = kicker.x ?? kicker.pos?.x ?? 0;
    const kz = kicker.z ?? kicker.pos?.z ?? 0;
    const rx = chosen.x ?? chosen.pos?.x ?? 0;
    const rz = chosen.z ?? chosen.pos?.z ?? 0;
    const distKickerRec = Math.hypot(rx - kx, rz - kz);
    const distKickerEnd = Math.hypot(endX - kx, endZ - kz);
    if (distKickerRec > 1e-4 && distKickerEnd <= keepKickerFraction * distKickerRec) {
      return kicker;
    }
  }

  return chosen;
}

/**
 * Selects the target controllable teammate when a gamer (human-gamer or cpu-gamer)
 * triggers manual player switch (button D):
 *   - Permitted only when the ball is free (in flight / rolling) OR controlled by an
 *     opponent (i.e. NOT in direct control of a player on this team).
 *   - Builds a 3-player cyclic pool:
 *       1) Closest controllable teammate to the ball,
 *       2) 2nd closest controllable teammate to the ball,
 *       3) Among all remaining teammates, the one approaching the ball/carrier soonest
 *          under linear constant-velocity extrapolation (CPA dist + 1.5 * t_cpa over [0, 3 s]).
 *   - Cycles c0 -> c1 -> c2 -> c0 if the active player is in the pool; otherwise picks c0.
 */
export function selectManualSwitchPlayer(
  ballPos,
  controllableTeammates,
  {
    activePlayerId = null,
    teamHasBallControl = false,
    ballVel = null
  } = {}
) {
  if (teamHasBallControl) return null;
  const list = controllableTeammates || [];
  if (list.length === 0) return null;

  const bx = ballPos?.x || 0;
  const bz = ballPos?.z || 0;
  const bvx = ballVel?.x || 0;
  const bvz = ballVel?.z || 0;
  const bSpd = Math.hypot(bvx, bvz);
  // Lead the ranking reference slightly ahead (~1.5 m) along a moving ball/carrier's velocity so
  // pressing D in traffic prefers a defender positioned IN FRONT of the runner over a beaten chaser behind.
  const lead = bSpd >= 1.2 ? Math.min(1.5, bSpd * 0.28) : 0;
  const refX = bSpd >= 1.2 ? (bx + (bvx / bSpd) * lead) : bx;
  const refZ = bSpd >= 1.2 ? (bz + (bvz / bSpd) * lead) : bz;

  const ranked = list
    .map((tm, idx) => {
      const px = tm.x ?? tm.pos?.x ?? 0;
      const pz = tm.z ?? tm.pos?.z ?? 0;
      const pvx = tm.vx ?? tm.vel?.x ?? 0;
      const pvz = tm.vz ?? tm.vel?.z ?? 0;
      return { tm, px, pz, pvx, pvz, dist: Math.hypot(px - refX, pz - refZ), idx };
    })
    .sort((a, b) => (a.dist - b.dist) || (a.idx - b.idx));

  const cycle = [ranked[0].tm];
  if (ranked.length >= 2) {
    cycle.push(ranked[1].tm);
  }
  if (ranked.length >= 3) {
    const tMax = 3.0;
    const timeWeight = 1.5;
    let bestRest = null;
    let bestScore = Infinity;

    for (let i = 2; i < ranked.length; i++) {
      const cand = ranked[i];
      const rx = cand.px - bx;
      const rz = cand.pz - bz;
      const rvx = cand.pvx - bvx;
      const rvz = cand.pvz - bvz;
      const rvSq = rvx * rvx + rvz * rvz;
      const tCpa = rvSq > 1e-4
        ? Math.max(0, Math.min(tMax, -(rx * rvx + rz * rvz) / rvSq))
        : 0;
      const distCpa = Math.hypot(rx + rvx * tCpa, rz + rvz * tCpa);
      const score = distCpa + timeWeight * tCpa;
      if (score < bestScore - 1e-6) {
        bestScore = score;
        bestRest = cand.tm;
      }
    }
    if (bestRest) {
      cycle.push(bestRest);
    }
  }

  const activeIdx = cycle.findIndex((tm) => tm.id === activePlayerId);
  if (activeIdx >= 0 && cycle.length >= 2) {
    return cycle[(activeIdx + 1) % cycle.length];
  }
  return cycle[0];
}

/**
 * Simulates a free pass in local launch coordinates (+Z = launch direction, +X = left) under exact
 * `Ball.#stepFreePhysics` drag, gravity, bounce, rolling friction, and horizontal Magnus spin.
 * Returns `{ x, z, dist, chordAngle, flightTime }` at first turf bounce (if `stopAtFirstBounce`)
 * or at full rolling stop (for low ground/skimming passes).
 */
function simulateLocalPassEndpoint(vH, vY, spin, stopAtFirstBounce, fp = Config.ball?.freePhysics || {}) {
  const r = Config.ball?.radius ?? 0.11;
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const airDrag = Math.max(0, fp.airDrag ?? 0.40);
  const restitution = Math.max(0, Math.min(0.95, fp.groundRestitution ?? 0.62));
  const bounceFriction = Math.max(0.2, Math.min(1.0, fp.groundBounceFriction ?? 0.84));
  const bounceSpinDamping = Math.max(0, Math.min(1.0, fp.bounceSpinDamping ?? 0.65));
  const rollingFriction = Math.max(0.2, fp.rollingFriction ?? 8.0);
  const stopSpeed = fp.stopSpeed ?? 0.08;
  const bounceStopVy = fp.bounceStopVy ?? 0.38;

  const dt = 1 / 60;
  const drag = Math.exp(-airDrag * dt);
  let x = 0;
  let y = r;
  let z = 0;
  let vx = 0;
  let vy = vY;
  let vz = vH;
  let w = spin;
  let totalTurn = 0;

  for (let i = 1; i <= 360; i++) {
    const px = x;
    const py = y;
    const pz = z;
    const groundedRolling = y <= r + 0.002 && Math.abs(vy) <= 0.001;
    if (!groundedRolling) {
      vy -= g * dt;
      vx *= drag;
      vy *= drag;
      vz *= drag;
    } else {
      y = r;
      vy = 0;
    }

    if (Math.abs(w) > 1e-4) {
      const dTheta = w * dt;
      totalTurn += Math.abs(dTheta);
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

    if (y <= r) {
      if (stopAtFirstBounce && vy < 0 && i > 1) {
        const span = py - y;
        const frac = span > 1e-6 ? Math.max(0, Math.min(1, (py - r) / span)) : 1;
        const lx = px + (x - px) * frac;
        const lz = pz + (z - pz) * frac;
        return {
          x: lx,
          z: lz,
          dist: Math.hypot(lx, lz),
          chordAngle: Math.atan2(lx, lz),
          totalTurn,
          flightTime: (i - 1 + frac) * dt
        };
      }
      y = r;
      if (vy < -bounceStopVy) {
        vy = -vy * restitution;
        vx *= bounceFriction;
        vz *= bounceFriction;
        w *= bounceSpinDamping;
      } else {
        vy = 0;
        const hSpeed = Math.hypot(vx, vz);
        if (hSpeed <= stopSpeed) {
          vx = 0;
          vz = 0;
          w = 0;
          return {
            x,
            z,
            dist: Math.hypot(x, z),
            chordAngle: Math.atan2(x, z),
            totalTurn,
            flightTime: i * dt
          };
        }
        const nextSpeed = Math.max(0, hSpeed - rollingFriction * dt);
        const sc = nextSpeed / hSpeed;
        vx *= sc;
        vz *= sc;
      }
    }
  }

  return {
    x,
    z,
    dist: Math.hypot(x, z),
    chordAngle: Math.atan2(x, z),
    totalTurn,
    flightTime: 6.0
  };
}

/**
 * Computes automatic Magnus pass curvature (`launchHeading`, boosted `launchSpeed`, `freeLaunchSpin`)
 * while preserving the exact intended landing/stopping point of the natural (assisted or manual) pass:
 *   - Right-footed player (`footSign = +1`) always curls with inside of foot (curving LEFT) down to
 *     a smooth `-5°` outside-foot threshold (`-2°` -> `-10°`), transitioning to outside-foot curl
 *     (curving RIGHT at `0.5x` max); left-footed player is the exact mirror (`footSign = -1`).
 *   - Zero curve below `passCurveMinSpeed` (14 m/s); linear ramp up to `maxPassSpeed`.
 *   - Scaled linearly by `Technique` (`passCurveMinTechFactor` at 1★ -> `1.0` at 5★).
 */
export function computePassCurve({
  preferredFoot = 'right',
  technique = 3,
  lockedHeading = 0,
  targetHeading = 0,
  totalSpeed = 12,
  elevRad = 0,
  maxPassSpeed = Config.player?.passMaxSpeed ?? 25.0
}) {
  const pCfg = Config.player || {};
  const maxAngleDeg = Math.max(0, Number(pCfg.passCurveMaxAngleDeg ?? 30));
  const minTechFactor = Math.max(0, Math.min(1, Number(pCfg.passCurveMinTechFactor ?? 0.30)));
  const minSpeed = Math.max(0, Number(pCfg.passCurveMinSpeed ?? 14.0));

  const vH0 = totalSpeed * Math.cos(elevRad);
  const vY0 = totalSpeed * Math.sin(elevRad);
  const straightResult = {
    curveAngleRad: 0,
    launchHeading: targetHeading,
    launchSpeed: totalSpeed,
    launchElevRad: elevRad,
    freeLaunchVelocity: {
      x: Math.sin(targetHeading) * vH0,
      y: vY0,
      z: Math.cos(targetHeading) * vH0
    },
    freeLaunchSpin: 0
  };

  if (maxAngleDeg <= 0.05 || totalSpeed <= minSpeed + 1e-4 || vH0 < 1.0) {
    return straightResult;
  }

  const speedSpan = Math.max(2.0, maxPassSpeed - minSpeed);
  const speedFactor = Math.max(0, Math.min(1, (totalSpeed - minSpeed) / speedSpan));
  if (speedFactor <= 1e-4) return straightResult;

  const techU = (Math.max(1, Math.min(5, Number(technique) || 3)) - 1) / 4;
  const techFactor = lerp(minTechFactor, 1.0, techU);

  // Inside-foot vs outside-foot smooth transition centered around -5° (-2° -> -10°)
  const footSign = preferredFoot === 'left' ? -1 : 1;
  const relAngle = wrapPlayerAngle(targetHeading - lockedHeading);
  const insideAngle = relAngle * footSign;
  const deg = Math.PI / 180;
  let sideFactor;
  if (insideAngle >= -2 * deg) {
    sideFactor = 1.0;
  } else if (insideAngle <= -10 * deg) {
    sideFactor = -0.5;
  } else {
    const u = (-2 * deg - insideAngle) / (8 * deg);
    const s = u * u * (3 - 2 * u);
    sideFactor = lerp(1.0, -0.5, s);
  }

  const maxAngleRad = maxAngleDeg * deg;
  // Sign of signedCurveAngleRad = direction of bend (+ = curves LEFT / CCW, - = curves RIGHT / CW)
  const signedCurveAngleRad = sideFactor * footSign * maxAngleRad * techFactor * speedFactor;
  const absDelta = Math.abs(signedCurveAngleRad);
  if (absDelta < 0.004) return straightResult;

  const curlSign = Math.sign(signedCurveAngleRad);
  const stopAtFirstBounce = elevRad >= 12 * deg;
  const fp = Config.ball?.freePhysics || {};

  const refSim = simulateLocalPassEndpoint(vH0, vY0, 0, stopAtFirstBounce, fp);
  const targetDist = refSim.dist;
  if (targetDist < 1.0) return straightResult;

  let vH = vH0;
  let solvedSpin = 0;

  // Keep bisection strictly inside the monotone, non-wrapping spin range (totalTurn < 150°):
  // prevents atan2(x, z) from wrapping past ±pi and producing boomerang loops!
  const refTime = Math.max(0.35, refSim.flightTime);
  const maxSafeSpin = Math.min(2.2, (Math.PI * 0.85) / refTime);
  const safeChordAngle = (sim) => (sim.totalTurn > Math.PI * 0.92 ? Math.PI : sim.chordAngle);

  // 2 outer refinements: solve spin for exact chordAngle === absDelta, then scale vH to preserve exact targetDist
  for (let outer = 0; outer < 2; outer++) {
    let lo = 0.0;
    let hi = Math.min(maxSafeSpin, Math.max(0.4, (3.2 * absDelta) / refTime));
    while (safeChordAngle(simulateLocalPassEndpoint(vH, vY0, hi, stopAtFirstBounce, fp)) < absDelta && hi < maxSafeSpin) {
      hi = Math.min(maxSafeSpin, hi * 1.4);
    }
    for (let it = 0; it < 12; it++) {
      const mid = 0.5 * (lo + hi);
      const sim = simulateLocalPassEndpoint(vH, vY0, mid, stopAtFirstBounce, fp);
      if (safeChordAngle(sim) < absDelta) lo = mid;
      else hi = mid;
    }
    solvedSpin = 0.5 * (lo + hi);
    const simCurved = simulateLocalPassEndpoint(vH, vY0, solvedSpin, stopAtFirstBounce, fp);
    if (simCurved.dist > 0.25) {
      const ratio = targetDist / simCurved.dist;
      const exp = stopAtFirstBounce ? 1.0 : 0.52;
      vH = Math.max(vH0, Math.min(vH0 * 1.15, vH * Math.pow(ratio, exp)));
    }
  }

  // Final quick spin polish at the converged vH
  {
    let lo = solvedSpin * 0.7;
    let hi = Math.min(maxSafeSpin, Math.max(solvedSpin * 1.35, 0.2));
    for (let it = 0; it < 8; it++) {
      const mid = 0.5 * (lo + hi);
      const sim = simulateLocalPassEndpoint(vH, vY0, mid, stopAtFirstBounce, fp);
      if (safeChordAngle(sim) < absDelta) lo = mid;
      else hi = mid;
    }
    solvedSpin = 0.5 * (lo + hi);
  }

  // Guarantee launchHeading matches the exact chordAngle actually achieved by solvedSpin
  const finalSim = simulateLocalPassEndpoint(vH, vY0, solvedSpin, stopAtFirstBounce, fp);
  const achievedDelta = Math.max(0, Math.min(absDelta, finalSim.chordAngle));
  const achievedSignedDelta = curlSign * achievedDelta;

  const launchHeading = targetHeading - achievedSignedDelta;
  const launchSpeed = Math.hypot(vH, vY0);
  const launchElevRad = Math.atan2(vY0, vH);

  return {
    curveAngleRad: achievedSignedDelta,
    launchHeading,
    launchSpeed,
    launchElevRad,
    freeLaunchVelocity: {
      x: Math.sin(launchHeading) * vH,
      y: vY0,
      z: Math.cos(launchHeading) * vH
    },
    freeLaunchSpin: curlSign * solvedSpin
  };
}

/**
 * Computes one integration step of post-launch shot aftertouch Magnus spin (`rad/s`):
 *   - Projects directional stick input onto the lateral axis perpendicular to `launchHeading`
 *     (`uLat > 0` = left / CCW curl, `uLat < 0` = right / CW curl, with a `0.15` deadzone so
 *     holding straight along the shot never adds accidental curl).
 *   - Respects inside-foot (`1.0x`) vs. outside-foot (`0.5x`) relative to `preferredFoot`,
 *     linear `Technique` scaling (`shotCurveMinTechFactor` at 1★ -> `1.0` at 5★), and linear
 *     shot-speed scaling above `shotCurveMinSpeed` (14 m/s).
 *   - Accumulates spin continuously across `shotAftertouchWindowSec`, clamped cleanly to the
 *     asymmetric `[-maxRightSpin, +maxLeftSpin]` bounds.
 */
export function computeShotAftertouchSpinStep({
  currentSpin = 0,
  moveX = 0,
  moveZ = 0,
  hasMove = false,
  launchHeading = 0,
  launchSpeed = 25.0,
  maxShootSpeed = 40.0,
  preferredFoot = 'right',
  technique = 3,
  dt = 1 / 60
}) {
  if (!hasMove || dt <= 0) return currentSpin;
  const pCfg = Config.player || {};
  const maxSpin = Math.max(0, Number(pCfg.shotCurveMaxSpin ?? 0.85));
  const minTechFactor = Math.max(0, Math.min(1, Number(pCfg.shotCurveMinTechFactor ?? 0.30)));
  const minSpeed = Math.max(0, Number(pCfg.shotCurveMinSpeed ?? 14.0));
  const windowSec = Math.max(0.08, Number(pCfg.shotAftertouchWindowSec ?? 0.35));

  if (maxSpin <= 1e-4 || launchSpeed <= minSpeed + 1e-4) return currentSpin;

  const leftX = Math.cos(launchHeading);
  const leftZ = -Math.sin(launchHeading);
  const rawLat = Math.max(-1, Math.min(1, moveX * leftX + moveZ * leftZ));
  const deadzone = 0.15;
  const absLat = Math.abs(rawLat);
  if (absLat <= deadzone) return currentSpin;

  const effLat = (absLat - deadzone) / (1 - deadzone);
  const desiredSign = Math.sign(rawLat); // +1 = left / CCW, -1 = right / CW

  const speedSpan = Math.max(2.0, maxShootSpeed - minSpeed);
  const speedFactor = Math.max(0, Math.min(1, (launchSpeed - minSpeed) / speedSpan));
  const techU = (Math.max(1, Math.min(5, Number(technique) || 3)) - 1) / 4;
  const techFactor = lerp(minTechFactor, 1.0, techU);

  const footSign = preferredFoot === 'left' ? -1 : 1; // +1 right-footed (left = inside), -1 left-footed (right = inside)
  const insideMax = maxSpin * techFactor * speedFactor;
  const outsideMax = insideMax * 0.5;
  const maxLeftSpin = footSign > 0 ? insideMax : outsideMax;
  const maxRightSpin = footSign > 0 ? outsideMax : insideMax;

  const dirCap = desiredSign > 0 ? maxLeftSpin : maxRightSpin;
  const deltaSpin = desiredSign * effLat * (dirCap / windowSec) * dt;
  return Math.max(-maxRightSpin, Math.min(maxLeftSpin, currentSpin + deltaSpin));
}

/**
 * Computes the true world chord direction & landing/stopping endpoint `{ endX, endZ, dirX, dirZ, dist }`
 * of a spinning free pass so receiver selection (`selectProbableReceiver` & `OffballAgentPlanner` `R`)
 * identifies the real target teammate at the end of a curved arc rather than along the initial tangent.
 */
export function estimateCurvedPassChordDir(ballPos, ballVel, ballSpin = 0) {
  const bx = Number(ballPos?.x) || 0;
  const bz = Number(ballPos?.z) || 0;
  const vx = Number(ballVel?.x) || 0;
  const vy = Number(ballVel?.y) || 0;
  const vz = Number(ballVel?.z) || 0;
  const vH = Math.hypot(vx, vz);
  if (vH < 0.5) return null;
  const elevRad = Math.atan2(Math.max(0, vy), vH);
  const stopAtFirstBounce = elevRad >= (12 * Math.PI) / 180;
  const sim = simulateLocalPassEndpoint(vH, vy, Number(ballSpin) || 0, stopAtFirstBounce);
  const launchH = Math.atan2(vx, vz);
  const cosH = Math.cos(launchH);
  const sinH = Math.sin(launchH);
  // Rotate local (+X left, +Z forward) back to world: worldX = x*cosH + z*sinH, worldZ = -x*sinH + z*cosH
  const dx = sim.x * cosH + sim.z * sinH;
  const dz = -sim.x * sinH + sim.z * cosH;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return null;
  return {
    endX: bx + dx,
    endZ: bz + dz,
    dirX: dx / dist,
    dirZ: dz / dist,
    dist
  };
}

/**
 * Predicts the exact first-bounce turf landing point `{ x, z, flightTime, arrivalHeading }`
 * of a currently airborne free ball under linear air drag + gravity + Magnus spin (matching `Ball.#stepFreePhysics`).
 * Returns `null` if the ball is already rolling/resting on turf.
 */
export function estimateAirborneFirstBounce(ballPos, ballVel, {
  ballRadius = Config.ball?.radius ?? 0.11,
  ballSpin = 0,
  maxTime = 6.0
} = {}) {
  const r = ballRadius;
  const x0 = Number(ballPos?.x) || 0;
  const y0 = Number.isFinite(ballPos?.y) ? ballPos.y : r;
  const z0 = Number(ballPos?.z) || 0;
  const vx0 = Number(ballVel?.x) || 0;
  const vy0 = Number(ballVel?.y) || 0;
  const vz0 = Number(ballVel?.z) || 0;

  if (y0 <= r + 0.03 && vy0 <= 0.15) {
    return null;
  }

  const fp = Config.ball?.freePhysics || {};
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const airDrag = Math.max(0, fp.airDrag ?? 0.40);
  const dt = 1 / 60;
  const dragStep = Math.exp(-airDrag * dt);
  const maxSteps = Math.ceil(maxTime / dt);
  const w = Number.isFinite(ballSpin) ? ballSpin : 0;

  let x = x0;
  let y = Math.max(r, y0);
  let z = z0;
  let vx = vx0;
  let vy = vy0;
  let vz = vz0;

  for (let i = 1; i <= maxSteps; i++) {
    const px = x;
    const py = y;
    const pz = z;

    vx *= dragStep;
    vy *= dragStep;
    vz *= dragStep;
    vy -= g * dt;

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

    if (y <= r && vy < 0) {
      const span = py - y;
      const frac = span > 1e-6 ? Math.max(0, Math.min(1, (py - r) / span)) : 1;
      const landX = px + (x - px) * frac;
      const landZ = pz + (z - pz) * frac;
      const flightTime = (i - 1 + frac) * dt;
      const horizSpeed = Math.hypot(vx, vz);
      const arrivalHeading = horizSpeed > 0.05 ? Math.atan2(vx, vz) : 0;
      return { x: landX, z: landZ, flightTime, arrivalHeading };
    }
  }

  return null;
}

/**
 * Computes the optimal meeting point { x, z } to receive a free ball along its trajectory
 * (shared by both offball-agent state R and cpu-gamer state Rc):
 *   - For airborne balls (ballPos.y > r + 0.22 or ballVel.y > 0.6), simulates the exact 3D
 *     ballistic + bounce trajectory and ONLY targets points where ball height y(t) <= playerHeight - 0.08
 *     so short (XS/S) receivers move to the real landing/drop window instead of running underneath a high arc.
 *   - For ground rolling balls, steps slightly toward the approaching ball if already aligned on the line,
 *     or meets the earliest reachable point in time along the decelerating rolling path.
 */
export function computeBallReceiveTarget({
  playerPos,
  playerHeading = null,
  playerHeight = 1.80,
  runnerSpeed = Config.poses?.jogging?.translationalSpeed ?? 4.0,
  ballPos,
  ballVel,
  ballSpin = 0,
  halfL = (Config.fullField?.length ?? 105) * 0.5,
  halfW = (Config.fullField?.width ?? 68) * 0.5
}) {
  const bx = ballPos?.x || 0;
  const r = Config.ball?.radius ?? 0.11;
  const by = Number.isFinite(ballPos?.y) ? ballPos.y : r;
  const bz = ballPos?.z || 0;
  const vx = ballVel?.x || 0;
  const vy = Number.isFinite(ballVel?.y) ? ballVel.y : 0;
  const vz = ballVel?.z || 0;
  const spin0 = Number.isFinite(ballSpin) ? ballSpin : 0;
  const speed = Math.hypot(vx, vz);
  const margin = 0.8;
  const clampX = (x) => Math.max(-halfL + margin, Math.min(halfL - margin, x));
  const clampZ = (z) => Math.max(-halfW + margin, Math.min(halfW - margin, z));

  if (speed < 0.45 && by <= r + 0.22 && vy <= 0.6) {
    return { x: clampX(bx), z: clampZ(bz) };
  }

  const px = playerPos?.x || 0;
  const pz = playerPos?.z || 0;
  const runV = Math.max(2.0, runnerSpeed || 4.0);
  const turnRateEst = 5.0;

  // 3D airborne OR spinning-curve trajectory branch: integrates exact drag, gravity, bounce, rolling & Magnus spin!
  if (by > r + 0.22 || vy > 0.6 || Math.abs(spin0) > 0.05) {
    const fp = Config.ball?.freePhysics || {};
    const g = Math.abs(Config.physics?.gravity ?? 9.81);
    const airDrag = Math.max(0, fp.airDrag ?? 0.40);
    const rollFric = Math.max(0.2, fp.rollingFriction ?? 8.0);
    const rest = Math.max(0, Math.min(0.95, fp.groundRestitution ?? 0.62));
    const bounceFric = Math.max(0.2, Math.min(1.0, fp.groundBounceFriction ?? 0.84));
    const bounceSpinDamp = Math.max(0, Math.min(1.0, fp.bounceSpinDamping ?? 0.65));
    const stopVy = fp.bounceStopVy ?? 0.38;
    const stopSpeed = fp.stopSpeed ?? 0.08;
    const isAirborneStart = by > r + 0.22 || vy > 0.6;
    // Target comfortable chest/waist/foot control height (~65% of player height, leaving >= ~60 cm vertical
    // margin below head crown) instead of skull-top height so receivers never lunge under steep arcs.
    const comfortableCatchY = Math.max(0.75, (Number(playerHeight) || 1.80) * 0.65);

    const dt = 1 / 30;
    const dragStep = Math.exp(-airDrag * dt);
    let sx = bx;
    let sy = Math.max(r, by);
    let sz = bz;
    let svx = vx;
    let svy = vy;
    let svz = vz;
    let sw = spin0;

    let bouncedOnce = !isAirborneStart;
    let bestPreBounce = null; // closest reachable catchable point before/at first turf bounce
    let bestCatchable = null; // minimum arrival deficit fallback
    for (let i = 1; i <= 135; i++) {
      const t = i * dt;
      const groundedRolling = sy <= r + 0.002 && Math.abs(svy) <= 0.001;
      if (!groundedRolling) {
        svx *= dragStep;
        svy *= dragStep;
        svz *= dragStep;
        svy -= g * dt;
      }
      if (Math.abs(sw) > 1e-4) {
        const dTheta = sw * dt;
        const c = Math.cos(dTheta);
        const sn = Math.sin(dTheta);
        const nvx = svx * c + svz * sn;
        const nvz = -svx * sn + svz * c;
        svx = nvx;
        svz = nvz;
      }
      sx += svx * dt;
      sz += svz * dt;
      sy += svy * dt;

      let hitGroundThisStep = false;
      if (sy <= r) {
        sy = r;
        hitGroundThisStep = true;
        if (svy < -stopVy) {
          svy = -svy * rest;
          svx *= bounceFric;
          svz *= bounceFric;
          sw *= bounceSpinDamp;
        } else {
          svy = 0;
          const svh = Math.hypot(svx, svz);
          const dv = rollFric * dt;
          if (svh <= dv + stopSpeed) {
            svx = 0;
            svz = 0;
            sw = 0;
          } else {
            const sc = (svh - dv) / svh;
            svx *= sc;
            svz *= sc;
          }
        }
      }

      const outOfPitch = Math.abs(sx) > halfL - margin || Math.abs(sz) > halfW - margin;
      const cx = clampX(sx);
      const cz = clampZ(sz);

      if (sy <= comfortableCatchY) {
        const d = Math.hypot(cx - px, cz - pz);
        let turnT = 0;
        if (typeof playerHeading === 'number' && d > 0.25) {
          const ang = Math.atan2(cx - px, cz - pz);
          turnT = Math.abs(wrapPlayerAngle(ang - playerHeading)) / turnRateEst;
        }
        const arrivalDeficit = (d / runV) + turnT - t;
        if (arrivalDeficit <= 0.08) {
          if (!bouncedOnce) {
            // Within the pre-bounce descending window [comfortableCatchY .. turf], choose the point
            // closest to the receiver so stationary targets hold position instead of lunging forward
            // prematurely, while long/short passes step cleanly backward/forward to meet it.
            if (!bestPreBounce || d < bestPreBounce.d) {
              bestPreBounce = { x: cx, z: cz, d };
            }
          } else {
            return { x: cx, z: cz };
          }
        }
        if (!bestCatchable || arrivalDeficit < bestCatchable.deficit) {
          bestCatchable = { x: cx, z: cz, deficit: arrivalDeficit };
        }
      }

      if (hitGroundThisStep && isAirborneStart) {
        if (bestPreBounce) {
          return { x: bestPreBounce.x, z: bestPreBounce.z };
        }
        bouncedOnce = true;
      }

      if (outOfPitch || (sy <= r + 0.002 && Math.hypot(svx, svz) <= stopSpeed && Math.abs(svy) <= 0.001)) {
        break;
      }
    }

    if (bestPreBounce) {
      return { x: bestPreBounce.x, z: bestPreBounce.z };
    }
    if (bestCatchable) {
      return { x: bestCatchable.x, z: bestCatchable.z };
    }
    return { x: clampX(sx), z: clampZ(sz) };
  }

  const dirX = vx / speed;
  const dirZ = vz / speed;
  const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
  const sStop = (speed * speed) / (2 * aRoll);

  let sPitch = Infinity;
  if (Math.abs(dirX) > 1e-6) {
    const sx = ((dirX > 0 ? halfL - margin : -halfL + margin) - bx) / dirX;
    if (sx >= 0 && sx < sPitch) sPitch = sx;
  }
  if (Math.abs(dirZ) > 1e-6) {
    const sz = ((dirZ > 0 ? halfW - margin : -halfW + margin) - bz) / dirZ;
    if (sz >= 0 && sz < sPitch) sPitch = sz;
  }
  const sMax = Math.max(0, Math.min(sStop, Number.isFinite(sPitch) ? sPitch : sStop));
  const disc = Math.max(0, speed * speed - 2 * aRoll * sMax);
  const tMax = sMax > 0 ? Math.max(0, (speed - Math.sqrt(disc)) / aRoll) : 0;

  const sProj = (px - bx) * dirX + (pz - bz) * dirZ;
  const lineX = bx + sProj * dirX;
  const lineZ = bz + sProj * dirZ;
  const perp = Math.hypot(px - lineX, pz - lineZ);

  // Already aligned near the incoming trajectory ahead of the ball -> step onto line facing the ball
  if (sProj > 0.35 && sProj <= sMax + 1.2 && perp <= 0.85) {
    const stepIn = Math.min(1.0, sProj * 0.28);
    const meetS = Math.max(0.25, Math.min(sMax, sProj - stepIn));
    return {
      x: clampX(bx + meetS * dirX),
      z: clampZ(bz + meetS * dirZ)
    };
  }

  const ballSAt = (t) => Math.min(sMax, speed * t - 0.5 * aRoll * t * t);
  const reachMarginAt = (t) => {
    const s = ballSAt(t);
    const qx = bx + s * dirX;
    const qz = bz + s * dirZ;
    const d = Math.hypot(qx - px, qz - pz);
    let turnT = 0;
    if (typeof playerHeading === 'number' && d > 0.25) {
      const ang = Math.atan2(qx - px, qz - pz);
      turnT = Math.abs(wrapPlayerAngle(ang - playerHeading)) / turnRateEst;
    }
    return (d / runV) + turnT - t;
  };

  if (tMax > 1e-4) {
    const samples = 24;
    let tLo = 0;
    let tHi = -1;
    for (let i = 1; i <= samples; i++) {
      const ti = (tMax * i) / samples;
      if (reachMarginAt(ti) <= 0.05) {
        tHi = ti;
        tLo = (tMax * (i - 1)) / samples;
        break;
      }
    }
    if (tHi >= 0) {
      for (let k = 0; k < 6; k++) {
        const tm = 0.5 * (tLo + tHi);
        if (reachMarginAt(tm) <= 0.05) tHi = tm;
        else tLo = tm;
      }
      const meetS = ballSAt(tHi);
      return {
        x: clampX(bx + meetS * dirX),
        z: clampZ(bz + meetS * dirZ)
      };
    }
  }

  return {
    x: clampX(bx + sMax * dirX),
    z: clampZ(bz + sMax * dirZ)
  };
}

/**
 * Determines whether a free-ball receiving point `meetPos` is contested in arrival time by any
 * opponent (shared by both offball-agent state R and cpu-gamer state Rc):
 *   contested <=> min_opp(t_opp_to_meet) <= max(t_self_jog, t_ball_to_meet) + marginSec
 * When contested, the receiver switches urgent = true (sprinting in R on equal footing with Ch/I);
 * when uncontested, stays urgent = false (jog/walk to conserve stamina).
 */
export function isReceiveTargetContested({
  selfPos,
  meetPos,
  ballPos,
  ballVel,
  opponents = [],
  jogSpeed = Config.poses?.jogging?.translationalSpeed ?? 4.0,
  defaultOppSprintSpeed = Config.poses?.running?.translationalSpeed ?? 6.8,
  marginSec = 0.60
}) {
  if (!opponents || opponents.length === 0) return false;
  const mx = meetPos?.x || 0;
  const mz = meetPos?.z || 0;
  const dSelf = Math.hypot(mx - (selfPos?.x || 0), mz - (selfPos?.z || 0));
  const tSelfJog = dSelf / Math.max(1.5, jogSpeed);

  const vx = ballVel?.x || 0;
  const vz = ballVel?.z || 0;
  const vMag = Math.hypot(vx, vz);
  let tBall = 0;
  if (vMag >= 0.45) {
    const dBall = Math.hypot(mx - (ballPos?.x || 0), mz - (ballPos?.z || 0));
    const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
    const sStop = (vMag * vMag) / (2 * aRoll);
    const dClamped = Math.min(dBall, sStop);
    const disc = Math.max(0, vMag * vMag - 2 * aRoll * dClamped);
    tBall = (vMag - Math.sqrt(disc)) / aRoll;
  }

  const refTime = Math.max(tSelfJog, tBall) + marginSec;
  const reach = 0.95;
  const oppTurnRateEst = 5.5;

  for (const opp of opponents) {
    const ox = opp.x ?? 0;
    const oz = opp.z ?? 0;
    const dOpp = Math.hypot(mx - ox, mz - oz);
    const effDist = Math.max(0, dOpp - reach);
    const oppSpeed = Math.max(3.0, opp.sprintSpeed || defaultOppSprintSpeed);
    let turnT = 0;
    const oppFacing = typeof opp.facing === 'number' ? opp.facing : opp.heading;
    if (effDist > 0.20 && typeof oppFacing === 'number') {
      const angToMeet = Math.atan2(mx - ox, mz - oz);
      turnT = Math.abs(wrapPlayerAngle(angToMeet - oppFacing)) / oppTurnRateEst;
    }
    const tOpp = (effDist / oppSpeed) + turnT;
    if (tOpp <= refTime) return true;
  }
  return false;
}

const OMNI_LOCOMOTION_QUADRANTS = [
  { id: 'F', offset: 0,               walk: 'walking',      jog: 'jogging' },
  { id: 'L', offset: Math.PI * 0.5,   walk: 'walkingLeft',  jog: 'joggingLeft' },
  { id: 'R', offset: -Math.PI * 0.5,  walk: 'walkingRight', jog: 'joggingRight' },
  { id: 'B', offset: Math.PI,         walk: 'walkingBack',  jog: 'joggingBack' }
];
const OMNI_QUADRANT_HYST_RAD = (10 * Math.PI) / 180;

function getOmniQuadrantForPose(poseName) {
  if (poseName === 'walking' || poseName === 'jogging') return 'F';
  if (poseName === 'walkingLeft' || poseName === 'joggingLeft') return 'L';
  if (poseName === 'walkingRight' || poseName === 'joggingRight') return 'R';
  if (poseName === 'walkingBack' || poseName === 'joggingBack') return 'B';
  return null;
}

function selectOmniQuadrant(moveHeading, desiredFacing, currentPose) {
  const deltaDesired = wrapPlayerAngle(moveHeading - desiredFacing);
  const currentQuad = getOmniQuadrantForPose(currentPose);
  let best = OMNI_LOCOMOTION_QUADRANTS[0];
  let bestScore = Infinity;
  for (const q of OMNI_LOCOMOTION_QUADRANTS) {
    const err = Math.abs(wrapPlayerAngle(deltaDesired - q.offset));
    const score = err - (q.id === currentQuad ? OMNI_QUADRANT_HYST_RAD : 0);
    if (score < bestScore) {
      bestScore = score;
      best = q;
    }
  }
  return best;
}

const getMannequinFacing = (m) => (typeof m?.facing === 'number' ? m.facing : (m?.heading || 0));
const setMannequinFacing = (m, val) => {
  if (!m) return;
  if (typeof m.facing === 'number') m.facing = val;
  else m.heading = val;
};

/**
 * Player gameplay controller wrapping a Mannequin:
 * translates an InputProvider state (direction + A Pass / B Shoot / C Sprint)
 * into locomotion, heading steering, stamina management, in-possession charge-and-aim kicks,
 * and first-touch volley kicks (S->S, W->W, R->R) when pressing A/B near a free ball.
 */
export class PlayerController {
  constructor(mannequin) {
    this.mannequin = mannequin;
    this.stamina = 1.0;       // 0..1
    this.isExhausted = false;

    this.chargeAction = null;     // null | 'pass' | 'shoot'
    this.chargeMode = null;       // null | 'possession' | 'firstTouch'
    this.chargeLevel = 0.0;       // 0..1
    this.firstTouchAimLocked = false;
    this.lockedHeading = 0;
    this.aimAngleRad = 0;
    this.loftFactor = 0;          // 0 = low (concorde), 0.5 = mid (neutral), 1 = high (discorde)
    this.loftLabel = 'MID';
    this.pendingPossessionKick = null; // { action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, remaining }
    this.pendingFirstTouch = null; // { action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, remaining }
    this.pendingTackle = null;     // { remaining }
    this.tackleCooldown = 0;
    this._wasTackling = false;
    this.pendingSlideTackle = null; // { remaining }
    this.slideTackleCooldown = 0;
    this._wasSliding = false;
    this.passLatchUntilRelease = false;
    this.shootLatchUntilRelease = false;
    this.juggleState = null;       // null | 'entering' | 'active' | 'exiting'
    this.lastSprintTapAge = Infinity;
    this.prevPass = false;
    this.prevShoot = false;
    this.prevSprint = false;
    this.lastKickSummary = null;
    this.activeShotAftertouch = null; // { phase: 'pending'|'active', launchHeading, launchSpeed, maxShootSpeed, elapsed, windowSec, initialHitCount }
  }

  get suppressBallAutoControl() {
    return this.chargeMode === 'firstTouch' || this.pendingFirstTouch !== null;
  }

  get isShotAftertouchActive() {
    return this.activeShotAftertouch !== null;
  }

  reset() {
    this.stamina = 1.0;
    this.isExhausted = false;
    this.chargeAction = null;
    this.chargeMode = null;
    this.chargeLevel = 0.0;
    this.firstTouchAimLocked = false;
    this.lockedHeading = getMannequinFacing(this.mannequin);
    this.aimAngleRad = 0;
    this.loftFactor = 0.25;
    this.loftLabel = 'LOW';
    this.pendingPossessionKick = null;
    this.pendingFirstTouch = null;
    this.pendingTackle = null;
    this.tackleCooldown = 0;
    this._wasTackling = false;
    this.pendingSlideTackle = null;
    this.slideTackleCooldown = 0;
    this._wasSliding = false;
    this.passLatchUntilRelease = false;
    this.shootLatchUntilRelease = false;
    this.juggleState = null;
    this.lastSprintTapAge = Infinity;
    this.prevPass = false;
    this.prevShoot = false;
    this.prevSprint = false;
    this.lastKickSummary = null;
    this.activeShotAftertouch = null;
  }

  /**
   * Clears any residual charge/buffer state and latches A/B/C until physically released
   * so switching active player (manual or automatic) never carries a previously held pass/shot
   * press onto the newly controlled player (e.g. preventing accidental slide tackles on B).
   */
  suppressHeldButtonsUntilRelease() {
    this.chargeAction = null;
    this.chargeMode = null;
    this.chargeLevel = 0.0;
    this.firstTouchAimLocked = false;
    this.pendingPossessionKick = null;
    this.pendingFirstTouch = null;
    this.pendingTackle = null;
    this.pendingSlideTackle = null;
    this.activeShotAftertouch = null;
    this.passLatchUntilRelease = true;
    this.shootLatchUntilRelease = true;
    this.prevPass = true;
    this.prevShoot = true;
    this.prevSprint = true;
  }

  #getFreeBallProximity(ball) {
    if (!ball || !ball.enabled || ball.mode !== 'free') return null;
    const myId = this.mannequin.spawnConfig?.id;
    if (ball.kickIgnoreTimer > 0 && ball.lastKickerId === myId) return null;

    const bp = ball.freePosition;
    const mp = this.mannequin.rootPosition;
    const horizDist = Math.hypot(bp.x - mp.x, bp.z - mp.z);
    return { horizDist, height: bp.y, worldPos: { x: bp.x, y: bp.y, z: bp.z } };
  }

  update(dt, input, hasBall, ball = null, kickContext = null, options = null) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const pCfg = Config.player;
    const lockedInSb = Boolean(options?.lockedInSb);

    // 0. Post-shot aftertouch Magnus spin accumulation (brief window right after foot strike)
    if (this.activeShotAftertouch) {
      const at = this.activeShotAftertouch;
      if (at.phase === 'pending') {
        at.pendingElapsed += dt;
        if (ball && ball.mode === 'free' && !hasBall) {
          at.phase = 'active';
          at.elapsed = 0;
          at.initialHitCount = ball.freeBounceOrHitCount || 0;
        } else if (at.pendingElapsed > 0.50) {
          this.activeShotAftertouch = null;
        }
      }
      if (this.activeShotAftertouch && this.activeShotAftertouch.phase === 'active') {
        const curAt = this.activeShotAftertouch;
        const hitChanged = (ball?.freeBounceOrHitCount || 0) !== curAt.initialHitCount;
        if (!ball || ball.mode !== 'free' || hitChanged || curAt.elapsed >= curAt.windowSec) {
          this.activeShotAftertouch = null;
        } else {
          if (dt > 0 && input?.hasMove) {
            ball.freeSpin = computeShotAftertouchSpinStep({
              currentSpin: ball.freeSpin || 0,
              moveX: input.moveX,
              moveZ: input.moveZ,
              hasMove: true,
              launchHeading: curAt.launchHeading,
              launchSpeed: curAt.launchSpeed,
              maxShootSpeed: curAt.maxShootSpeed,
              preferredFoot: m.preferredFoot,
              technique: m.technique,
              dt
            });
          }
          curAt.elapsed += dt;
        }
      }
    }

    const currentPose = ctrl.currentPose;
    const activePoseName = ctrl.transition ? ctrl.transition.toPose : currentPose;
    const isGrounded =
      currentPose === 'groundBack' ||
      currentPose === 'groundFront' ||
      activePoseName === 'groundBack' ||
      activePoseName === 'groundFront';
    const isRunning =
      activePoseName === 'running' ||
      activePoseName === 'runningCall' ||
      activePoseName === 'runningBall';
    const isJogging = activePoseName === 'jogging' || activePoseName === 'joggingBall';
    const isWalking = activePoseName === 'walking' || activePoseName === 'walkingBall';
    const isReleasing = ctrl.transition && (
      ctrl.transition.customCurve === 'releaseBall' ||
      ctrl.transition.customCurve === 'firstTouchKick' ||
      ctrl.transition.customCurve === 'firstTouchRunKick'
    );
    const isTackling = ctrl.transition?.customCurve === 'standingTackle';
    const isGkDiving = ctrl.transition?.customCurve === 'gkDive';
    const isGkRising = ctrl.transition?.customCurve === 'gkRiseFromCurled';
    const isGkCurled =
      currentPose === 'gkCurledLeftBall' ||
      currentPose === 'gkCurledRightBall';
    const isGkHandBall =
      currentPose === 'gkStandBall' ||
      currentPose === 'gkWalkBall' ||
      activePoseName === 'gkStandBall' ||
      activePoseName === 'gkWalkBall';
    if (this._wasTackling && !isTackling) {
      this.tackleCooldown = Math.max(this.tackleCooldown, Config.tackle?.cooldownSec ?? 0.30);
    }
    this._wasTackling = Boolean(isTackling);
    if (dt > 0 && this.tackleCooldown > 0 && !isTackling) {
      this.tackleCooldown = Math.max(0, this.tackleCooldown - dt);
    }
    const isSliding = ctrl.transition?.customCurve === 'fallToGroundBack' && ctrl.transition?.variant === 'slide';
    if (this._wasSliding && !isSliding) {
      this.slideTackleCooldown = Math.max(this.slideTackleCooldown, Config.slideTackle?.cooldownSec ?? 0.45);
    }
    this._wasSliding = Boolean(isSliding);
    if (dt > 0 && this.slideTackleCooldown > 0 && !isSliding && !isGrounded) {
      this.slideTackleCooldown = Math.max(0, this.slideTackleCooldown - dt);
    }
    const maxTurnRate = getActiveMaxTurnRate(ctrl);

    const passPressed = Boolean(input.pass) && !this.prevPass;
    const shootPressed = Boolean(input.shoot) && !this.prevShoot;
    const sprintPressed = Boolean(input.sprint) && !this.prevSprint;
    const anyButtonPressed = passPressed || shootPressed || sprintPressed;
    if (!input.pass) {
      this.passLatchUntilRelease = false;
    }
    if (!input.shoot) {
      this.shootLatchUntilRelease = false;
    }
    this.prevPass = Boolean(input.pass);
    this.prevShoot = Boolean(input.shoot);
    this.prevSprint = Boolean(input.sprint);

    if (dt > 0 && Number.isFinite(this.lastSprintTapAge)) {
      this.lastSprintTapAge += dt;
    }

    // 1. Stamina update (drain during sprint R/Rb, neutral in J/Jb by default, recover during W/Wb or S/Sb)
    if (dt > 0) {
      if (isRunning) {
        const drainTable = pCfg.staminaDrainSeconds || [3.0, 4.5, 6.0, 8.0, 10.0];
        const drainSec = drainTable[Math.max(0, Math.min(drainTable.length - 1, m.stamina - 1))] ?? 6.0;
        this.stamina = Math.max(0, this.stamina - dt / drainSec);
        if (this.stamina <= 0.0001) {
          this.stamina = 0;
          this.isExhausted = true;
        }
      } else if (isJogging) {
        const jogRate = pCfg.staminaRecoverJogRate ?? 0.0;
        if (jogRate !== 0) {
          this.stamina = Math.max(0, Math.min(1.0, this.stamina + jogRate * dt));
          if (this.stamina <= 0.0001) {
            this.stamina = 0;
            this.isExhausted = true;
          } else if (this.isExhausted && this.stamina >= (pCfg.staminaExhaustedThreshold ?? 0.18)) {
            this.isExhausted = false;
          }
        }
      } else {
        const recRate = isWalking
          ? (pCfg.staminaRecoverWalkRate ?? 0.14)
          : (pCfg.staminaRecoverStandRate ?? 0.24);
        this.stamina = Math.min(1.0, this.stamina + recRate * dt);
        if (this.isExhausted && this.stamina >= (pCfg.staminaExhaustedThreshold ?? 0.18)) {
          this.isExhausted = false;
        }
      }
    }

    // 1b. Juggling trick state machine (2x C in Sb -> SCb -> SJb; rotate-only in SJb; any button -> SCb -> Sb)
    if (!hasBall || isGrounded) {
      this.juggleState = null;
      this.lastSprintTapAge = Infinity;
    } else if (this.juggleState) {
      this.chargeAction = null;
      this.chargeMode = null;
      this.chargeLevel = 0;
      this.pendingPossessionKick = null;
      this.pendingFirstTouch = null;

      if (this.juggleState === 'entering') {
        if (!ctrl.isTransitioning()) {
          if (currentPose === 'standingControlBall' && ctrl.canTransitionTo('standingJugglingBall')) {
            ctrl.requestPose('standingJugglingBall');
          } else if (currentPose === 'standingJugglingBall') {
            this.juggleState = 'active';
          } else {
            this.juggleState = null;
          }
        }
        return;
      }

      if (this.juggleState === 'active') {
        if (anyButtonPressed) {
          this.juggleState = 'exiting';
          if (!ctrl.isTransitioning() && ctrl.canTransitionTo('standingControlBall')) {
            ctrl.requestPose('standingControlBall');
          }
          return;
        }
        // Direction input in SJb rotates the mannequin in place without moving
        if (input.hasMove && dt > 0 && maxTurnRate > 0) {
          const targetHeading = Math.atan2(input.moveX, input.moveZ);
          const curFacing = getMannequinFacing(m);
          const diff = wrapPlayerAngle(targetHeading - curFacing);
          const turnRate = Math.min(computePlayerTurnRate(0, true, m.agility), maxTurnRate);
          setMannequinFacing(m, curFacing + Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt));
        }
        return;
      }

      if (this.juggleState === 'exiting') {
        if (!ctrl.isTransitioning()) {
          if (currentPose === 'standingJugglingBall' && ctrl.canTransitionTo('standingControlBall')) {
            ctrl.requestPose('standingControlBall');
          } else if (currentPose === 'standingControlBall' && ctrl.canTransitionTo('standingBall')) {
            ctrl.requestPose('standingBall');
          } else {
            this.juggleState = null;
          }
        }
        return;
      }
    } else if (
      !lockedInSb &&
      currentPose === 'standingBall' &&
      !ctrl.isTransitioning() &&
      !this.chargeAction &&
      !input.hasMove
    ) {
      if (sprintPressed) {
        const tapWindow = pCfg.juggleDoubleTapWindow ?? 0.38;
        if (this.lastSprintTapAge <= tapWindow && ctrl.canTransitionTo('standingControlBall')) {
          this.lastSprintTapAge = Infinity;
          this.juggleState = 'entering';
          ctrl.requestPose('standingControlBall');
          return;
        }
        this.lastSprintTapAge = 0;
      }
    } else {
      this.lastSprintTapAge = Infinity;
    }

    // Tick down any buffered in-possession kick released while a trap or gait transition was finishing
    if (this.pendingPossessionKick) {
      this.pendingPossessionKick.remaining -= dt;
      if (!hasBall || isGrounded || isReleasing || this.pendingPossessionKick.remaining <= 0) {
        this.pendingPossessionKick = null;
      } else if (!ctrl.isTransitioning()) {
        const pend = this.pendingPossessionKick;
        this.pendingPossessionKick = null;
        if (this.#executePossessionKick(currentPose, kickContext, pend)) {
          return;
        }
      } else {
        // Wait for the current trap/gait transition to finish without starting a competing gait transition
        return;
      }
    }

    // Tick down any buffered first-touch kick released while the ball was still approaching
    const ballProx = !hasBall ? this.#getFreeBallProximity(ball) : null;
    const ftChargeRange = pCfg.firstTouchChargeRange ?? 6.0;
    const ftCancelRange = Math.max(ftChargeRange + 1.5, pCfg.firstTouchCancelRange ?? 7.5);
    const ftAimLockRange = Math.min(ftChargeRange, pCfg.firstTouchAimLockRange ?? 2.2);
    const ftStrikeRange = pCfg.firstTouchStrikeRange ?? 1.45;
    const ftMaxHeight = pCfg.firstTouchMaxHeight ?? 1.35;
    const canFirstTouchNow =
      currentPose === 'standing' ||
      currentPose === 'walking' ||
      currentPose === 'jogging' ||
      currentPose === 'running' ||
      currentPose === 'runningCall';

    // Helper: resolve an upright no-ball pose ready to strike a first-touch kick immediately,
    // cleanly completing any in-progress locomotion transition (S<->W<->J<->R) so an armed receiver
    // NEVER lets a close pass sail through while mid-transition!
    const resolveFirstTouchStrikePose = () => {
      if (!ctrl.isTransitioning()) {
        if (!canFirstTouchNow) return null;
        if (currentPose === 'runningCall') {
          const savedPhase = ctrl.phase;
          ctrl.reset('running');
          ctrl.phase = savedPhase;
          return 'running';
        }
        return currentPose;
      }
      if (typeof ctrl.canPromoteLocomotionTransitionToBall === 'function' && ctrl.canPromoteLocomotionTransitionToBall()) {
        const tr = ctrl.transition;
        const prog = tr.duration > 0 ? (tr.elapsed / tr.duration) : 1;
        let snapPose = prog >= 0.5 ? tr.toPose : tr.fromPose;
        if (snapPose === 'runningCall') snapPose = 'running';
        const savedPhase = tr.livePhase ?? ctrl.phase;
        ctrl.reset(snapPose);
        ctrl.phase = savedPhase;
        return snapPose;
      }
      return null;
    };

    if (this.pendingFirstTouch) {
      const pend = this.pendingFirstTouch;
      pend.remaining -= dt;
      if (
        hasBall ||
        isGrounded ||
        isReleasing ||
        !ballProx ||
        ballProx.horizDist > ftCancelRange ||
        pend.remaining <= 0
      ) {
        this.pendingFirstTouch = null;
      } else {
        if (!pend.aimLocked) {
          if (ballProx.horizDist <= ftAimLockRange) {
            pend.aimLocked = true;
            pend.lockedHeading = getMannequinFacing(m);
          } else {
            pend.lockedHeading = getMannequinFacing(m);
          }
        }
        if (pend.aimLocked) {
          const aim = this.#computeAimForHeading(input, pend.lockedHeading);
          pend.aimAngleRad = aim.aimAngleRad;
          pend.loftFactor = aim.loftFactor;
          pend.loftLabel = aim.loftLabel;
          setMannequinFacing(m, pend.lockedHeading);
        }
        if (ballProx.horizDist <= ftStrikeRange && ballProx.height <= ftMaxHeight) {
          const strikePose = resolveFirstTouchStrikePose();
          if (strikePose) {
            this.pendingFirstTouch = null;
            if (this.#executeFirstTouchKick(strikePose, ball, ballProx.worldPos, pend, kickContext)) {
              return;
            }
          }
        }
      }
    }

    // 2. Kick / Pass charge & aim state machine (both in-possession and first-touch near a free ball)
    if (isGrounded || isReleasing || isGkDiving || isGkCurled || isGkRising) {
      this.chargeAction = null;
      this.chargeMode = null;
      this.chargeLevel = 0;
      this.firstTouchAimLocked = false;
    } else if (hasBall) {
      this.pendingFirstTouch = null;
      this.firstTouchAimLocked = false;
      // If we somehow gained possession mid-firstTouch charge, transition charge cleanly to possession mode
      if (this.chargeMode === 'firstTouch') {
        this.chargeMode = 'possession';
      }
      const wantsPass = Boolean(input.pass) && !this.passLatchUntilRelease;
      const wantsShoot = Boolean(input.shoot) && !this.shootLatchUntilRelease;
      this.pendingTackle = null;
      this.pendingSlideTackle = null;

      if (!this.chargeAction && (wantsPass || wantsShoot)) {
        this.chargeAction = wantsShoot ? 'shoot' : 'pass';
        this.chargeMode = 'possession';
        this.chargeLevel = 0;
        this.lockedHeading = getMannequinFacing(m);
        this.aimAngleRad = 0;
        this.loftFactor = 0.0;
        this.loftLabel = 'LOW';
      }

      if (this.chargeAction) {
        const stillHolding = this.chargeAction === 'pass' ? wantsPass : wantsShoot;
        this.#updateChargeAim(input);

        if (stillHolding) {
          const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);
          this.chargeLevel = Math.min(1.0, this.chargeLevel + dt / chargeDur);
          setMannequinFacing(m, this.lockedHeading);
        } else {
          const snap = {
            action: this.chargeAction,
            charge: Math.max(0.08, this.chargeLevel),
            lockedHeading: this.lockedHeading,
            aimAngleRad: this.aimAngleRad,
            loftFactor: this.loftFactor,
            loftLabel: this.loftLabel,
            remaining: 0.75
          };
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
          if (!this.#executePossessionKick(currentPose, kickContext, snap)) {
            // Mannequin is mid-transition (e.g. finishing a trap S->Sb or gait shift Sb->Wb):
            // buffer the kick so it fires on the exact frame the transition completes.
            this.pendingPossessionKick = snap;
          }
          return;
        }
      }
    } else {
      // Out of possession: two-stage first-touch kick charge & aim
      // Stage 1 (aimLockRange < dist <= chargeRange): charge builds while stick keeps steering the player to the ball.
      // Stage 2 (dist <= aimLockRange): heading locks onto approach and stick aims the first-touch kick (with aim assist).
      if (this.chargeMode === 'possession') {
        this.chargeAction = null;
        this.chargeMode = null;
        this.chargeLevel = 0;
        this.firstTouchAimLocked = false;
      }

      const wantsPass = Boolean(input.pass) && !this.passLatchUntilRelease;
      const wantsShoot = Boolean(input.shoot) && !this.shootLatchUntilRelease;
      const canArmFirstTouchPose =
        activePoseName === 'standing' ||
        activePoseName === 'walking' ||
        activePoseName === 'jogging' ||
        activePoseName === 'running' ||
        activePoseName === 'runningCall';
      const autoFireRange = Math.max(1.15, pCfg.firstTouchAutoFireRange ?? 1.15);
      const inFirstTouchWindow = Boolean(
        canArmFirstTouchPose &&
        ballProx &&
        ballProx.horizDist <= ftChargeRange &&
        ballProx.height <= ftMaxHeight + 0.55
      );

      // Standing Tackle (A out of possession, NOT receiving a free ball in first-touch window):
      // Option 1: fires immediately on press — including from lateral/backward omni-gaits
      // (WL/WR/WB/JL/JR/JB) and by cleanly preempting in-progress upright locomotion transitions
      // via `overrideFromState` (zero visual pop, identical for human-gamer and cpu-gamer!).
      const allowTackle = options?.allowTackle !== false;
      const TACKLE_ORIGIN_MAP = {
        standing: 'standing',
        walking: 'walking',
        walkingLeft: 'walking',
        walkingRight: 'walking',
        walkingBack: 'walking',
        jogging: 'jogging',
        joggingLeft: 'jogging',
        joggingRight: 'jogging',
        joggingBack: 'jogging',
        running: 'running',
        runningCall: 'running'
      };
      const BLOCKED_PREEMPT_CURVES = new Set([
        'standingTackle', 'fallToGroundBack', 'fallToGroundFront', 'stumbleToStand',
        'releaseBall', 'firstTouchKick', 'firstTouchRunKick', 'gkDive', 'gkRiseFromCurled',
        'hurdleHop', 'kneelFromStanding', 'standUpFromKneeling'
      ]);
      const prepareUprightTackleOrigin = () => {
        if (ctrl.isTransitioning()) {
          const tr = ctrl.transition;
          if (!tr || BLOCKED_PREEMPT_CURVES.has(tr.customCurve)) return null;
          if (Config.poses[tr.fromPose]?.hasBall || Config.poses[tr.toPose]?.hasBall) return null;
          const mappedTo = TACKLE_ORIGIN_MAP[tr.toPose];
          const mappedFrom = TACKLE_ORIGIN_MAP[tr.fromPose];
          const originPose = mappedTo || mappedFrom;
          if (!originPose) return null;
          const overrideFromState = ctrl.update(0);
          ctrl.currentPose = originPose;
          ctrl.phase = tr.livePhase ?? tr.fromPhase ?? 0;
          ctrl.transition = null;
          return { originPose, overrideFromState };
        }
        const originPose = TACKLE_ORIGIN_MAP[currentPose];
        if (!originPose) return null;
        if (originPose !== currentPose) {
          const overrideFromState = ctrl.update(0);
          ctrl.currentPose = originPose;
          return { originPose, overrideFromState };
        }
        return { originPose, overrideFromState: null };
      };
      const resolveTackleSide = () => {
        if (!input.hasMove) return m.preferredFoot;
        const stickHeading = Math.atan2(input.moveX, input.moveZ);
        const delta = wrapPlayerAngle(stickHeading - getMannequinFacing(m));
        const epsRad = ((Config.tackle?.sideDeltaDeg ?? 15) * Math.PI) / 180;
        if (delta < -epsRad) return 'right';
        if (delta > epsRad) return 'left';
        return m.preferredFoot;
      };
      const tryStartTackle = () => {
        const prevPose = ctrl.currentPose;
        const prevPhase = ctrl.phase;
        const prevTr = ctrl.transition;
        const prep = prepareUprightTackleOrigin();
        if (!prep) return false;
        const targetPose = prep.originPose === 'standing' ? 'standing' : 'walking';
        const trCfg = Config.transitions[`${prep.originPose}->${targetPose}`];
        if (!trCfg?.tackleVariant) {
          ctrl.currentPose = prevPose;
          ctrl.phase = prevPhase;
          ctrl.transition = prevTr;
          return false;
        }
        const side = resolveTackleSide();
        const opts = { variant: 'tackle', tackleSide: side };
        if (prep.overrideFromState) opts.overrideFromState = prep.overrideFromState;
        const started = ctrl.requestPose(targetPose, opts);
        if (started) {
          this.passLatchUntilRelease = true;
        } else {
          ctrl.currentPose = prevPose;
          ctrl.phase = prevPhase;
          ctrl.transition = prevTr;
        }
        return started;
      };

      const tryStartSlideTackle = () => {
        const prevPose = ctrl.currentPose;
        const prevPhase = ctrl.phase;
        const prevTr = ctrl.transition;
        const prep = prepareUprightTackleOrigin();
        if (!prep) return false;
        const trCfg = Config.transitions[`${prep.originPose}->groundBack`];
        if (!trCfg?.variants?.slide) {
          ctrl.currentPose = prevPose;
          ctrl.phase = prevPhase;
          ctrl.transition = prevTr;
          return false;
        }
        const opts = { variant: 'slide' };
        if (prep.overrideFromState) opts.overrideFromState = prep.overrideFromState;
        const started = ctrl.requestPose('groundBack', opts);
        if (started) {
          this.shootLatchUntilRelease = true;
        } else {
          ctrl.currentPose = prevPose;
          ctrl.phase = prevPhase;
          ctrl.transition = prevTr;
        }
        return started;
      };

      if (this.pendingTackle) {
        this.pendingTackle.remaining -= dt;
        if (!allowTackle || isTackling || isSliding || inFirstTouchWindow || this.pendingTackle.remaining <= 0) {
          this.pendingTackle = null;
        } else if (tryStartTackle()) {
          this.pendingTackle = null;
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
          this.firstTouchAimLocked = false;
          return;
        }
      }

      if (this.pendingSlideTackle) {
        this.pendingSlideTackle.remaining -= dt;
        if (!allowTackle || isTackling || isSliding || inFirstTouchWindow || this.pendingSlideTackle.remaining <= 0) {
          this.pendingSlideTackle = null;
        } else if (tryStartSlideTackle()) {
          this.pendingSlideTackle = null;
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
          this.firstTouchAimLocked = false;
          return;
        }
      }

      if (
        allowTackle &&
        passPressed &&
        !this.passLatchUntilRelease &&
        !this.chargeAction &&
        !isTackling &&
        !isSliding &&
        this.tackleCooldown <= 0 &&
        !inFirstTouchWindow
      ) {
        if (tryStartTackle()) return;
        this.pendingTackle = { remaining: Config.tackle?.bufferSec ?? 0.25 };
      }

      // Slide Tackle (B out of possession, NOT receiving a free ball in first-touch window):
      // Always uses preferredFoot along current heading (S/W/J/R & omni gaits -> GB, variant 'slide').
      if (
        allowTackle &&
        shootPressed &&
        !this.shootLatchUntilRelease &&
        !this.chargeAction &&
        !isTackling &&
        !isSliding &&
        this.slideTackleCooldown <= 0 &&
        !inFirstTouchWindow
      ) {
        if (tryStartSlideTackle()) return;
        this.pendingSlideTackle = { remaining: Config.slideTackle?.bufferSec ?? 0.25 };
      }

      if (!this.chargeAction && !isTackling && !isSliding && (wantsPass || wantsShoot)) {
        if (inFirstTouchWindow) {
          this.pendingFirstTouch = null;
          this.pendingTackle = null;
          this.pendingSlideTackle = null;
          this.chargeAction = wantsShoot ? 'shoot' : 'pass';
          this.chargeMode = 'firstTouch';
          this.chargeLevel = 0;
          this.firstTouchAimLocked = ballProx.horizDist <= ftAimLockRange;
          this.lockedHeading = getMannequinFacing(m);
          this.aimAngleRad = 0;
          this.loftFactor = 0.0;
          this.loftLabel = 'LOW';
        }
      }

      if (this.chargeAction && this.chargeMode === 'firstTouch') {
        if (!ballProx || ballProx.horizDist > ftCancelRange) {
          // Ball escaped out of reach while charging -> cancel cleanly
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
          this.firstTouchAimLocked = false;
        } else {
          if (!this.firstTouchAimLocked) {
            if (ballProx.horizDist <= ftAimLockRange) {
              this.firstTouchAimLocked = true;
              this.lockedHeading = getMannequinFacing(m);
            } else {
              this.lockedHeading = getMannequinFacing(m);
            }
          }

          const stillHolding = this.chargeAction === 'pass' ? wantsPass : wantsShoot;
          if (this.firstTouchAimLocked) {
            this.#updateChargeAim(input);
          }

          if (stillHolding) {
            const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.25);
            this.chargeLevel = Math.min(1.0, this.chargeLevel + dt / chargeDur);
            if (this.firstTouchAimLocked) {
              setMannequinFacing(m, this.lockedHeading);
            }

            // Auto-fire first-touch kick if the ball arrives within foot strike range while still holding A/B
            // (completing any locomotion transition cleanly so close passes never sail through the receiver!)
            if (ballProx.horizDist <= autoFireRange && ballProx.height <= ftMaxHeight) {
              const strikePose = resolveFirstTouchStrikePose();
              if (strikePose) {
                const snapshot = {
                  action: this.chargeAction,
                  charge: Math.max(0.10, this.chargeLevel),
                  lockedHeading: this.lockedHeading,
                  aimAngleRad: this.aimAngleRad,
                  loftFactor: this.loftFactor,
                  loftLabel: this.loftLabel
                };
                this.chargeAction = null;
                this.chargeMode = null;
                this.chargeLevel = 0;
                this.firstTouchAimLocked = false;
                if (this.#executeFirstTouchKick(strikePose, ball, ballProx.worldPos, snapshot, kickContext)) {
                  return;
                }
              }
            }
          } else {
            const wasAimLocked = this.firstTouchAimLocked;
            const snapshot = {
              action: this.chargeAction,
              charge: Math.max(0.08, this.chargeLevel),
              lockedHeading: this.lockedHeading,
              aimAngleRad: this.aimAngleRad,
              loftFactor: this.loftFactor,
              loftLabel: this.loftLabel,
              aimLocked: wasAimLocked
            };
            this.chargeAction = null;
            this.chargeMode = null;
            this.chargeLevel = 0;
            this.firstTouchAimLocked = false;

            if (
              !ctrl.isTransitioning() &&
              canFirstTouchNow &&
              ballProx.horizDist <= ftStrikeRange &&
              ballProx.height <= ftMaxHeight
            ) {
              if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, snapshot, kickContext)) {
                return;
              }
            } else if (ballProx.horizDist <= ftChargeRange) {
              // Released early while ball is still approaching -> keep armed while allowing movement until aimLockRange
              this.pendingFirstTouch = {
                ...snapshot,
                remaining: pCfg.firstTouchReleaseBuffer ?? 0.75
              };
            }
          }
        }
      }
    }

    // 3. Locomotion & Steering
    const jogThreshold = pCfg.stickJogThreshold ?? 0.80;
    const moveMag = typeof input.moveMag === 'number'
      ? input.moveMag
      : (input.hasMove ? 1.0 : 0.0);

    if (isGrounded) {
      if (!ctrl.isTransitioning()) {
        if (currentPose === 'groundFront' && (input.sprint || moveMag > jogThreshold) && ctrl.canTransitionTo('jogging')) {
          ctrl.requestPose('jogging');
        } else if (ctrl.canTransitionTo('standing')) {
          ctrl.requestPose('standing');
        }
      }
      return;
    }

    // Active GK diving save runs uninterrupted until completion or in-place catch promotion
    if (isGkDiving) {
      return;
    }

    // Goalkeeper lying curled on turf with ball (GCLb/GCRb): pause 2.0s protecting ball then auto-rise in 3 phases into GSb
    if (isGkCurled) {
      if (!ctrl.isTransitioning()) {
        this._gkCurledRiseTimer = (this._gkCurledRiseTimer || 0) + dt;
        if (this._gkCurledRiseTimer >= 2.0 && ctrl.canTransitionTo('gkStandBall')) {
          this._gkCurledRiseTimer = 0;
          ctrl.requestPose('gkStandBall');
        }
      }
      return;
    }
    this._gkCurledRiseTimer = 0;

    // Lock body steering during in-possession charge OR during the final first-touch aim window (dist <= aimLockRange);
    // during early first-touch pre-charge (dist > aimLockRange), keep full movement & steering so the player reaches the ball!
    const steeringLockedForKick =
      (this.chargeAction && (this.chargeMode === 'possession' || this.firstTouchAimLocked)) ||
      (this.pendingFirstTouch && this.pendingFirstTouch.aimLocked);
    if (steeringLockedForKick) {
      if (this.isExhausted && isRunning && !ctrl.isTransitioning()) {
        const fallback = hasBall ? 'joggingBall' : 'jogging';
        if (ctrl.canTransitionTo(fallback)) ctrl.requestPose(fallback);
      }
      return;
    }

    // Restart-ready stationarity lock: taker remains planted in Sb, orbiting cleanly around the
    // stationary ball pinned at `options.ballAnchor` when rotating to aim, and kicking (A/B) without walking away.
    // Skip re-anchoring while a kick release transition is actively playing out.
    if (lockedInSb && hasBall && !isReleasing) {
      if (input.hasMove && dt > 0 && maxTurnRate > 0) {
        const targetHeading = Math.atan2(input.moveX, input.moveZ);
        const curFacing = getMannequinFacing(m);
        const diff = wrapPlayerAngle(targetHeading - curFacing);
        const turnRate = Math.min(computePlayerTurnRate(0, true, m.agility), maxTurnRate);
        setMannequinFacing(m, curFacing + Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt));
      }
      if (options?.ballAnchor && typeof m.getPreferredFootLocalAnchor === 'function') {
        const footAnchor = m.getPreferredFootLocalAnchor();
        const ballR = ball?.radius ?? Config.ball?.radius ?? 0.11;
        const sbGap = Config.ball?.dribble?.standingBall?.gap ?? 0.04;
        const lx = footAnchor.x;
        const lz = footAnchor.z + ballR + sbGap;
        const curFacing = getMannequinFacing(m);
        const cosH = Math.cos(curFacing);
        const sinH = Math.sin(curFacing);
        m.rootPosition.x = options.ballAnchor.x - (lx * cosH + lz * sinH);
        m.rootPosition.z = options.ballAnchor.z - (-lx * sinH + lz * cosH);
      }
      if (!ctrl.isTransitioning() && currentPose !== 'standingBall' && ctrl.canTransitionTo('standingBall')) {
        ctrl.requestPose('standingBall');
      }
      return;
    }

    if (isSliding) {
      // Slide tackle is committed along its glide trajectory (maxTurnRate = 0)
      return;
    }

    if (isTackling) {
      // Standing tackle is committed along its lunge line (only tiny 0.4 rad/s trim allowed)
      if (input.hasMove && dt > 0 && maxTurnRate > 0) {
        const targetHeading = Math.atan2(input.moveX, input.moveZ);
        const curFacing = getMannequinFacing(m);
        const diff = wrapPlayerAngle(targetHeading - curFacing);
        const turnStep = Math.sign(diff) * Math.min(Math.abs(diff), maxTurnRate * dt);
        setMannequinFacing(m, curFacing + turnStep);
      }
      return;
    }

    if (input.hasMove) {
      const targetHeading = Math.atan2(input.moveX, input.moveZ);
      const curFacing = getMannequinFacing(m);
      // During transitions, angular turn rate is governed by the ORIGIN pose (currentPose):
      // e.g. S->J/R keeps standing pivot agility while R->J/W/S retains sprint turning inertia.
      const originRunning =
        currentPose === 'running' ||
        currentPose === 'runningCall' ||
        currentPose === 'runningBall';
      const originJogging =
        currentPose === 'jogging' ||
        currentPose === 'joggingBall' ||
        currentPose === 'joggingLeft' ||
        currentPose === 'joggingRight' ||
        currentPose === 'joggingBack';
      const originWalking =
        currentPose === 'walking' ||
        currentPose === 'walkingBall' ||
        currentPose === 'walkingLeft' ||
        currentPose === 'walkingRight' ||
        currentPose === 'walkingBack' ||
        currentPose === 'gkWalkBall';

      const canSprint = input.sprint && !this.isExhausted && !isGkHandBall;
      const wantsGkReady = Boolean(input.gkReady && !hasBall && !canSprint);
      const wantsOmniFacing = Boolean(
        input.hasFacing &&
        !hasBall &&
        !canSprint &&
        (Math.abs(input.facingX || 0) > 1e-4 || Math.abs(input.facingZ || 0) > 1e-4)
      );

      let omniQuad = null;
      let targetFacing = targetHeading;
      if (wantsOmniFacing) {
        const desiredFacing = Math.atan2(input.facingX, input.facingZ);
        omniQuad = selectOmniQuadrant(targetHeading, desiredFacing, currentPose);
        // Model A: prioritize exact heading (target reach); 100% of quadrant discretization error goes to facing
        targetFacing = wrapPlayerAngle(targetHeading - omniQuad.offset);
      }

      const diff = wrapPlayerAngle(targetFacing - curFacing);

      if (maxTurnRate > 0) {
        const originGkReady =
          currentPose === 'gkStanding' || currentPose === 'gkLeft' ||
          currentPose === 'gkRight' || currentPose === 'gkForward' || currentPose === 'gkBack';
        const modeIndex = originGkReady ? 4 : (originRunning ? 3 : originJogging ? 2 : originWalking ? 1 : 0);
        const turnRate = Math.min(computePlayerTurnRate(modeIndex, hasBall, m.agility), maxTurnRate);
        const turnStep = Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt);
        setMannequinFacing(m, curFacing + turnStep);
      }

      // Universal stop-and-pivot on sharp direction reversals (> reverseStopAngleDeg) while jogging or
      // sprinting (J/Jb/R/RC/Rb): automatically brakes cleanly to S/Sb, then immediately relaunches using
      // S/Sb's fast standing pivot turn rate (identical for human-gamer, cpu-gamer, and offball-agent).
      const reverseStopRad = ((pCfg.reverseStopAngleDeg ?? 120) * Math.PI) / 180;
      const shouldBrakeToPivot = (originJogging || originRunning) && Math.abs(diff) > reverseStopRad;

      const poseHint = input.poseHint || options?.poseHint || null;
      const wantsJog = moveMag > jogThreshold;
      const mapOmniToGkReady = (q) => {
        if (!q) return 'gkForward';
        if (q.walk === 'walkingLeft') return 'gkLeft';
        if (q.walk === 'walkingRight') return 'gkRight';
        if (q.walk === 'walkingBack') return 'gkBack';
        return 'gkForward';
      };

      let baseDesiredPose;
      if (hasBall && isGkHandBall) {
        // Goalkeeper holding ball in hands walks cleanly in GWb (never sprints in Rb with ball in hands)
        baseDesiredPose = 'gkWalkBall';
      } else if (wantsGkReady) {
        baseDesiredPose = mapOmniToGkReady(omniQuad);
      } else {
        baseDesiredPose = shouldBrakeToPivot
          ? (hasBall ? 'standingBall' : 'standing')
          : (canSprint
            ? (hasBall ? 'runningBall' : 'running')
            : (omniQuad
              ? (wantsJog ? omniQuad.jog : omniQuad.walk)
              : (wantsJog
                ? (hasBall ? 'joggingBall' : 'jogging')
                : (hasBall ? 'walkingBall' : 'walking'))));
      }
      const variantPose = (poseHint && POSE_HINT_OVERRIDES[baseDesiredPose]?.[poseHint]) || null;
      let desiredPose = (variantPose && (currentPose === variantPose || ctrl.canTransitionTo(variantPose)))
        ? variantPose
        : baseDesiredPose;

      if (!ctrl.isTransitioning() && currentPose !== desiredPose) {
        if (ctrl.canTransitionTo(desiredPose)) {
          ctrl.requestPose(desiredPose);
        } else if (wantsGkReady) {
          // Step cleanly into GK ready family via walking or gkStanding
          const gkStep = ctrl.canTransitionTo('gkStanding')
            ? 'gkStanding'
            : (ctrl.canTransitionTo('walking') ? 'walking' : (ctrl.canTransitionTo('standing') ? 'standing' : null));
          if (gkStep) ctrl.requestPose(gkStep);
        } else if (omniQuad) {
          // Graceful step-down if exiting running/runningCall into a lateral/backward walk pose
          const stepFallback = ctrl.canTransitionTo(omniQuad.jog)
            ? omniQuad.jog
            : (ctrl.canTransitionTo('jogging') ? 'jogging' : (ctrl.canTransitionTo('walking') ? 'walking' : null));
          if (stepFallback) ctrl.requestPose(stepFallback);
        } else {
          // Universal fallback so specialized poses (e.g. GKS/GKL on goal-kick approach) never stall
          const anyStep = hasBall
            ? (ctrl.canTransitionTo('walkingBall') ? 'walkingBall' : (ctrl.canTransitionTo('standingBall') ? 'standingBall' : null))
            : (ctrl.canTransitionTo('jogging') ? 'jogging' : (ctrl.canTransitionTo('walking') ? 'walking' : (ctrl.canTransitionTo('standing') ? 'standing' : null)));
          if (anyStep) ctrl.requestPose(anyStep);
        }
      }
    } else {
      const desiredPose = hasBall
        ? (isGkHandBall ? 'gkStandBall' : 'standingBall')
        : (input.gkReady ? 'gkStanding' : 'standing');
      if (!ctrl.isTransitioning() && currentPose !== desiredPose) {
        if (ctrl.canTransitionTo(desiredPose)) {
          ctrl.requestPose(desiredPose);
        } else if (desiredPose === 'gkStanding' && ctrl.canTransitionTo('standing')) {
          ctrl.requestPose('standing');
        }
      }
      // Stationary facing alignment (in-place rotation in S / GKS with zero drift when mover supplies facingDir)
      if (
        !hasBall &&
        input.hasFacing &&
        dt > 0 &&
        maxTurnRate > 0 &&
        (Math.abs(input.facingX || 0) > 1e-4 || Math.abs(input.facingZ || 0) > 1e-4)
      ) {
        const targetFacing = Math.atan2(input.facingX, input.facingZ);
        const curFacing = getMannequinFacing(m);
        const diff = wrapPlayerAngle(targetFacing - curFacing);
        const modeIdx = (currentPose === 'gkStanding' || input.gkReady) ? 4 : 0;
        const turnRate = Math.min(computePlayerTurnRate(modeIdx, false, m.agility), maxTurnRate);
        const turnStep = Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt);
        setMannequinFacing(m, curFacing + turnStep);
      }
    }
  }

  #computeAimForHeading(input, heading) {
    const pCfg = Config.player;
    const maxAimRad = ((pCfg.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;

    if (!input.hasMove) {
      return { aimAngleRad: 0, loftFactor: 0.35, loftLabel: 'MID' };
    }

    // Decompose directional input into the locked mannequin heading frame:
    // forward = (sin h, cos h), left = (cos h, -sin h)
    const fwdX = Math.sin(heading);
    const fwdZ = Math.cos(heading);
    const leftX = Math.cos(heading);
    const leftZ = -Math.sin(heading);

    const uFwd = Math.max(-1, Math.min(1, input.moveX * fwdX + input.moveZ * fwdZ));
    const uLeft = Math.max(-1, Math.min(1, input.moveX * leftX + input.moveZ * leftZ));

    const aimAngleRad = uLeft * maxAimRad;
    const loftFactor = Math.max(0, Math.min(1, (1 - uFwd) * 0.5));
    const loftLabel = uFwd > 0.35 ? 'LOW' : uFwd < -0.35 ? 'HIGH' : 'MID';
    return { aimAngleRad, loftFactor, loftLabel };
  }

  #updateChargeAim(input) {
    const aim = this.#computeAimForHeading(input, this.lockedHeading);
    this.aimAngleRad = aim.aimAngleRad;
    this.loftFactor = aim.loftFactor;
    this.loftLabel = aim.loftLabel;
  }

  #computeKickParams(action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, kickContext = null) {
    const m = this.mannequin;
    const pCfg = Config.player;
    const isShoot = action === 'shoot';

    let kickSpeedKey;
    let totalSpeed;
    const minPassSpeed = pCfg.passMinSpeed ?? 8.0;
    let maxPassSpeed = pCfg.passMaxSpeed ?? 25.0;
    let maxShootSpeed = 40.0;
    if (isShoot) {
      kickSpeedKey = charge >= 0.45 ? 'H' : 'M';
      const maxTable = pCfg.shootMaxSpeedByStrength || [35.0, 37.5, 40.0, 42.5, 45.0];
      maxShootSpeed = maxTable[Math.max(0, Math.min(maxTable.length - 1, m.strength - 1))] ?? 40.0;
      totalSpeed = lerp(pCfg.shootMinSpeed ?? 10.0, maxShootSpeed, charge);
    } else {
      kickSpeedKey = charge >= 0.60 ? 'M' : 'L';
      const maxPassLow = pCfg.passMaxSpeed ?? 25.0;
      const maxPassHigh = pCfg.passMaxSpeedHigh ?? 44.0;
      maxPassSpeed = lerp(maxPassLow, maxPassHigh, Math.max(0, Math.min(1, loftFactor || 0)));
      totalSpeed = lerp(minPassSpeed, maxPassSpeed, charge);
    }

    let elevRad;
    if (isShoot) {
      const elevDeg = lerp(6, 30, loftFactor * (0.35 + 0.65 * charge));
      elevRad = (elevDeg * Math.PI) / 180;
    } else {
      elevRad = computePassElevationRad(charge, loftFactor);
    }

    const rawHeading = lockedHeading + aimAngleRad;
    let launchHeading = rawHeading;
    let launchSpeed = totalSpeed;
    let launchElevRad = elevRad;
    let finalAimAngleRad = aimAngleRad;
    let assisted = false;
    let estDist = 0;

    if (kickContext) {
      const assist = computeAssistedKickHeading({
        action,
        rawHeading,
        lockedHeading,
        kickerPos: m.rootPosition,
        totalSpeed,
        elevRad,
        loftFactor,
        minSpeed: minPassSpeed,
        maxSpeed: maxPassSpeed,
        technique: m.technique,
        teammates: kickContext.teammates || [],
        targetGoal: kickContext.targetGoal || null,
        fieldLength: kickContext.fieldLength,
        fieldWidth: kickContext.fieldWidth
      });
      launchHeading = assist.heading;
      launchSpeed = assist.speed ?? totalSpeed;
      launchElevRad = assist.elevRad ?? elevRad;
      finalAimAngleRad = assist.angleRad;
      assisted = assist.assisted || assist.powerAssisted || assist.elevAssisted;
      estDist = assist.estDist;
    }

    let freeLaunchVelocity;
    let freeLaunchSpin = 0;
    if (!isShoot) {
      const curve = computePassCurve({
        preferredFoot: m.preferredFoot,
        technique: m.technique,
        lockedHeading,
        targetHeading: launchHeading,
        totalSpeed: launchSpeed,
        elevRad: launchElevRad,
        maxPassSpeed
      });
      launchHeading = curve.launchHeading;
      launchSpeed = curve.launchSpeed;
      launchElevRad = curve.launchElevRad;
      finalAimAngleRad = wrapPlayerAngle(launchHeading - lockedHeading);
      freeLaunchVelocity = curve.freeLaunchVelocity;
      freeLaunchSpin = curve.freeLaunchSpin;
    } else {
      const horizSpeed = launchSpeed * Math.cos(launchElevRad);
      const vy = launchSpeed * Math.sin(launchElevRad);
      freeLaunchVelocity = {
        x: Math.sin(launchHeading) * horizSpeed,
        y: vy,
        z: Math.cos(launchHeading) * horizSpeed
      };
    }

    return {
      isShoot,
      kickSpeedKey,
      totalSpeed: launchSpeed,
      maxShootSpeed,
      launchHeading,
      elevRad: launchElevRad,
      finalAimAngleRad,
      assisted,
      estDist,
      freeLaunchVelocity,
      freeLaunchSpin,
      variant: kickSpeedKey === 'H' ? 'KPo' : kickSpeedKey === 'M' ? 'KS' : 'KPa',
      powerPct: Math.round(charge * 100),
      angleDeg: Math.round((finalAimAngleRad * 180) / Math.PI),
      loft: loftLabel
    };
  }

  #executePossessionKick(currentPose, kickContext = null, snap = null) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const action = snap ? snap.action : this.chargeAction;
    const charge = snap ? snap.charge : Math.max(0.08, this.chargeLevel);
    const lockedHeading = snap ? snap.lockedHeading : this.lockedHeading;
    const aimAngleRad = snap ? snap.aimAngleRad : this.aimAngleRad;
    const loftFactor = snap ? snap.loftFactor : this.loftFactor;
    const loftLabel = snap ? snap.loftLabel : this.loftLabel;

    const targetPoseMap = {
      standingBall: 'standing',
      walkingBall: 'walking',
      joggingBall: 'jogging',
      runningBall: 'running',
      gkStandBall: 'standing',
      gkWalkBall: 'walking'
    };
    const targetPose = targetPoseMap[currentPose];
    if (!targetPose || !ctrl.canTransitionTo(targetPose)) return false;

    const params = this.#computeKickParams(
      action,
      charge,
      lockedHeading,
      aimAngleRad,
      loftFactor,
      loftLabel,
      kickContext
    );

    ctrl.requestPose(targetPose, {
      kickSpeed: params.kickSpeedKey,
      kickAction: params.isShoot ? 'shoot' : 'pass',
      isMaxPowerShot: params.isShoot && params.powerPct >= 100,
      angleRad: params.finalAimAngleRad,
      freeLaunchVelocity: params.freeLaunchVelocity,
      freeLaunchSpin: params.freeLaunchSpin
    });

    if (params.isShoot) {
      this.activeShotAftertouch = {
        phase: 'pending',
        pendingElapsed: 0,
        elapsed: 0,
        windowSec: Math.max(0.08, Config.player?.shotAftertouchWindowSec ?? 0.35),
        launchHeading: params.launchHeading,
        launchSpeed: params.totalSpeed,
        maxShootSpeed: params.maxShootSpeed,
        initialHitCount: 0
      };
    } else {
      this.activeShotAftertouch = null;
    }

    this.lastKickSummary = {
      action: params.isShoot ? 'SHOOT (B)' : 'PASS (A)',
      variant: params.variant,
      powerPct: params.powerPct,
      speed: Number(params.totalSpeed.toFixed(1)),
      angleDeg: params.angleDeg,
      loft: params.loft,
      assisted: params.assisted
    };
    return true;
  }

  #executeFirstTouchKick(currentPose, ball, ballWorldPos, snap, kickContext = null) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    if (!ball || !ctrl.canTransitionTo(currentPose)) return false;

    const params = this.#computeKickParams(
      snap.action,
      snap.charge,
      snap.lockedHeading,
      snap.aimAngleRad,
      snap.loftFactor,
      snap.loftLabel,
      kickContext
    );

    const started = ctrl.requestPose(currentPose, {
      kickSpeed: params.kickSpeedKey,
      kickAction: params.isShoot ? 'shoot' : 'pass',
      isMaxPowerShot: params.isShoot && params.powerPct >= 100,
      angleRad: params.finalAimAngleRad,
      liveFirstTouch: true,
      arrivalWorldPos: ballWorldPos,
      freeLaunchVelocity: params.freeLaunchVelocity,
      freeLaunchSpin: params.freeLaunchSpin
    });
    if (!started) return false;

    ball.captureForFirstTouch(m);

    if (params.isShoot) {
      this.activeShotAftertouch = {
        phase: 'pending',
        pendingElapsed: 0,
        elapsed: 0,
        windowSec: Math.max(0.08, Config.player?.shotAftertouchWindowSec ?? 0.35),
        launchHeading: params.launchHeading,
        launchSpeed: params.totalSpeed,
        maxShootSpeed: params.maxShootSpeed,
        initialHitCount: 0
      };
    } else {
      this.activeShotAftertouch = null;
    }

    this.lastKickSummary = {
      action: params.isShoot ? '1ST SHOOT (B)' : '1ST PASS (A)',
      variant: params.variant,
      powerPct: params.powerPct,
      speed: Number(params.totalSpeed.toFixed(1)),
      angleDeg: params.angleDeg,
      loft: params.loft,
      assisted: params.assisted
    };
    return true;
  }
}
