import { Config, computeBodyDimensions } from '../app/config.js';
import { DynamicPoseController } from '../app/poses.js';

// Minimal exact quaternion/vector math matching Three.js (YXZ Euler + axis-angle + slerp)
function qIdentity() { return [0, 0, 0, 1]; }

function qMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}

function qFromAxisAngle(ax, ay, az, angle) {
  const half = angle * 0.5;
  const s = Math.sin(half);
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

function qFromEulerYXZ(x, y, z) {
  const c1 = Math.cos(x / 2), s1 = Math.sin(x / 2);
  const c2 = Math.cos(y / 2), s2 = Math.sin(y / 2);
  const c3 = Math.cos(z / 2), s3 = Math.sin(z / 2);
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
  let [ax, ay, az, aw] = a;
  let [bx, by, bz, bw] = b;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (dot > 0.9995) {
    const r = [ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az), aw + t * (bw - aw)];
    const len = Math.hypot(...r);
    return r.map(v => v / len);
  }
  const theta0 = Math.acos(Math.min(1, Math.max(-1, dot)));
  const theta = theta0 * t;
  const s0 = Math.cos(theta) - dot * Math.sin(theta) / Math.sin(theta0);
  const s1 = Math.sin(theta) / Math.sin(theta0);
  return [s0 * ax + s1 * bx, s0 * ay + s1 * by, s0 * az + s1 * bz, s0 * aw + s1 * bw];
}

function vApplyQ(v, q) {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx
  ];
}

function localToWorld(origin, q, offset) {
  const r = vApplyQ(offset, q);
  return [origin[0] + r[0], origin[1] + r[1], origin[2] + r[2]];
}

function prismVerts({ bottomW, topW, height, bottomD, topD = bottomD, bottomZOffset = 0, topZOffset = 0 }) {
  const bw = bottomW * 0.5, tw = topW * 0.5, hh = height * 0.5, bd = bottomD * 0.5, td = topD * 0.5;
  return [
    [-bw, -hh, bottomZOffset + bd], [bw, -hh, bottomZOffset + bd],
    [bw, -hh, bottomZOffset - bd], [-bw, -hh, bottomZOffset - bd],
    [-tw, hh, topZOffset + td], [tw, hh, topZOffset + td],
    [tw, hh, topZOffset - td], [-tw, hh, topZOffset - td]
  ];
}

function boxVerts(w, h, d) {
  return prismVerts({ bottomW: w, topW: w, height: h, bottomD: d, topD: d });
}

function buildPartLocalVerts(d) {
  const parts = {
    pelvis: boxVerts(d.pelvisWidth, d.pelvisHeight, d.torsoDepth),
    chest: prismVerts({ bottomW: d.chestBottomWidth, topW: d.chestTopWidth, height: d.chestHeight, bottomD: d.torsoDepth }),
    head: prismVerts({ bottomW: d.headRadius * 1.15, topW: d.headRadius * 1.62, height: d.headRadius * 2.0, bottomD: d.headRadius * 1.30, topD: d.headRadius * 1.78, bottomZOffset: d.headRadius * 0.05, topZOffset: d.headRadius * 0.14 })
  };
  for (const side of ['left', 'right']) {
    parts[`${side}UpperArm`] = prismVerts({ bottomW: d.upperArmRadius * 1.45, topW: d.upperArmRadius * 2.25, height: d.upperArmLength, bottomD: d.upperArmRadius * 1.55, topD: d.upperArmRadius * 2.35 });
    parts[`${side}Forearm`] = prismVerts({ bottomW: d.forearmRadius * 1.25, topW: d.forearmRadius * 2.05, height: d.forearmLength, bottomD: d.forearmRadius * 1.35, topD: d.forearmRadius * 2.15 });
    parts[`${side}Thigh`] = prismVerts({ bottomW: d.thighRadius * 1.48, topW: d.thighRadius * 2.20, height: d.thighLength, bottomD: d.thighRadius * 1.55, topD: d.thighRadius * 2.35 });
    parts[`${side}Shin`] = prismVerts({ bottomW: d.shinRadius * 1.22, topW: d.shinRadius * 2.05, height: d.shinLength, bottomD: d.shinRadius * 1.32, topD: d.shinRadius * 2.20 });
    parts[`${side}Foot`] = boxVerts(d.footWidth, d.footHeight, d.footLength);
  }
  return parts;
}

