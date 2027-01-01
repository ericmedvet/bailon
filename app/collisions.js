import { TWO_PI } from './math.js';
import { Config, REFERENCE_LEG_LENGTH } from './config.js';

function wrapAngleRad(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function getStrengthWeight(strength) {
  const s = Math.max(1, Math.min(5, Number(strength) || 3));
  return 0.6 + 0.2 * s; // 1★ -> 0.8, 3★ -> 1.2, 5★ -> 1.6
}

function classifyMannequinGait(mannequin) {
  const ctrl = mannequin.poseController;
  const poseName = ctrl.transition ? ctrl.transition.toPose : ctrl.currentPose;
  if (poseName === 'groundBack' || poseName === 'groundFront') return 'G';
  if (poseName === 'running' || poseName === 'runningCall' || poseName === 'runningBall') return 'R';
  if (
    poseName === 'jogging' ||
    poseName === 'joggingBall' ||
    poseName === 'joggingLeft' ||
    poseName === 'joggingRight' ||
    poseName === 'joggingBack'
  ) return 'J';
  if (
    poseName === 'walking' ||
    poseName === 'walkingBall' ||
    poseName === 'walkingLeft' ||
    poseName === 'walkingRight' ||
    poseName === 'walkingBack'
  ) return 'W';
  return 'S';
}

function computeBilliardHeadingDelta(heading, wallNormalX, wallNormalZ, share, maxDeflectRad) {
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  const dotN = fx * wallNormalX + fz * wallNormalZ;

  let targetX;
  let targetZ;
  if (dotN > 0.04) {
    // Classic billiard reflection against the linear tangent wall orthogonal to wallNormal
    targetX = fx - 2 * dotN * wallNormalX;
    targetZ = fz - 2 * dotN * wallNormalZ;
  } else {
    // Moving parallel to or slightly away from wall: deflect gently away from the contact normal
    const push = 0.55 * share;
    targetX = fx - push * wallNormalX;
    targetZ = fz - push * wallNormalZ;
  }

  const len = Math.hypot(targetX, targetZ);
  if (len < 1e-4) return 0;

  const targetHeading = Math.atan2(targetX / len, targetZ / len);
  // Scale deflection slightly by strength share (0.5 is equal strength -> ~1.0x full billiard bounce)
  const strengthScale = Math.max(0.45, Math.min(1.35, 0.35 + 1.3 * share));
  const rawDelta = wrapAngleRad(targetHeading - heading) * strengthScale;
  return Math.max(-maxDeflectRad, Math.min(maxDeflectRad, rawDelta));
}

function requestPoseIfIdle(mannequin, targetPose) {
  const ctrl = mannequin.poseController;
  if (!ctrl.isTransitioning() && ctrl.currentPose !== targetPose && ctrl.canTransitionTo(targetPose)) {
    return ctrl.requestPose(targetPose);
  }
  return false;
}

function hasBallPossession(mannequin) {
  const ctrl = mannequin.poseController;
  const poseName = ctrl.transition ? ctrl.transition.toPose : ctrl.currentPose;
  return Boolean(Config.poses[poseName]?.hasBall);
}

function getStopPoseFor(mannequin) {
  return hasBallPossession(mannequin) ? 'standingBall' : 'standing';
}

/**
 * Smooth proxy-volume collision resolver for mannequins (and later free ball impacts).
 * Keeps pose kinematics intact while applying root-level knockback, heading deflection,
 * and regime-appropriate pose transitions (S, GB, GF).
 */
export class CollisionEngine {
  constructor() {
    this.pairCooldowns = new Map();
    this.postImpactPairs = new Map(); // pairKey -> { elapsed, nx, nz }
    this.ballCooldowns = new Map();   // mannequinId -> remaining seconds
    this._velA = { x: 0, y: 0, z: 0 };
    this._velB = { x: 0, y: 0, z: 0 };
  }

  reset() {
    this.pairCooldowns.clear();
    this.postImpactPairs.clear();
    this.ballCooldowns.clear();
  }

  resolveMannequinCollisions(mannequins, dt) {
    if (dt > 0) {
      for (const [key, remaining] of this.pairCooldowns.entries()) {
        const next = remaining - dt;
        if (next <= 0) this.pairCooldowns.delete(key);
        else this.pairCooldowns.set(key, next);
      }
      for (const state of this.postImpactPairs.values()) {
        state.elapsed += dt;
      }
    }

    const events = [];
    for (let i = 0; i < mannequins.length; i++) {
      for (let j = i + 1; j < mannequins.length; j++) {
        const event = this.#resolvePair(mannequins[i], mannequins[j], dt);
        if (event) events.push(event);
      }
    }
    return events;
  }

  #resolvePair(a, b, dt) {
    if (!a.visible || !b.visible) return null;

    const idA = a.spawnConfig?.id || 'A';
    const idB = b.spawnConfig?.id || 'B';
    const pairKey = idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
    const postState = this.postImpactPairs.get(pairKey);

    // Fast broad-phase reject for distant pairs (keeps 22-player full-pitch checks O(1) in practice)
    if (!postState) {
      const roughDx = b.rootPosition.x - a.rootPosition.x;
      const roughDz = b.rootPosition.z - a.rootPosition.z;
      if (roughDx * roughDx + roughDz * roughDz > 9.0) return null;
    }

    const proxyA = a.getCollisionProxy();
    const proxyB = b.getCollisionProxy();

    // Vertical overlap check (so grounded / airborne bodies respect capsule height)
    if (proxyA.yMax < proxyB.yMin || proxyB.yMax < proxyA.yMin) return null;

    const wA = getStrengthWeight(a.strength);
    const wB = getStrengthWeight(b.strength);
    const wSum = wA + wB;
    const shareA = wB / wSum;
    const shareB = wA / wSum;

    const gaitA = classifyMannequinGait(a);
    const gaitB = classifyMannequinGait(b);

    let dx = proxyB.x - proxyA.x;
    let dz = proxyB.z - proxyA.z;
    let dist = Math.hypot(dx, dz);
    const minDist = proxyA.radius + proxyB.radius;
    const pen = minDist - dist;

    // Smooth post-impact clearance separation: after the brief physical clash window,
    // glide settled / stopping mannequins cleanly apart so no arms, legs, or feet remain overlapping.
    const cfg = Config.collisions;
    const bothSettled = (gaitA === 'S' || gaitA === 'G') && (gaitB === 'S' || gaitB === 'G');
    if (postState || bothSettled) {
      const clearResult = this.#applyPostImpactClearance(
        a, b, proxyA, proxyB, gaitA, gaitB, shareA, shareB, postState, dt
      );
      if (postState && clearResult.cleared && postState.elapsed >= (cfg.pairCooldown ?? 0.42)) {
        this.postImpactPairs.delete(pairKey);
      }
    }

    if (pen <= 0) return null;

    const vA = a.getHorizontalVelocity(this._velA);
    const vB = b.getHorizontalVelocity(this._velB);

    let nx, nz;
    if (dist > 1e-4) {
      nx = dx / dist;
      nz = dz / dist;
    } else {
      const rvx = vA.x - vB.x;
      const rvz = vA.z - vB.z;
      const rvLen = Math.hypot(rvx, rvz);
      if (rvLen > 1e-4) {
        nx = rvx / rvLen;
        nz = rvz / rvLen;
      } else {
        nx = 1;
        nz = 0;
      }
    }

    // Positional separation prevents torso interpenetration even during cooldown
    const sepA = pen * shareA;
    const sepB = pen * shareB;
    a.rootPosition.x -= nx * sepA;
    a.rootPosition.z -= nz * sepA;
    b.rootPosition.x += nx * sepB;
    b.rootPosition.z += nz * sepB;

    if (this.pairCooldowns.has(pairKey)) return null;
    if (gaitA === 'G' || gaitB === 'G') return null;

    // Closing speed along contact normal (positive means A and B are approaching each other)
    const vRelN = (vA.x - vB.x) * nx + (vA.z - vB.z) * nz;
    if (vRelN <= 0.08) return null;

    this.pairCooldowns.set(pairKey, cfg.pairCooldown ?? 0.42);
    this.postImpactPairs.set(pairKey, { elapsed: 0, nx, nz });

    const factorA = shareA * (0.75 + 0.25 * (wB / 1.2));
    const factorB = shareB * (0.75 + 0.25 * (wA / 1.2));

    const fAx = Math.sin(a.heading);
    const fAz = Math.cos(a.heading);
    const fBx = Math.sin(b.heading);
    const fBz = Math.cos(b.heading);
    const headingDot = Math.max(-1, Math.min(1, fAx * fBx + fAz * fBz));
    const incidenceDeg = (Math.acos(headingDot) * 180) / Math.PI;
    const maxDeflectRad = ((cfg.glancingMaxDeflectDeg ?? 55) * Math.PI) / 180;

    let regime = 'Contact';
    let outcomeA = gaitA;
    let outcomeB = gaitB;
    const hadBallA = hasBallPossession(a);
    const hadBallB = hasBallPossession(b);
    const falls = [];
    const computeFallIntensity = (otherWeight, selfWeight) => {
      const force = vRelN * (otherWeight / Math.max(0.4, selfWeight));
      return Math.max(0.20, Math.min(1.0, (force - 2.0) / 10.5));
    };

    // 1. Both Walking (W vs W): stop to S (or Sb if carrying ball) with clean separation recoil
    if (gaitA === 'W' && gaitB === 'W') {
      regime = 'W vs W -> Both Stop';
      const kb = Math.max(1.8, vRelN) * (cfg.walkStopKnockbackScale ?? 0.95);
      const crossA = fAx * nz - fAz * nx;
      const crossB = fBx * (-nz) - fBz * (-nx);
      const yawMax = cfg.walkStopYawMax ?? 0.24;
      const yawA = (crossA >= 0 ? -1 : 1) * yawMax * shareA;
      const yawB = (crossB >= 0 ? -1 : 1) * yawMax * shareB;

      a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, yawA);
      b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, yawB);
      const stopA = getStopPoseFor(a);
      const stopB = getStopPoseFor(b);
      if (requestPoseIfIdle(a, stopA)) outcomeA = hadBallA ? '->Sb (keeps)' : '->S';
      if (requestPoseIfIdle(b, stopB)) outcomeB = hadBallB ? '->Sb (keeps)' : '->S';
    }
    // 2. Both Running (R vs R)
    else if (gaitA === 'R' && gaitB === 'R') {
      if (incidenceDeg <= (cfg.shallowAngleMaxDeg ?? 45)) {
        regime = 'R vs R Glancing (Billiard)';
        const kb = vRelN * (cfg.knockbackScale ?? 0.78);
        const dHeadingA = computeBilliardHeadingDelta(a.heading, nx, nz, shareA, maxDeflectRad);
        const dHeadingB = computeBilliardHeadingDelta(b.heading, -nx, -nz, shareB, maxDeflectRad);
        a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, dHeadingA);
        b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, dHeadingB);
        outcomeA = `Deflect ${Math.round((dHeadingA * 180) / Math.PI)}°${hadBallA ? ' (keeps)' : ''}`;
        outcomeB = `Deflect ${Math.round((dHeadingB * 180) / Math.PI)}°${hadBallB ? ' (keeps)' : ''}`;
      } else if (incidenceDeg >= (cfg.headOnAngleMinDeg ?? 135)) {
        regime = 'R vs R Head-On -> Both GB';
        const kb = vRelN * 0.44;
        a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, 0);
        b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, 0);
        if (requestPoseIfIdle(a, 'groundBack')) {
          outcomeA = hadBallA ? '->GB (lost ball)' : '->GB';
          falls.push({ mannequin: a, fallPose: 'groundBack', intensity: computeFallIntensity(wB, wA) });
        }
        if (requestPoseIfIdle(b, 'groundBack')) {
          outcomeB = hadBallB ? '->GB (lost ball)' : '->GB';
          falls.push({ mannequin: b, fallPose: 'groundBack', intensity: computeFallIntensity(wA, wB) });
        }
      } else {
        // Intermediate oblique angle (45 deg < incidence < 135 deg)
        const strengthGap = a.strength - b.strength;
        const kb = vRelN * (cfg.knockbackScale ?? 0.78);
        if (Math.abs(strengthGap) >= 2) {
          regime = 'R vs R Oblique (Strength Overpower)';
          const weaker = strengthGap > 0 ? b : a;
          const stronger = strengthGap > 0 ? a : b;
          const weakerHadBall = weaker === a ? hadBallA : hadBallB;
          const strongerHadBall = stronger === a ? hadBallA : hadBallB;
          const nStrongToWeakX = strengthGap > 0 ? nx : -nx;
          const nStrongToWeakZ = strengthGap > 0 ? nz : -nz;
          const fWeak = weaker.facing ?? weaker.heading ?? 0;
          const fWeakX = Math.sin(fWeak);
          const fWeakZ = Math.cos(fWeak);
          const hitFromBehind = fWeakX * nStrongToWeakX + fWeakZ * nStrongToWeakZ > 0.35;
          const fallPose = hitFromBehind ? 'groundFront' : 'groundBack';
          const dStrong = computeBilliardHeadingDelta(
            stronger.heading,
            nStrongToWeakX,
            nStrongToWeakZ,
            strengthGap > 0 ? shareA : shareB,
            maxDeflectRad * 0.7
          );
          a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, stronger === a ? dStrong : 0);
          b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, stronger === b ? dStrong : 0);
          if (requestPoseIfIdle(weaker, fallPose)) {
            const wStrong = stronger === a ? wA : wB;
            const wWeak = weaker === a ? wA : wB;
            falls.push({ mannequin: weaker, fallPose, intensity: computeFallIntensity(wStrong, wWeak) });
          }
          const fallCode = `${fallPose === 'groundFront' ? '->GF' : '->GB'}${weakerHadBall ? ' (lost ball)' : ''}`;
          const strongCode = `Deflect ${Math.round((dStrong * 180) / Math.PI)}°${strongerHadBall ? ' (keeps)' : ''}`;
          if (weaker === a) {
            outcomeA = fallCode;
            outcomeB = strongCode;
          } else {
            outcomeA = strongCode;
            outcomeB = fallCode;
          }
        } else {
          regime = 'R vs R Oblique Deflect';
          const dHeadingA = computeBilliardHeadingDelta(a.heading, nx, nz, shareA, maxDeflectRad);
          const dHeadingB = computeBilliardHeadingDelta(b.heading, -nx, -nz, shareB, maxDeflectRad);
          a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, dHeadingA);
          b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, dHeadingB);
          outcomeA = `Deflect ${Math.round((dHeadingA * 180) / Math.PI)}°${hadBallA ? ' (keeps)' : ''}`;
          outcomeB = `Deflect ${Math.round((dHeadingB * 180) / Math.PI)}°${hadBallB ? ' (keeps)' : ''}`;
        }
      }
    }
    // 2b. Both Jogging (J vs J): intermediate momentum (glancing deflect, head-on stops or overpowers on >=2★ gap)
    else if (gaitA === 'J' && gaitB === 'J') {
      if (incidenceDeg <= (cfg.shallowAngleMaxDeg ?? 45)) {
        regime = 'J vs J Glancing (Billiard)';
        const kb = vRelN * (cfg.knockbackScale ?? 0.78) * 0.85;
        const dHeadingA = computeBilliardHeadingDelta(a.heading, nx, nz, shareA, maxDeflectRad * 0.9);
        const dHeadingB = computeBilliardHeadingDelta(b.heading, -nx, -nz, shareB, maxDeflectRad * 0.9);
        a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, dHeadingA);
        b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, dHeadingB);
        outcomeA = `Deflect ${Math.round((dHeadingA * 180) / Math.PI)}°${hadBallA ? ' (keeps)' : ''}`;
        outcomeB = `Deflect ${Math.round((dHeadingB * 180) / Math.PI)}°${hadBallB ? ' (keeps)' : ''}`;
      } else if (incidenceDeg >= (cfg.headOnAngleMinDeg ?? 135)) {
        const strengthGap = a.strength - b.strength;
        const kb = vRelN * 0.55;
        a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, 0);
        b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, 0);
        if (Math.abs(strengthGap) >= 2) {
          regime = 'J vs J Head-On (Strength Overpower)';
          const weaker = strengthGap > 0 ? b : a;
          const stronger = strengthGap > 0 ? a : b;
          const weakerHadBall = weaker === a ? hadBallA : hadBallB;
          const strongerHadBall = stronger === a ? hadBallA : hadBallB;
          if (requestPoseIfIdle(weaker, 'groundBack')) {
            const wStrong = stronger === a ? wA : wB;
            const wWeak = weaker === a ? wA : wB;
            falls.push({ mannequin: weaker, fallPose: 'groundBack', intensity: computeFallIntensity(wStrong, wWeak) });
          }
          requestPoseIfIdle(stronger, getStopPoseFor(stronger));
          const weakCode = `->GB${weakerHadBall ? ' (lost ball)' : ''}`;
          const strongCode = strongerHadBall ? '->Sb (keeps)' : '->S';
          outcomeA = weaker === a ? weakCode : strongCode;
          outcomeB = weaker === b ? weakCode : strongCode;
        } else {
          regime = 'J vs J Head-On -> Both Stop';
          if (requestPoseIfIdle(a, getStopPoseFor(a))) outcomeA = hadBallA ? '->Sb (keeps)' : '->S';
          if (requestPoseIfIdle(b, getStopPoseFor(b))) outcomeB = hadBallB ? '->Sb (keeps)' : '->S';
        }
      } else {
        regime = 'J vs J Oblique Deflect';
        const kb = vRelN * (cfg.knockbackScale ?? 0.78) * 0.85;
        const dHeadingA = computeBilliardHeadingDelta(a.heading, nx, nz, shareA, maxDeflectRad * 0.85);
        const dHeadingB = computeBilliardHeadingDelta(b.heading, -nx, -nz, shareB, maxDeflectRad * 0.85);
        a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, dHeadingA);
        b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, dHeadingB);
        outcomeA = `Deflect ${Math.round((dHeadingA * 180) / Math.PI)}°${hadBallA ? ' (keeps)' : ''}`;
        outcomeB = `Deflect ${Math.round((dHeadingB * 180) / Math.PI)}°${hadBallB ? ' (keeps)' : ''}`;
      }
    }
    // 3. Asymmetric High/Medium Speed: R vs (J/W/S) or J vs (W/S)
    else if (gaitA === 'R' || gaitB === 'R' || gaitA === 'J' || gaitB === 'J') {
      const aIsFast = gaitA === 'R' || (gaitA === 'J' && gaitB !== 'R');
      const fast = aIsFast ? a : b;
      const slow = aIsFast ? b : a;
      const fastGait = aIsFast ? gaitA : gaitB;
      const slowGait = aIsFast ? gaitB : gaitA;
      const fastHadBall = aIsFast ? hadBallA : hadBallB;
      const slowHadBall = aIsFast ? hadBallB : hadBallA;
      const wFast = aIsFast ? wA : wB;
      const wSlow = aIsFast ? wB : wA;
      const factorFast = aIsFast ? factorA : factorB;
      const factorSlow = aIsFast ? factorB : factorA;
      const nX = aIsFast ? nx : -nx;
      const nZ = aIsFast ? nz : -nz;

      const fSlow = slow.facing ?? slow.heading ?? 0;
      const fSlowX = Math.sin(fSlow);
      const fSlowZ = Math.cos(fSlow);
      const hitFromBehind = fSlowX * nX + fSlowZ * nZ > 0.35;
      const impactScore = vRelN * (wFast / wSlow);
      const fallThreshold = cfg.asymmetricFallThreshold ?? 3.8;

      // Strong recoil on faster runner counteracts braking drift so it stops clear
      const fastRecoil = vRelN * 0.88 * Math.max(0.45, factorFast);
      fast.applyCollisionImpulse(-nX * fastRecoil, -nZ * fastRecoil, 0);
      requestPoseIfIdle(fast, getStopPoseFor(fast));
      const fastOutcome = fastHadBall ? '->Sb (keeps)' : '->S';

      let slowOutcome;
      if (impactScore >= fallThreshold) {
        const fallPose = hitFromBehind ? 'groundFront' : 'groundBack';
        regime = `${fastGait} vs ${slowGait} -> Target Falls (${fallPose === 'groundFront' ? 'GF' : 'GB'})`;
        slow.applyCollisionImpulse(nX * vRelN * 0.65 * factorSlow, nZ * vRelN * 0.65 * factorSlow, 0);
        if (requestPoseIfIdle(slow, fallPose)) {
          falls.push({ mannequin: slow, fallPose, intensity: computeFallIntensity(wFast, wSlow) });
        }
        slowOutcome = `${fallPose === 'groundFront' ? '->GF' : '->GB'}${slowHadBall ? ' (lost ball)' : ''}`;
      } else {
        regime = `${fastGait} vs ${slowGait} -> Target Holds`;
        slow.applyCollisionImpulse(nX * vRelN * 0.92 * factorSlow, nZ * vRelN * 0.92 * factorSlow, 0);
        const currSlowGait = classifyMannequinGait(slow);
        if (currSlowGait === 'W' || currSlowGait === 'J') {
          requestPoseIfIdle(slow, getStopPoseFor(slow));
          slowOutcome = slowHadBall ? '->Sb (keeps)' : '->S (holds)';
        } else {
          slowOutcome = slowHadBall ? 'Sb (keeps)' : 'S (holds)';
        }
      }

      if (aIsFast) {
        outcomeA = fastOutcome;
        outcomeB = slowOutcome;
      } else {
        outcomeA = slowOutcome;
        outcomeB = fastOutcome;
      }
    }
    // 4. Low-speed asymmetric: W vs S
    else {
      regime = 'W vs S -> Stop';
      const kb = Math.max(1.6, vRelN) * (cfg.walkStopKnockbackScale ?? 0.95);
      a.applyCollisionImpulse(-nx * kb * factorA, -nz * kb * factorA, 0);
      b.applyCollisionImpulse(nx * kb * factorB, nz * kb * factorB, 0);
      if (gaitA === 'W' && requestPoseIfIdle(a, getStopPoseFor(a))) {
        outcomeA = hadBallA ? '->Sb (keeps)' : '->S';
      }
      if (gaitB === 'W' && requestPoseIfIdle(b, getStopPoseFor(b))) {
        outcomeB = hadBallB ? '->Sb (keeps)' : '->S';
      }
    }

    // Build vocalization list for all involved mannequins:
    // fallen mannequins get longer two-note 'fall' vocalizations; non-fallen mannequins get short 'bump' grunts.
    const fallenSet = new Set(falls.map((f) => f.mannequin));
    const vocalizations = [...falls.map((f) => ({ ...f, kind: 'fall' }))];
    if (!fallenSet.has(a)) {
      const bumpIntA = Math.max(0.15, Math.min(0.85, (vRelN * (wB / Math.max(0.4, wA)) - 0.6) / 9.5));
      vocalizations.push({ mannequin: a, kind: 'bump', fallPose: 'groundBack', intensity: bumpIntA });
    }
    if (!fallenSet.has(b)) {
      const bumpIntB = Math.max(0.15, Math.min(0.85, (vRelN * (wA / Math.max(0.4, wB)) - 0.6) / 9.5));
      vocalizations.push({ mannequin: b, kind: 'bump', fallPose: 'groundBack', intensity: bumpIntB });
    }

    const speedA = Math.hypot(vA.x, vA.z);
    const speedB = Math.hypot(vB.x, vB.z);

    return {
      mannequinA: a,
      mannequinB: b,
      hadBallA,
      hadBallB,
      speedA,
      speedB,
      regime,
      incidenceDeg: Math.round(incidenceDeg),
      vRelN: Number(vRelN.toFixed(2)),
      outcomeA,
      outcomeB,
      falls,
      vocalizations
    };
  }

  #applyPostImpactClearance(a, b, proxyA, proxyB, gaitA, gaitB, shareA, shareB, postState, dt) {
    if (dt <= 0) return { cleared: false };
    const cfg = Config.collisions;
    const graceTime = cfg.clearanceGraceTime ?? 0.10;
    if (postState && postState.elapsed < graceTime) {
      return { cleared: false };
    }

    const cAx = proxyA.clearX ?? proxyA.x;
    const cAz = proxyA.clearZ ?? proxyA.z;
    const cBx = proxyB.clearX ?? proxyB.x;
    const cBz = proxyB.clearZ ?? proxyB.z;
    const rA = proxyA.clearanceRadius ?? (proxyA.radius + 0.15);
    const rB = proxyB.clearanceRadius ?? (proxyB.radius + 0.15);

    // Check exact live XZ AABB overlap when available (avoids over-pushing side-by-side grounded bodies)
    const aabbA = proxyA.aabb;
    const aabbB = proxyB.aabb;
    const margin = cfg.clearanceMargin ?? 0.04;
    let pen = 0;
    let sepNx = postState ? postState.nx : 1;
    let sepNz = postState ? postState.nz : 0;

    if (aabbA && aabbB) {
      const ox = Math.min(aabbA.maxX + margin, aabbB.maxX + margin) - Math.max(aabbA.minX, aabbB.minX);
      const oz = Math.min(aabbA.maxZ + margin, aabbB.maxZ + margin) - Math.max(aabbA.minZ, aabbB.minZ);
      if (ox > 0 && oz > 0) {
        // Push along the minimum penetration axis (or disk normal if nearly square)
        const dx = cBx - cAx;
        const dz = cBz - cAz;
        const dLen = Math.hypot(dx, dz);
        if (dLen > 1e-4) {
          sepNx = dx / dLen;
          sepNz = dz / dLen;
        }
        pen = Math.min(ox, oz);
      }
    } else {
      const dx = cBx - cAx;
      const dz = cBz - cAz;
      const dist = Math.hypot(dx, dz);
      if (dist < rA + rB) {
        pen = (rA + rB) - dist;
        if (dist > 1e-4) {
          sepNx = dx / dist;
          sepNz = dz / dist;
        }
      }
    }

    if (pen <= 0) return { cleared: true };

    // Do not push two active sprinters apart once they are moving cleanly away from each other
    if (gaitA === 'R' && gaitB === 'R') {
      const vA = a.getHorizontalVelocity(this._velA);
      const vB = b.getHorizontalVelocity(this._velB);
      const closing = (vA.x - vB.x) * sepNx + (vA.z - vB.z) * sepNz;
      if (closing < -1.0) return { cleared: false };
    }

    // If one mannequin is grounded and the other is upright, yield clearance primarily via the upright one
    let effShareA = shareA;
    let effShareB = shareB;
    if (gaitA === 'G' && gaitB !== 'G') {
      effShareA = 0.08;
      effShareB = 0.92;
    } else if (gaitB === 'G' && gaitA !== 'G') {
      effShareA = 0.92;
      effShareB = 0.08;
    }

    const gain = cfg.clearanceGain ?? 5.5;
    const maxSpeed = cfg.clearanceMaxSpeed ?? 2.6;
    const step = Math.min(pen, Math.min(maxSpeed, pen * gain + 0.35) * dt);

    a.rootPosition.x -= sepNx * step * effShareA;
    a.rootPosition.z -= sepNz * step * effShareA;
    b.rootPosition.x += sepNx * step * effShareB;
    b.rootPosition.z += sepNz * step * effShareB;

    return { cleared: false };
  }

  /**
   * Resolves collisions between a free-moving Ball and an array of mannequins.
   * Depending on relative arrival angle, speed, height, and mannequin Technique (1-5),
   * either transitions the mannequin to ball control (S->Sb, W->Wb, R->Rb) or produces
   * a heavily damped rebound off the mannequin's smooth vertical capsule proxy.
   */
  resolveBallMannequinCollisions(ball, mannequins, dt) {
    if (dt > 0) {
      for (const [id, remaining] of this.ballCooldowns.entries()) {
        const next = remaining - dt;
        if (next <= 0) this.ballCooldowns.delete(id);
        else this.ballCooldowns.set(id, next);
      }
    }

    if (!ball || !ball.enabled || ball.mode !== 'free') return [];

    const events = [];
    for (const m of mannequins) {
      if (ball.mode !== 'free') break;
      const event = this.#resolveBallWithMannequin(ball, m);
      if (event) events.push(event);
    }
    return events;
  }

  #resolveBallWithMannequin(ball, m) {
    if (!m.visible) return null;

    const id = m.spawnConfig?.id || 'M';
    if (ball.kickIgnoreTimer > 0 && ball.lastKickerId === id) return null;
    if (this.ballCooldowns.has(id)) return null;

    const proxy = m.getCollisionProxy();
    const bp = ball.freePosition;
    const bv = ball.freeVelocity;

    // Smooth vertical capsule axis from yBot to yTop
    const yBot = Math.min(proxy.radius, proxy.yMax * 0.5);
    const yTop = Math.max(yBot, proxy.yMax - proxy.radius);

    // Swept-segment closest point along prevFreePosition -> freePosition so fast short-range passes
    // (15–22 m/s, 0.35–0.70 m/frame) never tunnel through or skip past the receiver's capture envelope.
    let cx = bp.x;
    let cy = bp.y;
    let cz = bp.z;
    let tSwept = 1.0;
    if (ball.hasPrevFreePos && ball.prevFreePosition) {
      const p0 = ball.prevFreePosition;
      const sx = bp.x - p0.x;
      const sz = bp.z - p0.z;
      const segLenSq = sx * sx + sz * sz;
      if (segLenSq > 1e-6) {
        tSwept = Math.max(0, Math.min(1, ((proxy.x - p0.x) * sx + (proxy.z - p0.z) * sz) / segLenSq));
        cx = p0.x + sx * tSwept;
        cy = p0.y + (bp.y - p0.y) * tSwept;
        cz = p0.z + sz * tSwept;
      }
    }

    const closestY = Math.max(yBot, Math.min(yTop, cy));
    const dx = cx - proxy.x;
    const dy = cy - closestY;
    const dz = cz - proxy.z;
    const dist = Math.hypot(dx, dy, dz);
    const horizDist = Math.hypot(dx, dz);
    const cfg = Config.collisions;
    const reboundDist = proxy.radius + ball.radius;
    const controlDist = reboundDist + (cfg.ballControlReachExtra ?? 0.28);
    // Extra control reach (ballControlReachExtra) applies HORIZONTALLY only; vertically,
    // ball center must stay at or below the mannequin's exact live head height (proxy.yMax).
    const withinControlEnvelope = cy <= proxy.yMax && horizDist < controlDist;
    const withinReboundCapsule = dist < reboundDist;
    if (!withinControlEnvelope && !withinReboundCapsule) return null;

    const vM = m.getHorizontalVelocity(this._velA);
    const relVx = bv.x - vM.x;
    const relVy = bv.y;
    const relVz = bv.z - vM.z;

    let nx, ny, nz;
    if (dist > 1e-4) {
      nx = dx / dist;
      ny = dy / dist;
      nz = dz / dist;
    } else {
      const rLen = Math.hypot(relVx, relVy, relVz);
      if (rLen > 1e-4) {
        nx = -relVx / rLen;
        ny = -relVy / rLen;
        nz = -relVz / rLen;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }
    }

    const vRelDotN = relVx * nx + relVy * ny + relVz * nz;
    const ballHorizSpeed = Math.hypot(bv.x, bv.z);

    // Relative arrival angle alpha in [0, 180] deg wrt mannequin front (facing):
    // 0 deg = arriving straight into front, 90 deg = side, 180 deg = straight from behind
    const mFacing = m.facing ?? m.heading ?? 0;
    const fx = Math.sin(mFacing);
    const fz = Math.cos(mFacing);
    // Reject only when the ball is ALREADY behind the player's back and flying away (never reject
    // a pass that passed beside/in front of the receiver's feet or crossed the swept segment!).
    const fwdProj = dx * fx + dz * fz;
    const crossedMidStep = tSwept > 0.01 && tSwept < 0.99;
    const escapingBehind = vRelDotN > 0.25 && ballHorizSpeed > 0.8 && fwdProj < -0.35 && !crossedMidStep;
    if (escapingBehind) return null;

    const hRelLen = Math.hypot(relVx, relVz);
    let arrX, arrZ;
    if (hRelLen > 0.15) {
      arrX = -relVx / hRelLen;
      arrZ = -relVz / hRelLen;
    } else {
      const nHLen = Math.hypot(nx, nz);
      if (nHLen > 1e-4) {
        arrX = nx / nHLen;
        arrZ = nz / nHLen;
      } else {
        arrX = fx;
        arrZ = fz;
      }
    }
    const cosAlpha = Math.max(-1, Math.min(1, fx * arrX + fz * arrZ));
    const arrivalDeg = (Math.acos(cosAlpha) * 180) / Math.PI;
    const relSpeed = Math.hypot(relVx, relVy, relVz);
    const ballHeight = cy;
    const isHigh = ballHeight >= m.dimensions.hipHeight;

    const ctrl = m.poseController;
    const currentPose = ctrl.currentPose;
    const targetBallPoseMap = {
      standing: 'standingBall',
      walking: 'walkingBall',
      walkingLeft: 'standingBall',
      walkingRight: 'standingBall',
      walkingBack: 'standingBall',
      jogging: 'joggingBall',
      joggingLeft: 'standingBall',
      joggingRight: 'standingBall',
      joggingBack: 'standingBall',
      running: 'runningBall',
      runningCall: 'runningBall'
    };
    const isPromotingLocomotion =
      ctrl.isTransitioning() &&
      typeof ctrl.canPromoteLocomotionTransitionToBall === 'function' &&
      ctrl.canPromoteLocomotionTransitionToBall();
    const targetBallPose = !ctrl.isTransitioning()
      ? targetBallPoseMap[currentPose]
      : (isPromotingLocomotion ? targetBallPoseMap[ctrl.transition.toPose] : null);
    const canControlPose = isPromotingLocomotion
      ? Boolean(targetBallPose)
      : Boolean(targetBallPose && ctrl.canTransitionTo(targetBallPose));

    const frontalConeDeg = cfg.ballFrontalConeDeg ?? 65;
    const rearBlockDeg = cfg.ballRearBlockDeg ?? 150;
    const maxControlSpeed = isHigh
      ? (cfg.ballMaxControlSpeedHigh ?? 30.0)
      : (cfg.ballMaxControlSpeedLow ?? 25.0);
    const technique = Math.max(1, Math.min(5, Number(m.technique) || 3));
    const capacity = 0.24 + (technique - 1) * 0.17; // 1★: 0.24, 2★: 0.41, 3★: 0.58, 4★: 0.75, 5★: 0.92

    const angNorm = Math.max(0, Math.min(1, (arrivalDeg - frontalConeDeg) / Math.max(1, 180 - frontalConeDeg)));
    const spdNorm = Math.max(0, Math.min(1, (relSpeed - 6.0) / 22.0));
    const hNorm = Math.max(0, Math.min(1, (ballHeight - 0.15) / Math.max(0.6, m.dimensions.totalHeight - 0.25)));
    const difficulty = Math.max(0, Math.min(1, 0.45 * angNorm + 0.30 * spdNorm + 0.25 * hNorm));

    let controlled = false;
    let reason = '';

    if (!withinControlEnvelope) {
      controlled = false;
      reason = 'Above head height';
    } else if (!canControlPose) {
      controlled = false;
      reason = 'Pose cannot control';
    } else if (relSpeed > maxControlSpeed) {
      controlled = false;
      reason = `Too fast (${relSpeed.toFixed(1)} > ${maxControlSpeed} m/s)`;
    } else if (arrivalDeg <= frontalConeDeg) {
      controlled = true;
      reason = `Frontal cone (<=${frontalConeDeg}°)`;
    } else if (arrivalDeg > rearBlockDeg && isHigh) {
      controlled = false;
      reason = `Rear high (>${rearBlockDeg}° & high)`;
    } else if (difficulty <= capacity) {
      controlled = true;
      reason = `Tech ${technique}★ (${difficulty.toFixed(2)} <= ${capacity.toFixed(2)})`;
    } else {
      controlled = false;
      reason = `Tech ${technique}★ (${difficulty.toFixed(2)} > ${capacity.toFixed(2)})`;
    }

    if (controlled) {
      const descentDeg = bv.y < -0.15
        ? (Math.atan2(-bv.y, Math.max(1e-4, ballHorizSpeed)) * 180) / Math.PI
        : 0;
      const supportsSteep = !isPromotingLocomotion && Boolean(
        Config.transitions[`${currentPose}->${targetBallPose}`]?.variants?.highSteep
      );
      const isHighSteep = isHigh && descentDeg > 30 && supportsSteep;
      const variant = isHighSteep ? 'highSteep' : (isHigh ? 'high' : 'low');
      const variantCode = isHighSteep ? 'SHH' : (isHigh ? 'SH' : 'SL');
      if (isPromotingLocomotion) {
        ctrl.promoteLocomotionTransitionToBall();
      } else {
        ctrl.requestPose(targetBallPose, {
          variant,
          startAtContact: true
        });
      }
      const tr = ctrl.transition;
      const remainingDuration = tr ? Math.max(0.24, tr.duration - tr.elapsed) : 0.40;
      ball.captureByMannequin(m, { x: cx, y: cy, z: cz }, remainingDuration);
      return {
        type: 'ball',
        mannequin: m,
        controlled: true,
        reason,
        arrivalDeg: Math.round(arrivalDeg),
        relSpeed: Number(relSpeed.toFixed(1)),
        ballHeight: Number(ballHeight.toFixed(2)),
        difficulty: Number(difficulty.toFixed(2)),
        capacity: Number(capacity.toFixed(2)),
        targetPose: targetBallPose,
        variantCode
      };
    }

    // Physical damped rebound occurs on capsule contact (using swept segment so 35-45 m/s shots cannot tunnel)
    if (!withinReboundCapsule || vRelDotN > 0.15) return null;

    const pushOut = reboundDist - dist + 0.012;
    bp.x = cx + nx * pushOut;
    bp.y = Math.max(ball.radius, cy + ny * pushOut);
    bp.z = cz + nz * pushOut;

    const e = cfg.ballReboundRestitution ?? 0.30;
    const tangDamp = cfg.ballReboundTangentDamp ?? 0.72;
    const carry = cfg.ballReboundMannequinCarry ?? 0.28;

    const vN = Math.min(0, vRelDotN);
    const tVx = relVx - vN * nx;
    const tVy = relVy - vN * ny;
    const tVz = relVz - vN * nz;

    const outRelVx = tVx * tangDamp - e * vN * nx;
    const outRelVy = tVy * tangDamp - e * vN * ny + (ny > 0.45 ? 0.75 : 0);
    const outRelVz = tVz * tangDamp - e * vN * nz;

    bv.x = outRelVx + vM.x * carry;
    bv.y = outRelVy;
    bv.z = outRelVz + vM.z * carry;

    // Minimal physical reaction on the mannequin (subtle recoil and tiny yaw nudge)
    const wM = getStrengthWeight(m.strength);
    const recoilScale = (cfg.ballMannequinRecoil ?? 0.045) / wM;
    const kbX = Math.max(-0.40, Math.min(0.40, relVx * recoilScale));
    const kbZ = Math.max(-0.40, Math.min(0.40, relVz * recoilScale));
    const sideCross = fx * nz - fz * nx;
    const yawMax = cfg.ballMannequinYawMax ?? 0.06;
    const yawNudge = Math.max(-yawMax, Math.min(yawMax, sideCross * Math.min(1, relSpeed / 12) * yawMax));
    m.applyCollisionImpulse(kbX, kbZ, yawNudge);

    this.ballCooldowns.set(id, cfg.ballPairCooldown ?? 0.25);

    return {
      type: 'ball',
      mannequin: m,
      controlled: false,
      reason,
      arrivalDeg: Math.round(arrivalDeg),
      relSpeed: Number(relSpeed.toFixed(1)),
      ballHeight: Number(ballHeight.toFixed(2)),
      difficulty: Number(difficulty.toFixed(2)),
      capacity: Number(capacity.toFixed(2))
    };
  }
}

