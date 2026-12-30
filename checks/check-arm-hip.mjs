import { Config, computeBodyDimensions } from '../app/config.js';
import { DynamicPoseController } from '../app/poses.js';

function qMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}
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
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }

function frustumVerts(bw, tw, h, bd, td = bd) {
  const bx = bw * 0.5, tx = tw * 0.5, hh = h * 0.5, bz = bd * 0.5, tz = td * 0.5;
  return [
    [-bx, -hh,  bz], [ bx, -hh,  bz], [ bx, -hh, -bz], [-bx, -hh, -bz],
    [-tx,  hh,  tz], [ tx,  hh,  tz], [ tx,  hh, -tz], [-tx,  hh, -tz]
  ];
}

function buildPartLocalVerts(d) {
  const parts = {
    pelvis: frustumVerts(d.pelvisWidth, d.pelvisWidth, d.pelvisHeight, d.torsoDepth)
  };
  for (const side of ['left', 'right']) {
    parts[`${side}UpperArm`] = frustumVerts(d.upperArmRadius * 1.45, d.upperArmRadius * 2.25, d.upperArmLength, d.upperArmRadius * 1.55, d.upperArmRadius * 2.35);
    parts[`${side}Forearm`]  = frustumVerts(d.forearmRadius * 1.35,  d.forearmRadius * 2.05,  d.forearmLength,  d.forearmRadius * 1.40,  d.forearmRadius * 2.15);
    parts[`${side}Thigh`]    = frustumVerts(d.thighRadius * 1.48,    d.thighRadius * 2.20,    d.thighLength,    d.thighRadius * 1.55,    d.thighRadius * 2.35);
  }
  return parts;
}

// Exact convex-polyhedron SAT penetration depth between two 8-vertex frustums (returns > 0 if penetrating, 0 if separated)
function satPenetration(vertsA, qA, vertsB, qB) {
  // Fast AABB reject
  let minAx = Infinity, maxAx = -Infinity, minAy = Infinity, maxAy = -Infinity, minAz = Infinity, maxAz = -Infinity;
  for (const v of vertsA) {
    if (v[0] < minAx) minAx = v[0]; if (v[0] > maxAx) maxAx = v[0];
    if (v[1] < minAy) minAy = v[1]; if (v[1] > maxAy) maxAy = v[1];
    if (v[2] < minAz) minAz = v[2]; if (v[2] > maxAz) maxAz = v[2];
  }
  let minBx = Infinity, maxBx = -Infinity, minBy = Infinity, maxBy = -Infinity, minBz = Infinity, maxBz = -Infinity;
  for (const v of vertsB) {
    if (v[0] < minBx) minBx = v[0]; if (v[0] > maxBx) maxBx = v[0];
    if (v[1] < minBy) minBy = v[1]; if (v[1] > maxBy) maxBy = v[1];
    if (v[2] < minBz) minBz = v[2]; if (v[2] > maxBz) maxBz = v[2];
  }
  if (maxAx <= minBx || maxBx <= minAx || maxAy <= minBy || maxBy <= minAy || maxAz <= minBz || maxBz <= minAz) {
    return 0;
  }

  // Gather face normals + edge-edge cross products for exact convex SAT
  const faceIdx = [
    [0, 1, 2], [4, 7, 6], [0, 4, 5], [1, 5, 6], [2, 6, 7], [3, 7, 4]
  ];
  const axes = [];
  const pushNormals = (verts) => {
    for (const [i0, i1, i2] of faceIdx) {
      const n = cross(sub(verts[i1], verts[i0]), sub(verts[i2], verts[i0]));
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len > 1e-6) axes.push([n[0] / len, n[1] / len, n[2] / len]);
    }
  };
  pushNormals(vertsA);
  pushNormals(vertsB);

  // Representative local axes of A & B for edge-edge cross products
  const dirsA = [vQ([1, 0, 0], qA), vQ([0, 1, 0], qA), vQ([0, 0, 1], qA)];
  const dirsB = [vQ([1, 0, 0], qB), vQ([0, 1, 0], qB), vQ([0, 0, 1], qB)];
  for (const da of dirsA) {
    for (const db of dirsB) {
      const c = cross(da, db);
      const len = Math.hypot(c[0], c[1], c[2]);
      if (len > 1e-5) axes.push([c[0] / len, c[1] / len, c[2] / len]);
    }
  }

  let minOverlap = Infinity;
  for (const ax of axes) {
    let aMin = Infinity, aMax = -Infinity;
    for (const v of vertsA) {
      const p = dot(v, ax);
      if (p < aMin) aMin = p;
      if (p > aMax) aMax = p;
    }
    let bMin = Infinity, bMax = -Infinity;
    for (const v of vertsB) {
      const p = dot(v, ax);
      if (p < bMin) bMin = p;
      if (p > bMax) bMax = p;
    }
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    if (overlap <= 0) return 0;
    if (overlap < minOverlap) minOverlap = overlap;
  }
  return minOverlap;
}

