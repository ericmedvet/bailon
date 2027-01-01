import {
  Config,
  computeBodyDimensions,
  computeJugglingAnchor,
  computeGkCurledBallLocalPos,
  computeGkHandBounceBallLocalPos,
  computeGkRiseKinematics,
  computeGkDiveHandLocalAtContact,
  REFERENCE_LEG_LENGTH
} from '../app/config.js';
import { DynamicPoseController } from '../app/poses.js';
import { TWO_PI, lerp, smoothstep } from '../app/math.js';

const MAX_PEN_DEPTH = 0.02; // meters
const MAX_PEN_DURATION = 0.10; // seconds

function qMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}
function qConj(q) { return [-q[0], -q[1], -q[2], q[3]]; }
function qAA(ax, ay, az, ang) { const h = ang * 0.5, s = Math.sin(h); return [ax * s, ay * s, az * s, Math.cos(h)]; }
function qYXZ(x, y, z) {
  const c1 = Math.cos(x / 2), s1 = Math.sin(x / 2), c2 = Math.cos(y / 2), s2 = Math.sin(y / 2), c3 = Math.cos(z / 2), s3 = Math.sin(z / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3
  ];
}
function qSlerp(a, b, t) {
  if (t <= 0) return [...a];
  if (t >= 1) return [...b];
  let [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (dot > 0.9995) {
    const r = [ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az), aw + t * (bw - aw)];
    const l = Math.hypot(...r);
    return r.map(v => v / l);
  }
  const th0 = Math.acos(Math.min(1, Math.max(-1, dot))), th = th0 * t;
  const s0 = Math.cos(th) - dot * Math.sin(th) / Math.sin(th0), s1 = Math.sin(th) / Math.sin(th0);
  return [s0 * ax + s1 * bx, s0 * ay + s1 * by, s0 * az + s1 * bz, s0 * aw + s1 * bw];
}
function vQ(v, q) {
  const [x, y, z] = v, [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx
  ];
}
function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

function buildPartBounds(d) {
  const mk = (bw, tw, h, bd, td = bd, bz = 0, tz = 0) => ({ bw: bw * 0.5, tw: tw * 0.5, hh: h * 0.5, bd: bd * 0.5, td: td * 0.5, bz, tz });
  const parts = {
    pelvis: mk(d.pelvisWidth, d.pelvisWidth, d.pelvisHeight, d.torsoDepth),
    chest: mk(d.chestBottomWidth, d.chestTopWidth, d.chestHeight, d.torsoDepth),
    head: mk(d.headRadius * 1.15, d.headRadius * 1.62, d.headRadius * 2.0, d.headRadius * 1.30, d.headRadius * 1.78, d.headRadius * 0.05, d.headRadius * 0.14)
  };
  for (const side of ['left', 'right']) {
    parts[`${side}UpperArm`] = mk(d.upperArmRadius * 1.45, d.upperArmRadius * 2.25, d.upperArmLength, d.upperArmRadius * 1.55, d.upperArmRadius * 2.35);
    parts[`${side}Forearm`] = mk(d.forearmRadius * 1.35, d.forearmRadius * 2.05, d.forearmLength, d.forearmRadius * 1.40, d.forearmRadius * 2.15);
    parts[`${side}Thigh`] = mk(d.thighRadius * 1.48, d.thighRadius * 2.20, d.thighLength, d.thighRadius * 1.55, d.thighRadius * 2.35);
    parts[`${side}Shin`] = mk(d.shinRadius * 1.22, d.shinRadius * 2.05, d.shinLength, d.shinRadius * 1.32, d.shinRadius * 2.20);
    parts[`${side}Foot`] = mk(d.footWidth, d.footWidth, d.footHeight, d.footLength);
  }
  return parts;
}