function collideSphereSegment(pos, vel, ballR, ax, ay, az, bx, by, bz, capR, restitution, fallbackNx = 1) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (abLenSq > 1e-8) {
    t = ((pos.x - ax) * abx + (pos.y - ay) * aby + (pos.z - az) * abz) / abLenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const cz = az + abz * t;
  const dx = pos.x - cx;
  const dy = pos.y - cy;
  const dz = pos.z - cz;
  const distSq = dx * dx + dy * dy + dz * dz;
  const minDist = ballR + capR;
  if (distSq >= minDist * minDist) return null;

  const dist = Math.sqrt(distSq);
  const nx = dist > 1e-6 ? dx / dist : fallbackNx;
  const ny = dist > 1e-6 ? dy / dist : 0;
  const nz = dist > 1e-6 ? dz / dist : 0;
  const push = minDist - dist;
  pos.x += nx * push;
  pos.y = Math.max(ballR, pos.y + ny * push);
  pos.z += nz * push;

  const vn = vel.x * nx + vel.y * ny + vel.z * nz;
  if (vn < 0) {
    const imp = (1 + restitution) * vn;
    vel.x -= imp * nx;
    vel.y -= imp * ny;
    vel.z -= imp * nz;
    return { hit: 'post', impactSpeed: -vn };
  }
  return null;
}