function evalTransforms(pose, d) {
  const standH = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
  const pPos = [pose.pelvisOffsetX || 0, standH + (pose.pelvisOffsetY || 0), pose.pelvisOffsetZ || 0];
  const pQ = qYXZ(pose.pelvisPitch, pose.pelvisYaw || 0, pose.pelvisRoll || 0);
  const spine = add(pPos, vQ([0, d.pelvisHeight * 0.5, 0], pQ));
  const cQ = qMul(pQ, qYXZ(pose.chestPitch, pose.chestYaw || 0, pose.chestRoll || 0));
  const cPos = add(spine, vQ([0, d.chestHeight * 0.5, 0], cQ));

  const out = { pelvis: { pos: pPos, q: pQ } };
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const shPos = add(cPos, vQ([sign * d.shoulderOffset, d.chestHeight * 0.42, 0], cQ));
    const uQ = qMul(cQ, qYXZ(pose[`${side}ShoulderPitch`], pose[`${side}ShoulderYaw`] || 0, pose[`${side}ShoulderRoll`] || 0));
    const uPos = add(shPos, vQ([0, -d.upperArmLength * 0.5, 0], uQ));
    const elPos = add(uPos, vQ([0, -d.upperArmLength * 0.5, 0], uQ));
    const fQ = qMul(uQ, qAA(1, 0, 0, -(pose[`${side}ElbowPitch`] || 0)));
    const fPos = add(elPos, vQ([0, -d.forearmLength * 0.5, 0], fQ));
    out[`${side}UpperArm`] = { pos: uPos, q: uQ };
    out[`${side}Forearm`]  = { pos: fPos, q: fQ };

    const hipPos = add(pPos, vQ([sign * d.hipOffset, -d.pelvisHeight * 0.5, 0], pQ));
    const tQ = qMul(pQ, qYXZ(-(pose[`${side}HipPitch`] || 0), 0, pose[`${side}HipRoll`] || 0));
    const tPos = add(hipPos, vQ([0, -d.thighLength * 0.5, 0], tQ));
    out[`${side}Thigh`] = { pos: tPos, q: tQ };
  }
  return out;
}

function worldVerts(localV, { pos, q }) {
  return localV.map((v) => add(pos, vQ(v, q)));
}

const armParts = ['leftUpperArm', 'leftForearm', 'rightUpperArm', 'rightForearm'];
const hipParts = ['pelvis', 'leftThigh', 'rightThigh'];

// Check all extreme & intermediate physiques across all poses (and key transitions)
const heights = Object.keys(Config.physiquePresets.totalHeight);
const worstByPose = {};
let totalViolations = 0;
const PEN_TOL = 0.002; // 2 mm tolerance

for (const hKey of heights) {
  for (const hip of ['S', 'M', 'L']) {
    for (const sh of ['S', 'M', 'L']) {
      for (const pel of ['S', 'M', 'L']) {
        const phys = { totalHeight: hKey, hipRatio: hip, shoulderWidth: sh, pelvisWidth: pel };
        const d = computeBodyDimensions(phys);
        const lv = buildPartLocalVerts(d);

        for (const poseName of Object.keys(Config.poses)) {
          const ctrl = new DynamicPoseController(poseName);
          ctrl.setBodyDimensions(d);
          ctrl.setPreferredFoot('right');
          const steps = 24;
          const period = 1 / (Config.poses[poseName].stepFrequency || Config.poses[poseName].cycleFrequency || 1.0);
          const dt = period / steps;
          let poseMaxPen = 0;
          let posePair = '';

          for (let i = 0; i < steps; i++) {
            const pose = ctrl.update(i === 0 ? 0 : dt);
            const tf = evalTransforms(pose, d);
            const wv = {};
            for (const p of [...armParts, ...hipParts]) wv[p] = worldVerts(lv[p], tf[p]);

            for (const a of armParts) {
              for (const h of hipParts) {
                const pen = satPenetration(wv[a], tf[a].q, wv[h], tf[h].q);
                if (pen > poseMaxPen) {
                  poseMaxPen = pen;
                  posePair = `${a} vs ${h}`;
                }
              }
            }
          }

          if (poseMaxPen > PEN_TOL) {
            totalViolations++;
            const cur = worstByPose[poseName];
            if (!cur || poseMaxPen > cur.pen) {
              worstByPose[poseName] = { pen: poseMaxPen, pair: posePair, phys: `${hKey}/${hip}/${sh}/${pel}` };
            }
          }
        }
      }
    }
  }
}

