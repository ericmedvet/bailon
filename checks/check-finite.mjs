import assert from 'node:assert/strict';
import { Config, computeBodyDimensions } from '../app/config.js';
import { DynamicPoseController } from '../app/poses.js';

const heights = Object.keys(Config.physiquePresets.totalHeight);
let dimCombos = 0;

for (const headMode of ['off', 'on']) {
  Config.mannequinGeometrics.variableHeadSize = headMode;
  let prevH = 0;
  for (const hKey of heights) {
    const refDim = computeBodyDimensions({ totalHeight: hKey, hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
    assert.ok(refDim.totalHeight > prevH, `Heights must increase monotonically (${hKey})`);
    prevH = refDim.totalHeight;
    for (const hip of ['S', 'M', 'L']) {
      for (const sh of ['S', 'M', 'L']) {
        for (const pel of ['S', 'M', 'L']) {
          const d = computeBodyDimensions({ totalHeight: hKey, hipRatio: hip, shoulderWidth: sh, pelvisWidth: pel });
          for (const [k, v] of Object.entries(d)) {
            assert.ok(Number.isFinite(v) && v > 0, `Non-finite or non-positive ${k}=${v} on ${[hKey, hip, sh, pel, headMode]}`);
          }
          dimCombos++;
        }
      }
    }
  }
}
Config.mannequinGeometrics.variableHeadSize = 'off';

function assertFinitePoseState(state, context) {
  for (const [k, v] of Object.entries(state)) {
    if (typeof v === 'number') {
      assert.ok(Number.isFinite(v), `Non-finite pose field ${k}=${v} in ${context}`);
    }
  }
}

let poseSamples = 0;
let transitionRuns = 0;

for (const { hKey, prop } of [
  { hKey: 'XS', prop: 'S' },
  { hKey: 'S',  prop: 'S' },
  { hKey: 'M',  prop: 'M' },
  { hKey: 'L',  prop: 'L' },
  { hKey: 'XL', prop: 'L' }
]) {
  const d = computeBodyDimensions({ totalHeight: hKey, hipRatio: prop, shoulderWidth: prop, pelvisWidth: prop });

  for (const poseKey of Object.keys(Config.poses)) {
    const ctrl = new DynamicPoseController(poseKey);
    ctrl.setBodyDimensions(d);
    ctrl.setPreferredFoot('right');
    for (let i = 0; i < 40; i++) {
      const s = ctrl.update(i === 0 ? 0 : 0.03);
      assertFinitePoseState(s, `[${hKey}] pose ${poseKey} step ${i}`);
      poseSamples++;
    }
  }

  for (const [key, trCfg] of Object.entries(Config.transitions)) {
    const [fromPose, toPose] = key.split('->');
    const optionSets = trCfg.speeds
      ? Object.keys(trCfg.speeds).map((speed) => ({ speed, kickSpeed: speed, height: 'L', angle: 'center' }))
      : trCfg.variants
        ? Object.keys(trCfg.variants).map((variant) => ({ variant, height: variant === 'high' ? 'HM' : 'LM', speed: 'M', angle: 'center' }))
        : [{}];
    if (trCfg.tackleVariant) {
      optionSets.push({ variant: 'tackle' });
    }
    if (trCfg.stumbleVariant) {
      optionSets.push({ variant: 'stumble' });
    }
    if (trCfg.pointVariant) {
      optionSets.push({ variant: 'point' });
    }
    if (trCfg.waveNoVariant) {
      optionSets.push({ variant: 'waveNo' });
    }
    if (trCfg.flagUpVariant) {
      optionSets.push({ variant: 'flagUp' });
    }
    if (trCfg.flagCornerVariant) {
      optionSets.push({ variant: 'flagCorner' });
    }

    for (const opts of optionSets) {
      const ctrl = new DynamicPoseController(fromPose);
      ctrl.setBodyDimensions(d);
      ctrl.setPreferredFoot('right');
      ctrl.update(0);
      ctrl.requestPose(toPose, opts);
      let elapsed = 0;
      while (ctrl.isTransitioning() && elapsed < 4.2) {
        const s = ctrl.update(0.02);
        elapsed += 0.02;
        assertFinitePoseState(s, `[${hKey}] transition ${key}`);
        poseSamples++;
      }
      transitionRuns++;
    }
  }
}

console.log(`[PASS] Finite-value check OK (${dimCombos} body-dim combos, ${transitionRuns} transition runs, ${poseSamples} evaluated pose samples)`);