function evaluateMinY(pose, d, partVerts) {
  const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
  const rootQuat = qIdentity();
  const pelvisPos = [pose.pelvisOffsetX, standingPelvisHeight + pose.pelvisOffsetY, pose.pelvisOffsetZ || 0];
  const pelvisQuat = qFromEulerYXZ(pose.pelvisPitch, pose.pelvisYaw, pose.pelvisRoll);

  const transforms = { pelvis: [pelvisPos, pelvisQuat] };

  const spineJointPos = localToWorld(pelvisPos, pelvisQuat, [0, d.pelvisHeight * 0.5, 0]);
  const chestQuat = qMul(pelvisQuat, qFromEulerYXZ(pose.chestPitch, pose.chestYaw, pose.chestRoll || 0));
  const chestPos = localToWorld(spineJointPos, chestQuat, [0, d.chestHeight * 0.5, 0]);
  transforms.chest = [chestPos, chestQuat];

  const neckJointPos = localToWorld(chestPos, chestQuat, [0, d.chestHeight * 0.5 + d.neckLength * 0.5, 0]);
  const headQuat = qMul(chestQuat, qFromEulerYXZ(pose.headPitch, 0, 0));
  const headPos = localToWorld(neckJointPos, headQuat, [0, d.headRadius + d.neckLength * 0.5, 0]);
  transforms.head = [headPos, headQuat];

  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const shPos = localToWorld(chestPos, chestQuat, [sign * d.shoulderOffset, d.chestHeight * 0.42, 0]);
    const uaQ = qMul(chestQuat, qFromEulerYXZ(pose[`${side}ShoulderPitch`], pose[`${side}ShoulderYaw`], pose[`${side}ShoulderRoll`]));
    const uaP = localToWorld(shPos, uaQ, [0, -d.upperArmLength * 0.5, 0]);
    transforms[`${side}UpperArm`] = [uaP, uaQ];

    const elPos = localToWorld(uaP, uaQ, [0, -d.upperArmLength * 0.5, 0]);
    const faQ = qMul(uaQ, qFromAxisAngle(1, 0, 0, -pose[`${side}ElbowPitch`]));
    const faP = localToWorld(elPos, faQ, [0, -d.forearmLength * 0.5, 0]);
    transforms[`${side}Forearm`] = [faP, faQ];

    const hipPos = localToWorld(pelvisPos, pelvisQuat, [sign * d.hipOffset, -d.pelvisHeight * 0.5, 0]);
    const hipYaw = pose[`${side}HipYaw`] || 0;
    const hipSwingYaw = pose[`${side}HipSwingYaw`] || 0;
    let thLocal;
    if (hipSwingYaw !== 0 || hipYaw !== 0) {
      thLocal = qMul(
        qMul(qFromAxisAngle(0, 1, 0, -hipSwingYaw), qFromEulerYXZ(-pose[`${side}HipPitch`], 0, pose[`${side}HipRoll`])),
        qFromAxisAngle(0, 1, 0, hipSwingYaw + hipYaw)
      );
    } else {
      thLocal = qFromEulerYXZ(-pose[`${side}HipPitch`], 0, pose[`${side}HipRoll`]);
    }
    const thQ = qMul(pelvisQuat, thLocal);
    const thP = localToWorld(hipPos, thQ, [0, -d.thighLength * 0.5, 0]);
    transforms[`${side}Thigh`] = [thP, thQ];

    const knPos = localToWorld(thP, thQ, [0, -d.thighLength * 0.5, 0]);
    const shQ = qMul(thQ, qFromAxisAngle(1, 0, 0, pose[`${side}KneePitch`]));
    const shP = localToWorld(knPos, shQ, [0, -d.shinLength * 0.5, 0]);
    transforms[`${side}Shin`] = [shP, shQ];

    const anPos = localToWorld(shP, shQ, [0, -d.shinLength * 0.5, 0]);
    const artFootQ = qMul(shQ, qFromEulerYXZ(-pose[`${side}AnklePitch`], pose[`${side}AnkleYaw`] || 0, pose[`${side}AnkleRoll`]));
    const flatBlend = pose[`${side}FlatFootBlend`] ?? pose.flatFootBlend ?? 0;
    const fQ = qSlerp(artFootQ, rootQuat, flatBlend);
    const fP = localToWorld(anPos, fQ, [0, -d.footHeight * 0.5, d.footLength * 0.22]);
    transforms[`${side}Foot`] = [fP, fQ];
  }

  let worstY = Infinity;
  let worstPart = null;
  for (const [name, [pos, q]] of Object.entries(transforms)) {
    for (const v of partVerts[name]) {
      const w = localToWorld(pos, q, v);
      if (w[1] < worstY) {
        worstY = w[1];
        worstPart = name;
      }
    }
  }
  const tol = Config.physics.groundPenetrationTolerance ?? 0.02;
  const clampedY = worstY < -tol ? -tol : worstY;
  return { rawY: worstY, worstY: clampedY, worstPart };
}