/**
 * Resolves 3D sphere collisions against both regulation goals' cylindrical posts/crossbars
 * (elastic rebound) and flat net planes (very low restitution + strong tangential damping).
 */
export function resolveBallGoalCollisions(
  pos,
  vel,
  ballR,
  fieldLength,
  goalCfg = Config.goals,
  goalSides = [-1, 1]
) {
  if (!goalCfg || !goalSides || goalSides.length === 0) return null;
  const halfL = fieldLength * 0.5;
  const halfW = (goalCfg.innerWidth ?? 7.32) * 0.5;
  const goalH = goalCfg.innerHeight ?? 2.44;
  const goalD = goalCfg.depth ?? 2.0;
  const postR = goalCfg.postRadius ?? 0.06;
  const postRest = goalCfg.postRestitution ?? 0.80;
  const netRest = goalCfg.netRestitution ?? 0.08;
  const netTang = goalCfg.netTangentialDamp ?? 0.25;
  const postZ = halfW + postR;
  const barY = goalH + postR;

  let strongestHit = null;
  const recordHit = (h) => {
    if (h && (!strongestHit || h.impactSpeed > strongestHit.impactSpeed)) {
      strongestHit = h;
    }
  };

  for (const side of goalSides) {
    const goalX = side * halfL;
    if (Math.abs(pos.x - side * (halfL + goalD * 0.5)) > goalD * 0.5 + 1.2) continue;
    if (Math.abs(pos.z) > postZ + ballR + 0.5 || pos.y > barY + ballR + 0.5) continue;

    // 1. Cylindrical posts & crossbar (3 capsules)
    recordHit(collideSphereSegment(pos, vel, ballR, goalX, 0, -postZ, goalX, barY, -postZ, postR, postRest, -side));
    recordHit(collideSphereSegment(pos, vel, ballR, goalX, 0,  postZ, goalX, barY,  postZ, postR, postRest, -side));
    recordHit(collideSphereSegment(pos, vel, ballR, goalX, barY, -postZ, goalX, barY, postZ, postR, postRest, -side));

    // 2. Flat net planes (back, left side, right side, top roof)
    const localX = side * pos.x - halfL;
    const inMouthZ = Math.abs(pos.z) <= halfW;
    const inMouthY = pos.y <= goalH;

    if (localX > postR && inMouthZ && inMouthY) {
      // Back net
      if (localX + ballR > goalD) {
        pos.x = side * (halfL + goalD - ballR);
        const vn = side * vel.x;
        if (vn > 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.x = -vel.x * netRest;
          vel.y *= netTang;
          vel.z *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
      // Left & right side nets (inside)
      if (Math.abs(pos.z) + ballR > halfW) {
        const sz = Math.sign(pos.z) || 1;
        pos.z = sz * (halfW - ballR);
        const vn = sz * vel.z;
        if (vn > 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.z = -vel.z * netRest;
          vel.x *= netTang;
          vel.y *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
      // Top roof net (inside)
      if (pos.y + ballR > goalH) {
        pos.y = goalH - ballR;
        if (vel.y > 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.y = -vel.y * netRest;
          vel.x *= netTang;
          vel.z *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
    } else if (localX > postR && localX < goalD + ballR) {
      // Exterior net planes so shots from behind/side cannot pass through the net
      if (Math.abs(pos.z) > halfW && Math.abs(pos.z) < halfW + ballR && inMouthY) {
        const sz = Math.sign(pos.z);
        pos.z = sz * (halfW + ballR);
        if (sz * vel.z < 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.z = -vel.z * netRest;
          vel.x *= netTang;
          vel.y *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
      if (pos.y > goalH && pos.y < goalH + ballR && inMouthZ) {
        pos.y = goalH + ballR;
        if (vel.y < 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.y = -vel.y * netRest;
          vel.x *= netTang;
          vel.z *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
      if (localX > goalD && localX < goalD + ballR && inMouthZ && inMouthY) {
        pos.x = side * (halfL + goalD + ballR);
        if (side * vel.x < 0) {
          const totalSpd = Math.hypot(vel.x, vel.y, vel.z);
          vel.x = -vel.x * netRest;
          vel.y *= netTang;
          vel.z *= netTang;
          recordHit({ hit: 'net', impactSpeed: totalSpd });
        }
      }
    }
  }

  return strongestHit;
}

/**
 * Resolves solid non-penetrating collisions between mannequin capsule proxies and
 * regulation goalposts + crossbar with gentle kinetic-energy restitution.
 *
 * Returns an array of `{ mannequin, hit: 'post' | 'crossbar', impactSpeed, position }` events.
 */
export function resolveMannequinGoalCollisions(
  mannequins,
  fieldLength,
  goalCfg = Config.goals,
  goalSides = [-1, 1]
) {
  if (!mannequins || mannequins.length === 0 || !goalCfg || !goalSides || goalSides.length === 0) {
    return [];
  }
  const halfL = fieldLength * 0.5;
  const halfW = (goalCfg.innerWidth ?? 7.32) * 0.5;
  const goalH = goalCfg.innerHeight ?? 2.44;
  const postR = goalCfg.postRadius ?? 0.06;
  const restitution = goalCfg.mannequinPostRestitution ?? 0.30;
  const postZ = halfW + postR;
  const barY = goalH + postR;

  const velBuf = { x: 0, y: 0, z: 0 };
  const events = [];

  for (const m of mannequins) {
    if (!m || m.visible === false) continue;
    const rp = m.rootPosition;

    let nearAnyGoal = false;
    for (const side of goalSides) {
      if (Math.abs(rp.x - side * halfL) <= 2.0 && Math.abs(rp.z) <= postZ + 2.0) {
        nearAnyGoal = true;
        break;
      }
    }
    if (!nearAnyGoal) continue;

    const proxy = m.getCollisionProxy();
    const minDist = proxy.radius + postR;
    const offX = proxy.x - rp.x;
    const offZ = proxy.z - rp.z;
    let pushed = false;

    const resolveCylinderContact = (cx, cz, hitKind, fallbackNx, hitY) => {
      const px = rp.x + offX;
      const pz = rp.z + offZ;
      const dx = px - cx;
      const dz = pz - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) return;

      const dist = Math.sqrt(distSq);
      const nx = dist > 1e-5 ? dx / dist : fallbackNx;
      const nz = dist > 1e-5 ? dz / dist : 0;
      const push = minDist - dist;

      // Exact positional separation: mannequin cannot penetrate or cross through the post/crossbar
      rp.x += nx * push;
      rp.z += nz * push;
      pushed = true;

      // Gentle kinetic-energy restitution along outward normal (prevents double-stacking)
      const v = m.getHorizontalVelocity(velBuf);
      const vn = v.x * nx + v.z * nz;
      if (vn < -0.08) {
        const vIn = -vn;
        const deltaKn = (1 + restitution) * vIn;
        m.applyCollisionImpulse(nx * deltaKn, nz * deltaKn, 0);
        events.push({
          mannequin: m,
          hit: hitKind,
          impactSpeed: vIn,
          position: { x: cx, y: hitY, z: cz }
        });
      }
    };

    for (const side of goalSides) {
      const goalX = side * halfL;
      if (Math.abs(rp.x - goalX) > 2.0 || Math.abs(rp.z) > postZ + 2.0) continue;

      // 1. Two vertical goalposts spanning [0, barY + postR]
      if (proxy.yMin <= barY + postR && proxy.yMax >= 0) {
        const hitY = Math.min(barY, Math.max(0.5, proxy.yMax * 0.55));
        resolveCylinderContact(goalX, -postZ, 'post', -side, hitY);
        resolveCylinderContact(goalX,  postZ, 'post', -side, hitY);
      }

      // 2. Horizontal crossbar segment at y = barY, z in [-postZ, +postZ]
      if (proxy.yMax > barY - postR && proxy.yMin < barY + postR) {
        const cz = Math.max(-postZ, Math.min(postZ, rp.z + offZ));
        resolveCylinderContact(goalX, cz, 'crossbar', -side, barY);
      }
    }

    if (pushed && typeof m.update === 'function') {
      m.update(0);
    }
  }

  return events;
}

/**
 * Pure-JS deterministic Standing Tackle contact & outcome resolver (zero Three.js/DOM dependencies;
 * headless-compatible). Evaluates two independent axes when a tackler's extended foot contacts
 * an opposing player (with or without the ball) during the standingTackle strike window:
 *
 *   Axis 1 (Ball outcome & Foul):
 *     - Off-ball opponent hit -> { outcome: 'miss', isFoul: true }
 *     - Ball carrier hit from behind (foot advancement sAdv < -0.15 m or rear approach > 130° with sAdv < 0.15 m)
 *       -> { outcome: 'miss', isFoul: true }
 *     - Legal frontal/side tackle -> deterministic score Q combining:
 *         * Foot advancement sAdv = (footWorld - targetPos) · targetForward (getting foot ahead of carrier),
 *         * Frontal approach factor,
 *         * Strength(tackler) - Technique(carrier),
 *         * Small natural-foot bonus (tackleSide === preferredFoot),
 *         * Sprint recklessness penalty (R > J > W/S).
 *       Bands: Q >= stealMinScore -> 'steal'; Q >= dislodgeMinScore -> 'dislodge'; else 'miss'
 *       (with reckless late side sprint -> isFoul = true).
 *
 *   Axis 2 (Physical Fall, decoupled from isFoul):
 *     - Driven purely by relative closing momentum, contact direction, and Strength(tackler) vs Strength(target).
 *       Produces clean falls without fouls AND light fouls without falls.
 */
export function resolveStandingTackleContact({
  tackler,
  target,
  targetHasBall = false,
  ballWorldPos = null,
  tackleSide = null,
  fromPose = 'walking'
}) {
  const tCfg = Config.tackle || {};
  const side = (tackleSide === 'left' || tackleSide === 'right')
    ? tackleSide
    : (tackler.preferredFoot || 'right');
  const sideSign = side === 'left' ? 1 : -1; // local +X = left, -X = right
  const legScale = tackler.hipHeight
    ? (tackler.hipHeight / REFERENCE_LEG_LENGTH)
    : 1.0;

  const th = tackler.facing ?? tackler.heading ?? 0;
  const sinH = Math.sin(th);
  const cosH = Math.cos(th);
  const fwdReach = (tCfg.footForwardReach ?? 0.68) * legScale;
  const latReach = (tCfg.footLateralReach ?? 0.30) * legScale * sideSign;

  // Extended tackling foot position in world space
  const footX = tackler.x + sinH * fwdReach + cosH * latReach;
  const footZ = tackler.z + cosH * fwdReach - sinH * latReach;

  const reachRadius = Math.max(0.4, tCfg.reachRadius ?? 0.92);
  const distBody = Math.hypot(footX - target.x, footZ - target.z);
  const distBall = (targetHasBall && ballWorldPos)
    ? Math.hypot(footX - ballWorldPos.x, footZ - ballWorldPos.z)
    : Infinity;

  if (Math.min(distBody, distBall) > reachRadius) {
    return null;
  }

  // Opponent facing unit vector
  const oh = target.facing ?? target.heading ?? 0;
  const oFwdX = Math.sin(oh);
  const oFwdZ = Math.cos(oh);

  // Advancement projection of the tackler's extended foot along the target's facing/running direction
  const sAdv = (footX - target.x) * oFwdX + (footZ - target.z) * oFwdZ;
  const advNorm = Math.max(0, Math.min(1, (sAdv + 0.25) / 1.10));

  // Approach angle alpha in [0, 180] deg (0 = straight frontal, 90 = side, 180 = straight behind)
  const dxOT = tackler.x - target.x;
  const dzOT = tackler.z - target.z;
  const distOT = Math.hypot(dxOT, dzOT);
  const approachDot = distOT > 1e-4
    ? Math.max(-1, Math.min(1, (dxOT * oFwdX + dzOT * oFwdZ) / distOT))
    : 0;
  const approachDeg = (Math.acos(approachDot) * 180) / Math.PI;
  const frontFactor = (approachDot + 1.0) * 0.5;

  // --- Axis 2: Independent physical fall (momentum, direction, Strength vs Strength) ---
  const nx = distOT > 1e-4 ? (-dxOT / distOT) : sinH;
  const nz = distOT > 1e-4 ? (-dzOT / distOT) : cosH;
  const tVx = tackler.vx ?? (sinH * (tackler.speed || 0));
  const tVz = tackler.vz ?? (cosH * (tackler.speed || 0));
  const oVx = target.vx ?? (oFwdX * (target.speed || 0));
  const oVz = target.vz ?? (oFwdZ * (target.speed || 0));
  const vClose = Math.max(0, (tVx - oVx) * nx + (tVz - oVz) * nz);
  const basePoseSpeed = Config.poses?.[fromPose]?.translationalSpeed ?? 1.5;
  const effClosing = Math.max(vClose, basePoseSpeed * 0.55);
  const strDiff = (tackler.strength ?? 3) - (target.strength ?? 3);
  const strengthFactor = Math.max(0.55, 1.0 + 0.16 * strDiff);
  const impactScore = (effClosing + 1.2) * strengthFactor;
  const fallThreshold = tCfg.fallImpactThreshold ?? 4.6;
  const hitFromBehind = approachDeg > 115;
  const fallPose = impactScore >= fallThreshold
    ? (hitFromBehind ? 'groundFront' : 'groundBack')
    : null;
  const knockbackSpeed = Math.max(1.2, Math.min(4.8, (1.4 + effClosing * 0.45) * strengthFactor));

  // --- Axis 1: Ball outcome (steal | dislodge | miss) & independent isFoul ---
  if (!targetHasBall) {
    // Off-ball fouls require genuine close body contact (decoupled from large ball reachRadius)
    // AND meaningful reckless impact (either a fall or brisk closing speed >= 2.6 m/s).
    const offBallBodyLimit = Math.min(reachRadius * 0.92, 0.72);
    if (distBody > offBallBodyLimit) return null;
    if (!fallPose && effClosing < 2.6) return null;
    return {
      outcome: 'miss',
      isFoul: true,
      fallPose,
      score: 0,
      sAdv,
      approachDeg,
      tackleSide: side,
      footWorld: { x: footX, z: footZ },
      knockbackDir: { x: nx, z: nz },
      knockbackSpeed,
      impactIntensity: Math.max(0.25, Math.min(1.0, (impactScore - 1.5) / 6.5))
    };
  }

  // Rear challenge clearly into carrier's heels/back -> foul!
  if (sAdv < -0.35 || (approachDeg > 148 && sAdv < 0.0)) {
    return {
      outcome: 'miss',
      isFoul: true,
      fallPose,
      score: 0,
      sAdv,
      approachDeg,
      tackleSide: side,
      footWorld: { x: footX, z: footZ },
      knockbackDir: { x: nx, z: nz },
      knockbackSpeed,
      impactIntensity: Math.max(0.25, Math.min(1.0, (impactScore - 1.5) / 6.5))
    };
  }

  const skillDelta = 0.085 * ((tackler.strength ?? 3) - (target.technique ?? 3));
  const natFootBonus = side === (tackler.preferredFoot || 'right') ? 0.05 : 0.0;
  const speedReckless = fromPose === 'running' ? -0.12 : fromPose === 'jogging' ? -0.04 : 0.0;
  const Q = 0.45 * advNorm + 0.30 * frontFactor + 0.25 + skillDelta + natFootBonus + speedReckless;

  const stealMin = tCfg.stealMinScore ?? 0.60;
  const dislodgeMin = tCfg.dislodgeMinScore ?? 0.30;

  let outcome;
  let isFoul = false;
  if (Q >= stealMin) {
    outcome = 'steal';
  } else if (Q >= dislodgeMin) {
    outcome = 'dislodge';
  } else {
    outcome = 'miss';
    isFoul = (fromPose === 'running' && approachDeg > 115);
  }

  // Goalkeeper protection: any standing tackle that knocks the opposing goalkeeper down is ALWAYS a foul
  if (target.isGk && fallPose) {
    isFoul = true;
    outcome = 'miss';
  }

  return {
    outcome,
    isFoul,
    fallPose,
    score: Q,
    sAdv,
    approachDeg,
    tackleSide: side,
    footWorld: { x: footX, z: footZ },
    knockbackDir: { x: nx, z: nz },
    knockbackSpeed,
    impactIntensity: Math.max(0.25, Math.min(1.0, (impactScore - 1.5) / 6.5))
  };
}

/**
 * Pure-JS deterministic Slide Tackle (TS) contact & outcome resolver (zero Three.js/DOM dependencies;
 * headless-compatible). Higher reach and higher risk/reward than Standing Tackle:
 *
 *   - Always uses tackler's preferredFoot with extended forward reach.
 *   - NEVER grants direct possession ('steal'): best clean outcome is 'dislodge', poking the ball
 *     gently forward along the tackler's slide heading so the tackler finds it nearby upon standing up.
 *   - Skill matchup uses Agility(tackler) vs Technique(carrier).
 *   - Carrier outcomes on contact:
 *       * 'dislodge': ball poked free along slide direction; carrier falls or slows down (Jb/Rb -> W).
 *       * 'evade':    skilled/well-timed carrier hops cleanly over the slide (HP on Sb/Wb/Jb/Rb), keeping ball.
 *       * 'miss':     foul (rear/late/off-ball/GK sweep) -> Free Kick / Penalty (+ fall or ST stumble).
 *   - Inverted fall physics (sweeping feet out from under the victim):
 *       * From behind (>= 130°) -> falls backward (GB / 'backward').
 *       * From front  (<= 50°)  -> pitches forward (GF / 'pushBack').
 *       * From left   (lat >= 0)-> swept sideways left (GF / 'sideLeft' = FSL).
 *       * From right  (lat < 0) -> swept sideways right (GF / 'sideRight' = FSR).
 */
export function resolveSlideTackleContact({
  tackler,
  target,
  targetHasBall = false,
  ballWorldPos = null,
  fromPose = 'running'
}) {
  const sCfg = Config.slideTackle || {};
  const side = tackler.preferredFoot === 'left' ? 'left' : 'right';
  const sideSign = side === 'left' ? 1 : -1;
  const legScale = tackler.hipHeight
    ? (tackler.hipHeight / REFERENCE_LEG_LENGTH)
    : 1.0;

  const th = tackler.facing ?? tackler.heading ?? 0;
  const sinH = Math.sin(th);
  const cosH = Math.cos(th);
  const fwdReach = (sCfg.footForwardReach ?? 1.08) * legScale;
  const latReach = (sCfg.footLateralReach ?? 0.18) * legScale * sideSign;

  // Extended sliding strong-foot world position
  const footX = tackler.x + sinH * fwdReach + cosH * latReach;
  const footZ = tackler.z + cosH * fwdReach - sinH * latReach;

  const reachRadius = Math.max(0.55, sCfg.reachRadius ?? 1.50);
  const distBody = Math.hypot(footX - target.x, footZ - target.z);
  const distBall = (targetHasBall && ballWorldPos)
    ? Math.hypot(footX - ballWorldPos.x, footZ - ballWorldPos.z)
    : Infinity;

  if (Math.min(distBody, distBall) > reachRadius) {
    return null;
  }

  // Victim facing & left basis vectors
  const oh = target.facing ?? target.heading ?? 0;
  const oFwdX = Math.sin(oh);
  const oFwdZ = Math.cos(oh);
  const oLeftX = Math.cos(oh);
  const oLeftZ = -Math.sin(oh);

  // Extended sliding foot advancement along victim's facing/running direction
  const sAdv = (footX - target.x) * oFwdX + (footZ - target.z) * oFwdZ;
  const advNorm = Math.max(0, Math.min(1, (sAdv + 0.25) / 1.15));

  // Approach vector from victim to tackler
  const dxOT = tackler.x - target.x;
  const dzOT = tackler.z - target.z;
  const distOT = Math.hypot(dxOT, dzOT);
  const approachDot = distOT > 1e-4
    ? Math.max(-1, Math.min(1, (dxOT * oFwdX + dzOT * oFwdZ) / distOT))
    : 0;
  const approachLat = distOT > 1e-4
    ? ((dxOT * oLeftX + dzOT * oLeftZ) / distOT)
    : 0;
  const approachDeg = (Math.acos(approachDot) * 180) / Math.PI;
  const frontFactor = (approachDot + 1.0) * 0.5;

  // --- Axis 2: Inverted slide-sweep physical fall (GB / GF / FSL / FSR / null) ---
  const nx = distOT > 1e-4 ? (-dxOT / distOT) : sinH;
  const nz = distOT > 1e-4 ? (-dzOT / distOT) : cosH;
  const tVx = tackler.vx ?? (sinH * (tackler.speed || 0));
  const tVz = tackler.vz ?? (cosH * (tackler.speed || 0));
  const oVx = target.vx ?? (oFwdX * (target.speed || 0));
  const oVz = target.vz ?? (oFwdZ * (target.speed || 0));
  const vClose = Math.max(0, (tVx - oVx) * nx + (tVz - oVz) * nz);
  const basePoseSpeed = Config.poses?.[fromPose]?.translationalSpeed ?? 4.0;
  const effClosing = Math.max(vClose, basePoseSpeed * 0.65);

  const agiTechDiff = (tackler.agility ?? 3) - (target.technique ?? 3);
  const sweepFactor = Math.max(0.60, 1.0 + 0.14 * agiTechDiff);
  const impactScore = (effClosing + 1.05) * sweepFactor;
  const fallThreshold = sCfg.fallImpactThreshold ?? 3.1;

  let fallPose = null;
  let fallVariant = null;
  if (impactScore >= fallThreshold && distBody <= reachRadius * 0.96) {
    if (approachDeg >= 130) {
      // Slide from behind -> legs swept forward -> victim falls backward (GB)
      fallPose = 'groundBack';
      fallVariant = 'backward';
    } else if (approachDeg <= 50) {
      // Slide from front -> legs swept backward -> victim pitches forward (GF)
      fallPose = 'groundFront';
      fallVariant = 'pushBack';
    } else if (approachLat >= 0) {
      // Slide from victim's left -> feet kicked right -> falls left with double rotation (FSL)
      fallPose = 'groundFront';
      fallVariant = 'sideLeft';
    } else {
      // Slide from victim's right -> feet kicked left -> falls right with double rotation (FSR)
      fallPose = 'groundFront';
      fallVariant = 'sideRight';
    }
  }

  const knockbackSpeed = Math.max(1.0, Math.min(4.2, (1.1 + effClosing * 0.35) * sweepFactor));
  const impactIntensity = Math.max(0.30, Math.min(1.0, (impactScore - 1.2) / 5.8));
  const pokeSpeed = (sCfg.pokeSpeedBase ?? 3.4) + (sCfg.pokeSpeedSlideBonus ?? 0.35) * Math.hypot(tVx, tVz);

  // --- Axis 1: Off-ball sweep -> Foul ---
  if (!targetHasBall) {
    const offBallBodyLimit = Math.min(reachRadius * 0.85, 0.78);
    if (distBody > offBallBodyLimit) return null;
    if (!fallPose && effClosing < 2.2) return null;
    return {
      outcome: 'miss',
      isFoul: true,
      evadeHop: false,
      fallPose,
      fallVariant,
      score: 0,
      sAdv,
      approachDeg,
      tackleSide: side,
      footWorld: { x: footX, z: footZ },
      slideDir: { x: sinH, z: cosH },
      pokeSpeed,
      knockbackDir: { x: nx, z: nz },
      knockbackSpeed,
      impactIntensity
    };
  }

  // Clear rear slide into carrier's heels/legs -> high-risk foul!
  if (sAdv < -0.22 || (approachDeg > 138 && sAdv < 0.08)) {
    return {
      outcome: 'miss',
      isFoul: true,
      evadeHop: false,
      fallPose,
      fallVariant,
      score: 0,
      sAdv,
      approachDeg,
      tackleSide: side,
      footWorld: { x: footX, z: footZ },
      slideDir: { x: sinH, z: cosH },
      pokeSpeed,
      knockbackDir: { x: nx, z: nz },
      knockbackSpeed,
      impactIntensity
    };
  }

  // Legal frontal/side slide quality Q (Agility for defender vs Technique for carrier)
  const skillDelta = 0.095 * ((tackler.agility ?? 3) - (target.technique ?? 3));
  const speedReckless = fromPose === 'running' ? -0.10 : fromPose === 'jogging' ? -0.03 : 0.0;
  const Q = 0.46 * advNorm + 0.30 * frontFactor + 0.22 + skillDelta + speedReckless;

  const dislodgeMin = sCfg.dislodgeMinScore ?? 0.34;
  let outcome;
  let isFoul = false;
  let evadeHop = false;

  if (Q >= dislodgeMin) {
    // Clean ball win: NEVER direct steal — pokes ball gently along tackler's slide heading
    outcome = 'dislodge';
  } else if ((fromPose === 'running' && approachDeg > 105) || (fallPose !== null && Q < 0.22)) {
    // Took out carrier without winning ball -> foul
    outcome = 'miss';
    isFoul = true;
  } else {
    // Carrier reads & hurdles cleanly over the sliding tackler (HP), keeping possession!
    outcome = 'evade';
    evadeHop = true;
    fallPose = null;
    fallVariant = null;
  }

  // Goalkeeper protection: any slide tackle knocking the opposing GK down is ALWAYS a foul
  if (target.isGk && fallPose) {
    isFoul = true;
    outcome = 'miss';
    evadeHop = false;
  }

  return {
    outcome,
    isFoul,
    evadeHop,
    fallPose,
    fallVariant,
    score: Q,
    sAdv,
    approachDeg,
    tackleSide: side,
    footWorld: { x: footX, z: footZ },
    slideDir: { x: sinH, z: cosH },
    pokeSpeed,
    knockbackDir: { x: nx, z: nz },
    knockbackSpeed,
    impactIntensity
  };
}

/**
 * Pure-JS deterministic foul evaluator for violent non-tackle mannequin-mannequin collisions
 * (zero Three.js/DOM dependencies; headless-compatible).
 *
 * Rules (opposing teams only):
 *   - 0 falls -> no foul (null).
 *   - 1 fall  -> foul committed by the standing player (awarded to the fallen player's team),
 *                UNLESS the standing player had ball possession (no foul).
 *   - 2 falls -> foul committed by the faster pre-impact player (awarded to the slower player's team;
 *                on exact speed tie, awarded to the ball carrier if any, else no foul).
 */
export function evaluateCollisionFoul(event, teamIdA, teamIdB) {
  if (!event || !teamIdA || !teamIdB || teamIdA === teamIdB) return null;
  const falls = event.falls || [];
  if (falls.length === 0) return null;

  const mA = event.mannequinA;
  const mB = event.mannequinB;
  if (!mA || !mB) return null;

  const aFell = falls.some((f) => f.mannequin === mA);
  const bFell = falls.some((f) => f.mannequin === mB);
  if (!aFell && !bFell) return null;

  const spotOf = (m) => ({
    x: m.rootPosition?.x ?? m.x ?? 0,
    z: m.rootPosition?.z ?? m.z ?? 0
  });

  const speedA = Number(event.speedA) || 0;
  const speedB = Number(event.speedB) || 0;
  const neitherHasBall = !event.hadBallA && !event.hadBallB;
  const cfg = Config.collisions || {};
  const offBallMinClose = cfg.offBallFoulMinClosingSpeed ?? 5.5;
  const offBallMinSpd = cfg.offBallFoulMinOffenderSpeed ?? 5.2;
  const offBallMinGap = cfg.offBallFoulMinSpeedGap ?? 2.0;

  // Off-ball non-tackle clashes require genuinely violent closing speed (suppressing accidental mid-speed bumps)
  if (neitherHasBall) {
    const closingSpd = Number.isFinite(event.vRelN) ? event.vRelN : Math.max(speedA, speedB);
    if (closingSpd < offBallMinClose) return null;
  }

  // Case 1: Only one player falls -> foul by the standing player unless the standing player had the ball
  if (aFell !== bFell) {
    const standingHadBall = aFell ? Boolean(event.hadBallB) : Boolean(event.hadBallA);
    if (standingHadBall) return null;

    const offenderSpeed = aFell ? speedB : speedA;
    const victimSpeed = aFell ? speedA : speedB;
    if (neitherHasBall && (offenderSpeed < offBallMinSpd || (offenderSpeed - victimSpeed) < offBallMinGap)) {
      return null;
    }

    const victim = aFell ? mA : mB;
    const offender = aFell ? mB : mA;
    const fouledTeam = aFell ? teamIdA : teamIdB;
    return {
      fouledTeam,
      victimMannequin: victim,
      offenderMannequin: offender,
      spot: spotOf(victim),
      reason: 'single fall'
    };
  }

  // Case 2: Both players fall -> foul by the faster pre-impact player
  const eps = 1e-3;
  if (neitherHasBall) {
    const maxSpd = Math.max(speedA, speedB);
    const spdDiff = Math.abs(speedA - speedB);
    if (maxSpd < offBallMinSpd + 0.5 || spdDiff < offBallMinGap + 0.3) {
      return null;
    }
  }

  let aIsOffender = null;
  if (speedA > speedB + eps) {
    aIsOffender = true;
  } else if (speedB > speedA + eps) {
    aIsOffender = false;
  } else if (Boolean(event.hadBallA) !== Boolean(event.hadBallB)) {
    // Exact speed tie: protect the ball carrier if one held the ball
    aIsOffender = !event.hadBallA;
  } else {
    return null;
  }

  const victim = aIsOffender ? mB : mA;
  const offender = aIsOffender ? mA : mB;
  const fouledTeam = aIsOffender ? teamIdB : teamIdA;
  const pA = spotOf(mA);
  const pB = spotOf(mB);
  return {
    fouledTeam,
    victimMannequin: victim,
    offenderMannequin: offender,
    spot: { x: (pA.x + pB.x) * 0.5, z: (pA.z + pB.z) * 0.5 },
    reason: `both fell (${Math.max(speedA, speedB).toFixed(1)} vs ${Math.min(speedA, speedB).toFixed(1)} m/s)`
  };
}
