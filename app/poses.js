import { TWO_PI, lerp, smoothstep, lerpPoseState } from './math.js';
import { Config, REFERENCE_LEG_LENGTH, computeBodyDimensions } from './config.js';

/**
 * Evaluates open-loop periodic and one-shot dynamic poses as well as smooth transitions.
 */
export class DynamicPoseController {
  constructor(initialPose = 'standing', onStateChange = null) {
    this.currentPose = initialPose;
    this.phase = 0;
    this.oneShotElapsed = 0;
    this.transition = null;
    this.onStateChange = onStateChange;
    this.bodyDimensions = computeBodyDimensions(Config.defaultPhysique);
    this.preferredFoot = 'right';
  }

  setBodyDimensions(dimensions) {
    this.bodyDimensions = dimensions;
  }

  setPreferredFoot(foot) {
    if (foot === 'left' || foot === 'right') {
      this.preferredFoot = foot;
    }
  }

  reset(poseName = this.currentPose) {
    this.currentPose = poseName;
    this.phase = 0;
    this.oneShotElapsed = 0;
    this.transition = null;
    this.update(0);
    this.#notifyStateChange();
  }

  requestPose(targetPoseName, options = {}) {
    if (this.transition !== null) return false;
    if (!Config.poses[targetPoseName]) return false;
    if (targetPoseName === this.currentPose) return false;

    const key = `${this.currentPose}->${targetPoseName}`;
    const transitionConfig = Config.transitions[key];
    if (transitionConfig && !transitionConfig.automatic) {
      return this.#startTransition(targetPoseName, options);
    }

    // Playground shortcut: allow switching directly between ball/non-ball pose groups
    // until explicit cross-group transitions are added.
    if (this.canJumpInPlayground(targetPoseName)) {
      this.currentPose = targetPoseName;
      this.phase = 0;
      this.oneShotElapsed = 0;
      this.#notifyStateChange();
      return true;
    }

    return false;
  }

  canJumpInPlayground(targetPoseName) {
    if (this.transition !== null) return false;
    if (targetPoseName === this.currentPose) return false;
    const current = Config.poses[this.currentPose];
    const target = Config.poses[targetPoseName];
    if (!current || !target) return false;

    const enteringBallGroup = !current.hasBall && Boolean(target.hasBall);
    const leavingBallGroup = Boolean(current.hasBall) && !target.hasBall && targetPoseName === 'standing';
    return enteringBallGroup || leavingBallGroup;
  }

  #startTransition(targetPoseName, options = {}) {
    const key = `${this.currentPose}->${targetPoseName}`;
    const transitionConfig = Config.transitions[key];
    if (!transitionConfig) return false;

    let duration = transitionConfig.duration;
    let variant = null;
    let variantConfig = null;
    let contactT = 0.5;
    let heightConfig = null;
    let angleRad = 0;

    if (transitionConfig.variants) {
      const defaults = transitionConfig.defaults || {};
      const heightKey = transitionConfig.heights?.[options.height] ? options.height : (defaults.height || 'LM');
      heightConfig = transitionConfig.heights?.[heightKey] || null;

      let resolvedVariant = options.variant;
      if (!resolvedVariant && options.arrivalLocalPos) {
        resolvedVariant = options.arrivalLocalPos.y >= this.bodyDimensions.hipHeight ? 'high' : 'low';
      }
      if (!resolvedVariant && heightConfig?.variant) {
        resolvedVariant = heightConfig.variant;
      }
      variant = transitionConfig.variants[resolvedVariant] ? resolvedVariant : 'low';
      variantConfig = transitionConfig.variants[variant];

      const speedKey = transitionConfig.speeds?.[options.speed] ? options.speed : (defaults.speed || 'M');
      const speedCfg = transitionConfig.speeds?.[speedKey];
      const approachDuration = speedCfg?.approachDuration ?? 0.52;
      const controlDuration = variantConfig?.controlDuration ?? 0.55;
      duration = approachDuration + controlDuration;
      contactT = duration > 0 ? approachDuration / duration : 0.5;

      const angleKey = transitionConfig.angles?.[options.angle] ? options.angle : (defaults.angle || 'center');
      angleRad = transitionConfig.angles?.[angleKey]?.rad ?? 0;
    }