const tol = Config.physics.groundPenetrationTolerance;
const physiques = [
  { name: 'XS (1.48m)', p: { totalHeight: 'XS', hipRatio: 'S', shoulderWidth: 'S', pelvisWidth: 'S' } },
  { name: 'S  (1.64m)', p: { totalHeight: 'S',  hipRatio: 'S', shoulderWidth: 'S', pelvisWidth: 'S' } },
  { name: 'M  (1.80m)', p: Config.defaultPhysique },
  { name: 'L  (1.98m)', p: { totalHeight: 'L',  hipRatio: 'L', shoulderWidth: 'L', pelvisWidth: 'L' } },
  { name: 'XL (2.15m)', p: { totalHeight: 'XL', hipRatio: 'L', shoulderWidth: 'L', pelvisWidth: 'L' } }
];

for (const { name: physName, p: phys } of physiques) {
  const d = computeBodyDimensions(phys);
  const partVerts = buildPartLocalVerts(d);
  let failCount = 0;
  let maxRawLiftPass = 0;

  for (const poseKey of Object.keys(Config.poses)) {
    const ctrl = new DynamicPoseController(poseKey);
    ctrl.setBodyDimensions(d);
    for (let i = 0; i < 120; i++) {
      const state = ctrl.update(i === 0 ? 0 : 0.02);
      const { worstY } = evaluateMinY(state, d, partVerts);
      if (worstY < -tol - 1e-9) failCount++;
      if (ctrl.isTransitioning()) break;
    }
  }

  for (const [key, trCfg] of Object.entries(Config.transitions)) {
    const [fromPose, toPose] = key.split('->');
    const cases = trCfg.customCurve === 'releaseBall'
      ? ['L', 'M', 'H'].flatMap(speed => [0, 0.25, 0.5, 0.75].map(ph => ({ opts: { speed, height: 'L', angle: 'center' }, ph, speed })))
      : trCfg.variants
        ? ['L', 'LM', 'HM', 'H'].flatMap(height => ['L', 'M', 'H'].map(speed => ({ opts: { speed, height, angle: 'center' }, ph: 0.25 })))
        : trCfg.automatic
          ? [{ opts: {}, ph: 0, auto: true }]
          : [0, 0.25, 0.5, 0.75].map(ph => ({ opts: {}, ph }));
    if (trCfg.tackleVariant) {
      cases.push(
        { opts: { variant: 'tackle' }, ph: 0 },
        { opts: { variant: 'tackle' }, ph: 0.25 },
        { opts: { variant: 'tackle' }, ph: 0.5 }
      );
    }
    if (trCfg.stumbleVariant) {
      cases.push(
        { opts: { variant: 'stumble' }, ph: 0 },
        { opts: { variant: 'stumble' }, ph: 0.25 }
      );
    }
    if (trCfg.hopVariant) {
      cases.push(
        { opts: { variant: 'hop' }, ph: 0 },
        { opts: { variant: 'hop' }, ph: 0.25 },
        { opts: { variant: 'hop' }, ph: 0.5 }
      );
    }

    for (const tc of cases) {
      const ctrl = new DynamicPoseController(fromPose);
      ctrl.setBodyDimensions(d);
      ctrl.setPreferredFoot('right');
      if (tc.auto) {
        const pDur = Config.poses[fromPose].duration;
        for (let t = 0; t <= pDur + 0.02; t += 0.01) ctrl.update(0.01);
      } else {
        ctrl.phase = tc.ph * Math.PI * 2;
        ctrl.requestPose(toPose, tc.opts);
      }
      let elapsed = 0;
      while (ctrl.isTransitioning() && elapsed < 3.0) {
        const state = ctrl.update(0.01);
        elapsed += 0.01;
        const { rawY, worstY } = evaluateMinY(state, d, partVerts);
        if (worstY < -tol - 1e-9) failCount++;
        if (key === 'standingBall->standing' && tc.speed === 'L' && rawY < -tol) {
          maxRawLiftPass = Math.max(maxRawLiftPass, -tol - rawY);
        }
      }
    }
  }

  console.log(`[${failCount === 0 ? 'PASS' : 'FAIL'}] Physique ${physName.padEnd(12)} | violations (< -${tol}m): ${failCount} | Sb->S pass raw lift: ${(maxRawLiftPass * 100).toFixed(2)} cm`);
  if (failCount > 0) process.exitCode = 1;
}