function evalFK(pose, d, partBounds) {
  const standH = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
  const pPos = [pose.pelvisOffsetX || 0, standH + (pose.pelvisOffsetY || 0), pose.pelvisOffsetZ || 0];
  const pQ = qYXZ(pose.pelvisPitch, pose.pelvisYaw || 0, pose.pelvisRoll || 0);
  const spine = add(pPos, vQ([0, d.pelvisHeight * 0.5, 0], pQ));
  const cQ = qMul(pQ, qYXZ(pose.chestPitch, pose.chestYaw || 0, pose.chestRoll || 0));
  const cPos = add(spine, vQ([0, d.chestHeight * 0.5, 0], cQ));
  const neck = add(cPos, vQ([0, d.chestHeight * 0.5 + d.neckLength * 0.5, 0], cQ));
  const hQ = qMul(cQ, qYXZ(pose.headPitch, pose.headYaw || 0, 0));
  const hPos = add(neck, vQ([0, d.headRadius + d.neckLength * 0.5, 0], hQ));

  const tf = {
    pelvis: { pos: pPos, q: pQ },
    chest: { pos: cPos, q: cQ },
    head: { pos: hPos, q: hQ }
  };

  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const sh = add(cPos, vQ([sign * d.shoulderOffset, d.chestHeight * 0.42, 0], cQ));
    const uQ = qMul(cQ, qYXZ(pose[`${side}ShoulderPitch`], pose[`${side}ShoulderYaw`] || 0, pose[`${side}ShoulderRoll`]));
    const uPos = add(sh, vQ([0, -d.upperArmLength * 0.5, 0], uQ));
    const elb = add(uPos, vQ([0, -d.upperArmLength * 0.5, 0], uQ));
    const fQ = qMul(uQ, qAA(1, 0, 0, -pose[`${side}ElbowPitch`]));
    const fPos = add(elb, vQ([0, -d.forearmLength * 0.5, 0], fQ));
    tf[`${side}UpperArm`] = { pos: uPos, q: uQ };
    tf[`${side}Forearm`] = { pos: fPos, q: fQ };

    const hip = add(pPos, vQ([sign * d.hipOffset, -d.pelvisHeight * 0.5, 0], pQ));
    const hipSwingYaw = pose[`${side}HipSwingYaw`] || 0;
    const hipYaw = pose[`${side}HipYaw`] || 0;
    const thLocal = (hipSwingYaw !== 0 || hipYaw !== 0)
      ? qMul(qMul(qAA(0, 1, 0, -hipSwingYaw), qYXZ(-pose[`${side}HipPitch`], 0, pose[`${side}HipRoll`])), qAA(0, 1, 0, hipSwingYaw + hipYaw))
      : qYXZ(-pose[`${side}HipPitch`], 0, pose[`${side}HipRoll`]);
    const thQ = qMul(pQ, thLocal);
    const thPos = add(hip, vQ([0, -d.thighLength * 0.5, 0], thQ));
    const knee = add(thPos, vQ([0, -d.thighLength * 0.5, 0], thQ));
    const shQ = qMul(thQ, qAA(1, 0, 0, pose[`${side}KneePitch`]));
    const shPos = add(knee, vQ([0, -d.shinLength * 0.5, 0], shQ));
    const ank = add(shPos, vQ([0, -d.shinLength * 0.5, 0], shQ));
    const artFt = qMul(shQ, qYXZ(-(pose[`${side}AnklePitch`] || 0), pose[`${side}AnkleYaw`] || 0, pose[`${side}AnkleRoll`] || 0));
    const flatBlend = pose[`${side}FlatFootBlend`] ?? pose.flatFootBlend ?? 0;
    const ftQ = qSlerp(artFt, [0, 0, 0, 1], flatBlend);
    const ftPos = add(ank, vQ([0, -d.footHeight * 0.5, d.footLength * 0.22], ftQ));
    tf[`${side}Thigh`] = { pos: thPos, q: thQ };
    tf[`${side}Shin`] = { pos: shPos, q: shQ };
    tf[`${side}Foot`] = { pos: ftPos, q: ftQ };
  }

  // Apply ground clearance lift identically to Mannequin.#enforceGroundClearance
  const tol = Config.physics.groundPenetrationTolerance ?? 0.02;
  let minY = Infinity;
  for (const [name, { pos, q }] of Object.entries(tf)) {
    const b = partBounds[name];
    const m10 = 2 * (q[0] * q[1] + q[3] * q[2]);
    const m11 = 1 - 2 * (q[0] * q[0] + q[2] * q[2]);
    const m12 = 2 * (q[1] * q[2] - q[3] * q[0]);
    const abs10 = Math.abs(m10), abs12 = Math.abs(m12);
    const botMinY = pos[1] - m11 * b.hh + m12 * b.bz - abs10 * b.bw - abs12 * b.bd;
    const topMinY = pos[1] + m11 * b.hh + m12 * b.tz - abs10 * b.tw - abs12 * b.td;
    minY = Math.min(minY, botMinY, topMinY);
  }
  if (minY < -tol) {
    const liftY = -tol - minY;
    for (const item of Object.values(tf)) item.pos[1] += liftY;
  }
  return tf;
}