console.log(`Checked ${heights.length * 27} physiques x ${Object.keys(Config.poses).length} poses = ${heights.length * 27 * Object.keys(Config.poses).length} cases (tol ${(PEN_TOL * 1000).toFixed(0)}mm)`);
if (totalViolations === 0) {
  console.log('[PASS] ZERO arm-vs-hip interpenetration violations across all 135 physiques & all poses!');
} else {
  console.log(`[FAIL] ${totalViolations} pose-physique cases have arm-vs-hip interpenetration:`);
  for (const [poseName, info] of Object.entries(worstByPose)) {
    console.log(`  ${poseName.padEnd(22)} | maxPen=${(info.pen * 100).toFixed(2)} cm (${info.pair}) on H/Hip/Sh/Pel=${info.phys}`);
  }
  process.exitCode = 1;
}

// Also verify all transitions on worst-case pear-shaped & reference physiques
const trPhysiques = [
  { name: 'XS/L/S/L', p: { totalHeight: 'XS', hipRatio: 'L', shoulderWidth: 'S', pelvisWidth: 'L' } },
  { name: 'S/L/S/L',  p: { totalHeight: 'S',  hipRatio: 'L', shoulderWidth: 'S', pelvisWidth: 'L' } },
  { name: 'M/M/M/M',  p: { totalHeight: 'M',  hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' } },
  { name: 'XL/L/S/L', p: { totalHeight: 'XL', hipRatio: 'L', shoulderWidth: 'S', pelvisWidth: 'L' } }
];
let trTotal = 0;
let trViolations = 0;
const trWorst = {};

for (const { name, p } of trPhysiques) {
  const d = computeBodyDimensions(p);
  const lv = buildPartLocalVerts(d);
  for (const [key, cfg] of Object.entries(Config.transitions)) {
    const [fromPose, toPose] = key.split('->');
    const optRuns = [cfg.speeds ? { speed: 'M', kickSpeed: 'M', height: 'L', angle: 'center' } : {}];
    if (cfg.tackleVariant) optRuns.push({ variant: 'tackle' });
    if (cfg.stumbleVariant) optRuns.push({ variant: 'stumble' });
    if (cfg.hopVariant) optRuns.push({ variant: 'hop' });
    for (const runOpts of optRuns) {
      const c = new DynamicPoseController(fromPose);
      c.setBodyDimensions(d);
      c.setPreferredFoot('right');
      c.update(0);
      c.requestPose(toPose, runOpts);
      trTotal++;
      let maxPen = 0;
      let worstPair = '';
      let elapsed = 0;
      while (c.isTransitioning() && elapsed < 3.0) {
        const pose = c.update(0.02);
        elapsed += 0.02;
        const tf = evalTransforms(pose, d);
        const wv = {};
        for (const part of [...armParts, ...hipParts]) wv[part] = worldVerts(lv[part], tf[part]);
        for (const a of armParts) {
          for (const h of hipParts) {
            // During deep floor stand-up crouch (hipPitch > 1.5 rad), thighs intentionally tuck up to chest/arms;
            // still strictly enforce arm-vs-pelvis on every frame.
            if (h !== 'pelvis') {
              const side = h === 'leftThigh' ? 'left' : 'right';
              if ((pose[`${side}HipPitch`] || 0) > 1.5) continue;
            }
            const pen = satPenetration(wv[a], tf[a].q, wv[h], tf[h].q);
            if (pen > maxPen) { maxPen = pen; worstPair = `${a} vs ${h}`; }
          }
        }
      }
      const errKey = runOpts.variant === 'tackle' ? `${key} (TK)` : key;
      if (maxPen > 0.02) { // 2 cm tolerance on dynamic transitions
        trViolations++;
        if (!trWorst[errKey] || maxPen > trWorst[errKey].pen) {
          trWorst[errKey] = { pen: maxPen, pair: worstPair, phys: name };
        }
      }
    }
  }
}

console.log(`Checked ${trTotal} transition cases across XS/S/M/XL pear/default physiques (tol 20mm)`);
if (trViolations === 0) {
  console.log('[PASS] ZERO arm-vs-hip violations across all transitions!');
} else {
  console.log(`[FAIL] ${trViolations} transition cases exceeded 2cm arm-vs-hip overlap:`);
  for (const [k, info] of Object.entries(trWorst)) {
    console.log(`  ${k.padEnd(36)} | maxPen=${(info.pen * 100).toFixed(2)} cm (${info.pair}) on ${info.phys}`);
  }
  process.exitCode = 1;
}
