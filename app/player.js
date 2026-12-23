import { TWO_PI, lerp } from './math.js';
import { Config } from './config.js';

function wrapPlayerAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Computes player angular turn rate (rad/s) linearly from locomotion mode
 * (0: S/Sb/SJb, 1: W/Wb, 2: R/Rb), ball possession (false -> 1.0, true -> ballPossessionTurnFactor),
 * and Agility star rating (1★ -> agilityTurnMinFactor, 5★ -> 1.0).
 */
export function computePlayerTurnRate(modeIndex, hasBall, agilityRating = Config.sport?.defaultAgility ?? 3) {
  const pCfg = Config.player || {};
  const sCfg = Config.sport || {};
  const standRate = pCfg.turnRateStandMax ?? 10.0;
  const runRate = pCfg.turnRateRunMax ?? 3.0;
  const modeU = Math.max(0, Math.min(1, modeIndex / 2));
  const baseModeRate = lerp(standRate, runRate, modeU);

  const minAg = sCfg.minAgility ?? 1;
  const maxAg = sCfg.maxAgility ?? 5;
  const clampedAg = Math.max(minAg, Math.min(maxAg, Number(agilityRating) || 3));
  const agU = (clampedAg - minAg) / Math.max(1, maxAg - minAg);
  const agMinFactor = pCfg.agilityTurnMinFactor ?? 0.40;
  const agFactor = agMinFactor + agU * (1.0 - agMinFactor);

  const ballFactor = hasBall ? (pCfg.ballPossessionTurnFactor ?? 0.78) : 1.0;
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
  fp = Config.ball?.freePhysics || {}
) {
  const speed = Math.max(0, Number(totalSpeed) || 0);
  if (speed <= 0.05) {
    return { totalDist: 0, firstBounceDist: 0, maxHeight: Config.ball?.radius ?? 0.11 };
  }
  const r = Config.ball?.radius ?? 0.11;
  const g = Math.abs(Config.physics?.gravity ?? 9.81);
  const airDrag = Math.max(0, fp.airDrag ?? 0.40);
  const rollFric = Math.max(0.2, fp.rollingFriction ?? 4.0);
  const rest = Math.max(0, Math.min(0.95, fp.groundRestitution ?? 0.62));
  const bounceFric = Math.max(0.2, Math.min(1.0, fp.groundBounceFriction ?? 0.84));
  const stopVy = fp.bounceStopVy ?? 0.38;
  const stopSpeed = fp.stopSpeed ?? 0.08;

  const clampedElev = Math.max(0, Math.min(Math.PI * 0.48, Number(elevRad) || 0));
  let x = 0;
  let y = r;
  let vx = speed * Math.cos(clampedElev);
  let vy = speed * Math.sin(clampedElev);
  let firstBounceDist = 0;
  let maxHeight = r;
  const dt = 1 / 60;
  const dragStep = Math.exp(-airDrag * dt);

  for (let i = 0; i < 600; i++) {
    vx *= dragStep;
    vy *= dragStep;
    vy -= g * dt;
    x += vx * dt;
    y += vy * dt;
    if (y > maxHeight) maxHeight = y;
    if (y <= r) {
      y = r;
      if (firstBounceDist === 0 && clampedElev > 0.02) {
        firstBounceDist = x;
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

  return { totalDist: x, firstBounceDist, maxHeight };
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
 * Computes deterministic Technique-assisted kick release heading:
 *   - Pass (A): selects the best teammate inside `passAssistConeDeg` minimizing
 *     J = 0.65 * (|dTheta| / cone) + 0.35 * (|dist - estDist| / max(8, estDist)),
 *     and interpolates alpha_ball = alpha_stick + alpha_fix(T) * wrap(alpha_target - alpha_stick).
 *   - Shoot (B): if raw stick direction is outside the inset opponent goal mouth by at most
 *     `shotAssistConeDeg`, pulls toward the nearest goal-mouth corner by alpha_fix(T).
 */
export function computeAssistedKickHeading({
  action,
  rawHeading,
  lockedHeading,
  kickerPos,
  totalSpeed,
  elevRad = 0,
  technique = Config.sport?.defaultTechnique ?? 3,
  teammates = [],
  targetGoal = null
}) {
  const pCfg = Config.player || {};
  const fix = computeAimAssistFixFactor(technique);
  const maxAnatomicalRad = (55 * Math.PI) / 180;
  const clampAnatomical = (h) => {
    const rel = wrapPlayerAngle(h - lockedHeading);
    return lockedHeading + Math.max(-maxAnatomicalRad, Math.min(maxAnatomicalRad, rel));
  };

  if (action === 'pass') {
    const coneDeg = Math.max(0, pCfg.passAssistConeDeg ?? 25);
    const coneRad = (coneDeg * Math.PI) / 180;
    const est = estimatePassDistance(totalSpeed, elevRad);
    const estDist = est.totalDist;

    if (coneRad <= 1e-4 || fix <= 1e-4 || !teammates || teammates.length === 0) {
      return { heading: rawHeading, angleRad: wrapPlayerAngle(rawHeading - lockedHeading), assisted: false, targetId: null, estDist };
    }

    const dScale = Math.max(8.0, estDist);
    let best = null;
    for (const tm of teammates) {
      const dx = (tm.x ?? tm.pos?.x ?? 0) - kickerPos.x;
      const dz = (tm.z ?? tm.pos?.z ?? 0) - kickerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 0.5) continue;
      const ang = Math.atan2(dx, dz);
      const errAng = Math.abs(wrapPlayerAngle(ang - rawHeading));
      if (errAng > coneRad) continue;

      const normAng = errAng / coneRad;
      const normDist = Math.abs(dist - estDist) / dScale;
      const cost = 0.65 * normAng + 0.35 * normDist;
      if (!best || cost < best.cost - 1e-6) {
        best = { id: tm.id ?? null, ang, cost };
      }
    }

    if (!best) {
      return { heading: rawHeading, angleRad: wrapPlayerAngle(rawHeading - lockedHeading), assisted: false, targetId: null, estDist };
    }

    const blended = rawHeading + fix * wrapPlayerAngle(best.ang - rawHeading);
    const finalHeading = clampAnatomical(blended);
    return {
      heading: finalHeading,
      angleRad: wrapPlayerAngle(finalHeading - lockedHeading),
      assisted: true,
      targetId: best.id,
      estDist
    };
  }

  // Shoot (B) assist toward opponent goal mouth
  const coneDeg = Math.max(0, pCfg.shotAssistConeDeg ?? 25);
  const coneRad = (coneDeg * Math.PI) / 180;
  if (coneRad <= 1e-4 || fix <= 1e-4 || !targetGoal) {
    return { heading: rawHeading, angleRad: wrapPlayerAngle(rawHeading - lockedHeading), assisted: false, targetId: null, estDist: 0 };
  }

  const goalX = targetGoal.x;
  const halfInnerW = Math.max(0.5, ((targetGoal.innerWidth ?? Config.goals?.innerWidth ?? 7.32) * 0.5) - 0.35);
  const angA = Math.atan2(goalX - kickerPos.x, -halfInnerW - kickerPos.z);
  const angB = Math.atan2(goalX - kickerPos.x,  halfInnerW - kickerPos.z);
  const span = wrapPlayerAngle(angB - angA);
  const mid = wrapPlayerAngle(angA + span * 0.5);
  const halfSpan = Math.abs(span) * 0.5;
  const offFromMid = wrapPlayerAngle(rawHeading - mid);

  // Already aimed cleanly inside the goal mouth -> preserve chosen corner
  if (Math.abs(offFromMid) <= halfSpan) {
    return { heading: rawHeading, angleRad: wrapPlayerAngle(rawHeading - lockedHeading), assisted: true, targetId: 'goal', estDist: 0 };
  }

  const outsideErr = Math.abs(offFromMid) - halfSpan;
  if (outsideErr > coneRad) {
    return { heading: rawHeading, angleRad: wrapPlayerAngle(rawHeading - lockedHeading), assisted: false, targetId: null, estDist: 0 };
  }

  // Clamp ideal target to the nearest goal-mouth corner and interpolate deterministically by Technique
  const idealHeading = wrapPlayerAngle(mid + Math.sign(offFromMid) * halfSpan);
  const blended = rawHeading + fix * wrapPlayerAngle(idealHeading - rawHeading);
  const finalHeading = clampAnatomical(blended);
  return {
    heading: finalHeading,
    angleRad: wrapPlayerAngle(finalHeading - lockedHeading),
    assisted: true,
    targetId: 'goal',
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
    const dirX = vx / vHoriz;
    const dirZ = vz / vHoriz;
    const vy = ballVel?.y || 0;
    const totalSpeed = Math.hypot(vHoriz, vy);
    const elevRad = Math.atan2(Math.max(0, vy), vHoriz);
    const stopDist = estimatePassDistance(totalSpeed, elevRad).totalDist;
    endX = bx + dirX * stopDist;
    endZ = bz + dirZ * stopDist;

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
 *   - Finds the two controllable teammates closest to the ball: if the closest is already
 *     controlled by the gamer, returns the 2nd closest; otherwise returns the 1st.
 */
export function selectManualSwitchPlayer(
  ballPos,
  controllableTeammates,
  {
    activePlayerId = null,
    teamHasBallControl = false
  } = {}
) {
  if (teamHasBallControl) return null;
  const list = controllableTeammates || [];
  if (list.length === 0) return null;

  const bx = ballPos?.x || 0;
  const bz = ballPos?.z || 0;
  const ranked = list
    .map((tm, idx) => {
      const px = tm.x ?? tm.pos?.x ?? 0;
      const pz = tm.z ?? tm.pos?.z ?? 0;
      return { tm, dist: Math.hypot(px - bx, pz - bz), idx };
    })
    .sort((a, b) => (a.dist - b.dist) || (a.idx - b.idx));

  const first = ranked[0].tm;
  if (first.id === activePlayerId && ranked.length >= 2) {
    return ranked[1].tm;
  }
  return first;
}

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
    this.lockedHeading = 0;
    this.aimAngleRad = 0;
    this.loftFactor = 0;          // 0 = low (concorde), 0.5 = mid (neutral), 1 = high (discorde)
    this.loftLabel = 'MID';
    this.pendingPossessionKick = null; // { action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, remaining }
    this.pendingFirstTouch = null; // { action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, remaining }
    this.juggleState = null;       // null | 'entering' | 'active' | 'exiting'
    this.lastSprintTapAge = Infinity;
    this.prevPass = false;
    this.prevShoot = false;
    this.prevSprint = false;
    this.lastKickSummary = null;
  }

  get suppressBallAutoControl() {
    return this.chargeMode === 'firstTouch' || this.pendingFirstTouch !== null;
  }

  reset() {
    this.stamina = 1.0;
    this.isExhausted = false;
    this.chargeAction = null;
    this.chargeMode = null;
    this.chargeLevel = 0.0;
    this.lockedHeading = this.mannequin.heading;
    this.aimAngleRad = 0;
    this.loftFactor = 0.25;
    this.loftLabel = 'LOW';
    this.pendingPossessionKick = null;
    this.pendingFirstTouch = null;
    this.juggleState = null;
    this.lastSprintTapAge = Infinity;
    this.prevPass = false;
    this.prevShoot = false;
    this.prevSprint = false;
    this.lastKickSummary = null;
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

  update(dt, input, hasBall, ball = null, kickContext = null) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const pCfg = Config.player;

    const currentPose = ctrl.currentPose;
    const activePoseName = ctrl.transition ? ctrl.transition.toPose : currentPose;
    const isGrounded =
      currentPose === 'groundBack' ||
      currentPose === 'groundFront' ||
      activePoseName === 'groundBack' ||
      activePoseName === 'groundFront';
    const isRunning = activePoseName === 'running' || activePoseName === 'runningBall';
    const isWalking = activePoseName === 'walking' || activePoseName === 'walkingBall';
    const isReleasing = ctrl.transition && (
      ctrl.transition.customCurve === 'releaseBall' ||
      ctrl.transition.customCurve === 'firstTouchKick' ||
      ctrl.transition.customCurve === 'firstTouchRunKick'
    );
    const maxTurnRate = getActiveMaxTurnRate(ctrl);

    const passPressed = Boolean(input.pass) && !this.prevPass;
    const shootPressed = Boolean(input.shoot) && !this.prevShoot;
    const sprintPressed = Boolean(input.sprint) && !this.prevSprint;
    const anyButtonPressed = passPressed || shootPressed || sprintPressed;
    this.prevPass = Boolean(input.pass);
    this.prevShoot = Boolean(input.shoot);
    this.prevSprint = Boolean(input.sprint);

    if (dt > 0 && Number.isFinite(this.lastSprintTapAge)) {
      this.lastSprintTapAge += dt;
    }

    // 1. Stamina update (drain during sprint R/Rb, recover during W/Wb or S/Sb)
    if (dt > 0) {
      if (isRunning) {
        const drainTable = pCfg.staminaDrainSeconds || [3.0, 4.5, 6.0, 8.0, 10.0];
        const drainSec = drainTable[Math.max(0, Math.min(drainTable.length - 1, m.stamina - 1))] ?? 6.0;
        this.stamina = Math.max(0, this.stamina - dt / drainSec);
        if (this.stamina <= 0.0001) {
          this.stamina = 0;
          this.isExhausted = true;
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
          const diff = wrapPlayerAngle(targetHeading - m.heading);
          const turnRate = Math.min(computePlayerTurnRate(0, true, m.agility), maxTurnRate);
          m.heading += Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt);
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

    // Tick down any short first-touch release grace window
    const ballProx = !hasBall ? this.#getFreeBallProximity(ball) : null;
    if (this.pendingFirstTouch) {
      this.pendingFirstTouch.remaining -= dt;
      if (hasBall || isGrounded || isReleasing || !ballProx || this.pendingFirstTouch.remaining <= 0) {
        this.pendingFirstTouch = null;
      } else if (
        !ctrl.isTransitioning() &&
        ballProx.horizDist <= (pCfg.firstTouchStrikeRange ?? 1.45) &&
        ballProx.height <= (pCfg.firstTouchMaxHeight ?? 1.35)
      ) {
        const pend = this.pendingFirstTouch;
        this.pendingFirstTouch = null;
        if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, pend, kickContext)) {
          return;
        }
      }
    }

    // 2. Kick / Pass charge & aim state machine (both in-possession and first-touch near a free ball)
    if (isGrounded || isReleasing) {
      this.chargeAction = null;
      this.chargeMode = null;
      this.chargeLevel = 0;
    } else if (hasBall) {
      this.pendingFirstTouch = null;
      // If we somehow gained possession mid-firstTouch charge, transition charge cleanly to possession mode
      if (this.chargeMode === 'firstTouch') {
        this.chargeMode = 'possession';
      }
      const wantsPass = Boolean(input.pass);
      const wantsShoot = Boolean(input.shoot);

      if (!this.chargeAction && (wantsPass || wantsShoot)) {
        this.chargeAction = wantsShoot ? 'shoot' : 'pass';
        this.chargeMode = 'possession';
        this.chargeLevel = 0;
        this.lockedHeading = m.heading;
        this.aimAngleRad = 0;
        this.loftFactor = 0.0;
        this.loftLabel = 'LOW';
      }

      if (this.chargeAction) {
        const stillHolding = this.chargeAction === 'pass' ? wantsPass : wantsShoot;
        this.#updateChargeAim(input);

        if (stillHolding) {
          const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.375);
          this.chargeLevel = Math.min(1.0, this.chargeLevel + dt / chargeDur);
          m.heading = this.lockedHeading;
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
      // Out of possession: check first-touch kick charge when free ball is within reach
      if (this.chargeMode === 'possession') {
        this.chargeAction = null;
        this.chargeMode = null;
        this.chargeLevel = 0;
      }

      const wantsPass = Boolean(input.pass);
      const wantsShoot = Boolean(input.shoot);
      const canFirstTouchPose = currentPose === 'standing' || currentPose === 'walking' || currentPose === 'running';
      const chargeRange = pCfg.firstTouchChargeRange ?? 2.6;
      const cancelRange = pCfg.firstTouchCancelRange ?? 3.4;
      const strikeRange = pCfg.firstTouchStrikeRange ?? 1.45;
      const autoFireRange = pCfg.firstTouchAutoFireRange ?? 0.68;
      const maxHeight = pCfg.firstTouchMaxHeight ?? 1.35;

      if (!this.chargeAction && (wantsPass || wantsShoot)) {
        if (
          canFirstTouchPose &&
          !ctrl.isTransitioning() &&
          ballProx &&
          ballProx.horizDist <= chargeRange &&
          ballProx.height <= maxHeight + 0.35
        ) {
          this.chargeAction = wantsShoot ? 'shoot' : 'pass';
          this.chargeMode = 'firstTouch';
          this.chargeLevel = 0;
          this.lockedHeading = m.heading;
          this.aimAngleRad = 0;
          this.loftFactor = 0.0;
          this.loftLabel = 'LOW';
        }
      }

      if (this.chargeAction && this.chargeMode === 'firstTouch') {
        if (!ballProx || ballProx.horizDist > cancelRange) {
          // Ball escaped out of reach while charging -> cancel cleanly
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
        } else {
          const stillHolding = this.chargeAction === 'pass' ? wantsPass : wantsShoot;
          this.#updateChargeAim(input);

          if (stillHolding) {
            const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.375);
            this.chargeLevel = Math.min(1.0, this.chargeLevel + dt / chargeDur);
            m.heading = this.lockedHeading;

            // Auto-fire first-touch kick if the ball arrives right at the player's foot while still holding
            if (
              !ctrl.isTransitioning() &&
              canFirstTouchPose &&
              ballProx.horizDist <= autoFireRange &&
              ballProx.height <= maxHeight
            ) {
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
              if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, snapshot, kickContext)) {
                return;
              }
            }
          } else {
            const snapshot = {
              action: this.chargeAction,
              charge: Math.max(0.08, this.chargeLevel),
              lockedHeading: this.lockedHeading,
              aimAngleRad: this.aimAngleRad,
              loftFactor: this.loftFactor,
              loftLabel: this.loftLabel
            };
            this.chargeAction = null;
            this.chargeMode = null;
            this.chargeLevel = 0;

            if (
              !ctrl.isTransitioning() &&
              canFirstTouchPose &&
              ballProx.horizDist <= strikeRange &&
              ballProx.height <= maxHeight
            ) {
              if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, snapshot, kickContext)) {
                return;
              }
            } else if (ballProx.horizDist <= chargeRange) {
              // Released slightly early while ball is still approaching -> buffer briefly
              this.pendingFirstTouch = {
                ...snapshot,
                remaining: pCfg.firstTouchReleaseBuffer ?? 0.28
              };
            }
          }
        }
      }
    }

    // 3. Locomotion & Steering
    if (isGrounded) {
      if (!ctrl.isTransitioning()) {
        if (currentPose === 'groundFront' && input.sprint && !this.isExhausted && ctrl.canTransitionTo('running')) {
          ctrl.requestPose('running');
        } else if (ctrl.canTransitionTo('standing')) {
          ctrl.requestPose('standing');
        }
      }
      return;
    }

    // While charging a kick, keep current heading & gait (do not turn mannequin with aim stick)
    if (this.chargeAction) {
      if (this.isExhausted && isRunning && !ctrl.isTransitioning()) {
        const fallback = hasBall ? 'walkingBall' : 'walking';
        if (ctrl.canTransitionTo(fallback)) ctrl.requestPose(fallback);
      }
      return;
    }

    if (input.hasMove) {
      if (maxTurnRate > 0) {
        const targetHeading = Math.atan2(input.moveX, input.moveZ);
        const diff = wrapPlayerAngle(targetHeading - m.heading);
        const modeIndex = isRunning ? 2 : isWalking ? 1 : 0;
        const turnRate = Math.min(computePlayerTurnRate(modeIndex, hasBall, m.agility), maxTurnRate);
        const turnStep = Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt);
        m.heading += turnStep;
      }

      const canSprint = input.sprint && !this.isExhausted;
      const desiredPose = canSprint
        ? (hasBall ? 'runningBall' : 'running')
        : (hasBall ? 'walkingBall' : 'walking');

      if (!ctrl.isTransitioning() && currentPose !== desiredPose && ctrl.canTransitionTo(desiredPose)) {
        ctrl.requestPose(desiredPose);
      }
    } else {
      const desiredPose = hasBall ? 'standingBall' : 'standing';
      if (!ctrl.isTransitioning() && currentPose !== desiredPose && ctrl.canTransitionTo(desiredPose)) {
        ctrl.requestPose(desiredPose);
      }
    }
  }

  #updateChargeAim(input) {
    const pCfg = Config.player;
    const maxAimRad = ((pCfg.maxKickAimAngleDeg ?? 45) * Math.PI) / 180;

    if (!input.hasMove) {
      this.aimAngleRad = 0;
      this.loftFactor = 0.35;
      this.loftLabel = 'MID';
      return;
    }

    // Decompose directional input into the locked mannequin heading frame:
    // forward = (sin h, cos h), left = (cos h, -sin h)
    const h = this.lockedHeading;
    const fwdX = Math.sin(h);
    const fwdZ = Math.cos(h);
    const leftX = Math.cos(h);
    const leftZ = -Math.sin(h);

    const uFwd = Math.max(-1, Math.min(1, input.moveX * fwdX + input.moveZ * fwdZ));
    const uLeft = Math.max(-1, Math.min(1, input.moveX * leftX + input.moveZ * leftZ));

    this.aimAngleRad = uLeft * maxAimRad;

    // Concorde (uFwd > 0): low driven; Neutral (uFwd ~ 0): medium; Discorde (uFwd < 0): high loft
    this.loftFactor = Math.max(0, Math.min(1, (1 - uFwd) * 0.5));
    if (uFwd > 0.35) {
      this.loftLabel = 'LOW';
    } else if (uFwd < -0.35) {
      this.loftLabel = 'HIGH';
    } else {
      this.loftLabel = 'MID';
    }
  }

  #computeKickParams(action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel, kickContext = null) {
    const m = this.mannequin;
    const pCfg = Config.player;
    const isShoot = action === 'shoot';

    let kickSpeedKey;
    let totalSpeed;
    if (isShoot) {
      kickSpeedKey = charge >= 0.45 ? 'H' : 'M';
      const maxTable = pCfg.shootMaxSpeedByStrength || [25.0, 27.5, 30.0, 32.5, 35.0];
      const maxShoot = maxTable[Math.max(0, Math.min(maxTable.length - 1, m.strength - 1))] ?? 30.0;
      totalSpeed = lerp(pCfg.shootMinSpeed ?? 10.0, maxShoot, charge);
    } else {
      kickSpeedKey = charge >= 0.60 ? 'M' : 'L';
      const maxPassLow = pCfg.passMaxSpeed ?? 22.0;
      const maxPassHigh = pCfg.passMaxSpeedHigh ?? 44.0;
      const maxPass = lerp(maxPassLow, maxPassHigh, Math.max(0, Math.min(1, loftFactor || 0)));
      totalSpeed = lerp(pCfg.passMinSpeed ?? 6.5, maxPass, charge);
    }

    const minElevDeg = isShoot ? 6 : 0;
    const maxElevDeg = isShoot ? 30 : 34;
    const elevDeg = lerp(minElevDeg, maxElevDeg, loftFactor * (0.35 + 0.65 * charge));
    const elevRad = (elevDeg * Math.PI) / 180;

    const rawHeading = lockedHeading + aimAngleRad;
    let launchHeading = rawHeading;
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
        technique: m.technique,
        teammates: kickContext.teammates || [],
        targetGoal: kickContext.targetGoal || null
      });
      launchHeading = assist.heading;
      finalAimAngleRad = assist.angleRad;
      assisted = assist.assisted;
      estDist = assist.estDist;
    }

    const horizSpeed = totalSpeed * Math.cos(elevRad);
    const vy = totalSpeed * Math.sin(elevRad);
    const vx = Math.sin(launchHeading) * horizSpeed;
    const vz = Math.cos(launchHeading) * horizSpeed;

    return {
      isShoot,
      kickSpeedKey,
      totalSpeed,
      elevRad,
      finalAimAngleRad,
      assisted,
      estDist,
      freeLaunchVelocity: { x: vx, y: vy, z: vz },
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
      runningBall: 'running'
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
      freeLaunchVelocity: params.freeLaunchVelocity
    });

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
      freeLaunchVelocity: params.freeLaunchVelocity
    });
    if (!started) return false;

    ball.captureForFirstTouch(m);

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