function sphereFrustumPenetration(ballPos, ballR, partPos, partQ, b) {
  const local = vQ(sub(ballPos, partPos), qConj(partQ));
  const yC = Math.max(-b.hh, Math.min(b.hh, local[1]));
  const u = b.hh > 1e-6 ? (yC + b.hh) / (2 * b.hh) : 0.5;
  const hw = lerp(b.bw, b.tw, u);
  const hd = lerp(b.bd, b.td, u);
  const cz = lerp(b.bz, b.tz, u);
  const xC = Math.max(-hw, Math.min(hw, local[0]));
  const zC = Math.max(cz - hd, Math.min(cz + hd, local[2]));
  const dist = Math.hypot(local[0] - xC, local[1] - yC, local[2] - zC);
  return ballR - dist;
}

// Replicate exact Ball local-space evaluation (matching app/ball.js)
function evalPoseBallLocal(poseName, phase, d, prefFoot = 'right') {
  const params = Config.ball.dribble[poseName];
  if (!params) return null;
  const sign = prefFoot === 'left' ? 1 : -1;
  const footX = sign * d.hipOffset;
  const footZ = d.footLength * 0.72;
  const r = Config.ball.radius;
  const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;

  if (params.static) {
    return [footX, r, footZ + r + params.gap];
  }
  if (params.gkCurled) {
    const info = computeGkCurledBallLocalPos(d, params.lieSign ?? 1, phase);
    return [info.worldLocal.x, info.worldLocal.y, info.worldLocal.z];
  }
  if (params.gkHandBounce) {
    const hb = computeGkHandBounceBallLocalPos(d, phase);
    return [hb.x, hb.y, hb.z];
  }
  if (params.juggling) {
    const u = ((phase % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI;
    const parabola = 4 * u * (1 - u);
    const anchor = computeJugglingAnchor(d);
    const contactBallY = anchor.tapInstepTopY + r + (params.tapClearance ?? 0.015);
    const apexBallY = Math.max(contactBallY + 0.25 * legScale, d.hipHeight);
    return [footX, lerp(contactBallY, apexBallY, parabola), anchor.ballZ];
  }

  const poseCfg = Config.poses[poseName];
  const pelvisLean = poseCfg?.pelvisLean || 0;
  const maxHipPitch = (poseCfg?.thighForwardBias || 0) + (poseCfg?.thighSwingAmplitude || 0);
  const legForwardAngle = maxHipPitch - pelvisLean;
  const footYawZ = d.hipOffset * Math.sin(poseCfg?.pelvisYawAmplitude || 0);
  const contactFrontZ =
    footYawZ - (d.pelvisHeight * 0.5) * Math.sin(pelvisLean) +
    (d.thighLength + d.shinLength) * Math.sin(legForwardAngle) +
    d.footLength * 0.72 * Math.cos(legForwardAngle) +
    d.footHeight * 0.5 * Math.sin(Math.abs(legForwardAngle));

  const footPhaseOffset = prefFoot === 'left' ? Math.PI * 0.5 : Math.PI * 1.5;
  const alignedPhase = (phase - footPhaseOffset + TWO_PI) % TWO_PI;
  const cyclePos = ((alignedPhase / TWO_PI) * params.touchesPerCycle) % 1.0;
  const split = params.pushSplit ?? 0.18;
  let s, isPushing, outboundT;
  if (cyclePos < split) {
    outboundT = cyclePos / split;
    s = 1 - Math.pow(1 - outboundT, params.pushSharpness ?? 4.2);
    isPushing = true;
  } else {
    outboundT = 1;
    s = Math.pow(1 - (cyclePos - split) / (1 - split), params.returnSharpness ?? 1.1);
    isPushing = false;
  }
  const gap = lerp(params.minGap, params.maxGap * legScale, s);
  const bounce = isPushing ? params.peakHeight * Math.sin(Math.PI * outboundT) : 0;
  return [footX, r + bounce, contactFrontZ + r + gap];
}

function evalTransitionBallLocal(tr, d, prefFoot = 'right') {
  const sign = prefFoot === 'left' ? 1 : -1;
  const footX = sign * d.hipOffset;
  const footZ = d.footLength * 0.72;
  const r = Config.ball.radius;
  const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;

  if (tr.customCurve === 'firstTouchKick' || tr.customCurve === 'firstTouchRunKick') {
    const strikeLocal = [footX, r, footZ + r + 0.06];
    const approachDur = Math.max(0.05, tr.approachDuration || tr.windupDuration || 0.45);
    if (tr.elapsed < approachDur) {
      const dist = tr.transitionConfig?.approachDistance ?? 5.0;
      const inRad = tr.incomingAngleRad ?? 0;
      const arrival = [footX * 0.35 + dist * Math.sin(inRad), r, dist * Math.cos(inRad)];
      const u = Math.min(1, tr.elapsed / approachDur);
      const peakY = tr.heightConfig?.approachPeakY ?? 0.08;
      return [
        lerp(arrival[0], strikeLocal[0], u),
        Math.max(r, lerp(arrival[1], strikeLocal[1], u) + peakY * Math.sin(u * Math.PI)),
        lerp(arrival[2], strikeLocal[2], u)
      ];
    }
    return null; // ball launched away in world space
  }

  if (tr.customCurve === 'releaseBall') {
    const strikeLocal = [footX, r, footZ + r + 0.06];
    if (tr.elapsed < tr.windupDuration) {
      const fromLocal = evalPoseBallLocal(tr.fromPose, tr.fromPhase, d, prefFoot) || strikeLocal;
      const u = smoothstep(tr.windupDuration > 0 ? tr.elapsed / tr.windupDuration : 1);
      return [lerp(fromLocal[0], strikeLocal[0], u), lerp(fromLocal[1], strikeLocal[1], u), lerp(fromLocal[2], strikeLocal[2], u)];
    }
    return null;
  }

  const fromPhase = tr.customCurve === 'shiftGait' ? tr.livePhase : tr.fromPhase;
  const fromLocal = evalPoseBallLocal(tr.fromPose, fromPhase, d, prefFoot);
  const toPhase = (
    tr.customCurve === 'trapInMotion' ||
    tr.customCurve === 'shiftGait' ||
    (tr.customCurve === 'hurdleHop' && tr.toPose !== 'standingBall')
  ) ? tr.livePhase : tr.toPhase;
  const toLocal = evalPoseBallLocal(tr.toPose, toPhase, d, prefFoot);

  if (tr.customCurve === 'gkDive') {
    const p = tr.diveProfile;
    if (!p) return toLocal || null;
    const cp = computeGkDiveHandLocalAtContact(d, p);
    if (tr.elapsed < p.contactTime) {
      const u = Math.max(0, Math.min(1, tr.elapsed / Math.max(0.05, p.contactTime)));
      const sx = cp.x * 0.35;
      const sy = Math.max(r, lerp(r + 0.15, cp.y * 0.72, 0.5));
      const sz = cp.z + 6.5;
      return [
        lerp(sx, cp.x, u),
        Math.max(r, lerp(sy, cp.y, u) + 0.18 * Math.sin(u * Math.PI)),
        lerp(sz, cp.z, u)
      ];
    }
    if (p.outcome === 'parry') return null;
    if (!toLocal) return [cp.x, cp.y, cp.z];
    const uSettle = smoothstep(Math.max(0, Math.min(1, (tr.elapsed - p.contactTime) / Math.max(0.08, p.landTime - p.contactTime))));
    const clearZ = (p.isGroundSave ? 0.12 : 0.08) * Math.sin(uSettle * Math.PI);
    return [
      lerp(cp.x, toLocal[0], uSettle),
      Math.max(r, lerp(cp.y, toLocal[1], uSettle)),
      lerp(cp.z, toLocal[2], uSettle) + clearZ
    ];
  }

  if (tr.customCurve === 'gkDropBallToFeet' && fromLocal && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const dropStart = 0.24, hitTurf = 0.72;
    if (rawT <= dropStart) {
      const u = smoothstep(rawT / dropStart);
      return [lerp(fromLocal[0], toLocal[0], u * 0.35), lerp(fromLocal[1], fromLocal[1] - 0.14, u), lerp(fromLocal[2], toLocal[2], u * 0.45)];
    }
    if (rawT <= hitTurf) {
      const v = (rawT - dropStart) / (hitTurf - dropStart);
      return [lerp(fromLocal[0], toLocal[0], 0.35 + 0.65 * smoothstep(v)), lerp(fromLocal[1] - 0.14, r, v * v), lerp(fromLocal[2], toLocal[2], 0.45 + 0.55 * smoothstep(v))];
    }
    const w = (rawT - hitTurf) / Math.max(0.001, 1 - hitTurf);
    return [toLocal[0], r + 0.08 * Math.sin(w * Math.PI), toLocal[2]];
  }

  if (tr.customCurve === 'gkRiseFromCurled' && fromLocal && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const lieSign = Config.poses[tr.fromPose]?.lieSign ?? 1;
    const k = computeGkRiseKinematics(d, lieSign, prefFoot, rawT);
    return [k.ballWorld.x, k.ballWorld.y, k.ballWorld.z];
  }

  if (tr.customCurve === 'hurdleHop' && fromLocal && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const vCfg = tr.variantConfig || tr.transitionConfig || {};
    const mode = vCfg.mode || 'run';
    const peakY = Math.max(r + 0.25, (vCfg.ballPeakY ?? 0.75) * legScale);
    const landT = 0.86;
    if (mode === 'stand') {
      const scoopStart = 0.10, scoopEnd = 0.26;
      const releaseY = Math.min(peakY - 0.12, r + 0.24 * legScale);
      const launchZ = Math.max(fromLocal[2], toLocal[2]) + 0.20 * legScale;
      const peakZ = Math.max(fromLocal[2], toLocal[2]) + 0.30 * legScale;
      if (rawT <= scoopStart) return [...fromLocal];
      if (rawT <= scoopEnd) {
        const u = smoothstep((rawT - scoopStart) / (scoopEnd - scoopStart));
        return [lerp(fromLocal[0], toLocal[0], u), lerp(fromLocal[1], releaseY, Math.pow(u, 0.80)), lerp(fromLocal[2], launchZ, u)];
      }
      if (rawT <= landT) {
        const v = (rawT - scoopEnd) / (landT - scoopEnd);
        const baseY = lerp(releaseY, toLocal[1], v);
        const arcH = peakY - 0.5 * (releaseY + toLocal[1]);
        return [toLocal[0], baseY + arcH * 4 * v * (1 - v), lerp(launchZ, toLocal[2], smoothstep(v)) + (peakZ - 0.5 * (launchZ + toLocal[2])) * Math.sin(v * Math.PI)];
      }
      const w = (rawT - landT) / Math.max(0.001, 1 - landT);
      return [toLocal[0], toLocal[1] + 0.04 * legScale * Math.sin(w * Math.PI), toLocal[2]];
    }
    const launchT = 0.12;
    const startY = r + 0.04 * legScale;
    const startZ = Math.max(fromLocal[2], toLocal[2]) + 0.12 * legScale;
    const zClearExtra = (mode === 'run' ? 0.36 : 0.24) * legScale;
    const peakZ = Math.max(fromLocal[2], toLocal[2]) + zClearExtra;
    if (rawT <= launchT) {
      const u = rawT / launchT;
      return [lerp(fromLocal[0], toLocal[0], u * 0.25), lerp(fromLocal[1], startY, u), lerp(fromLocal[2], startZ, u)];
    }
    if (rawT <= landT) {
      const v = (rawT - launchT) / (landT - launchT);
      const baseY = lerp(startY, toLocal[1], v);
      const arcH = peakY - 0.5 * (startY + toLocal[1]);
      return [lerp(fromLocal[0], toLocal[0], 0.25 + 0.75 * smoothstep(v)), baseY + arcH * 4 * v * (1 - v), lerp(startZ, toLocal[2], smoothstep(v)) + (peakZ - 0.5 * (startZ + toLocal[2])) * Math.sin(v * Math.PI)];
    }
    const w = (rawT - landT) / Math.max(0.001, 1 - landT);
    return [toLocal[0], toLocal[1] + 0.035 * legScale * Math.sin(w * Math.PI), toLocal[2]];
  }

  if ((tr.customCurve === 'trapToStandingBall' || tr.customCurve === 'trapInMotion') && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const dist = tr.transitionConfig?.approachDistance ?? 5.0;
    const angleRad = tr.angleRad ?? 0;
    const hc = tr.heightConfig || {};
    const arrX = dist * Math.sin(angleRad), arrZ = dist * Math.cos(angleRad);
    if (tr.variant === 'high' || tr.variant === 'highSteep') {
      const isSteep = tr.variant === 'highSteep';
      const contactT = tr.contactT ?? 0.46;
      const arrY = isSteep
        ? d.totalHeight * 2.15
        : (typeof hc.heightMult === 'number' ? d.totalHeight * hc.heightMult : d.hipHeight * (hc.hipMult ?? 1.12));
      const arcH = isSteep ? 0.95 : (hc.arc ?? 0.55);
      const arrival = [isSteep ? arrX * 0.62 : arrX, Math.max(r, arrY), isSteep ? arrZ * 0.62 : arrZ];
      const chest = [
        0,
        d.hipHeight + d.pelvisHeight * (isSteep ? 0.52 : 0.65) + d.chestHeight * (isSteep ? 0.64 : 0.68),
        d.torsoDepth * 0.5 + r + (isSteep ? 0.08 : 0.05)
      ];
      const dropFwd = tr.toPose === 'runningBall' ? 0.56 : tr.toPose === 'joggingBall' ? 0.48 : (tr.toPose === 'walkingBall' && isSteep ? 0.40 : 0.24);
      const dropPt = [footX * 0.85, r, footZ + r + dropFwd * legScale];
      if (rawT <= contactT) {
        const u = rawT / Math.max(0.001, contactT);
        return [lerp(arrival[0], chest[0], u), lerp(arrival[1], chest[1], u) + arcH * Math.sin(u * Math.PI), lerp(arrival[2], chest[2], u)];
      }
      const dropEndT = contactT + Math.max(0.001, 1 - contactT) * 0.70;
      if (rawT <= dropEndT) {
        const v = (rawT - contactT) / (dropEndT - contactT);
        return [lerp(chest[0], dropPt[0], smoothstep(v)), lerp(chest[1], dropPt[1], v * v) + 0.18 * Math.sin(v * Math.PI), lerp(chest[2], dropPt[2], 1 - Math.pow(1 - v, 1.45))];
      }
      const w = (rawT - dropEndT) / Math.max(0.001, 1 - dropEndT);
      return [lerp(dropPt[0], toLocal[0], smoothstep(w)), r + 0.07 * Math.sin(w * Math.PI), lerp(dropPt[2], toLocal[2], smoothstep(w))];
    }
    const contactT = tr.contactT ?? 0.50;
    const arrival = [arrX, Math.max(r, d.hipHeight * (hc.hipMult ?? 0.38)), arrZ];
    const footContact = [footX, r + (hc.contactLift ?? 0.22) * legScale, footZ + r + 0.32 * legScale];
    if (rawT <= contactT) {
      const u = rawT / Math.max(0.001, contactT);
      return [lerp(arrival[0], footContact[0], u), lerp(arrival[1], footContact[1], u) + (hc.arc ?? 0.18) * Math.sin(u * Math.PI), lerp(arrival[2], footContact[2], u)];
    }
    const v = (rawT - contactT) / Math.max(0.001, 1 - contactT);
    const sV = smoothstep(v);
    return [lerp(footContact[0], toLocal[0], sV), lerp(footContact[1], toLocal[1], sV) + 0.05 * Math.sin(v * Math.PI), lerp(footContact[2], toLocal[2], sV)];
  }

  if (tr.customCurve === 'scoopToJuggle' && fromLocal && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const anchor = computeJugglingAnchor(d);
    const p1End = 0.36, scoopEnd = 0.68;
    if (rawT <= p1End) return [...fromLocal];
    const scoopLift = anchor.tapSoleY - 0.015;
    const releaseY = r + scoopLift + d.footHeight + 0.02;
    const releaseZ = Math.min(anchor.ballZ, fromLocal[2] + scoopLift);
    if (rawT <= scoopEnd) {
      const u = smoothstep((rawT - p1End) / (scoopEnd - p1End));
      return [lerp(fromLocal[0], toLocal[0], u), lerp(fromLocal[1], releaseY, Math.pow(u, 0.75)), lerp(fromLocal[2], releaseZ, u)];
    }
    const v = (rawT - scoopEnd) / Math.max(0.001, 1 - scoopEnd);
    const riseEase = 1 - Math.pow(1 - v, 2.0);
    return [toLocal[0], lerp(releaseY, toLocal[1], riseEase), lerp(releaseZ, toLocal[2], smoothstep(v))];
  }

  if (tr.customCurve === 'dropFromJuggle' && fromLocal && toLocal) {
    const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
    const hitTurfT = 0.38, settleT = 0.56;
    if (rawT <= hitTurfT) {
      const u = rawT / hitTurfT;
      return [lerp(fromLocal[0], toLocal[0], u * 0.7), lerp(fromLocal[1], r, u * u), lerp(fromLocal[2], toLocal[2], smoothstep(u) * 0.75)];
    }
    if (rawT <= settleT) {
      const v = (rawT - hitTurfT) / (settleT - hitTurfT);
      return [lerp(fromLocal[0], toLocal[0], 0.7 + 0.3 * v), r + 0.07 * Math.sin(v * Math.PI), lerp(fromLocal[2], toLocal[2], 0.75 + 0.25 * smoothstep(v))];
    }
    return [...toLocal];
  }

  if (fromLocal && toLocal) {
    const alpha = smoothstep(tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1);
    return [lerp(fromLocal[0], toLocal[0], alpha), lerp(fromLocal[1], toLocal[1], alpha), lerp(fromLocal[2], toLocal[2], alpha)];
  }
  return null;
}

function measureBallPenetration(label, duration, dt, stepFn, d, partBounds) {
  let maxPen = 0, maxPart = '', curStreak = 0, maxStreak = 0, worstStreakPart = '';
  const steps = Math.max(1, Math.ceil(duration / dt));
  for (let i = 0; i <= steps; i++) {
    const res = stepFn(i === 0 ? 0 : dt);
    if (!res || !res.ballLocal) {
      curStreak = 0;
      continue;
    }
    const tf = evalFK(res.pose, d, partBounds);
    let stepMaxPen = -Infinity, stepPart = '';
    for (const [name, { pos, q }] of Object.entries(tf)) {
      const pen = sphereFrustumPenetration(res.ballLocal, Config.ball.radius, pos, q, partBounds[name]);
      if (pen > stepMaxPen) { stepMaxPen = pen; stepPart = name; }
    }
    if (stepMaxPen > maxPen) { maxPen = stepMaxPen; maxPart = stepPart; }
    if (stepMaxPen > MAX_PEN_DEPTH) {
      curStreak += dt;
      if (curStreak > maxStreak) { maxStreak = curStreak; worstStreakPart = stepPart; }
    } else {
      curStreak = 0;
    }
  }
  const fail = maxStreak > MAX_PEN_DURATION;
  return { label, fail, maxPen, maxPart, maxStreak, worstStreakPart };
}

const failures = [];
let totalChecked = 0;

for (const { sz, prop } of [
  { sz: 'XS', prop: 'S' },
  { sz: 'S',  prop: 'S' },
  { sz: 'M',  prop: 'M' },
  { sz: 'L',  prop: 'L' },
  { sz: 'XL', prop: 'L' }
]) {
  const d = computeBodyDimensions({ totalHeight: sz, hipRatio: prop, shoulderWidth: prop, pelvisWidth: prop });
  const partBounds = buildPartBounds(d);
  const dt = 1 / 120;

  // 1. All ball-carrying steady poses (1 full cycle)
  for (const [poseName, cfg] of Object.entries(Config.poses)) {
    if (!cfg.hasBall) continue;
    const freq = cfg.stepFrequency || cfg.cycleFrequency || 1.0;
    const period = 1 / freq;
    const c = new DynamicPoseController(poseName);
    c.setBodyDimensions(d);
    c.setPreferredFoot('right');
    const r = measureBallPenetration(`[${sz}] Pose ${cfg.label}`, period, dt, (stepDt) => {
      const pose = c.update(stepDt);
      const ballLocal = evalPoseBallLocal(poseName, c.phase, d, 'right');
      return { pose, ballLocal };
    }, d, partBounds);
    totalChecked++;
    if (r.fail) failures.push(r);
  }

  // 2. All ball-involved transitions across all variants
  for (const [key, cfg] of Object.entries(Config.transitions)) {
    const [fromPose, toPose] = key.split('->');
    const involvesBall =
      Config.poses[fromPose]?.hasBall ||
      Config.poses[toPose]?.hasBall ||
      cfg.customCurve === 'firstTouchKick' ||
      cfg.customCurve === 'firstTouchRunKick';
    if (!involvesBall) continue;

    const optionSets = cfg.speeds && (cfg.customCurve === 'releaseBall' || cfg.customCurve === 'firstTouchKick' || cfg.customCurve === 'firstTouchRunKick')
      ? Object.keys(cfg.speeds).map((s) => ({ speed: s, kickSpeed: s, incomingSpeed: 'M', height: 'L', angle: 'center', incomingAngle: 'center', outgoingAngle: 'center' }))
      : cfg.variants
        ? Object.keys(cfg.variants).map((v) => ({ variant: v, height: v === 'high' ? 'HM' : 'LM', speed: 'M', angle: 'center' }))
        : [{}];

    for (const opts of optionSets) {
      const c = new DynamicPoseController(fromPose);
      c.setBodyDimensions(d);
      c.setPreferredFoot('right');
      c.update(0);
      c.requestPose(toPose, opts);
      const dur = c.transition.duration;
      const tag = opts.kickSpeed ? `(${opts.kickSpeed})` : opts.variant ? `(${opts.variant})` : '';
      let rootZ = 0;
      const isFallDrop = (cfg.customCurve === 'fallToGroundBack' || cfg.customCurve === 'fallToGroundFront') && Config.poses[fromPose]?.hasBall;
      const dropStart = isFallDrop ? evalPoseBallLocal(fromPose, c.transition.fromPhase, d, 'right') : null;
      const isFrontFall = cfg.customCurve === 'fallToGroundFront';
      const preSpeed = (Config.poses[fromPose]?.translationalSpeed || 0) * (d.hipHeight / REFERENCE_LEG_LENGTH);
      const isFootOnBallBack = !isFrontFall && fromPose === 'standingControlBall';
      const dropFwd = isFrontFall ? Math.max(5.2, preSpeed * 1.45) : Math.max(isFootOnBallBack ? 3.2 : 1.6, preSpeed * 0.72);
      const dropLat = -(isFrontFall ? 1.75 : (isFootOnBallBack ? 0.65 : 0.45)); // right preferred -> prefSign = -1
      const dropHoriz = Math.hypot(dropFwd, dropLat) || 1;
      const dropDur = isFrontFall ? 0.76 : 0.72;
      const dropDist = dropHoriz * dropDur * 0.85;
      const dropPeak = isFrontFall ? 0.10 : 0.05;

      const r = measureBallPenetration(`[${sz}] ${key}${tag}`, dur, dt, (stepDt) => {
        const pose = c.update(stepDt);
        rootZ += (pose.translationalSpeed || 0) * stepDt;
        if (isFallDrop && dropStart) {
          const el = c.isTransitioning() ? c.transition.elapsed : dur;
          if (el > dropDur) return { pose, ballLocal: null };
          const u = Math.min(1, el / dropDur);
          const dist = dropDist * (u + 0.06 * u * (1 - u));
          const worldX = dropStart[0] + (dropLat / dropHoriz) * dist;
          const worldZ = dropStart[2] + (dropFwd / dropHoriz) * dist;
          const baseY = lerp(dropStart[1], Config.ball.radius, Math.min(1, u / 0.35));
          const worldY = baseY + dropPeak * Math.sin(u * Math.PI);
          return { pose, ballLocal: [worldX, worldY, worldZ - rootZ] };
        }
        const ballLocal = c.isTransitioning()
          ? evalTransitionBallLocal(c.transition, d, 'right')
          : evalPoseBallLocal(c.currentPose, c.phase, d, 'right');
        return { pose, ballLocal };
      }, d, partBounds);
      totalChecked++;
      if (r.fail) failures.push(r);
    }
  }
}

console.log(`Checked ${totalChecked} ball pose/transition cases across XS/S/M/L/XL (threshold: pen > ${MAX_PEN_DEPTH}m for > ${MAX_PEN_DURATION}s)`);
if (failures.length === 0) {
  console.log('[PASS] ZERO ball-mannequin interpenetration violations!');
} else {
  console.log(`[FAIL] ${failures.length} violations found:`);
  for (const f of failures) {
    console.log(`  ${f.label.padEnd(42)} | maxPen=${(f.maxPen * 100).toFixed(1)}cm (${f.maxPart}) | streak=${f.maxStreak.toFixed(3)}s (${f.worstStreakPart})`);
  }
  process.exitCode = 1;
}