    this.transition = {
      fromPose: this.currentPose,
      toPose: targetPoseName,
      fromPhase: this.phase,
      fromOneShotElapsed: this.oneShotElapsed,
      toPhase: 0,
      toOneShotElapsed: 0,
      livePhase: this.phase,
      elapsed: 0,
      duration,
      arcDip: transitionConfig.arcDip,
      customCurve: transitionConfig.customCurve || null,
      transitionConfig,
      variant,
      variantConfig,
      contactT,
      heightConfig,
      angleRad,
      arrivalLocalPos: options.arrivalLocalPos ? { ...options.arrivalLocalPos } : null
    };

    this.#notifyStateChange();
    return true;
  }

  canTransitionTo(targetPoseName) {
    if (this.transition !== null) return false;
    if (targetPoseName === this.currentPose) return false;
    const transitionConfig = Config.transitions[`${this.currentPose}->${targetPoseName}`];
    return Boolean(transitionConfig && !transitionConfig.automatic);
  }

  isTransitioning() {
    return this.transition !== null;
  }

  getStateSummary() {
    if (this.transition) {
      return {
        status: 'transitioning',
        fromPose: this.transition.fromPose,
        toPose: this.transition.toPose
      };
    }
    return {
      status: 'active',
      activePose: this.currentPose
    };
  }

  update(dt) {
    if (this.transition) {
      const tr = this.transition;
      tr.elapsed += dt;

      const fromState = this.#evaluatePose(tr.fromPose, tr.fromPhase, tr.fromOneShotElapsed);
      const toState = this.#evaluatePose(tr.toPose, tr.toPhase, tr.toOneShotElapsed);

      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      if (tr.customCurve === 'trapInMotion') {
        const toPoseCfg = Config.poses[tr.toPose];
        const frequency = toPoseCfg.stepFrequency || toPoseCfg.cycleFrequency || 1.0;
        tr.livePhase = (tr.livePhase + TWO_PI * frequency * dt) % TWO_PI;
        const gaitState = this.#evaluatePose(tr.toPose, tr.livePhase, 0);
        const motionState = this.#evaluateTrapInMotion(gaitState, rawT, tr);
        if (rawT >= 1) {
          this.currentPose = tr.toPose;
          this.phase = tr.livePhase;
          this.oneShotElapsed = 0;
          this.transition = null;
          this.#notifyStateChange();
        }
        return motionState;
      }

      if (tr.customCurve === 'standUpFromBack' || tr.customCurve === 'trapToStandingBall') {
        const customBlended = tr.customCurve === 'standUpFromBack'
          ? this.#evaluateStandUpFromBack(fromState, toState, rawT)
          : this.#evaluateTrapToStandingBall(fromState, toState, rawT, tr);
        if (rawT >= 1) {
          this.currentPose = tr.toPose;
          this.phase = tr.toPhase;
          this.oneShotElapsed = tr.toOneShotElapsed;
          this.transition = null;
          this.#notifyStateChange();
        }
        return customBlended;
      }

      const alpha = smoothstep(rawT);
      const blended = lerpPoseState(fromState, toState, alpha);
      blended.pelvisOffsetY -= Math.sin(rawT * Math.PI) * tr.arcDip * this.#getLegScale();

      if (rawT >= 1) {
        this.currentPose = tr.toPose;
        this.phase = tr.toPhase;
        this.oneShotElapsed = tr.toOneShotElapsed;
        this.transition = null;
        this.#notifyStateChange();
      }

      return blended;
    }

    const pose = Config.poses[this.currentPose];
    if (pose.type === 'one-shot') {
      this.oneShotElapsed = Math.min(pose.duration, this.oneShotElapsed + dt);
      const state = this.#evaluatePose(this.currentPose, 0, this.oneShotElapsed);
      if (this.oneShotElapsed >= pose.duration && pose.autoNextPose) {
        this.#startTransition(pose.autoNextPose);
      }
      return state;
    }

    const frequency = pose.stepFrequency || pose.cycleFrequency || 1.0;
    this.phase = (this.phase + TWO_PI * frequency * dt) % TWO_PI;
    return this.#evaluatePose(this.currentPose, this.phase, 0);
  }

  #getLegScale() {
    return this.bodyDimensions.hipHeight / REFERENCE_LEG_LENGTH;
  }

  #notifyStateChange() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.getStateSummary());
    }
  }

  #evaluateTrapToStandingBall(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const variant = tr.variant || 'low';
    const contactT = tr.contactT ?? (variant === 'high' ? 0.46 : 0.50);
    const settleToStance = smoothstep(Math.min(1, t / Math.max(0.15, contactT)));
    const base = lerpPoseState(fromState, toState, settleToStance);
    const speedFactor = Math.min(1, (fromState.translationalSpeed || 0) / 4.0);
    const translationalSpeed = (fromState.translationalSpeed || 0) * (1 - settleToStance);
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;

    const computeStandingPelvisOffsetY = (pelvisPitch, hipFlex, kneeFlex, hipSpread) => {
      const thighWorldPitch = pelvisPitch - hipFlex;
      const shinWorldPitch = thighWorldPitch + kneeFlex;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(thighWorldPitch) * Math.cos(hipSpread) +
        d.shinLength * Math.cos(shinWorldPitch) * Math.cos(hipSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
      return actualAnkleDrop - nominalAnkleDrop;
    };

    const brakeBrace = speedFactor * Math.sin(Math.min(1, t / Math.max(0.2, contactT + 0.15)) * Math.PI);

    if (variant === 'high') {
      const prepLead = Math.min(contactT, 0.36 / Math.max(tr.duration, 0.2));
      const prepStart = Math.max(0, contactT - prepLead);
      const afterContact = Math.max(0.05, 1 - contactT);
      const open =
        smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart)) *
        (1 - smoothstep((t - (contactT + afterContact * 0.18)) / (afterContact * 0.55)));
      const absorb = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.42))) * Math.PI);
      const footTap = Math.sin(Math.min(1, Math.max(0, (t - (contactT + afterContact * 0.46)) / (afterContact * 0.48))) * Math.PI);

      const pelvisPitch = base.pelvisPitch - 0.15 * open - 0.06 * absorb - 0.05 * brakeBrace;
      const chestPitch = base.chestPitch - 0.18 * open - 0.08 * absorb - 0.05 * brakeBrace;
      const standKnee = base.leftKneePitch + 0.18 * open + 0.10 * absorb + 0.14 * brakeBrace;
      const standHip = base.leftHipPitch + 0.08 * open + 0.06 * absorb + 0.08 * brakeBrace;
      const spread = base.leftHipRoll;

      const prefHip = standHip + 0.22 * footTap;
      const prefKnee = standKnee + 0.10 * footTap;
      const standingPelvisY = computeStandingPelvisOffsetY(pelvisPitch, standHip, standKnee, spread);

      return {
        ...base,
        pelvisOffsetY: lerp(fromState.pelvisOffsetY, standingPelvisY, settleToStance),
        pelvisPitch,
        pelvisYaw: base.pelvisYaw * (1 - open) - 0.06 * prefSign * footTap,
        chestPitch,
        chestYaw: base.chestYaw * (1 - open),
        headPitch: base.headPitch + 0.14 * open + 0.06 * absorb + 0.20 * footTap,
        leftHipPitch: isLeftPreferred ? prefHip : standHip,
        leftKneePitch: isLeftPreferred ? prefKnee : standKnee,
        rightHipPitch: isLeftPreferred ? standHip : prefHip,
        rightKneePitch: isLeftPreferred ? standKnee : prefKnee,
        leftShoulderPitch: base.leftShoulderPitch - 0.22 * open,
        leftShoulderRoll: base.leftShoulderRoll + 0.38 * open + 0.10 * absorb,
        leftElbowPitch: base.leftElbowPitch - 0.16 * open,
        rightShoulderPitch: base.rightShoulderPitch - 0.22 * open,
        rightShoulderRoll: base.rightShoulderRoll - 0.38 * open - 0.10 * absorb,
        rightElbowPitch: base.rightElbowPitch - 0.16 * open,
        flatFootBlend: lerp(fromState.flatFootBlend, 1.0, settleToStance),
        translationalSpeed
      };
    }

    // Low trap (below pelvis): raise & advance preferred foot to meet and cushion the ball
    const prepLead = Math.min(contactT, 0.36 / Math.max(tr.duration, 0.2));
    const prepStart = Math.max(0, contactT - prepLead);
    const afterContact = Math.max(0.05, 1 - contactT);
    const prep = smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart));
    const release = smoothstep((t - (contactT + afterContact * 0.08)) / (afterContact * 0.88));
    const legLift = prep * (1 - release);
    const recoil = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.58))) * Math.PI);

    const pelvisPitch = base.pelvisPitch - 0.06 * legLift + 0.04 * recoil - 0.06 * brakeBrace;
    const chestPitch = base.chestPitch - 0.08 * legLift + 0.06 * recoil - 0.06 * brakeBrace;
    const standHip = base.leftHipPitch + 0.08 * legLift + 0.08 * brakeBrace;
    const standKnee = base.leftKneePitch + 0.14 * legLift + 0.14 * brakeBrace;
    const standSpread = base.leftHipRoll;

    const trapHip = base.leftHipPitch + 0.85 * legLift - 0.22 * recoil;
    const trapKnee = base.leftKneePitch + 0.20 * legLift + 0.26 * recoil;
    const trapSpread = standSpread * (1 - 0.45 * legLift);
    const standingPelvisY = computeStandingPelvisOffsetY(pelvisPitch, standHip, standKnee, standSpread);

    return {
      ...base,
      pelvisOffsetY: lerp(fromState.pelvisOffsetY, standingPelvisY, settleToStance),
      pelvisOffsetX: base.pelvisOffsetX * (1 - legLift) - prefSign * 0.03 * legLift,
      pelvisPitch,
      pelvisYaw: base.pelvisYaw * (1 - legLift) - prefSign * 0.12 * legLift,
      pelvisRoll: base.pelvisRoll * (1 - legLift) - prefSign * 0.05 * legLift,
      chestPitch,
      chestYaw: base.chestYaw * (1 - legLift) + prefSign * 0.14 * legLift,
      headPitch: base.headPitch + 0.22 * legLift + 0.10 * recoil,
      leftHipPitch: isLeftPreferred ? trapHip : standHip,
      leftHipRoll: isLeftPreferred ? trapSpread : standSpread,
      leftKneePitch: isLeftPreferred ? trapKnee : standKnee,
      rightHipPitch: isLeftPreferred ? standHip : trapHip,
      rightHipRoll: isLeftPreferred ? -standSpread : -trapSpread,
      rightKneePitch: isLeftPreferred ? standKnee : trapKnee,
      leftShoulderPitch: base.leftShoulderPitch + (isLeftPreferred ? -0.18 : 0.24) * legLift,
      leftShoulderRoll: base.leftShoulderRoll + 0.26 * legLift,
      rightShoulderPitch: base.rightShoulderPitch + (isLeftPreferred ? 0.24 : -0.18) * legLift,
      rightShoulderRoll: base.rightShoulderRoll - 0.26 * legLift,
      flatFootBlend: lerp(fromState.flatFootBlend, 1.0, settleToStance),
      translationalSpeed
    };
  }

  #evaluateTrapInMotion(gaitState, t, tr) {
    const variant = tr.variant || 'low';
    const contactT = tr.contactT ?? (variant === 'high' ? 0.46 : 0.50);
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prepLead = Math.min(contactT, 0.30 / Math.max(tr.duration, 0.2));
    const prepStart = Math.max(0, contactT - prepLead);
    const afterContact = Math.max(0.05, 1 - contactT);

    if (variant === 'high') {
      const open =
        smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart)) *
        (1 - smoothstep((t - (contactT + afterContact * 0.20)) / (afterContact * 0.55)));
      const absorb = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.42))) * Math.PI);
      const dropLook = Math.sin(Math.min(1, Math.max(0, (t - (contactT + afterContact * 0.25)) / (afterContact * 0.65))) * Math.PI);

      const speedScale = 1 - 0.28 * open - 0.08 * absorb;
      return {
        ...gaitState,
        pelvisPitch: gaitState.pelvisPitch - 0.16 * open - 0.06 * absorb,
        chestPitch: gaitState.chestPitch - 0.20 * open - 0.08 * absorb,
        headPitch: gaitState.headPitch + 0.12 * open + 0.18 * dropLook,
        leftShoulderPitch: gaitState.leftShoulderPitch * (1 - 0.45 * open) - 0.18 * open,
        leftShoulderRoll: gaitState.leftShoulderRoll + 0.34 * open + 0.08 * absorb,
        rightShoulderPitch: gaitState.rightShoulderPitch * (1 - 0.45 * open) - 0.18 * open,
        rightShoulderRoll: gaitState.rightShoulderRoll - 0.34 * open - 0.08 * absorb,
        translationalSpeed: gaitState.translationalSpeed * speedScale
      };
    }

    // Low trap in motion: brief cushioning touch with preferred foot while maintaining stride
    const touchEnv =
      smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart)) *
      (1 - smoothstep((t - (contactT + afterContact * 0.10)) / (afterContact * 0.72)));
    const recoil = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.48))) * Math.PI);
    const speedScale = 1 - 0.20 * touchEnv;

    const prefHipKey = isLeftPreferred ? 'leftHipPitch' : 'rightHipPitch';
    const prefKneeKey = isLeftPreferred ? 'leftKneePitch' : 'rightKneePitch';
    const prefAnkleKey = isLeftPreferred ? 'leftAnklePitch' : 'rightAnklePitch';

    return {
      ...gaitState,
      pelvisYaw: gaitState.pelvisYaw - prefSign * 0.08 * touchEnv,
      chestPitch: gaitState.chestPitch + 0.05 * touchEnv,
      chestYaw: gaitState.chestYaw + prefSign * 0.10 * touchEnv,
      headPitch: gaitState.headPitch + 0.20 * touchEnv + 0.08 * recoil,
      [prefHipKey]: lerp(gaitState[prefHipKey], 0.92, 0.75 * touchEnv) - 0.16 * recoil,
      [prefKneeKey]: lerp(gaitState[prefKneeKey], 0.58, 0.70 * touchEnv) + 0.22 * recoil,
      [prefAnkleKey]: lerp(gaitState[prefAnkleKey], 0.08, 0.65 * touchEnv),
      leftShoulderRoll: gaitState.leftShoulderRoll + 0.18 * touchEnv,
      rightShoulderRoll: gaitState.rightShoulderRoll - 0.18 * touchEnv,
      translationalSpeed: gaitState.translationalSpeed * speedScale
    };
  }

  #evaluateStandUpFromBack(fromState, toState, t) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

    const stage1 = smoothstep(t / 0.42);
    const stage2 = smoothstep((t - 0.28) / 0.44);
    const stage3 = smoothstep((t - 0.58) / 0.42);

    const pelvisOffsetZ = lerp(fromState.pelvisOffsetZ, toState.pelvisOffsetZ, stage2);

    const forwardHunch = Math.sin(Math.min(1, t / 0.75) * Math.PI);
    const pelvisPitch = lerp(fromState.pelvisPitch, toState.pelvisPitch, stage2) + forwardHunch * 0.30;
    const chestPitch = lerp(fromState.chestPitch, toState.chestPitch, stage2) + forwardHunch * 0.38;
    const headPitch = lerp(fromState.headPitch, toState.headPitch, stage3) + forwardHunch * 0.28;

    const tuckPeak = Math.sin(stage2 * Math.PI);
    const kneeFlex = lerp(fromState.leftKneePitch, toState.leftKneePitch, stage3) + tuckPeak * 0.74;
    const hipFlex = lerp(fromState.leftHipPitch, toState.leftHipPitch, stage3) + tuckPeak * 0.64;
    const legSpread = lerp(fromState.leftHipRoll, toState.leftHipRoll, stage2);

    const thighWorldPitch = pelvisPitch - hipFlex;
    const shinWorldPitch = thighWorldPitch + kneeFlex;
    const legDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(thighWorldPitch) * Math.cos(legSpread) +
      d.shinLength * Math.cos(shinWorldPitch) * Math.cos(legSpread);
    const pelvisWorldY = Math.max(d.pelvisHeight * 0.5, legDrop + d.footHeight);
    const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;

    const leftShoulderPitch = lerp(fromState.leftShoulderPitch, toState.leftShoulderPitch, stage1) - Math.sin(stage1 * Math.PI) * 0.52;
    const leftShoulderRoll = lerp(fromState.leftShoulderRoll, toState.leftShoulderRoll, stage1) + Math.sin(stage1 * Math.PI) * 0.25;
    const leftElbowPitch = lerp(fromState.leftElbowPitch, toState.leftElbowPitch, stage1) + Math.sin(stage1 * Math.PI) * 0.25;

    const totalTorsoPitch = pelvisPitch + chestPitch;
    const spineWorldY = pelvisWorldY + (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
    const shoulderJointY = spineWorldY + (d.chestHeight * 0.92) * Math.cos(totalTorsoPitch);
    const rightElbowPitch = lerp(fromState.rightElbowPitch, toState.rightElbowPitch, stage3);
    const armA = d.upperArmLength + d.forearmLength * Math.cos(rightElbowPitch);
    const armB = d.forearmLength * Math.sin(rightElbowPitch);
    const armReach = Math.hypot(armA, armB);
    const armAlpha = Math.atan2(armB, armA);
    const targetArmDrop = Math.max(0, (shoulderJointY - d.forearmRadius) / Math.cos(Math.abs(fromState.rightShoulderRoll)));
    const groundContactShoulderPitch =
      armAlpha + Math.acos(Math.max(-1, Math.min(1, targetArmDrop / Math.max(0.05, armReach)))) - totalTorsoPitch;

    const rightLift = smoothstep((t - 0.36) / 0.44);
    const rightShoulderPitch = lerp(groundContactShoulderPitch, toState.rightShoulderPitch, rightLift);
    const rightShoulderRoll = lerp(fromState.rightShoulderRoll, toState.rightShoulderRoll, rightLift);

    const pushTwist = Math.sin(Math.min(1, t / 0.7) * Math.PI);

    return {
      pelvisOffsetY,
      pelvisOffsetX: 0,
      pelvisOffsetZ,
      pelvisPitch,
      pelvisYaw: -0.14 * pushTwist,
      pelvisRoll: -0.06 * pushTwist,
      chestPitch,
      chestYaw: -0.18 * pushTwist + toState.chestYaw * stage3,
      headPitch,
      leftHipPitch: hipFlex,
      leftHipRoll: legSpread,
      leftKneePitch: kneeFlex,
      leftAnklePitch: 0,
      leftAnkleRoll: 0,
      rightHipPitch: hipFlex,
      rightHipRoll: -legSpread,
      rightKneePitch: kneeFlex,
      rightAnklePitch: 0,
      rightAnkleRoll: 0,
      flatFootBlend: 1.0,
      leftShoulderPitch,
      leftShoulderYaw: lerp(fromState.leftShoulderYaw, toState.leftShoulderYaw, stage3),
      leftShoulderRoll,
      leftElbowPitch,
      rightShoulderPitch,
      rightShoulderYaw: lerp(fromState.rightShoulderYaw, toState.rightShoulderYaw, stage3),
      rightShoulderRoll,
      rightElbowPitch,
      translationalSpeed: 0.0
    };
  }

  #evaluatePose(poseName, phi, oneShotElapsed) {
    const pose = Config.poses[poseName];
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

    if (pose.type === 'one-shot') {
      const t = Math.min(1, oneShotElapsed / pose.duration);
      const whip = 1 - Math.pow(1 - t, 2.6);
      const torsoSnap = Math.min(1, t * 1.45);
      const snapEase = 1 - Math.pow(1 - torsoSnap, 2.0);
      const impactBounce = t > 0.78 ? Math.sin(((t - 0.78) / 0.22) * Math.PI) * 0.035 : 0;

      const chestPitch = pose.chestPitchEnd * snapEase - Math.sin(t * Math.PI) * 0.28;
      const pelvisPitch = pose.pelvisPitchEnd * whip;
      const hipFlex = pose.hipFlexionEnd * whip + Math.sin(t * Math.PI) * 0.22;
      const kneeFlex = pose.kneeFlexionEnd * whip;
      const shoulderPitch = pose.shoulderPitchEnd * snapEase;
      const shoulderAbd = pose.shoulderAbductionEnd * snapEase;
      const elbowFlex = pose.elbowFlexionEnd * whip;
      const headPitch = pose.headPitchEnd * snapEase + Math.sin(t * Math.PI) * 0.25;
      const legSpread = pose.hipStanceSpread * whip;

      const groundClearance = d.torsoDepth * 0.52;
      const supinePelvisY = groundClearance + impactBounce;
      const pelvisOffsetY = (supinePelvisY - standingPelvisHeight) * whip;
      const pelvisOffsetZ = -pose.backwardImpulseDistance * legScale * whip;

      return {
        pelvisOffsetY,
        pelvisOffsetX: 0,
        pelvisOffsetZ,
        pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch,
        chestYaw: 0,
        headPitch,
        leftHipPitch: hipFlex,
        leftHipRoll: legSpread,
        leftKneePitch: kneeFlex,
        leftAnklePitch: 0.25 * whip,
        leftAnkleRoll: 0,
        rightHipPitch: hipFlex * 0.85,
        rightHipRoll: -legSpread,
        rightKneePitch: kneeFlex * 1.15,
        rightAnklePitch: 0.25 * whip,
        rightAnkleRoll: 0,
        flatFootBlend: 1 - whip,
        leftShoulderPitch: shoulderPitch,
        leftShoulderYaw: 0,
        leftShoulderRoll: shoulderAbd,
        leftElbowPitch: elbowFlex,
        rightShoulderPitch: shoulderPitch * 0.92,
        rightShoulderYaw: 0,
        rightShoulderRoll: -shoulderAbd,
        rightElbowPitch: elbowFlex,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'groundBack') {
      const nod = Math.sin(phi);
      const pelvisPitch = pose.pelvisPitch;
      const chestPitch = pose.chestPitch;
      const totalTorsoPitch = pelvisPitch + chestPitch;

      const pelvisWorldY =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        (d.torsoDepth * 0.5) * Math.sin(Math.abs(pelvisPitch));
      const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;
      const pelvisOffsetZ = -pose.pelvisBackOffset * legScale;

      const hipJointY = pelvisWorldY - (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
      const targetLegDrop = (hipJointY - d.footHeight) / Math.cos(pose.hipStanceSpread);
      const kneeFlex = pose.kneeFlexion;
      const a = d.thighLength + d.shinLength * Math.cos(kneeFlex);
      const b = d.shinLength * Math.sin(kneeFlex);
      const reach = Math.hypot(a, b);
      const alpha = Math.atan2(b, a);
      const cosTerm = Math.max(-1, Math.min(1, targetLegDrop / Math.max(0.01, reach)));
      const thighWorldPitch = alpha + Math.acos(cosTerm);
      const hipFlex = thighWorldPitch + pelvisPitch;

      const spineWorldY = pelvisWorldY + (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
      const shoulderJointY = spineWorldY + (d.chestHeight * 0.92) * Math.cos(totalTorsoPitch);
      const elbowFlex = pose.elbowFlexion;
      const armA = d.upperArmLength + d.forearmLength * Math.cos(elbowFlex);
      const armB = d.forearmLength * Math.sin(elbowFlex);
      const effectiveArmReach = Math.hypot(armA, armB);
      const armAlpha = Math.atan2(armB, armA);
      const targetArmDrop = (shoulderJointY - d.forearmRadius) / Math.cos(pose.shoulderAbduction);
      const armWorldPitch =
        armAlpha + Math.acos(Math.max(-1, Math.min(1, targetArmDrop / Math.max(0.05, effectiveArmReach))));
      const shoulderPitch = armWorldPitch - totalTorsoPitch;

      return {
        pelvisOffsetY,
        pelvisOffsetX: 0,
        pelvisOffsetZ,
        pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch,
        chestYaw: 0,
        headPitch: pose.headBasePitch + pose.headNodAmplitude * nod,
        leftHipPitch: hipFlex,
        leftHipRoll: pose.hipStanceSpread,
        leftKneePitch: kneeFlex,
        leftAnklePitch: 0,
        leftAnkleRoll: 0,
        rightHipPitch: hipFlex,
        rightHipRoll: -pose.hipStanceSpread,
        rightKneePitch: kneeFlex,
        rightAnklePitch: 0,
        rightAnkleRoll: 0,
        flatFootBlend: 1.0,
        leftShoulderPitch: shoulderPitch,
        leftShoulderYaw: 0,
        leftShoulderRoll: pose.shoulderAbduction,
        leftElbowPitch: elbowFlex,
        rightShoulderPitch: shoulderPitch,
        rightShoulderYaw: 0,
        rightShoulderRoll: -pose.shoulderAbduction,
        rightElbowPitch: elbowFlex,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'standing' || poseName === 'standingBall') {
      const twist = Math.sin(phi);
      const dynamicKneeFlexion = pose.kneeFlexion + pose.kneeOscillationAmplitude * twist;
      const dynamicHipFlexion = pose.hipBaseFlexion + pose.kneeOscillationAmplitude * 0.5 * twist;

      const chestYaw = pose.chestYawAmplitude * twist;
      const chestPitch = pose.chestLean + pose.chestPitchAmplitude * twist;
      const legSpread = pose.hipStanceSpread;

      const thighWorldPitch = pose.pelvisLean - dynamicHipFlexion;
      const shinWorldPitch = thighWorldPitch + dynamicKneeFlexion;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pose.pelvisLean) +
        d.thighLength * Math.cos(thighWorldPitch) * Math.cos(legSpread) +
        d.shinLength * Math.cos(shinWorldPitch) * Math.cos(legSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;

      return {
        pelvisOffsetY: actualAnkleDrop - nominalAnkleDrop,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        pelvisPitch: pose.pelvisLean,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch,
        chestYaw,
        headPitch: pose.headPitchCompensation - pose.chestPitchAmplitude * 0.6 * twist,
        leftHipPitch: dynamicHipFlexion,
        leftHipRoll: legSpread,
        leftKneePitch: dynamicKneeFlexion,
        leftAnklePitch: 0,
        leftAnkleRoll: 0,
        rightHipPitch: dynamicHipFlexion,
        rightHipRoll: -legSpread,
        rightKneePitch: dynamicKneeFlexion,
        rightAnklePitch: 0,
        rightAnkleRoll: 0,
        flatFootBlend: 1.0,
        leftShoulderPitch: pose.shoulderBasePitch + 0.14 * twist,
        leftShoulderYaw: -pose.shoulderCounterYaw * twist,
        leftShoulderRoll: pose.shoulderAbduction,
        leftElbowPitch: pose.elbowFlexion + 0.08 * twist,
        rightShoulderPitch: pose.shoulderBasePitch - 0.14 * twist,
        rightShoulderYaw: -pose.shoulderCounterYaw * twist,
        rightShoulderRoll: -pose.shoulderAbduction,
        rightElbowPitch: pose.elbowFlexion - 0.08 * twist,
        translationalSpeed: 0.0
      };
    }

    const left = this.#evaluateLeg(phi, pose);
    const right = this.#evaluateLeg((phi + Math.PI) % TWO_PI, pose);

    const bounceMult = pose.pelvisBounceFrequencyMultiplier || 2;
    const bobWave = Math.cos(bounceMult * phi);
    const pelvisOffsetY = (pose.pelvisBobAmplitude * legScale) * (bobWave - 1.0);

    const swayWave = Math.sin(phi);
    const yawWave = Math.sin(phi);

    const elbowOscLeft = pose.elbowSwingAmplitude * Math.max(0, Math.sin(phi + Math.PI));
    const elbowOscRight = pose.elbowSwingAmplitude * Math.max(0, Math.sin(phi));

    return {
      pelvisOffsetY,
      pelvisOffsetX: (pose.pelvisSwayAmplitude * legScale) * swayWave,
      pelvisOffsetZ: 0,
      pelvisPitch: pose.pelvisLean,
      pelvisYaw: pose.pelvisYawAmplitude * yawWave,
      pelvisRoll: -0.04 * swayWave,
      chestPitch: pose.chestLean,
      chestYaw: -pose.chestYawAmplitude * yawWave,
      headPitch: pose.headPitchCompensation,
      leftHipPitch: left.hipPitch,
      leftHipRoll: 0.02,
      leftKneePitch: left.kneePitch,
      leftAnklePitch: left.anklePitch,
      leftAnkleRoll: 0,
      rightHipPitch: right.hipPitch,
      rightHipRoll: -0.02,
      rightKneePitch: right.kneePitch,
      rightAnklePitch: right.anklePitch,
      rightAnkleRoll: 0,
      flatFootBlend: 0.0,
      leftShoulderPitch: pose.shoulderSwingAmplitude * Math.sin(phi + Math.PI),
      leftShoulderYaw: 0,
      leftShoulderRoll: pose.shoulderAbduction,
      leftElbowPitch: pose.elbowBaseFlexion + elbowOscLeft,
      rightShoulderPitch: pose.shoulderSwingAmplitude * Math.sin(phi),
      rightShoulderYaw: 0,
      rightShoulderRoll: -pose.shoulderAbduction,
      rightElbowPitch: pose.elbowBaseFlexion + elbowOscRight,
      translationalSpeed: pose.translationalSpeed * legScale
    };
  }

  #evaluateLeg(phi, pose) {
    const bias = pose.thighForwardBias || 0;
    const hipPitch = bias + pose.thighSwingAmplitude * Math.sin(phi);

    const swingGate = Math.max(0, Math.sin(phi + Math.PI * 0.5));
    const stanceGate = Math.max(0, Math.sin(phi - Math.PI * 0.5));
    const kneePitch =
      pose.kneeSwingFlexion * Math.pow(swingGate, 1.35) +
      pose.kneeStanceFlexion * Math.pow(stanceGate, 1.5);

    const pushOff = Math.max(0, Math.sin(phi - Math.PI * 0.85));
    const anklePitch = -pose.anklePushOffAmplitude * Math.pow(pushOff, 2);

    return { hipPitch, kneePitch, anklePitch };
  }
}
