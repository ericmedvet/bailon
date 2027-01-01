import { TWO_PI, lerp, smoothstep, lerpPoseState } from './math.js';
import {
  Config,
  REFERENCE_LEG_LENGTH,
  GK_DIVE_SOURCES,
  GK_DIVE_SPECS,
  getGkDiveTargetPose,
  computeBodyDimensions,
  computeJugglingAnchor,
  computeGkCurledBallLocalPos,
  computeGkHandBounceBallLocalPos,
  computeGkRiseKinematics,
  computeGkDiveProfile,
  gkWorldToChestLocal
} from './config.js';

/**
 * Evaluates open-loop periodic dynamic poses and parametric transitions between them.
 */
export class DynamicPoseController {
  constructor(initialPose = 'standing', onStateChange = null) {
    this.currentPose = initialPose;
    this.phase = 0;
    this.transition = null;
    this.onStateChange = onStateChange;
    this.pendingSoundCues = [];
    this.pendingRootTransforms = [];
    this.bodyDimensions = computeBodyDimensions(Config.defaultPhysique);
    this.preferredFoot = 'right';
    this.runSpeedMultiplier = 1.0;
    this.strengthRating = Config.sport?.defaultStrength ?? 3;
    this.agilityRating = Config.sport?.defaultAgility ?? 3;
  }

  setBodyDimensions(dimensions) {
    this.bodyDimensions = dimensions;
  }

  setPreferredFoot(foot) {
    if (foot === 'left' || foot === 'right') {
      this.preferredFoot = foot;
    }
  }

  setSportRatings(strength = this.strengthRating, agility = this.agilityRating) {
    const s = Math.round(Number(strength));
    const a = Math.round(Number(agility));
    if (Number.isFinite(s)) this.strengthRating = Math.max(1, Math.min(5, s));
    if (Number.isFinite(a)) this.agilityRating = Math.max(1, Math.min(5, a));
  }

  /**
   * Convenience trigger for any of the 27 parametric GK dives (`L/C/R` x `H/M/L` x `S/M/L`),
   * automatically routing `catch` -> GSb / GCLb / GCRb and `parry` -> GKS.
   * Cleanly preempts any in-progress upright locomotion transition (e.g. GKS->GKR shuffle or W->GKS)
   * by capturing the live interpolated pose as `overrideFromState` for zero-pop immediate launch.
   */
  requestGkDive(diveCode, outcome = 'catch', options = {}) {
    if (!GK_DIVE_SPECS[diveCode]) return false;
    const targetPose = getGkDiveTargetPose(diveCode, outcome, this.preferredFoot);

    const isGroundedOrCurled = (p) =>
      p === 'groundBack' || p === 'groundFront' ||
      p === 'gkCurledLeftBall' || p === 'gkCurledRightBall';

    let overrideFromState = null;
    if (this.transition !== null) {
      const tr = this.transition;
      const blockedCurves = new Set([
        'gkDive', 'gkRiseFromCurled', 'fallToGroundBack', 'fallToGroundFront',
        'stumbleToStand', 'standingTackle', 'releaseBall', 'firstTouchKick', 'firstTouchRunKick'
      ]);
      if (blockedCurves.has(tr.customCurve) || isGroundedOrCurled(tr.fromPose) || isGroundedOrCurled(tr.toPose)) {
        return false;
      }
      overrideFromState = this.update(0);
      const validSource = GK_DIVE_SOURCES.includes(tr.toPose)
        ? tr.toPose
        : (GK_DIVE_SOURCES.includes(tr.fromPose) ? tr.fromPose : 'gkStanding');
      this.currentPose = validSource;
      this.phase = tr.livePhase ?? tr.fromPhase ?? 0;
      this.transition = null;
    } else if (!GK_DIVE_SOURCES.includes(this.currentPose)) {
      if (isGroundedOrCurled(this.currentPose) || Config.poses[this.currentPose]?.hasBall) {
        return false;
      }
      overrideFromState = this.update(0);
      this.currentPose = 'gkStanding';
      this.phase = 0;
    }

    return this.requestPose(targetPose, {
      ...options,
      variant: 'gkDive',
      diveCode,
      diveOutcome: outcome,
      overrideFromState
    });
  }

  /**
   * Promotes an active `parry` (`-> GKS`) GK dive in-place to its `catch` twin (`-> GSb/GCLb/GCRb`)
   * at ball-hand contact while preserving exact elapsed time & flight kinematics (used in Phase 2).
   */
  promoteGkDiveToCatch() {
    const tr = this.transition;
    if (!tr || tr.customCurve !== 'gkDive' || tr.diveOutcome !== 'parry' || !tr.diveProfile) {
      return false;
    }
    const catchProfile = computeGkDiveProfile(
      tr.diveProfile.code,
      this.strengthRating,
      this.agilityRating,
      this.bodyDimensions,
      'catch',
      this.preferredFoot
    );
    tr.toPose = catchProfile.targetPose;
    tr.toPhase = catchProfile.targetPose === 'gkStandBall' ? Math.PI : 0;
    tr.diveOutcome = 'catch';
    tr.diveProfile = catchProfile;
    tr.duration = catchProfile.duration;
    tr.contactT = catchProfile.contactT;
    this.#notifyStateChange();
    return true;
  }

  setRunSpeedMultiplier(multiplier) {
    const num = Number(multiplier);
    if (Number.isFinite(num) && num > 0.2 && num < 3.0) {
      this.runSpeedMultiplier = num;
    }
  }

  #getPoseSpeedScale(poseName) {
    return (poseName === 'running' || poseName === 'runningCall' || poseName === 'runningBall')
      ? this.runSpeedMultiplier
      : 1.0;
  }

  #getPoseFrequency(poseName) {
    const pose = Config.poses[poseName];
    const baseFreq = pose.stepFrequency || pose.cycleFrequency || 1.0;
    const scale = this.#getPoseSpeedScale(poseName);
    return scale === 1.0 ? baseFreq : baseFreq * Math.pow(scale, 0.85);
  }

  reset(poseName = this.currentPose) {
    this.currentPose = poseName;
    this.phase = 0;
    this.transition = null;
    this.pendingSoundCues = [];
    this.pendingRootTransforms = [];
    this.update(0);
    this.#notifyStateChange();
  }

  #queuePoseEnterSound(poseName) {
    const cue = Config.poses[poseName]?.onEnterSound;
    if (cue && cue.type) {
      this.pendingSoundCues.push({ ...cue, pose: poseName });
    }
  }

  consumeSoundCues() {
    if (this.pendingSoundCues.length === 0) return [];
    const out = this.pendingSoundCues;
    this.pendingSoundCues = [];
    return out;
  }

  consumeRootTransforms() {
    if (this.pendingRootTransforms.length === 0) return [];
    const out = this.pendingRootTransforms;
    this.pendingRootTransforms = [];
    return out;
  }

  #completeTransition(toPose, nextPhase) {
    const completedTr = this.transition;
    const changed = toPose !== this.currentPose;
    if (completedTr && completedTr.completionRootTransform) {
      this.pendingRootTransforms.push(completedTr.completionRootTransform);
    }
    this.currentPose = toPose;
    this.phase = nextPhase;
    this.transition = null;
    if (changed) {
      this.#queuePoseEnterSound(toPose);
    }
    this.#notifyStateChange();
  }

  requestPose(targetPoseName, options = {}) {
    if (this.transition !== null) return false;
    if (!Config.poses[targetPoseName]) return false;

    const key = `${this.currentPose}->${targetPoseName}`;
    const transitionConfig = Config.transitions[key];
    if (transitionConfig) {
      return this.#startTransition(targetPoseName, options);
    }

    if (targetPoseName === this.currentPose) return false;

    // Playground shortcut: allow switching directly between ball/non-ball pose groups
    // until explicit cross-group transitions are added.
    if (this.canJumpInPlayground(targetPoseName)) {
      this.currentPose = targetPoseName;
      this.phase = 0;
      this.#queuePoseEnterSound(targetPoseName);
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
    const leavingBallGroup = Boolean(current.hasBall) && !target.hasBall &&
      (targetPoseName === 'standing' || targetPoseName === 'gkStanding' || targetPoseName === 'refereeStanding');
    if (enteringBallGroup || leavingBallGroup) return true;

    // Allow jumping cleanly into/out of goalkeeper & official group poses in the Poses playground
    if (current.group !== target.group) return true;
    if (target.group === 'goalkeeper' && Boolean(current.hasBall) === Boolean(target.hasBall)) return true;

    // Allow jumping directly to/from isolated static poses that have no transitions yet (e.g. SK)
    const isIsolated = (name) =>
      !Object.keys(Config.transitions).some((k) => k.startsWith(`${name}->`) || k.endsWith(`->${name}`));
    return isIsolated(targetPoseName) || (isIsolated(this.currentPose) && targetPoseName === 'standing');
  }

  #startTransition(targetPoseName, options = {}) {
    const key = `${this.currentPose}->${targetPoseName}`;
    const transitionConfig = Config.transitions[key];
    if (!transitionConfig) return false;

    let duration = transitionConfig.duration;
    let customCurve = transitionConfig.customCurve || null;
    let maxTurnRateOverride = null;
    let tackleSide = null;
    let stumbleSide = null;
    let variant = null;
    let variantConfig = null;
    let contactT = 0.5;
    let heightConfig = null;
    let angleRad = 0;
    let incomingAngleRad = 0;
    let kickType = null;
    let approachDuration = 0;
    let windupDuration = 0;
    let flightDuration = 0;
    let jumpApex = 0;
    let diveProfile = null;
    let diveOutcome = null;

    const isGkDiveRequest =
      (options.variant === 'gkDive' || Boolean(options.diveCode)) &&
      (transitionConfig.customCurve === 'gkDive' || transitionConfig.diveParrySupported);
    const isDefaultGkDive = !isGkDiveRequest && transitionConfig.customCurve === 'gkDive';

    if (isGkDiveRequest || isDefaultGkDive) {
      const requestedCode = (options.diveCode && GK_DIVE_SPECS[options.diveCode])
        ? options.diveCode
        : (transitionConfig.defaultDiveCode || 'CMS');
      diveOutcome = options.diveOutcome || transitionConfig.diveOutcome || (targetPoseName === 'gkStanding' ? 'parry' : 'catch');
      diveProfile = computeGkDiveProfile(
        requestedCode,
        this.strengthRating,
        this.agilityRating,
        this.bodyDimensions,
        diveOutcome,
        this.preferredFoot
      );
      variant = diveProfile.code;
      customCurve = 'gkDive';
      duration = diveProfile.duration;
      contactT = diveProfile.contactT;
      maxTurnRateOverride = 0.0;
    } else if (options.variant === 'flagUp' && transitionConfig.flagUpVariant) {
      variant = 'flagUp';
      variantConfig = transitionConfig.flagUpVariant;
      customCurve = 'officialFlagUp';
      duration = variantConfig.duration ?? 3.50;
    } else if (options.variant === 'flagCorner' && transitionConfig.flagCornerVariant) {
      variant = 'flagCorner';
      variantConfig = transitionConfig.flagCornerVariant;
      customCurve = 'officialFlagCorner';
      duration = variantConfig.duration ?? 3.50;
    } else if (options.variant === 'point' && transitionConfig.pointVariant) {
      variant = 'point';
      variantConfig = transitionConfig.pointVariant;
      customCurve = 'officialPoint';
      duration = variantConfig.duration ?? 3.50;
    } else if (transitionConfig.customCurve === 'officialPoint') {
      variant = 'point';
      variantConfig = transitionConfig.pointVariant || transitionConfig;
      customCurve = 'officialPoint';
      duration = variantConfig.duration ?? transitionConfig.duration ?? 3.50;
    } else if (options.variant === 'waveNo' && transitionConfig.waveNoVariant) {
      variant = 'waveNo';
      variantConfig = transitionConfig.waveNoVariant;
      customCurve = 'officialWaveNo';
      duration = variantConfig.duration ?? 1.60;
    } else if (transitionConfig.customCurve === 'officialWaveNo') {
      variant = 'waveNo';
      variantConfig = transitionConfig.waveNoVariant || transitionConfig;
      customCurve = 'officialWaveNo';
      duration = variantConfig.duration ?? transitionConfig.duration ?? 1.60;
    } else if (options.variant === 'hop' && transitionConfig.hopVariant) {
      variant = 'hop';
      variantConfig = transitionConfig.hopVariant;
      customCurve = 'hurdleHop';
      duration = variantConfig.duration ?? 0.54;
      maxTurnRateOverride = Number.isFinite(variantConfig.maxTurnRate) ? variantConfig.maxTurnRate : 0.6;
    } else if (transitionConfig.customCurve === 'hurdleHop') {
      variant = 'hop';
      variantConfig = transitionConfig;
      customCurve = 'hurdleHop';
      duration = transitionConfig.duration ?? 0.54;
      maxTurnRateOverride = Number.isFinite(transitionConfig.maxTurnRate) ? transitionConfig.maxTurnRate : 0.6;
    } else if (options.variant === 'stumble' && transitionConfig.stumbleVariant) {
      variant = 'stumble';
      variantConfig = transitionConfig.stumbleVariant;
      customCurve = 'stumbleToStand';
      stumbleSide = (options.stumbleSide === 'left' || options.stumbleSide === 'right')
        ? options.stumbleSide
        : this.preferredFoot;
      duration = variantConfig.duration ?? 1.20;
      maxTurnRateOverride = Number.isFinite(variantConfig.maxTurnRate) ? variantConfig.maxTurnRate : 0.0;
    } else if (options.variant === 'tackle' && transitionConfig.tackleVariant) {
      variant = 'tackle';
      variantConfig = transitionConfig.tackleVariant;
      customCurve = 'standingTackle';
      tackleSide = (options.tackleSide === 'left' || options.tackleSide === 'right')
        ? options.tackleSide
        : this.preferredFoot;
      duration = variantConfig.duration ?? 0.46;
      contactT = variantConfig.strikePeak ?? 0.38;
      maxTurnRateOverride = Number.isFinite(variantConfig.maxTurnRate) ? variantConfig.maxTurnRate : 0.4;
    } else if (
      transitionConfig.customCurve === 'releaseBall' ||
      transitionConfig.customCurve === 'firstTouchKick' ||
      transitionConfig.customCurve === 'firstTouchRunKick'
    ) {
      const defaults = transitionConfig.defaults || {};
      const requestedKickSpeed = options.kickSpeed ?? options.speed;
      const speedKey = transitionConfig.speeds?.[requestedKickSpeed] ? requestedKickSpeed : (defaults.speed || 'M');
      const speedCfg = transitionConfig.speeds[speedKey];
      kickType = speedCfg.kickType;
      windupDuration = speedCfg.windupDuration;
      flightDuration = speedCfg.flightDuration;
      jumpApex = speedCfg.jumpApex || 0;
      if (transitionConfig.customCurve === 'firstTouchKick' || transitionConfig.customCurve === 'firstTouchRunKick') {
        if (options.liveFirstTouch) {
          approachDuration = windupDuration;
        } else {
          const requestedIncomingSpeed = options.incomingSpeed ?? options.speed;
          const incomingSpeedKey = transitionConfig.incomingSpeeds?.[requestedIncomingSpeed]
            ? requestedIncomingSpeed
            : (defaults.incomingSpeed || 'M');
          const incomingCfg = transitionConfig.incomingSpeeds?.[incomingSpeedKey];
          approachDuration = Math.max(windupDuration, incomingCfg?.approachDuration ?? speedCfg.approachDuration ?? windupDuration);
        }
        duration = approachDuration + speedCfg.followThroughDuration;
        contactT = duration > 0 ? approachDuration / duration : 0.55;

        const requestedInAngle = options.incomingAngle ?? options.angle;
        const inAngleKey = transitionConfig.angles?.[requestedInAngle] ? requestedInAngle : (defaults.angle || 'center');
        incomingAngleRad = transitionConfig.angles[inAngleKey]?.rad ?? 0;
      } else {
        duration = speedCfg.windupDuration + speedCfg.followThroughDuration;
        contactT = duration > 0 ? windupDuration / duration : 0.44;
      }

      const heightKey = transitionConfig.heights?.[options.height] ? options.height : (defaults.height || 'L');
      heightConfig = transitionConfig.heights[heightKey];

      const requestedOutAngle = options.outgoingAngle ?? options.angle;
      const angleKey = transitionConfig.angles?.[requestedOutAngle] ? requestedOutAngle : (defaults.angle || 'center');
      angleRad = transitionConfig.angles[angleKey]?.rad ?? 0;
    } else if (transitionConfig.customCurve === 'fallToGroundBack' || transitionConfig.customCurve === 'fallToGroundFront') {
      const defaults = transitionConfig.defaults || {};
      const defaultVariant = defaults.variant || Object.keys(transitionConfig.variants || {})[0];
      const requestedVariant = options.variant || defaultVariant;
      variant = transitionConfig.variants?.[requestedVariant] ? requestedVariant : defaultVariant;
      variantConfig = transitionConfig.variants[variant];
      const fallDuration = variantConfig?.fallDuration ?? 0.44;
      const settleDuration = variantConfig?.settleDuration ?? 0.34;
      duration = fallDuration + settleDuration;
    } else if (transitionConfig.variants) {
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

      const requestedInSpeed = options.incomingSpeed ?? options.speed;
      const speedKey = transitionConfig.speeds?.[requestedInSpeed] ? requestedInSpeed : (defaults.speed || 'M');
      const speedCfg = transitionConfig.speeds?.[speedKey];
      const approachDurationVal = speedCfg?.approachDuration ?? 0.52;
      const controlDuration = variantConfig?.controlDuration ?? 0.55;
      duration = approachDurationVal + controlDuration;
      contactT = duration > 0 ? approachDurationVal / duration : 0.5;

      const requestedInAngle = options.incomingAngle ?? options.angle;
      const angleKey = transitionConfig.angles?.[requestedInAngle] ? requestedInAngle : (defaults.angle || 'center');
      angleRad = transitionConfig.angles?.[angleKey]?.rad ?? 0;
      incomingAngleRad = angleRad;
    }

    let toPhase = 0;
    if (transitionConfig.customCurve === 'launchStandToMove') {
      // Align landing phase so the non-preferred leg finishes pushing off while the preferred leg completes the first forward stride
      toPhase = this.preferredFoot === 'left' ? Math.PI * 0.5 : Math.PI * 1.5;
    } else if (transitionConfig.customCurve === 'scoopToJuggle') {
      // Hand off to SJb right as the scooped ball reaches its hip-height apex (phi = pi)
      toPhase = Math.PI;
    } else if (transitionConfig.customCurve === 'standUpFromFrontToJog') {
      // Land in jogging phase where the planted strong foot finishes push-off (sin = -1)
      // and the weak leg completes the first forward jog drive (sin = +1).
      toPhase = this.preferredFoot === 'left' ? Math.PI * 1.5 : Math.PI * 0.5;
    } else if (customCurve === 'standingTackle' && targetPoseName === 'walking') {
      // Align landing walking phase so chosen tackling leg transitions smoothly from forward plant into stance push-off
      toPhase = (tackleSide || this.preferredFoot) === 'left' ? Math.PI * 0.5 : Math.PI * 1.5;
    } else if (customCurve === 'hurdleHop') {
      const hopMode = variantConfig?.mode || transitionConfig.mode || 'run';
      if (hopMode === 'stand') {
        toPhase = this.phase;
      } else {
        // Align landing stride so lead (preferred) leg lands cleanly into stance
        toPhase = this.preferredFoot === 'left' ? Math.PI * 0.65 : Math.PI * 1.65;
      }
    } else if (customCurve === 'gkRiseFromCurled') {
      // Hand off to GSb right as the ball is cradled calmly in both hands (phi = pi)
      toPhase = Math.PI;
    } else if (customCurve === 'gkDive') {
      toPhase = targetPoseName === 'gkStandBall' ? Math.PI : 0;
    } else if (customCurve === 'launchStandToOmni') {
      if (
        targetPoseName === 'walkingLeft' || targetPoseName === 'walkingRight' ||
        targetPoseName === 'joggingLeft' || targetPoseName === 'joggingRight' ||
        targetPoseName === 'gkLeft' || targetPoseName === 'gkRight'
      ) {
        // Start right at narrow gathered feet (phi = 1.5*PI) so lead leg immediately steps outward cleanly
        toPhase = Math.PI * 1.5;
      } else {
        // Forward/backward GK or omni walk/jog: step cleanly with preferred foot first
        toPhase = this.preferredFoot === 'left' ? 0 : Math.PI;
      }
    }

    const startAtContact = Boolean(options.startAtContact);
    const initialElapsed = startAtContact ? duration * contactT : 0;

    this.transition = {
      fromPose: this.currentPose,
      toPose: targetPoseName,
      fromPhase: this.phase,
      toPhase,
      livePhase: this.phase,
      elapsed: initialElapsed,
      startElapsed: initialElapsed,
      liveCatch: startAtContact,
      liveFirstTouch: Boolean(options.liveFirstTouch),
      duration,
      arcDip: customCurve === 'standingTackle' ? 0.0 : transitionConfig.arcDip,
      customCurve,
      maxTurnRate: maxTurnRateOverride,
      tackleSide,
      stumbleSide,
      tackleResolved: false,
      transitionConfig,
      variant,
      variantConfig,
      kickType,
      approachDuration,
      windupDuration,
      flightDuration,
      jumpApex,
      contactT,
      heightConfig,
      angleRad: typeof options.angleRad === 'number' ? options.angleRad : angleRad,
      incomingAngleRad,
      arrivalLocalPos: options.arrivalLocalPos ? { ...options.arrivalLocalPos } : null,
      arrivalWorldPos: options.arrivalWorldPos ? { ...options.arrivalWorldPos } : null,
      freeLaunchVelocity: options.freeLaunchVelocity ? { ...options.freeLaunchVelocity } : null,
      freeLaunchSpin: Number(options.freeLaunchSpin) || 0,
      kickAction: options.kickAction || null,
      isMaxPowerShot: Boolean(options.isMaxPowerShot),
      diveProfile,
      diveOutcome,
      isRushClaim: Boolean(options.isRushClaim),
      smotherResolved: false,
      diveTurfCueEmitted: false,
      overrideFromState: options.overrideFromState ? { ...options.overrideFromState } : null
    };

    this.#notifyStateChange();
    return true;
  }

  canTransitionTo(targetPoseName) {
    if (this.transition !== null) return false;
    return Boolean(Config.transitions[`${this.currentPose}->${targetPoseName}`]);
  }

  /**
   * Returns true if the currently active transition is an upright no-ball
   * locomotion transition across {S, W, J, R} that has an equivalent with-ball twin.
   */
  canPromoteLocomotionTransitionToBall() {
    const tr = this.transition;
    if (!tr || tr.customCurve === 'standingTackle' || tr.customCurve === 'stumbleToStand') return false;
    const map = { standing: 'standingBall', walking: 'walkingBall', jogging: 'joggingBall', running: 'runningBall', runningCall: 'runningBall' };
    const nextFrom = map[tr.fromPose];
    const nextTo = map[tr.toPose];
    if (!nextFrom || !nextTo || nextFrom === nextTo) return false;
    return Boolean(Config.transitions[`${nextFrom}->${nextTo}`]);
  }

  /**
   * Promotes an active upright no-ball locomotion transition (e.g. S->W, W->J, J->R) in-place into its
   * with-ball twin (Sb->Wb, Wb->Jb, Jb->Rb) while preserving normalized temporal progress, so trapping a free
   * ball mid-transition lands cleanly in a ball-carrying pose without breaking graph invariants.
   */
  promoteLocomotionTransitionToBall() {
    if (!this.canPromoteLocomotionTransitionToBall()) return null;
    const tr = this.transition;
    const map = { standing: 'standingBall', walking: 'walkingBall', jogging: 'joggingBall', running: 'runningBall', runningCall: 'runningBall' };
    const nextFrom = map[tr.fromPose];
    const nextTo = map[tr.toPose];
    const nextCfg = Config.transitions[`${nextFrom}->${nextTo}`];
    const progress = tr.duration > 0 ? Math.max(0, Math.min(1, tr.elapsed / tr.duration)) : 1;

    this.currentPose = nextFrom;
    tr.fromPose = nextFrom;
    tr.toPose = nextTo;
    tr.duration = nextCfg.duration;
    tr.elapsed = progress * nextCfg.duration;
    tr.arcDip = nextCfg.arcDip;
    tr.customCurve = nextCfg.customCurve || null;
    tr.transitionConfig = nextCfg;

    this.#notifyStateChange();
    return nextTo;
  }

  /**
   * Promotes an active standingTackle transition (to S or W) in-place so the tackler recovers
   * directly into Sb or Wb when winning clean ball possession during the tackle strike window.
   */
  promoteTackleTransitionToBall() {
    const tr = this.transition;
    if (!tr || tr.customCurve !== 'standingTackle') return null;
    const nextTo = tr.toPose === 'standing'
      ? 'standingBall'
      : tr.toPose === 'walking'
        ? 'walkingBall'
        : null;
    if (!nextTo) return null;
    tr.toPose = nextTo;
    this.#notifyStateChange();
    return nextTo;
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
    const state = this.#computeRawPoseState(dt);
    return this.#enforceArmHipClearance(state);
  }

  /**
   * Ensures arms clear the pelvis and upper thighs by at least forearm thickness on narrow-shoulder /
   * wide-pelvis physiques, smoothly gated off for intentionally crossed (SW) or overhead (GF) arms.
   */
  #enforceArmHipClearance(pose) {
    const d = this.bodyDimensions;
    if (!d || !pose) return pose;
    if (this.currentPose === 'standingKneeling' && !this.transition) return pose;
    if (
      this.transition &&
      (this.transition.customCurve === 'standUpFromKneeling' ||
        this.transition.customCurve === 'kneelFromStanding')
    ) {
      return pose;
    }

    const chestYaw = pose.chestYaw || 0;
    const pelvisTwistExtra = d.torsoDepth * 0.5 * Math.abs(Math.sin(chestYaw));
    const pelvisOuterX = d.pelvisWidth * 0.5 + pelvisTwistExtra;
    const shX = d.shoulderOffset * Math.cos(chestYaw);
    // Desired lateral distance from hip outer surface to arm centerline:
    // arm inner half-width (~1.08 * forearmRadius) + 1.0 * forearm thickness (2.0 * forearmRadius)
    const armMargin = d.forearmRadius * 3.08;

    const strongSide = this.preferredFoot === 'left' ? 'left' : 'right';
    const isOfficialStrongArmGesture =
      (!this.transition && (
        this.currentPose === 'refereePointing' ||
        this.currentPose === 'refereePointLeft' ||
        this.currentPose === 'refereePointRight'
      )) ||
      (this.transition && (
        this.transition.customCurve === 'officialPoint' ||
        this.transition.customCurve === 'officialWaveNo' ||
        this.transition.customCurve === 'officialFlagUp' ||
        this.transition.customCurve === 'officialFlagCorner' ||
        this.transition.fromPose === 'refereePointing' ||
        this.transition.toPose === 'refereePointing' ||
        this.transition.fromPose === 'refereePointLeft' ||
        this.transition.toPose === 'refereePointLeft' ||
        this.transition.fromPose === 'refereePointRight' ||
        this.transition.toPose === 'refereePointRight'
      ));

    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      const shPitch = pose[`${side}ShoulderPitch`] || 0;
      const shYaw = pose[`${side}ShoulderYaw`] || 0;
      const shRoll = pose[`${side}ShoulderRoll`] || 0;
      const elPitch = pose[`${side}ElbowPitch`] || 0;

      // Do not perturb a forward-raised or overhead/45°-signaling official gesture arm once clear of hips
      if (isOfficialStrongArmGesture) {
        if (side === strongSide && shPitch < -0.65) continue;
        if (side === 'right' && this.transition?.customCurve === 'officialFlagUp' && shPitch < -0.65) continue;
        if (side === 'right' && this.transition?.customCurve === 'officialFlagCorner' && -shRoll > 0.55) continue;
      }

      // Smoothly disable when arms are intentionally crossed across chest (SW) or overhead (GF)
      const yawGate = 1 - smoothstep(Math.max(0, Math.min(1, (Math.abs(shYaw) - 0.55) / 0.45)));
      const pitchGate = smoothstep(Math.max(0, Math.min(1, (shPitch + 1.95) / 0.45)));
      const gate = yawGate * pitchGate;
      if (gate <= 1e-4) continue;

      const hipSpread = Math.max(0, sign * (pose[`${side}HipRoll`] || 0));
      const shToHipVert = d.chestHeight * 0.92 + d.pelvisHeight;
      const armReachBelowHip = Math.max(0, Math.min(d.thighLength * 0.50, (d.upperArmLength + d.forearmLength) - shToHipVert));
      const thighOuterX = d.hipOffset + d.thighRadius * 1.15 + armReachBelowHip * Math.sin(hipSpread);
      const hipOuterX = Math.max(pelvisOuterX, thighOuterX);

      const dx = hipOuterX + armMargin - shX;
      if (dx <= 0) continue;

      // Effective vertical lever arm down to pelvis/upper-thigh height
      const armReachVert =
        d.upperArmLength * Math.cos(Math.min(1.05, Math.abs(shPitch))) +
        d.forearmLength * 0.40 * Math.cos(Math.min(1.15, Math.abs(shPitch - elPitch)));
      const hipDropVert = d.chestHeight * 0.92 + d.pelvisHeight * 0.55;
      const effLever = Math.max(0.14, Math.min(armReachVert, hipDropVert));

      const reqRoll = Math.min(0.95, Math.asin(Math.min(0.90, dx / effLever)));
      const curOutward = sign * shRoll;
      if (reqRoll > curOutward) {
        pose[`${side}ShoulderRoll`] = sign * lerp(curOutward, reqRoll, gate);
      }
    }

    return pose;
  }

  #computeRawPoseState(dt) {
    if (this.transition) {
      const tr = this.transition;
      tr.elapsed += dt;

      const fromState = tr.overrideFromState || this.#evaluatePose(tr.fromPose, tr.fromPhase);
      const toState = this.#evaluatePose(tr.toPose, tr.toPhase);

      const rawT = tr.duration > 0 ? Math.min(1, tr.elapsed / tr.duration) : 1;
      if (
        tr.customCurve === 'releaseBall' ||
        tr.customCurve === 'firstTouchKick' ||
        tr.customCurve === 'firstTouchRunKick'
      ) {
        const fromPoseCfg = Config.poses[tr.fromPose];
        const toPoseCfg = Config.poses[tr.toPose];
        const isFirstTouch = tr.customCurve === 'firstTouchKick' || tr.customCurve === 'firstTouchRunKick';
        const isAirborneRun = tr.customCurve === 'firstTouchRunKick';
        const isSourceMoving = (fromPoseCfg.translationalSpeed || 0) > 0;
        const isTargetMoving = (toPoseCfg.translationalSpeed || 0) > 0;
        const kickStartTime = isFirstTouch
          ? Math.max(0, (tr.approachDuration || 0) - (tr.windupDuration || 0))
          : 0;
        const kickSpan = Math.max(0.05, tr.duration - kickStartTime);
        const kickT = isFirstTouch
          ? Math.max(0, Math.min(1, (tr.elapsed - kickStartTime) / kickSpan))
          : rawT;
        const kickContactT = isFirstTouch
          ? ((tr.windupDuration || 0) / kickSpan)
          : (tr.contactT ?? 0.44);
        const strikePeakT = kickContactT + (1 - kickContactT) * 0.34;
        const resumePhaseStart = this.preferredFoot === 'left' ? Math.PI * 0.5 : Math.PI * 1.5;

        let kickState;
        if (isFirstTouch && tr.elapsed < kickStartTime) {
          if (isSourceMoving) {
            const fromFreq = fromPoseCfg.stepFrequency || fromPoseCfg.cycleFrequency || 1.0;
            tr.livePhase = (tr.livePhase + TWO_PI * fromFreq * dt) % TWO_PI;
            tr.kickFromPhase = tr.livePhase;
          }
          const liveFrom = isSourceMoving ? this.#evaluatePose(tr.fromPose, tr.livePhase) : fromState;
          const prepU = kickStartTime > 0 ? smoothstep(tr.elapsed / kickStartTime) : 1;
          kickState = {
            ...liveFrom,
            chestPitch: liveFrom.chestPitch + 0.04 * prepU,
            headPitch: liveFrom.headPitch + 0.14 * prepU
          };
          if (isSourceMoving) {
            // Raise the opposite balance arm dynamically already while the incoming ball approaches
            const isLeftPref = this.preferredFoot === 'left';
            const oppSide = isLeftPref ? 'right' : 'left';
            const oppSign = isLeftPref ? -1 : 1;
            kickState[`${oppSide}ShoulderPitch`] = lerp(liveFrom[`${oppSide}ShoulderPitch`], -0.82, 0.78 * prepU);
            kickState[`${oppSide}ShoulderRoll`] = liveFrom[`${oppSide}ShoulderRoll`] + oppSign * 0.44 * prepU;
            kickState[`${oppSide}ElbowPitch`] = lerp(liveFrom[`${oppSide}ElbowPitch`], 0.56, 0.65 * prepU);
          }
          tr.kickEntryState = kickState;
        } else {
          const kickFromState = (isFirstTouch && tr.kickEntryState)
            ? tr.kickEntryState
            : (isFirstTouch && isSourceMoving && tr.kickFromPhase !== undefined)
              ? this.#evaluatePose(tr.fromPose, tr.kickFromPhase)
              : fromState;
          let targetState = toState;
          if (isTargetMoving) {
            const toFreq = toPoseCfg.stepFrequency || toPoseCfg.cycleFrequency || 1.0;
            const resumeThreshold = isAirborneRun ? 0.76 : strikePeakT;
            if (kickT <= resumeThreshold) {
              tr.livePhase = resumePhaseStart;
            } else {
              tr.livePhase = (tr.livePhase + TWO_PI * toFreq * dt) % TWO_PI;
            }
            targetState = this.#evaluatePose(tr.toPose, tr.livePhase);
          }

          if (isAirborneRun) {
            const evalTr = { ...tr, contactT: kickContactT, duration: kickSpan };
            kickState = this.#evaluateFirstTouchRunKick(kickFromState, targetState, kickT, evalTr);
          } else {
            const evalTr = isFirstTouch
              ? { ...tr, contactT: kickContactT, duration: kickSpan, extraOppArmLift: isSourceMoving }
              : tr;
            kickState = this.#evaluateReleaseBall(kickFromState, targetState, kickT, evalTr, isTargetMoving);
          }
        }

        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, isTargetMoving ? tr.livePhase : tr.toPhase);
        }
        return kickState;
      }

      if (tr.customCurve === 'trapInMotion') {
        const frequency = this.#getPoseFrequency(tr.toPose);
        const fromBase = tr.toPose.replace(/Ball$/, '');
        const isCrossSpeedOrOmni = tr.fromPose !== fromBase;
        const fromPoseCfg = Config.poses[tr.fromPose];
        const isFromStanding =
          (fromPoseCfg?.translationalSpeed || 0) === 0 &&
          (fromPoseCfg?.lateralSpeed || 0) === 0;
        const blendEnd = Math.max(0.26, Math.min(0.52, tr.contactT ?? 0.45));
        const gaitBlend = isCrossSpeedOrOmni ? smoothstep(Math.min(1, rawT / blendEnd)) : 1;
        const liveFreq = isCrossSpeedOrOmni && !isFromStanding
          ? lerp(this.#getPoseFrequency(tr.fromPose), frequency, gaitBlend)
          : frequency;
        tr.livePhase = (tr.livePhase + TWO_PI * liveFreq * dt) % TWO_PI;
        let gaitState = this.#evaluatePose(tr.toPose, tr.livePhase);
        if (isCrossSpeedOrOmni) {
          const fromLive = isFromStanding
            ? this.#evaluatePose(tr.fromPose, tr.fromPhase)
            : this.#evaluatePose(tr.fromPose, tr.livePhase);
          gaitState = lerpPoseState(fromLive, gaitState, gaitBlend);
        }
        let motionState = this.#evaluateTrapInMotion(gaitState, rawT, tr);
        if (tr.liveCatch) {
          const catchAge = Math.max(0, tr.elapsed - (tr.startElapsed || 0));
          const entryEase = smoothstep(Math.min(1, catchAge / 0.10));
          motionState = lerpPoseState(gaitState, motionState, entryEase);
        }
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.livePhase);
        }
        return motionState;
      }

      if (tr.customCurve === 'officialPoint') {
        const frequency = this.#getPoseFrequency(tr.toPose);
        tr.livePhase = (tr.livePhase + TWO_PI * frequency * dt) % TWO_PI;
        const baseLive = this.#evaluatePose(tr.toPose, tr.livePhase);
        const pointed = this.#evaluateOfficialPoint(baseLive, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.livePhase);
        }
        return pointed;
      }

      if (tr.customCurve === 'officialWaveNo') {
        const frequency = this.#getPoseFrequency(tr.toPose);
        tr.livePhase = (tr.livePhase + TWO_PI * frequency * dt) % TWO_PI;
        const baseLive = this.#evaluatePose(tr.toPose, tr.livePhase);
        const waved = this.#evaluateOfficialWaveNo(baseLive, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.livePhase);
        }
        return waved;
      }

      if (tr.customCurve === 'officialFlagUp' || tr.customCurve === 'officialFlagCorner') {
        const frequency = this.#getPoseFrequency(tr.toPose);
        tr.livePhase = (tr.livePhase + TWO_PI * frequency * dt) % TWO_PI;
        const baseLive = this.#evaluatePose(tr.toPose, tr.livePhase);
        const signaled = this.#evaluateOfficialFlagSignal(baseLive, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.livePhase);
        }
        return signaled;
      }

      if (tr.customCurve === 'stumbleToStand') {
        const stumbleState = this.#evaluateStumbleToStand(fromState, toState, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.toPhase);
        }
        return stumbleState;
      }

      if (tr.customCurve === 'hurdleHop') {
        const isTargetMoving = (Config.poses[tr.toPose]?.translationalSpeed || 0) > 0;
        let targetState = toState;
        if (isTargetMoving) {
          const toFreq = this.#getPoseFrequency(tr.toPose);
          if (rawT <= 0.72) {
            tr.livePhase = tr.toPhase;
          } else {
            tr.livePhase = (tr.livePhase + TWO_PI * toFreq * dt) % TWO_PI;
          }
          targetState = this.#evaluatePose(tr.toPose, tr.livePhase);
        }
        const hopState = this.#evaluateHurdleHop(fromState, targetState, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, isTargetMoving ? tr.livePhase : tr.toPhase);
        }
        return hopState;
      }

      if (tr.customCurve === 'standingTackle') {
        const isTargetMoving = (Config.poses[tr.toPose]?.translationalSpeed || 0) > 0;
        let targetState = toState;
        if (isTargetMoving) {
          const toFreq = this.#getPoseFrequency(tr.toPose);
          if (rawT <= 0.56) {
            tr.livePhase = tr.toPhase;
          } else {
            tr.livePhase = (tr.livePhase + TWO_PI * toFreq * dt) % TWO_PI;
          }
          targetState = this.#evaluatePose(tr.toPose, tr.livePhase);
        }
        const tackleState = this.#evaluateStandingTackle(fromState, targetState, rawT, tr);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, isTargetMoving ? tr.livePhase : tr.toPhase);
        }
        return tackleState;
      }

      if (tr.customCurve === 'shiftGait') {
        const fromFreq = this.#getPoseFrequency(tr.fromPose);
        const toFreq = this.#getPoseFrequency(tr.toPose);
        const liveFreq = lerp(fromFreq, toFreq, smoothstep(rawT));
        tr.livePhase = (tr.livePhase + TWO_PI * liveFreq * dt) % TWO_PI;

        const shiftedState = this.#evaluateShiftGait(rawT, tr, liveFreq);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.livePhase);
        }
        return shiftedState;
      }

      if (tr.customCurve === 'shiftOmniGait') {
        const fromFreq = this.#getPoseFrequency(tr.fromPose);
        const toFreq = this.#getPoseFrequency(tr.toPose);
        const liveFreq = lerp(fromFreq, toFreq, smoothstep(rawT));
        tr.livePhase = (tr.livePhase + TWO_PI * liveFreq * dt) % TWO_PI;
        const normPhase = ((tr.livePhase % TWO_PI) + TWO_PI) % TWO_PI;
        const fromLive = this.#evaluatePose(tr.fromPose, normPhase);
        const toLive = this.#evaluatePose(tr.toPose, normPhase);
        const blended = lerpPoseState(fromLive, toLive, smoothstep(rawT));
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, normPhase);
        }
        return blended;
      }

      if (tr.customCurve === 'launchStandToOmni') {
        const toFreq = this.#getPoseFrequency(tr.toPose);
        if (tr.elapsed <= dt + 1e-6) {
          tr.livePhase = tr.toPhase;
        } else {
          tr.livePhase = (tr.livePhase + TWO_PI * toFreq * dt * (0.35 + 0.65 * smoothstep(rawT))) % TWO_PI;
        }
        const normPhase = ((tr.livePhase % TWO_PI) + TWO_PI) % TWO_PI;
        const toLive = this.#evaluatePose(tr.toPose, normPhase);
        const alpha = smoothstep(rawT);
        const blended = lerpPoseState(fromState, toLive, alpha);
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, normPhase);
        }
        return blended;
      }

      if (
        tr.customCurve === 'standUpFromBack' ||
        tr.customCurve === 'standUpFromFront' ||
        tr.customCurve === 'standUpFromFrontToJog' ||
        tr.customCurve === 'fallToGroundBack' ||
        tr.customCurve === 'fallToGroundFront' ||
        tr.customCurve === 'trapToStandingBall' ||
        tr.customCurve === 'brakeRunToStand' ||
        tr.customCurve === 'launchStandToMove' ||
        tr.customCurve === 'stepBallControl' ||
        tr.customCurve === 'scoopToJuggle' ||
        tr.customCurve === 'dropFromJuggle' ||
        tr.customCurve === 'stepWideStance' ||
        tr.customCurve === 'standUpFromKneeling' ||
        tr.customCurve === 'kneelFromStanding' ||
        tr.customCurve === 'gkRiseFromCurled' ||
        tr.customCurve === 'gkDropBallToFeet' ||
        tr.customCurve === 'gkDive'
      ) {
        let customBlended;
        if (tr.customCurve === 'standUpFromBack') {
          customBlended = this.#evaluateStandUpFromBack(fromState, toState, rawT);
        } else if (tr.customCurve === 'standUpFromFront') {
          customBlended = this.#evaluateStandUpFromFront(fromState, toState, rawT);
        } else if (tr.customCurve === 'standUpFromFrontToJog') {
          customBlended = this.#evaluateStandUpFromFrontToJog(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'fallToGroundBack') {
          customBlended = this.#evaluateFallToGroundBack(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'fallToGroundFront') {
          customBlended = this.#evaluateFallToGroundFront(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'brakeRunToStand') {
          customBlended = this.#evaluateBrakeRunToStand(fromState, toState, rawT);
        } else if (tr.customCurve === 'launchStandToMove') {
          customBlended = this.#evaluateLaunchStandToMove(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'stepBallControl') {
          customBlended = this.#evaluateStepBallControl(fromState, toState, rawT);
        } else if (tr.customCurve === 'scoopToJuggle') {
          customBlended = this.#evaluateScoopToJuggle(fromState, toState, rawT);
        } else if (tr.customCurve === 'dropFromJuggle') {
          customBlended = this.#evaluateDropFromJuggle(fromState, toState, rawT);
        } else if (tr.customCurve === 'stepWideStance') {
          customBlended = this.#evaluateStepWideStance(fromState, toState, rawT);
        } else if (tr.customCurve === 'standUpFromKneeling') {
          customBlended = this.#evaluateStandUpFromKneeling(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'kneelFromStanding') {
          customBlended = this.#evaluateKneelFromStanding(fromState, toState, rawT);
        } else if (tr.customCurve === 'gkRiseFromCurled') {
          customBlended = this.#evaluateGkRiseFromCurled(fromState, toState, rawT, tr);
        } else if (tr.customCurve === 'gkDropBallToFeet') {
          customBlended = this.#evaluateGkDropBallToFeet(fromState, toState, rawT);
        } else if (tr.customCurve === 'gkDive') {
          customBlended = this.#evaluateGkDive(fromState, toState, rawT, tr);
        } else {
          customBlended = this.#evaluateTrapToStandingBall(fromState, toState, rawT, tr);
          if (tr.liveCatch) {
            const catchAge = Math.max(0, tr.elapsed - (tr.startElapsed || 0));
            const entryEase = smoothstep(Math.min(1, catchAge / 0.10));
            customBlended = lerpPoseState(fromState, customBlended, entryEase);
          }
        }
        if (rawT >= 1) {
          this.#completeTransition(tr.toPose, tr.toPhase);
        }
        return customBlended;
      }

      const alpha = smoothstep(rawT);
      const blended = lerpPoseState(fromState, toState, alpha);
      blended.pelvisOffsetY -= Math.sin(rawT * Math.PI) * tr.arcDip * this.#getLegScale();

      if (rawT >= 1) {
        this.#completeTransition(tr.toPose, tr.toPhase);
      }

      return blended;
    }

    const frequency = this.#getPoseFrequency(this.currentPose);
    this.phase = (this.phase + TWO_PI * frequency * dt) % TWO_PI;
    return this.#evaluatePose(this.currentPose, this.phase);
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
    const isChestTrap = variant === 'high' || variant === 'highSteep';
    const isSteepChest = variant === 'highSteep';
    const contactT = tr.contactT ?? (isChestTrap ? 0.46 : 0.50);
    const settleToStance = smoothstep(Math.min(1, t / Math.max(0.15, contactT)));
    const base = lerpPoseState(fromState, toState, settleToStance);
    const fromPlanarSpeed = Math.hypot(fromState.translationalSpeed || 0, fromState.lateralSpeed || 0);
    const speedFactor = Math.min(1, fromPlanarSpeed / 4.0);
    const translationalSpeed = (fromState.translationalSpeed || 0) * (1 - settleToStance);
    const lateralSpeed = (fromState.lateralSpeed || 0) * (1 - settleToStance);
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

    if (isChestTrap) {
      const prepLead = Math.min(contactT, 0.36 / Math.max(tr.duration, 0.2));
      const prepStart = Math.max(0, contactT - prepLead);
      const afterContact = Math.max(0.05, 1 - contactT);
      const open =
        smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart)) *
        (1 - smoothstep((t - (contactT + afterContact * 0.18)) / (afterContact * 0.55)));
      const absorb = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.42))) * Math.PI);
      const footTap = Math.sin(Math.min(1, Math.max(0, (t - (contactT + afterContact * 0.46)) / (afterContact * 0.48))) * Math.PI);

      // SHH (steep >30° descending ball): deeper bent knees, ~20° backward torso lean, head tilted upward
      // tracking the falling ball, and arms extended forward with hands lifted near shoulder height.
      const pelvisPitch = isSteepChest
        ? (base.pelvisPitch - 0.22 * open - 0.08 * absorb - 0.05 * brakeBrace)
        : (base.pelvisPitch - 0.15 * open - 0.06 * absorb - 0.05 * brakeBrace);
      const chestPitch = isSteepChest
        ? (base.chestPitch - 0.34 * open - 0.10 * absorb - 0.05 * brakeBrace)
        : (base.chestPitch - 0.18 * open - 0.08 * absorb - 0.05 * brakeBrace);
      const standKnee = isSteepChest
        ? (base.leftKneePitch + 0.44 * open + 0.18 * absorb + 0.14 * brakeBrace)
        : (base.leftKneePitch + 0.18 * open + 0.10 * absorb + 0.14 * brakeBrace);
      const standHip = isSteepChest
        ? (base.leftHipPitch + 0.22 * open + 0.10 * absorb + 0.08 * brakeBrace)
        : (base.leftHipPitch + 0.08 * open + 0.06 * absorb + 0.08 * brakeBrace);
      const spread = base.leftHipRoll;

      const prefHip = standHip + 0.22 * footTap;
      const prefKnee = standKnee + 0.10 * footTap;
      const standingPelvisY = computeStandingPelvisOffsetY(pelvisPitch, standHip, standKnee, spread);

      // World-space gaze curve for SHH: rises rapidly to +15° up on steep ball approach, drops rapidly
      // to +5° up by chest contact, then returns slowly to natural base gaze by transition end.
      let headPitch;
      if (isSteepChest) {
        const uPrep = Math.max(0, Math.min(1, (t - prepStart) / Math.max(0.05, contactT - prepStart)));
        const uPost = Math.max(0, Math.min(1, (t - contactT) / afterContact));
        const gazeIn = smoothstep(Math.min(1, uPrep / 0.35));
        const gazeOut = 1 - smoothstep(Math.max(0, (uPost - 0.22) / 0.78));
        const gazeEnv = gazeIn * gazeOut;
        const dropTo5 = smoothstep(Math.max(0, (uPrep - 0.48) / 0.52));
        const targetUpRad = lerp((15 * Math.PI) / 180, (5 * Math.PI) / 180, dropTo5);
        const worldCompensatedLocal = -targetUpRad - (pelvisPitch + chestPitch);
        headPitch = lerp(base.headPitch, worldCompensatedLocal, gazeEnv);
      } else {
        headPitch = base.headPitch + 0.14 * open + 0.06 * absorb + 0.20 * footTap;
      }

      const shoulderPitch = isSteepChest
        ? lerp(base.leftShoulderPitch, -1.02, open) - 0.08 * absorb
        : (base.leftShoulderPitch - 0.22 * open);
      const shoulderRollDelta = isSteepChest
        ? (0.46 * open + 0.10 * absorb)
        : (0.38 * open + 0.10 * absorb);
      const elbowPitch = isSteepChest
        ? lerp(base.leftElbowPitch, 0.56, open) + 0.10 * absorb
        : (base.leftElbowPitch - 0.16 * open);

      return {
        ...base,
        pelvisOffsetY: lerp(fromState.pelvisOffsetY, standingPelvisY, settleToStance),
        pelvisPitch,
        pelvisYaw: base.pelvisYaw * (1 - open) - 0.06 * prefSign * footTap,
        chestPitch,
        chestYaw: base.chestYaw * (1 - open),
        headPitch,
        leftHipPitch: isLeftPreferred ? prefHip : standHip,
        leftKneePitch: isLeftPreferred ? prefKnee : standKnee,
        rightHipPitch: isLeftPreferred ? standHip : prefHip,
        rightKneePitch: isLeftPreferred ? standKnee : prefKnee,
        leftShoulderPitch: shoulderPitch,
        leftShoulderRoll: base.leftShoulderRoll + shoulderRollDelta,
        leftElbowPitch: elbowPitch,
        rightShoulderPitch: shoulderPitch,
        rightShoulderRoll: base.rightShoulderRoll - shoulderRollDelta,
        rightElbowPitch: elbowPitch,
        flatFootBlend: lerp(fromState.flatFootBlend, 1.0, settleToStance),
        translationalSpeed,
        lateralSpeed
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
      translationalSpeed,
      lateralSpeed
    };
  }

  #evaluateBrakeRunToStand(fromState, toState, t) {
    const d = this.bodyDimensions;
    // Plant both feet quickly (by t ~ 0.24), then lean slightly backward during hard deceleration before settling into S
    const plantAlpha = smoothstep(Math.min(1, t / 0.24));
    const base = lerpPoseState(fromState, toState, smoothstep(Math.min(1, t / 0.55)));
    const brakeEnv =
      smoothstep((t - 0.16) / 0.16) *
      (1 - smoothstep((t - 0.52) / 0.42));

    const pelvisPitch = base.pelvisPitch - 0.26 * brakeEnv;
    const chestPitch = base.chestPitch - 0.28 * brakeEnv;
    const hipFlex = base.leftHipPitch + 0.22 * brakeEnv;
    const kneeFlex = base.leftKneePitch + 0.26 * brakeEnv;
    const spread = Math.max(Math.abs(base.leftHipRoll), 0.24);

    const thighWorldPitch = pelvisPitch - hipFlex;
    const shinWorldPitch = thighWorldPitch + kneeFlex;
    const actualAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(thighWorldPitch) * Math.cos(spread) +
      d.shinLength * Math.cos(shinWorldPitch) * Math.cos(spread);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const plantedPelvisY = actualAnkleDrop - nominalAnkleDrop;

    const decelT = Math.min(1, t / 0.62);
    const translationalSpeed = (fromState.translationalSpeed || 0) * Math.pow(1 - decelT, 2.1);

    return {
      ...base,
      pelvisOffsetY: lerp(fromState.pelvisOffsetY, plantedPelvisY, plantAlpha),
      pelvisOffsetX: base.pelvisOffsetX * (1 - plantAlpha),
      pelvisPitch,
      pelvisYaw: base.pelvisYaw * (1 - plantAlpha),
      pelvisRoll: base.pelvisRoll * (1 - plantAlpha),
      chestPitch,
      chestYaw: base.chestYaw * (1 - brakeEnv),
      headPitch: base.headPitch + 0.34 * brakeEnv,
      leftHipPitch: lerp(fromState.leftHipPitch, hipFlex, plantAlpha),
      leftHipRoll: lerp(fromState.leftHipRoll, spread, plantAlpha),
      leftKneePitch: lerp(fromState.leftKneePitch, kneeFlex, plantAlpha),
      leftAnklePitch: lerp(fromState.leftAnklePitch, 0, plantAlpha),
      rightHipPitch: lerp(fromState.rightHipPitch, hipFlex, plantAlpha),
      rightHipRoll: lerp(fromState.rightHipRoll, -spread, plantAlpha),
      rightKneePitch: lerp(fromState.rightKneePitch, kneeFlex, plantAlpha),
      rightAnklePitch: lerp(fromState.rightAnklePitch, 0, plantAlpha),
      flatFootBlend: lerp(fromState.flatFootBlend, 1.0, plantAlpha),
      leftShoulderPitch: base.leftShoulderPitch - 0.36 * brakeEnv,
      leftShoulderRoll: base.leftShoulderRoll + 0.30 * brakeEnv,
      leftElbowPitch: lerp(base.leftElbowPitch, 0.55, brakeEnv),
      rightShoulderPitch: base.rightShoulderPitch - 0.36 * brakeEnv,
      rightShoulderRoll: base.rightShoulderRoll - 0.30 * brakeEnv,
      rightElbowPitch: lerp(base.rightElbowPitch, 0.55, brakeEnv),
      translationalSpeed
    };
  }

  #computeLegAnkleKinematics(pose, side, sign) {
    const d = this.bodyDimensions;
    const pelvisPitch = pose.pelvisPitch;
    const pelvisYaw = pose.pelvisYaw || 0;
    const hipPitch = pose[`${side}HipPitch`];
    const kneePitch = pose[`${side}KneePitch`];
    const spread = Math.abs(pose[`${side}HipRoll`] || 0);

    const thighWorldPitch = pelvisPitch - hipPitch;
    const shinWorldPitch = thighWorldPitch + kneePitch;

    const ankleLocalZ =
      -sign * d.hipOffset * Math.sin(pelvisYaw) -
      (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) -
      d.thighLength * Math.sin(thighWorldPitch) * Math.cos(spread) -
      d.shinLength * Math.sin(shinWorldPitch) * Math.cos(spread);

    const ankleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(thighWorldPitch) * Math.cos(spread) +
      d.shinLength * Math.cos(shinWorldPitch) * Math.cos(spread);

    return { ankleLocalZ, ankleDrop };
  }

  #evaluateShiftGait(t, tr, liveFreq) {
    const evalBlendedAt = (u, phase) => {
      const clampedU = Math.max(0, Math.min(1, u));
      const normPhase = ((phase % TWO_PI) + TWO_PI) % TWO_PI;
      const fromLive = this.#evaluatePose(tr.fromPose, normPhase);
      const toLive = this.#evaluatePose(tr.toPose, normPhase);
      const fromSpeed = fromLive.translationalSpeed || 0;
      const toSpeed = toLive.translationalSpeed || 0;
      const isDecel = fromSpeed > toSpeed + 0.1;

      if (!isDecel) {
        return {
          blended: lerpPoseState(fromLive, toLive, smoothstep(clampedU)),
          fromSpeed,
          toSpeed
        };
      }

      // Deceleration (R->J, J->W, R->W and ball twins):
      // - Keep the closing stride long early (delayed leg blend) while continuing livePhase so the lead foot never drags.
      // - Manifest braking immediately through a slight backward torso lean (pelvis/chest upright & slightly back).
      const torsoAlpha = smoothstep(Math.min(1, clampedU / 0.78));
      const legAlpha = smoothstep(Math.max(0, (clampedU - 0.25) / 0.75));
      const blended = lerpPoseState(fromLive, toLive, legAlpha);

      const decelFactor = Math.min(1, (fromSpeed - toSpeed) / 3.0);
      const brakeEnv = Math.sin(clampedU * Math.PI);
      const pelvisLeanBack = 0.14 * decelFactor * brakeEnv;
      const chestLeanBack = 0.18 * decelFactor * brakeEnv;

      const basePelvisPitch = lerp(fromLive.pelvisPitch, toLive.pelvisPitch, torsoAlpha);
      const pelvisDelta = (basePelvisPitch - pelvisLeanBack) - blended.pelvisPitch;
      blended.pelvisPitch = basePelvisPitch - pelvisLeanBack;
      // Preserve leg world-pitch progression while letting the braking stride stay slightly ahead of CoM
      blended.leftHipPitch += pelvisDelta * 0.65;
      blended.rightHipPitch += pelvisDelta * 0.65;

      blended.chestPitch = lerp(fromLive.chestPitch, toLive.chestPitch, torsoAlpha) - chestLeanBack;
      blended.headPitch = lerp(fromLive.headPitch, toLive.headPitch, torsoAlpha) + 0.22 * decelFactor * brakeEnv;
      blended.leftShoulderRoll += 0.09 * decelFactor * brakeEnv;
      blended.rightShoulderRoll -= 0.09 * decelFactor * brakeEnv;
      blended.translationalSpeed = lerp(fromSpeed, toSpeed, smoothstep(clampedU));

      return { blended, fromSpeed, toSpeed };
    };

    const { blended, fromSpeed, toSpeed } = evalBlendedAt(t, tr.livePhase);

    // Match root forward speed to the grounded stance foot's backward sweep so it does not skate
    const epsDt = 0.004;
    const epsT = tr.duration > 0 ? epsDt / tr.duration : 0;
    const prevPhase = tr.livePhase - TWO_PI * liveFreq * epsDt;
    const prevState = evalBlendedAt(t - epsT, prevPhase).blended;

    const leftCurr = this.#computeLegAnkleKinematics(blended, 'left', 1);
    const rightCurr = this.#computeLegAnkleKinematics(blended, 'right', -1);
    const leftPrev = this.#computeLegAnkleKinematics(prevState, 'left', 1);
    const rightPrev = this.#computeLegAnkleKinematics(prevState, 'right', -1);

    // Pick the leg currently sweeping backward in local space (true stance / push-off leg)
    const leftSweepSpeed = (leftPrev.ankleLocalZ - leftCurr.ankleLocalZ) / epsDt;
    const rightSweepSpeed = (rightPrev.ankleLocalZ - rightCurr.ankleLocalZ) / epsDt;
    const stanceSweepSpeed = Math.max(leftSweepSpeed, rightSweepSpeed);

    const minSpeed = Math.min(fromSpeed, toSpeed) * 0.85;
    const maxSpeed = Math.max(fromSpeed, toSpeed) * 1.12;
    const matchedSpeed = Math.max(minSpeed, Math.min(maxSpeed, stanceSweepSpeed));
    const endRelease = smoothstep((t - 0.82) / 0.18);
    blended.translationalSpeed = lerp(matchedSpeed, blended.translationalSpeed, endRelease);

    return blended;
  }

  #evaluateLaunchStandToMove(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const isLeftPreferred = this.preferredFoot === 'left';
    const strideSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';
    const standSign = isLeftPreferred ? -1 : 1;
    const runRatio = Math.min(1, Math.max(0, ((toState.translationalSpeed || 0) / Math.max(0.1, legScale) - 1.56) / 3.2));

    const standHipKey = `${standSide}HipPitch`;
    const standRollKey = `${standSide}HipRoll`;
    const standKneeKey = `${standSide}KneePitch`;
    const standAnkleKey = `${standSide}AnklePitch`;
    const standFlatKey = `${standSide}FlatFootBlend`;

    const strideHipKey = `${strideSide}HipPitch`;
    const strideRollKey = `${strideSide}HipRoll`;
    const strideKneeKey = `${strideSide}KneePitch`;
    const strideAnkleKey = `${strideSide}AnklePitch`;
    const strideFlatKey = `${strideSide}FlatFootBlend`;

    // Evaluate planted push-off leg kinematic quantities at normalized time u in [0, 1]
    const evalPlantKinematics = (u) => {
      const clampedU = Math.max(0, Math.min(1, u));
      // Accelerating forward lean and push-off sweep: slow lean-in, crisp drive through toe-off
      const leanCurve = smoothstep(Math.min(1, clampedU / 0.72));
      const pushCurve = Math.pow(clampedU, lerp(1.35, 1.65, runRatio));

      const pelvisPitch = lerp(fromState.pelvisPitch, toState.pelvisPitch, leanCurve);
      const pelvisYaw = lerp(fromState.pelvisYaw, toState.pelvisYaw, smoothstep(clampedU));
      const standHip = lerp(fromState[standHipKey], toState[standHipKey], pushCurve);
      const standKnee = lerp(fromState[standKneeKey], toState[standKneeKey], smoothstep(clampedU));
      const standRoll = lerp(fromState[standRollKey], toState[standRollKey], smoothstep(clampedU));
      const spread = Math.abs(standRoll);

      const thighWorldPitch = pelvisPitch - standHip;
      const shinWorldPitch = thighWorldPitch + standKnee;

      const ankleLocalZ =
        -standSign * d.hipOffset * Math.sin(pelvisYaw) -
        (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) -
        d.thighLength * Math.sin(thighWorldPitch) * Math.cos(spread) -
        d.shinLength * Math.sin(shinWorldPitch) * Math.cos(spread);

      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(thighWorldPitch) * Math.cos(spread) +
        d.shinLength * Math.cos(shinWorldPitch) * Math.cos(spread);

      return { pelvisPitch, standHip, standKnee, standRoll, ankleLocalZ, actualAnkleDrop };
    };

    const curr = evalPlantKinematics(t);
    const eps = 0.004;
    const prev = evalPlantKinematics(t - eps);
    const dtEps = Math.max(1e-4, (t - Math.max(0, t - eps)) * tr.duration);
    // Match root forward speed exactly to -d(ankleLocalZ)/dt so the planted foot stays locked to the turf
    const lockedPlantSpeed = Math.max(0, (prev.ankleLocalZ - curr.ankleLocalZ) / dtEps);
    // Only after the planted foot peels off into toe-off (t > 0.78) ramp smoothly to target gait speed
    const toeOffBlend = smoothstep((t - 0.78) / 0.22);
    const translationalSpeed = lerp(lockedPlantSpeed, toState.translationalSpeed || 0, toeOffBlend);

    const alpha = smoothstep(t);
    const base = lerpPoseState(fromState, toState, alpha);

    // Keep planted foot glued to y = 0 during stance, peeling heel cleanly into toe-off at the end
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const heelPeelLift = smoothstep((t - 0.55) / 0.35) * d.footLength * lerp(0.14, 0.28, runRatio);
    const plantedPelvisOffsetY = curr.actualAnkleDrop - nominalAnkleDrop + heelPeelLift;
    const pelvisOffsetY = lerp(plantedPelvisOffsetY, toState.pelvisOffsetY, toeOffBlend);

    // First-stride leg lifts knee cleanly as it drives forward into the initial step
    const strideLift = Math.sin(t * Math.PI);
    const strideHip = lerp(fromState[strideHipKey], toState[strideHipKey], smoothstep(t));
    const strideKnee = lerp(fromState[strideKneeKey], toState[strideKneeKey], smoothstep(t)) + lerp(0.54, 0.68, runRatio) * strideLift;
    const strideRoll = lerp(fromState[strideRollKey], toState[strideRollKey], smoothstep(t));
    const strideAnkle = lerp(fromState[strideAnkleKey], toState[strideAnkleKey], smoothstep(t));
    const strideFlat = 1 - smoothstep(Math.min(1, t / 0.16));

    // Planted foot stays flat until heel peel, then transitions to toe-off
    const standFlat = 1 - smoothstep((t - 0.52) / 0.34);
    const standAnkle = lerp(0, toState[standAnkleKey], smoothstep((t - 0.52) / 0.40));

    return {
      ...base,
      pelvisOffsetY,
      pelvisPitch: curr.pelvisPitch,
      [standHipKey]: curr.standHip,
      [standRollKey]: curr.standRoll,
      [standKneeKey]: curr.standKnee,
      [standAnkleKey]: standAnkle,
      [standFlatKey]: standFlat,
      [strideHipKey]: strideHip,
      [strideRollKey]: strideRoll,
      [strideKneeKey]: strideKnee,
      [strideAnkleKey]: strideAnkle,
      [strideFlatKey]: strideFlat,
      translationalSpeed
    };
  }

  #evaluateReleaseBall(fromState, targetState, t, tr, isTargetMoving) {
    const d = this.bodyDimensions;
    const kickType = tr.kickType || 'soft';
    const contactT = tr.contactT ?? 0.44;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const isSourceMoving = (fromState.translationalSpeed || 0) > 0.05;

    // Envelopes for plant, windup, and forward strike/follow-through
    const strikeStart = contactT * 0.62;
    const strikePeak = contactT + (1 - contactT) * 0.34;
    const plantEnter = smoothstep(t / Math.max(0.08, contactT * 0.32));
    const plantExit = smoothstep((t - strikePeak) / Math.max(0.08, 1 - strikePeak));
    const plantEnv = plantEnter * (1 - plantExit);

    const backEnv = t < contactT
      ? Math.sin(Math.pow(t / Math.max(0.05, contactT), 0.85) * Math.PI)
      : 0;
    const strikeRamp = smoothstep((t - strikeStart) / Math.max(0.05, strikePeak - strikeStart));
    const strikeFade = 1 - smoothstep((t - strikePeak) / Math.max(0.05, 1 - strikePeak));
    const strikeEnv = strikeRamp * strikeFade;
    const actionEnv = Math.max(backEnv, strikeEnv);

    // Base pose blends smoothly from incoming state to destination state
    const baseState = lerpPoseState(fromState, targetState, smoothstep(t));

    const profiles = {
      pass: {
        backHip: -0.16, backKnee: 0.62,
        strikeHip: 0.74, strikeKnee: 0.56,
        midClearKnee: 0.42,
        openHipRoll: 0.04, strikeHipRoll: 0.06,
        // Piattone: ~28 deg pelvis-down + ~14 deg hipYaw + ~48 deg ankleYaw = ~90 deg outward foot
        // while keeping the thigh pendulum strictly in the forward-back plane
        pelvisPiattoneYaw: 0.49, chestCounterYaw: -0.45,
        kickHipYaw: 0.24, kickAnkleYaw: 0.84,
        standKneeExtra: 0.08,
        anklePitch: 0.14, ankleRoll: -0.06,
        pelvisBackPitch: 0.04, chestBackPitch: 0.04,
        pelvisStrikePitch: 0.02, chestStrikePitch: 0.02,
        pelvisRoll: 0.05, pelvisBackYaw: 0.0, chestBackYaw: 0.0,
        pelvisStrikeYaw: 0.0, chestStrikeYaw: 0.0,
        armSpread: 0.24,
        oppArmPitch: -0.28, oppArmElbow: 0.62,
        sameArmPitch: 0.22, sameArmElbow: 0.78,
        headDrop: 0.16
      },
      soft: {
        backHip: -0.64, backKnee: 1.06,
        strikeHip: 0.88, strikeKnee: 0.14,
        midClearKnee: 0.16,
        openHipRoll: 0.08, strikeHipRoll: 0.06,
        pelvisPiattoneYaw: 0.0, chestCounterYaw: 0.0,
        kickHipYaw: 0.0, kickAnkleYaw: 0.0,
        standKneeExtra: 0.0,
        anklePitch: -0.20, ankleRoll: 0.0,
        pelvisBackPitch: 0.06, chestBackPitch: 0.06,
        pelvisStrikePitch: -0.08, chestStrikePitch: -0.10,
        pelvisRoll: 0.08, pelvisBackYaw: 0.14, chestBackYaw: -0.12,
        pelvisStrikeYaw: -0.20, chestStrikeYaw: 0.22,
        armSpread: 0.34,
        oppArmPitch: -0.48, oppArmElbow: 0.55,
        sameArmPitch: 0.30, sameArmElbow: 0.95,
        headDrop: 0.18
      },
      power: {
        backHip: -1.28, backKnee: 1.92,
        strikeHip: 1.92, strikeKnee: 0.06,
        midClearKnee: 0.18,
        openHipRoll: 0.12, strikeHipRoll: 0.0,
        pelvisPiattoneYaw: 0.0, chestCounterYaw: 0.0,
        kickHipYaw: 0.0, kickAnkleYaw: 0.0,
        standKneeExtra: 0.0,
        anklePitch: -0.44, ankleRoll: 0.0,
        pelvisBackPitch: 0.28, chestBackPitch: 0.30,
        pelvisStrikePitch: 0.04, chestStrikePitch: 0.56,
        pelvisRoll: 0.14, pelvisBackYaw: 0.24, chestBackYaw: -0.78,
        pelvisStrikeYaw: -0.22, chestStrikeYaw: 0.82,
        armSpread: 0.22,
        sameArmBackPitch: -0.68, sameArmBackYawInward: 0.96, sameArmBackRoll: 0.26, sameArmBackElbow: 1.38,
        oppArmBackPitch: -0.10, oppArmBackYawInward: 0.0, oppArmBackRoll: 0.28, oppArmBackElbow: 0.72,
        oppArmPitch: -2.42, oppArmYawInward: 0.0, oppArmRoll: 0.22, oppArmElbow: 0.12,
        sameArmPitch: 0.95, sameArmYawInward: 0.0, sameArmRoll: 0.20, sameArmElbow: 1.15,
        headDrop: 0.24,
        headHoldDrop: 0.32
      }
    };

    const p = profiles[kickType] || profiles.soft;
    const kickBlend = Math.min(1, backEnv * 0.96 + strikeEnv * 0.96);
    const midSwingClear = Math.sin(Math.min(1, t / Math.max(0.1, strikePeak)) * Math.PI);
    const targetKickHip = p.backHip * backEnv + p.strikeHip * strikeEnv;
    const targetKickKnee = p.backKnee * backEnv + p.strikeKnee * strikeEnv + (p.midClearKnee || 0) * midSwingClear;
    const targetKickRoll = prefSign * (p.openHipRoll * backEnv + p.strikeHipRoll * strikeEnv);

    // Progressive foot/pelvis external turn for piattone: normal foot on backswing,
    // rotating smoothly to 90 deg outward as the leg advances into the strike & follow-through.
    const piattonePelvisEnv =
      smoothstep((t - contactT * 0.35) / Math.max(0.06, contactT * 0.65)) *
      (1 - smoothstep((t - strikePeak) / Math.max(0.08, 1 - strikePeak)));
    const piattoneFootEnv =
      smoothstep((t - contactT * 0.55) / Math.max(0.06, contactT * 0.45)) *
      (1 - smoothstep((t - strikePeak) / Math.max(0.08, 1 - strikePeak)));

    const prefSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';
    const prefHipKey = `${prefSide}HipPitch`;
    const prefYawKey = `${prefSide}HipYaw`;
    const prefSwingYawKey = `${prefSide}HipSwingYaw`;
    const prefRollKey = `${prefSide}HipRoll`;
    const prefKneeKey = `${prefSide}KneePitch`;
    const prefAnklePitchKey = `${prefSide}AnklePitch`;
    const prefAnkleYawKey = `${prefSide}AnkleYaw`;
    const prefAnkleRollKey = `${prefSide}AnkleRoll`;
    const prefFlatKey = `${prefSide}FlatFootBlend`;

    const standHipKey = `${standSide}HipPitch`;
    const standRollKey = `${standSide}HipRoll`;
    const standKneeKey = `${standSide}KneePitch`;
    const standAnklePitchKey = `${standSide}AnklePitch`;
    const standFlatKey = `${standSide}FlatFootBlend`;

    const pelvisPitch = baseState.pelvisPitch + p.pelvisBackPitch * backEnv + p.pelvisStrikePitch * strikeEnv;
    const chestPitch = baseState.chestPitch + p.chestBackPitch * backEnv + p.chestStrikePitch * strikeEnv;
    const pelvisPiattoneRad = prefSign * p.pelvisPiattoneYaw * piattonePelvisEnv;
    const pelvisYaw =
      baseState.pelvisYaw * (1 - plantEnv) +
      pelvisPiattoneRad +
      prefSign * (p.pelvisBackYaw * backEnv + p.pelvisStrikeYaw * strikeEnv);
    const chestYaw =
      baseState.chestYaw * (1 - plantEnv) +
      prefSign * (p.chestCounterYaw * piattonePelvisEnv + p.chestBackYaw * backEnv + p.chestStrikeYaw * strikeEnv);
    const pelvisRoll = baseState.pelvisRoll * (1 - plantEnv) + prefSign * p.pelvisRoll * actionEnv;

    // Planted non-kicking leg: stays firmly grounded while the kicking leg loads & strikes.
    // When coming from Wb/Rb, hip sweeps over the stationary plant foot so it stays anchored on the turf.
    const sweepT = Math.min(1, Math.max(0, t / Math.max(0.12, strikePeak)));
    const hipSweepStart = isSourceMoving ? 0.34 : 0.30;
    const hipSweepEnd = isSourceMoving ? (isTargetMoving ? -0.22 : 0.14) : 0.30;
    const plantedHip = lerp(hipSweepStart, hipSweepEnd, sweepT) + p.standKneeExtra * 0.45 * strikeEnv;
    const plantedKnee = (isSourceMoving ? (0.34 + 0.10 * Math.sin(sweepT * Math.PI)) : 0.64) + p.standKneeExtra * strikeEnv;
    const plantedSpread = 0.16;

    const standHip = lerp(baseState[standHipKey], plantedHip, plantEnv);
    const standKnee = lerp(baseState[standKneeKey], plantedKnee, plantEnv);
    const standRoll = lerp(baseState[standRollKey], -prefSign * plantedSpread, plantEnv);
    const standSpreadAbs = Math.abs(standRoll);

    // Exact pelvis height keeping the planted foot glued to y = 0
    const thighWorldPitch = pelvisPitch - standHip;
    const shinWorldPitch = thighWorldPitch + standKnee;
    const actualAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(thighWorldPitch) * Math.cos(standSpreadAbs) +
      d.shinLength * Math.cos(shinWorldPitch) * Math.cos(standSpreadAbs);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const plantedPelvisY = actualAnkleDrop - nominalAnkleDrop;
    const pelvisOffsetY = lerp(baseState.pelvisOffsetY, plantedPelvisY, plantEnv);

    // Match forward body glide speed during plant to the planted-leg sweep so the plant foot stays fixed on ground
    let translationalSpeed;
    if (!isSourceMoving && !isTargetMoving) {
      translationalSpeed = 0.0;
    } else {
      const sweepDuration = Math.max(0.15, strikePeak * tr.duration);
      const matchedPlantSpeed = Math.max(
        0,
        (d.hipHeight * (Math.sin(hipSweepStart) - Math.sin(hipSweepEnd))) / sweepDuration
      );
      const baseSpeed = lerp(fromState.translationalSpeed || 0, targetState.translationalSpeed || 0, smoothstep(t));
      const clampedGlide = Math.min(fromState.translationalSpeed || 0, matchedPlantSpeed);
      translationalSpeed = lerp(baseSpeed, clampedGlide, plantEnv);
    }

    const armPoseBlend = Math.min(1, actionEnv * 1.15);
    const phaseSum = backEnv + strikeEnv;
    const wBack = phaseSum > 1e-4 ? backEnv / phaseSum : 0;
    const wStrike = phaseSum > 1e-4 ? strikeEnv / phaseSum : 1;

    const extraOppLift = tr.extraOppArmLift ? 1 : 0;
    const sameArmPitchTarget = (p.sameArmBackPitch ?? p.sameArmPitch) * wBack + p.sameArmPitch * wStrike;
    const oppArmPitchTarget =
      ((p.oppArmBackPitch ?? p.oppArmPitch) - 0.34 * extraOppLift) * wBack +
      (p.oppArmPitch - 0.16 * extraOppLift) * wStrike;
    const sameArmElbowTarget = (p.sameArmBackElbow ?? p.sameArmElbow) * wBack + p.sameArmElbow * wStrike;
    const oppArmElbowTarget = (p.oppArmBackElbow ?? p.oppArmElbow) * wBack + p.oppArmElbow * wStrike;

    const sameYawInward = (p.sameArmBackYawInward ?? 0) * wBack + (p.sameArmYawInward ?? 0) * wStrike;
    const oppYawInward = (p.oppArmBackYawInward ?? 0) * wBack + (p.oppArmYawInward ?? 0) * wStrike;
    const sameArmYawTarget = -prefSign * sameYawInward;
    const oppArmYawTarget = prefSign * oppYawInward;

    const sameRollOut = p.sameArmRoll !== undefined
      ? (p.sameArmBackRoll ?? p.sameArmRoll) * wBack + p.sameArmRoll * wStrike
      : undefined;
    const oppRollOut = p.oppArmRoll !== undefined
      ? (p.oppArmBackRoll ?? p.oppArmRoll) * wBack + p.oppArmRoll * wStrike + 0.18 * extraOppLift
      : undefined;

    const leftArmRollTarget = isLeftPreferred
      ? (sameRollOut !== undefined ? sameRollOut : baseState.leftShoulderRoll + p.armSpread)
      : (oppRollOut !== undefined ? oppRollOut : baseState.leftShoulderRoll + p.armSpread + 0.18 * extraOppLift);
    const rightArmRollTarget = isLeftPreferred
      ? -(oppRollOut !== undefined ? oppRollOut : Math.abs(baseState.rightShoulderRoll) + p.armSpread + 0.18 * extraOppLift)
      : -(sameRollOut !== undefined ? sameRollOut : Math.abs(baseState.rightShoulderRoll) + p.armSpread);

    const headPitch = p.headHoldDrop !== undefined
      ? baseState.headPitch + p.headHoldDrop * plantEnv
      : baseState.headPitch + p.headDrop * backEnv - 0.14 * p.chestBackPitch * backEnv + 0.06 * strikeEnv;
    const headYaw = 0;

    return {
      ...baseState,
      pelvisOffsetY,
      pelvisOffsetX: baseState.pelvisOffsetX * (1 - plantEnv) - prefSign * 0.03 * actionEnv,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      headPitch,
      headYaw,
      [standHipKey]: standHip,
      [standRollKey]: standRoll,
      [standKneeKey]: standKnee,
      [standAnklePitchKey]: lerp(baseState[standAnklePitchKey], 0, plantEnv),
      [standFlatKey]: lerp(baseState.flatFootBlend || 0, 1.0, plantEnv),
      [prefHipKey]: lerp(baseState[prefHipKey], targetKickHip, kickBlend),
      [prefSwingYawKey]: kickType === 'pass' ? pelvisYaw : 0,
      [prefYawKey]: prefSign * p.kickHipYaw * piattoneFootEnv,
      [prefRollKey]: lerp(baseState[prefRollKey], targetKickRoll, kickBlend),
      [prefKneeKey]: lerp(baseState[prefKneeKey], targetKickKnee, kickBlend),
      [prefAnklePitchKey]: lerp(baseState[prefAnklePitchKey], p.anklePitch, actionEnv),
      [prefAnkleYawKey]: prefSign * p.kickAnkleYaw * piattoneFootEnv,
      [prefAnkleRollKey]: lerp(baseState[prefAnkleRollKey], prefSign * p.ankleRoll, actionEnv),
      [prefFlatKey]: lerp(baseState.flatFootBlend || 0, 0.0, Math.max(plantEnv, kickBlend)),
      leftShoulderPitch: lerp(baseState.leftShoulderPitch, isLeftPreferred ? sameArmPitchTarget : oppArmPitchTarget, armPoseBlend),
      leftShoulderYaw: lerp(baseState.leftShoulderYaw, isLeftPreferred ? sameArmYawTarget : oppArmYawTarget, armPoseBlend),
      leftShoulderRoll: lerp(baseState.leftShoulderRoll, leftArmRollTarget, armPoseBlend),
      leftElbowPitch: lerp(baseState.leftElbowPitch, isLeftPreferred ? sameArmElbowTarget : oppArmElbowTarget, armPoseBlend),
      rightShoulderPitch: lerp(baseState.rightShoulderPitch, isLeftPreferred ? oppArmPitchTarget : sameArmPitchTarget, armPoseBlend),
      rightShoulderYaw: lerp(baseState.rightShoulderYaw, isLeftPreferred ? oppArmYawTarget : sameArmYawTarget, armPoseBlend),
      rightShoulderRoll: lerp(baseState.rightShoulderRoll, rightArmRollTarget, armPoseBlend),
      rightElbowPitch: lerp(baseState.rightElbowPitch, isLeftPreferred ? oppArmElbowTarget : sameArmElbowTarget, armPoseBlend),
      flatFootBlend: baseState.flatFootBlend,
      translationalSpeed
    };
  }

  #evaluateStepBallControl(fromState, toState, t) {
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const prefHipKey = `${prefSide}HipPitch`;
    const prefKneeKey = `${prefSide}KneePitch`;
    const prefAnkleKey = `${prefSide}AnklePitch`;
    const prefFlatKey = `${prefSide}FlatFootBlend`;

    const alpha = smoothstep(t);
    const liftArc = Math.sin(t * Math.PI);
    const blended = lerpPoseState(fromState, toState, alpha);

    // Lift the strong foot high enough above the crown of the ball before placing it on/off the ball
    return {
      ...blended,
      [prefHipKey]: blended[prefHipKey] + 0.46 * liftArc,
      [prefKneeKey]: blended[prefKneeKey] + 0.78 * liftArc,
      [prefAnkleKey]: blended[prefAnkleKey] + 0.10 * liftArc,
      [prefFlatKey]: lerp(fromState[prefFlatKey] ?? 1.0, toState[prefFlatKey] ?? 1.0, alpha) * (1 - 0.25 * liftArc)
    };
  }

  #solveLegIK(pelvisWorldY, pelvisPitch, targetAnkleY, targetAnkleZ, spread) {
    const d = this.bodyDimensions;
    const hipY = pelvisWorldY - (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
    const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);
    const cosSpread = Math.cos(spread);
    const dy = (hipY - targetAnkleY) / cosSpread;
    const dz = (targetAnkleZ - hipZ) / cosSpread;
    const l1 = d.thighLength;
    const l2 = d.shinLength;
    const reach = Math.max(Math.abs(l1 - l2) + 0.02, Math.min(0.996 * (l1 + l2), Math.hypot(dy, dz)));
    const cosKnee = Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - reach * reach) / (2 * l1 * l2)));
    const kneePitch = Math.PI - Math.acos(cosKnee);
    const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
    const thighForward = Math.atan2(dz, dy) + Math.acos(cosAlpha);
    return { hipPitch: pelvisPitch + thighForward, kneePitch };
  }

  #evaluateScoopToJuggle(fromState, toState, t) {
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';

    const anchor = computeJugglingAnchor(d);
    const ballR = Config.ball.radius;
    const scbBallZ = d.footLength * 0.72 + ballR + (Config.ball.dribble.standingControlBall?.gap ?? 0.05);

    // Phase 1 (0.00 -> 0.36): short crisp withdraw off top of ball, tucking toe right at base of ball
    // Phase 2a (0.36 -> 0.68): lean torso slightly back, reach arms forward for balance,
    //   and scoop flat foot up-and-forward along a 45-degree trajectory lifting the ball
    // Phase 2b (0.68 -> 1.00): settle foot to SJb(pi) hover while scooped ball arcs to hip-height apex
    const p1End = 0.36;
    const scoopEnd = 0.68;

    const base = lerpPoseState(fromState, toState, smoothstep(t));

    // Phase 2 torso backward lean + forward-reaching balance arms
    const leanEnv = smoothstep((t - 0.24) / 0.20) * (1 - smoothstep((t - 0.68) / 0.30));
    const pelvisPitch = base.pelvisPitch - 0.12 * leanEnv;
    const chestPitch = base.chestPitch - 0.16 * leanEnv;
    const headPitch = base.headPitch + 0.32 * leanEnv;

    const standSpread = Math.abs(base[`${standSide}HipRoll`] || 0.18);
    const standHip = base[`${standSide}HipPitch`];
    const standKnee = base[`${standSide}KneePitch`] + 0.08 * leanEnv;
    const standThighPitch = pelvisPitch - standHip;
    const standShinPitch = standThighPitch + standKnee;
    const actualAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(standThighPitch) * Math.cos(standSpread) +
      d.shinLength * Math.cos(standShinPitch) * Math.cos(standSpread);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
    const pelvisWorldY = standingPelvisHeight + pelvisOffsetY;

    // Key ankle waypoints for the strong foot (always parallel to the ground during scoop):
    // A: SCb start (sole on top of ball)
    const startAnkleY = ballR * 2 + d.footHeight;
    const startAnkleZ = scbBallZ - d.footLength * 0.22;
    // B: tucked behind/under ball with toe right next to ball's lower rear edge (no ball clipping)
    const tuckAnkleY = 0.015 + d.footHeight;
    const tuckAnkleZ = scbBallZ - ballR - d.footLength * 0.72 - 0.015;
    // C: pure 45-degree scoop peak (equal forward dz and upward dy = scoopLift)
    const scoopLift = anchor.tapSoleY - 0.015;
    const scoopEndAnkleY = tuckAnkleY + scoopLift;
    const scoopEndAnkleZ = Math.min(anchor.ankleZ, tuckAnkleZ + scoopLift);
    // D: SJb(phi = pi) low hover directly below the ball's vertical juggling line
    const endAnkleY = anchor.lowSoleY + d.footHeight;
    const endAnkleZ = anchor.ankleZ;

    let targetAnkleY, targetAnkleZ;
    if (t <= p1End) {
      // Short step back and down behind the ball, clearing the ball's rear shoulder
      const u = t / p1End;
      const sU = smoothstep(u);
      const backFirst = smoothstep(Math.min(1, u / 0.65));
      const dropAfter = smoothstep(Math.max(0, (u - 0.30) / 0.70));
      targetAnkleZ = lerp(startAnkleZ, tuckAnkleZ, backFirst);
      targetAnkleY = lerp(startAnkleY, tuckAnkleY, dropAfter) + 0.04 * legScale * Math.sin(u * Math.PI);
    } else if (t <= scoopEnd) {
      // 45-degree forward-and-upward scoop motion with foot strictly parallel to ground
      const u = smoothstep((t - p1End) / (scoopEnd - p1End));
      targetAnkleY = lerp(tuckAnkleY, scoopEndAnkleY, u);
      targetAnkleZ = lerp(tuckAnkleZ, scoopEndAnkleZ, u);
    } else {
      // Settle smoothly to SJb(pi) hover while the scooped ball reaches apex
      const u = smoothstep((t - scoopEnd) / (1 - scoopEnd));
      targetAnkleY = lerp(scoopEndAnkleY, endAnkleY, u);
      targetAnkleZ = lerp(scoopEndAnkleZ, endAnkleZ, u);
    }

    const prefSpread = Math.abs(base[`${prefSide}HipRoll`] || 0.02);
    const { hipPitch: prefHip, kneePitch: prefKnee } = this.#solveLegIK(
      pelvisWorldY,
      pelvisPitch,
      targetAnkleY,
      targetAnkleZ,
      prefSpread
    );

    // Arms reach forward for balance during the backward torso lean & scoop
    const leftShoulderPitch = lerp(base.leftShoulderPitch, -0.62, leanEnv * 0.85);
    const rightShoulderPitch = lerp(base.rightShoulderPitch, -0.62, leanEnv * 0.85);
    const leftShoulderRoll = base.leftShoulderRoll + 0.14 * leanEnv;
    const rightShoulderRoll = base.rightShoulderRoll - 0.14 * leanEnv;
    const leftElbowPitch = lerp(base.leftElbowPitch, 0.44, leanEnv * 0.7);
    const rightElbowPitch = lerp(base.rightElbowPitch, 0.44, leanEnv * 0.7);

    return {
      ...base,
      pelvisOffsetY,
      pelvisPitch,
      chestPitch,
      headPitch,
      [`${standSide}HipPitch`]: standHip,
      [`${standSide}KneePitch`]: standKnee,
      [`${standSide}FlatFootBlend`]: 1.0,
      [`${prefSide}HipPitch`]: prefHip,
      [`${prefSide}HipRoll`]: prefSign * prefSpread,
      [`${prefSide}KneePitch`]: prefKnee,
      [`${prefSide}AnklePitch`]: 0,
      [`${prefSide}AnkleRoll`]: 0,
      [`${prefSide}FlatFootBlend`]: 1.0,
      leftShoulderPitch,
      leftShoulderRoll,
      leftElbowPitch,
      rightShoulderPitch,
      rightShoulderRoll,
      rightElbowPitch,
      translationalSpeed: 0.0
    };
  }

  #evaluateDropFromJuggle(fromState, toState, t) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';

    // Phase 1 (0.00 -> 0.54): withdraw juggling foot cleanly behind the dropping ball as it falls to turf
    // Phase 2 (0.54 -> 1.00): lift foot cleanly over the settled ball and place sole on top (SCb)
    const dropEnd = 0.54;
    const base = lerpPoseState(fromState, toState, smoothstep(t));

    const pelvisPitch = base.pelvisPitch;
    const standSpread = Math.abs(base[`${standSide}HipRoll`] || 0.18);
    const standHip = base[`${standSide}HipPitch`];
    const standKnee = base[`${standSide}KneePitch`];
    const standThighPitch = pelvisPitch - standHip;
    const standShinPitch = standThighPitch + standKnee;
    const actualAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(standThighPitch) * Math.cos(standSpread) +
      d.shinLength * Math.cos(standShinPitch) * Math.cos(standSpread);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
    const pelvisWorldY = standingPelvisHeight + pelvisOffsetY;

    const ballR = Config.ball.radius;
    const scbBallZ = d.footLength * 0.72 + ballR + (Config.ball.dribble.standingControlBall?.gap ?? 0.05);
    const endAnkleY = ballR * 2 + d.footHeight;
    const endAnkleZ = scbBallZ - d.footLength * 0.22;

    // Wait-stance ankle position safely behind the dropping ball
    const waitAnkleY = d.footHeight + 0.02;
    const waitAnkleZ = scbBallZ - ballR - d.footLength * 0.72 - 0.04;

    const prefSpread = Math.abs(base[`${prefSide}HipRoll`] || 0.02);
    const waitIK = this.#solveLegIK(pelvisWorldY, pelvisPitch, waitAnkleY, waitAnkleZ, prefSpread);

    let prefHip, prefKnee;
    if (t <= dropEnd) {
      const u = smoothstep(t / dropEnd);
      prefHip = lerp(fromState[`${prefSide}HipPitch`], waitIK.hipPitch, u);
      prefKnee = lerp(fromState[`${prefSide}KneePitch`], waitIK.kneePitch, u);
    } else {
      const u = (t - dropEnd) / (1 - dropEnd);
      const sU = smoothstep(u);
      const liftArc = Math.sin(u * Math.PI);
      // Lift foot cleanly high above the crown of the ball before placing sole down onto SCb
      const stepAnkleY = lerp(waitAnkleY, endAnkleY, smoothstep(Math.min(1, u / 0.65))) + 0.14 * liftArc;
      const stepAnkleZ = lerp(waitAnkleZ, endAnkleZ, smoothstep(Math.max(0, (u - 0.22) / 0.78)));
      const stepIK = this.#solveLegIK(pelvisWorldY, pelvisPitch, stepAnkleY, stepAnkleZ, prefSpread);
      prefHip = lerp(stepIK.hipPitch, toState[`${prefSide}HipPitch`], sU * sU);
      prefKnee = lerp(stepIK.kneePitch, toState[`${prefSide}KneePitch`], sU * sU);
    }

    return {
      ...base,
      pelvisOffsetY,
      [`${standSide}FlatFootBlend`]: 1.0,
      [`${prefSide}HipPitch`]: prefHip,
      [`${prefSide}HipRoll`]: prefSign * prefSpread,
      [`${prefSide}KneePitch`]: prefKnee,
      [`${prefSide}AnklePitch`]: 0,
      [`${prefSide}AnkleRoll`]: 0,
      [`${prefSide}FlatFootBlend`]: 1.0,
      translationalSpeed: 0.0
    };
  }

  #evaluateStepWideStance(fromState, toState, t) {
    const d = this.bodyDimensions;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';

    const alpha = smoothstep(t);
    const stepArc = Math.sin(t * Math.PI);
    const blended = lerpPoseState(fromState, toState, alpha);

    // Keep the non-preferred (standing) foot planted flat on y = 0 throughout the step
    const pelvisPitch = blended.pelvisPitch;
    const standSpread = Math.abs(blended[`${standSide}HipRoll`] || 0);
    const standHip = blended[`${standSide}HipPitch`];
    const standKnee = blended[`${standSide}KneePitch`];
    const standThighPitch = pelvisPitch - standHip;
    const standShinPitch = standThighPitch + standKnee;
    const actualAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(standThighPitch) * Math.cos(standSpread) +
      d.shinLength * Math.cos(standShinPitch) * Math.cos(standSpread);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;

    // Strong foot lifts slightly to step sideways out into / back from SW,
    // with a gentle weight shift over the standing leg and smooth forward clearance for folding arms
    return {
      ...blended,
      pelvisOffsetY,
      pelvisOffsetX: blended.pelvisOffsetX - prefSign * 0.04 * stepArc,
      [`${standSide}FlatFootBlend`]: 1.0,
      [`${prefSide}HipPitch`]: blended[`${prefSide}HipPitch`] + 0.20 * stepArc,
      [`${prefSide}KneePitch`]: blended[`${prefSide}KneePitch`] + 0.42 * stepArc,
      [`${prefSide}FlatFootBlend`]: 1.0 - 0.35 * stepArc,
      leftShoulderPitch: blended.leftShoulderPitch - 0.18 * stepArc,
      rightShoulderPitch: blended.rightShoulderPitch - 0.18 * stepArc,
      translationalSpeed: 0.0
    };
  }

  #evaluateFirstTouchRunKick(fromState, targetState, t, tr) {
    const legScale = this.#getLegScale();
    const kickType = tr.kickType || 'soft';
    const contactT = tr.contactT ?? 0.45;
    const jumpApex = (tr.jumpApex ?? 0.06) * legScale;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const standSide = isLeftPreferred ? 'right' : 'left';

    // Credible grounded in-stride sprint strike (R -> R) with strict C0 continuity:
    //   1. Plant & load (0.00 -> contactT): non-kicking foot plants firmly beside the ball while
    //      torso leans slightly over the ball and the strong leg cocks & whips cleanly through impact.
    //   2. Follow-through skip (contactT -> landT): pure grounded stride on KPa (jumpApex = 0),
    //      or a brief, low, natural athletic follow-through hop (6-13 cm) on KS / KPo after impact.
    //   3. Stride recovery (landT -> 1.00): smooth weight transfer straight back into full sprint R.
    const baseKick = this.#evaluateReleaseBall(
      fromState,
      targetState,
      t,
      { ...tr, contactT, extraOppArmLift: true },
      true
    );

    const powerScale = kickType === 'power' ? 1.0 : kickType === 'soft' ? 0.55 : 0.0;
    const hopStartT = Math.min(0.70, contactT + 0.04);
    const landT = Math.min(0.88, hopStartT + (kickType === 'power' ? 0.34 : 0.28));

    const plantEnv = t <= contactT
      ? Math.sin(Math.min(1, t / Math.max(0.08, contactT)) * Math.PI)
      : 0;
    const hopU = (t <= hopStartT || t >= landT)
      ? 0
      : (t - hopStartT) / Math.max(0.05, landT - hopStartT);
    const hopEnv = (jumpApex > 1e-4 && t > hopStartT && t < landT) ? Math.sin(hopU * Math.PI) : 0;
    const landU = t <= landT ? 0 : Math.min(1, (t - landT) / Math.max(0.05, 1 - landT));
    const landEnv = (jumpApex > 1e-4 && t > landT) ? Math.sin(landU * Math.PI) : 0;

    const standHipKey = `${standSide}HipPitch`;
    const standKneeKey = `${standSide}KneePitch`;
    const standAnkleKey = `${standSide}AnklePitch`;
    const standFlatKey = `${standSide}FlatFootBlend`;

    // Keep plant leg grounded during strike, then trail naturally with a mild knee bend during any post-strike hop
    const standHip = baseKick[standHipKey] - (0.14 + 0.14 * powerScale) * hopEnv;
    const standKnee = baseKick[standKneeKey] + (0.10 + 0.10 * powerScale) * plantEnv + (0.28 + 0.18 * powerScale) * hopEnv + 0.18 * landEnv;
    const standAnkle = baseKick[standAnkleKey] - (0.22 + 0.12 * powerScale) * hopEnv;

    // Slight forward athletic lean over the ball on strike, brief low hop lift after contact
    const pelvisPitch = baseKick.pelvisPitch + (0.06 + 0.04 * powerScale) * plantEnv + 0.05 * landEnv;
    const chestPitch = baseKick.chestPitch + (0.07 + 0.05 * powerScale) * plantEnv + 0.05 * landEnv;
    const plantDip = (0.025 + 0.020 * powerScale) * legScale * plantEnv;
    const landDip = (0.025 + 0.020 * powerScale) * legScale * landEnv;
    const pelvisOffsetY = baseKick.pelvisOffsetY - plantDip + jumpApex * hopEnv - landDip;

    // Keep forward sprint momentum continuous across the strike (brief ~10% plant check, no mid-air stall)
    const runSpeed = targetState.translationalSpeed || fromState.translationalSpeed || 6.8 * legScale;
    const translationalSpeed = runSpeed * (0.94 - (0.08 + 0.04 * powerScale) * plantEnv - 0.06 * landEnv);

    const oppSide = isLeftPreferred ? 'right' : 'left';
    const oppSign = -prefSign;
    const oppPitchKey = `${oppSide}ShoulderPitch`;
    const oppRollKey = `${oppSide}ShoulderRoll`;

    return {
      ...baseKick,
      pelvisOffsetY,
      pelvisPitch,
      chestPitch,
      [standHipKey]: standHip,
      [standKneeKey]: standKnee,
      [standAnkleKey]: standAnkle,
      [standFlatKey]: Math.max(baseKick[standFlatKey] || 0, plantEnv * 0.85 * (1 - hopEnv)),
      [oppPitchKey]: lerp(baseKick[oppPitchKey], -0.78, plantEnv * 0.35),
      [oppRollKey]: baseKick[oppRollKey] + oppSign * 0.14 * plantEnv,
      translationalSpeed
    };
  }

  #evaluateTrapInMotion(gaitState, t, tr) {
    const variant = tr.variant || 'low';
    const isChestTrap = variant === 'high' || variant === 'highSteep';
    const isSteepChest = variant === 'highSteep';
    const contactT = tr.contactT ?? (isChestTrap ? 0.46 : 0.50);
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prepLead = Math.min(contactT, 0.30 / Math.max(tr.duration, 0.2));
    const prepStart = Math.max(0, contactT - prepLead);
    const afterContact = Math.max(0.05, 1 - contactT);

    if (isChestTrap) {
      const open =
        smoothstep((t - prepStart) / Math.max(0.05, contactT - prepStart)) *
        (1 - smoothstep((t - (contactT + afterContact * 0.20)) / (afterContact * 0.55)));
      const absorb = Math.sin(Math.min(1, Math.max(0, (t - contactT) / (afterContact * 0.42))) * Math.PI);
      const dropLook = Math.sin(Math.min(1, Math.max(0, (t - (contactT + afterContact * 0.25)) / (afterContact * 0.65))) * Math.PI);

      if (isSteepChest) {
        const legScale = this.#getLegScale();
        const speedScale = 1 - 0.34 * open - 0.10 * absorb;
        const pelvisPitch = gaitState.pelvisPitch - 0.22 * open - 0.08 * absorb;
        const chestPitch = gaitState.chestPitch - 0.34 * open - 0.10 * absorb;
        const uPrep = Math.max(0, Math.min(1, (t - prepStart) / Math.max(0.05, contactT - prepStart)));
        const uPost = Math.max(0, Math.min(1, (t - contactT) / afterContact));
        const gazeIn = smoothstep(Math.min(1, uPrep / 0.35));
        const gazeOut = 1 - smoothstep(Math.max(0, (uPost - 0.22) / 0.78));
        const gazeEnv = gazeIn * gazeOut;
        const dropTo5 = smoothstep(Math.max(0, (uPrep - 0.48) / 0.52));
        const targetUpRad = lerp((15 * Math.PI) / 180, (5 * Math.PI) / 180, dropTo5);
        const headPitch = lerp(gaitState.headPitch, -targetUpRad - (pelvisPitch + chestPitch), gazeEnv);
        return {
          ...gaitState,
          pelvisOffsetY: gaitState.pelvisOffsetY - (0.060 * open + 0.025 * absorb) * legScale,
          pelvisPitch,
          chestPitch,
          headPitch,
          leftHipPitch: gaitState.leftHipPitch + 0.14 * open + 0.06 * absorb,
          rightHipPitch: gaitState.rightHipPitch + 0.14 * open + 0.06 * absorb,
          leftKneePitch: gaitState.leftKneePitch + 0.30 * open + 0.12 * absorb,
          rightKneePitch: gaitState.rightKneePitch + 0.30 * open + 0.12 * absorb,
          leftShoulderPitch: lerp(gaitState.leftShoulderPitch, -1.02, open) - 0.08 * absorb,
          leftShoulderRoll: gaitState.leftShoulderRoll + 0.46 * open + 0.10 * absorb,
          leftElbowPitch: lerp(gaitState.leftElbowPitch, 0.56, open) + 0.10 * absorb,
          rightShoulderPitch: lerp(gaitState.rightShoulderPitch, -1.02, open) - 0.08 * absorb,
          rightShoulderRoll: gaitState.rightShoulderRoll - 0.46 * open - 0.10 * absorb,
          rightElbowPitch: lerp(gaitState.rightElbowPitch, 0.56, open) + 0.10 * absorb,
          translationalSpeed: gaitState.translationalSpeed * speedScale
        };
      }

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

  #evaluateFallToGroundBack(fromState, toState, t, tr) {
    if (tr.variant === 'slide') {
      return this.#evaluateSlideTackle(fromState, toState, t, tr);
    }
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const vCfg = tr.variantConfig || tr.transitionConfig?.variants?.backward;
    const fallDuration = vCfg?.fallDuration ?? 0.44;
    const fallRatio = tr.duration > 0 ? Math.min(0.9, Math.max(0.1, fallDuration / tr.duration)) : 0.56;

    const evalFallPose = (u) => {
      const whip = 1 - Math.pow(1 - u, 2.6);
      const torsoSnap = Math.min(1, u * 1.45);
      const snapEase = 1 - Math.pow(1 - torsoSnap, 2.0);
      const impactBounce = u > 0.78 ? Math.sin(((u - 0.78) / 0.22) * Math.PI) * 0.035 : 0;

      const chestPitch = vCfg.chestPitchEnd * snapEase - Math.sin(u * Math.PI) * 0.28;
      const pelvisPitch = vCfg.pelvisPitchEnd * whip;
      const hipFlex = vCfg.hipFlexionEnd * whip + Math.sin(u * Math.PI) * 0.22;
      const kneeFlex = vCfg.kneeFlexionEnd * whip;
      const shoulderPitch = vCfg.shoulderPitchEnd * snapEase;
      const shoulderAbd = vCfg.shoulderAbductionEnd * snapEase;
      const elbowFlex = vCfg.elbowFlexionEnd * whip;
      const headPitch = vCfg.headPitchEnd * snapEase + Math.sin(u * Math.PI) * 0.25;
      const legSpread = vCfg.hipStanceSpread * whip;

      const groundClearance = d.torsoDepth * 0.52;
      const supinePelvisY = groundClearance + impactBounce;
      const pelvisOffsetY = (supinePelvisY - standingPelvisHeight) * whip;
      const pelvisOffsetZ = -vCfg.backwardImpulseDistance * legScale * whip;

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
    };

    if (t <= fallRatio) {
      const u = t / fallRatio;
      const fallState = evalFallPose(u);
      const entryBlend = smoothstep(Math.min(1, u / 0.20));
      return lerpPoseState(fromState, fallState, entryBlend);
    }

    const settleT = (t - fallRatio) / Math.max(0.05, 1 - fallRatio);
    return lerpPoseState(evalFallPose(1), toState, smoothstep(settleT));
  }

  /**
   * Classic soccer slide tackle (S/W/J/R -> GB, variant 'slide' / TS), always on preferredFoot:
   *   - Moving (W/J/R, mode='moving'): smooth diving drop directly from stride onto weak buttock &
   *     coplanar outer weak thigh/knee (>90°)/shin/foot-edge, gliding cleanly forward on turf.
   *   - Standing (S, mode='standing'): structurally distinct 2-beat lunge-and-drop — deep forward
   *     crouch & explosive push-off from the planted weak foot (0..30%) throwing the strong leg
   *     forward into the low turf stretch before settling into GB.
   * Ground-contact verified to millimeter accuracy across XS-XL:
   *   - Pelvis turned 45° (pelvisYaw) & rolled onto weak buttock right on the turf (~0.6 cm)
   *   - Torso turned 30° (chestYaw counter-turn) & gently rolled
   *   - Weak leg externally rotated so outer thigh, >110° bent knee, outer shin & outer shoe edge
   *     rest flat on the turf simultaneously (zero hover / zero lift!)
   *   - Strong leg extended low forward skimming ~5-7 cm above the grass (ball-level tackle)
   *   - Strong-side arm raised high upward; head level-compensated staring directly at strong foot.
   */
  #evaluateSlideTackle(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const vCfg = tr.variantConfig || tr.transitionConfig?.variants?.slide || {};
    const isStandingLaunch = vCfg.mode === 'standing' || tr.fromPose === 'standing';

    const isLeftStrong = this.preferredFoot === 'left';
    const strongSide = isLeftStrong ? 'left' : 'right';
    const weakSide = isLeftStrong ? 'right' : 'left';
    const strongSign = isLeftStrong ? 1 : -1;
    const weakSign = -strongSign;

    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    // Phase timing differs structurally between standing lunge-drop (S) and moving slide (W/J/R)
    let crouchEnv = 0;
    let dropIn;
    let settleOut;
    let slideEnv;
    let slideProgress;
    let sweepPulse;
    let translationalSpeed = 0.0;

    const slideDist = (vCfg.slideDistance ?? 2.0) * legScale;
    const gbBackOffset = Math.abs(toState.pelvisOffsetZ || 0);
    const totalRootTravel = slideDist + gbBackOffset;

    // Emit procedural turf-slide swoosh right as the body drops onto the grass, matching the central glide duration
    const slideSoundStartT = isStandingLaunch ? 0.24 : 0.16;
    const slideSoundEndT = 0.78;
    if (!tr.slideSoundEmitted && t >= slideSoundStartT) {
      tr.slideSoundEmitted = true;
      const glideDuration = Math.max(0.32, (slideSoundEndT - slideSoundStartT) * (tr.duration || 1.0));
      const slideIntensity = Math.max(0.32, Math.min(1.0, (vCfg.slideDistance ?? 2.0) / 4.2));
      this.pendingSoundCues.push({
        type: 'turf.slide',
        duration: glideDuration,
        intensity: slideIntensity,
        y: 0.08
      });
    }

    if (isStandingLaunch) {
      // Standing lunge-and-drop:
      //   0.00..0.28: deep crouch & explosive push-off from planted weak foot
      //   0.20..0.38: drop onto weak buttock & outer weak leg
      //   0.32..0.76: low ground-hugging stretch & short slide (torso gradually sinks back)
      //   0.76..1.00: brisk sit-up & roll smoothly onto both glutes into GB
      crouchEnv = Math.sin(Math.PI * clamp01(t / 0.30));
      dropIn = smoothstep(clamp01((t - 0.14) / 0.22));
      settleOut = smoothstep(clamp01((t - 0.76) / 0.24));
      slideEnv = dropIn * (1 - settleOut);
      slideProgress = smoothstep(clamp01((t - 0.30) / 0.46));
      sweepPulse = Math.sin(Math.PI * clamp01((t - 0.34) / 0.42));

      const pushStart = 0.10;
      const pushEnd = 0.80;
      if (t > pushStart && t < pushEnd && tr.duration > 0.05) {
        const u = clamp01((t - pushStart) / (pushEnd - pushStart));
        const ramp = smoothstep(clamp01(u / 0.24));
        const decay = Math.pow(1 - u, 1.55);
        // Integral of ramp * (1-u)^1.55 over [0,1] ~= 0.335
        translationalSpeed = (totalRootTravel / ((pushEnd - pushStart) * tr.duration)) * ((ramp * decay) / 0.335);
      }
    } else {
      // Moving turf slide (W/J/R):
      //   0.00..0.22: diving drop directly from stride onto weak buttock & outer weak leg
      //   0.22..0.76: full-extension momentum slide on grass (torso gradually sinks back)
      //   0.76..1.00: friction halt & brisk sit-up/roll onto glutes into GB
      dropIn = smoothstep(clamp01(t / 0.22));
      settleOut = smoothstep(clamp01((t - 0.76) / 0.24));
      slideEnv = dropIn * (1 - settleOut);
      slideProgress = smoothstep(clamp01((t - 0.22) / 0.54));
      sweepPulse = Math.sin(Math.PI * clamp01((t - 0.26) / 0.50));

      const slideEndT = 0.84;
      if (t < slideEndT && tr.duration > 0.05) {
        const u = clamp01(t / slideEndT);
        const launchRamp = smoothstep(clamp01(u / 0.10));
        const frictionDecay = Math.pow(1 - u, 1.35);
        // Integral of launchRamp * (1-u)^1.35 over [0,1] ~= 0.405
        translationalSpeed = (totalRootTravel / (slideEndT * tr.duration)) * ((launchRamp * frictionDecay) / 0.405);
      }
    }

    const base = lerpPoseState(fromState, toState, smoothstep(t));

    // Pelvis (turned 45° = 0.785 rad, rolled -33° onto weak buttock) & Torso (turned 30° = 45°-15°):
    // during the central glide, torso gradually reclines further down toward the turf, then pulls up
    // briskly during the final 24% settle phase into GB.
    const crouchPitch = isStandingLaunch ? (0.34 * crouchEnv) : 0;
    const slidePelvisPitch = lerp(-0.52, -0.72, slideProgress);
    const slideChestPitch = lerp(-0.16, -0.34, slideProgress);
    const pelvisPitch = lerp(base.pelvisPitch + crouchPitch, slidePelvisPitch, slideEnv);
    const chestPitch = lerp(base.chestPitch + crouchPitch * 0.7, slideChestPitch, slideEnv);
    const pelvisYaw = lerp(base.pelvisYaw || 0, 0.785 * weakSign, slideEnv);
    const chestYaw = lerp(base.chestYaw || 0, -0.26 * weakSign, slideEnv);
    const pelvisRoll = lerp(base.pelvisRoll || 0, -0.58 * weakSign, slideEnv);
    const chestRoll = lerp(base.chestRoll || 0, 0.24 * weakSign, slideEnv);

    // Exact ground-hugging pelvis height (weak buttock ~6 mm above turf, zero hover!)
    const slidePelvisY = d.torsoDepth * 0.44 + d.pelvisWidth * 0.26;
    const slidePelvisOffsetY = slidePelvisY - standingPelvisHeight;
    const crouchDropY = isStandingLaunch ? (-0.28 * legScale * crouchEnv) : 0;
    const pelvisOffsetY = lerp(
      lerp((fromState.pelvisOffsetY || 0) + crouchDropY, slidePelvisOffsetY, dropIn),
      toState.pelvisOffsetY || 0,
      settleOut
    );
    const pelvisOffsetZ = lerp(
      fromState.pelvisOffsetZ || 0,
      toState.pelvisOffsetZ || 0,
      smoothstep(clamp01((t - (isStandingLaunch ? 0.14 : 0.0)) / (isStandingLaunch ? 0.72 : 0.86)))
    );

    // Head: counter-yawed (-30° -> looks straight forward along +Z) & pitched down at the strong foot
    const torsoPitch = pelvisPitch + chestPitch;
    const targetWorldDown = 0.24;
    const gazeLocalPitch = Math.max(-0.4, Math.min(1.18, targetWorldDown - torsoPitch));
    const headPitch = lerp(base.headPitch || 0, gazeLocalPitch, slideEnv);
    const headYaw = lerp(base.headYaw || 0, -0.46 * weakSign, slideEnv);
    const headRoll = lerp(base.headRoll || 0, 0.34 * weakSign, slideEnv);

    const state = {
      ...base,
      pelvisOffsetX: base.pelvisOffsetX * (1 - dropIn),
      pelvisOffsetY,
      pelvisOffsetZ,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      chestRoll,
      headPitch,
      headYaw,
      headRoll,
      flatFootBlend: lerp(fromState.flatFootBlend || 0, 0.0, dropIn),
      translationalSpeed,
      lateralSpeed: (fromState.lateralSpeed || 0) * (1 - dropIn)
    };

    // Strong (tackling) leg: shoots low along the turf (~5-7 cm off grass), compensating 45° pelvisYaw
    // via hipSwingYaw so the boot tracks straight forward (+Z) with a crisp inward hooking sweep.
    // Compensate pelvisPitch progression so the strong leg stays steadily low along the turf as torso sinks!
    const pelvisPitchDelta = slidePelvisPitch - (-0.56);
    const crouchStrongHip = isStandingLaunch ? (0.48 * crouchEnv) : 0;
    const crouchStrongKnee = isStandingLaunch ? (0.65 * crouchEnv) : 0;
    state[`${strongSide}HipPitch`] = lerp(base[`${strongSide}HipPitch`] + crouchStrongHip, 0.78 + pelvisPitchDelta + 0.05 * sweepPulse, slideEnv);
    state[`${strongSide}HipSwingYaw`] = lerp(base[`${strongSide}HipSwingYaw`] || 0, (0.62 + 0.16 * sweepPulse) * weakSign, slideEnv);
    state[`${strongSide}HipYaw`] = 0;
    state[`${strongSide}HipRoll`] = lerp(base[`${strongSide}HipRoll`], strongSign * 0.04, slideEnv);
    state[`${strongSide}KneePitch`] = lerp(base[`${strongSide}KneePitch`] + crouchStrongKnee, 0.10, slideEnv);
    state[`${strongSide}AnklePitch`] = lerp(base[`${strongSide}AnklePitch`], -0.22, slideEnv);
    state[`${strongSide}AnkleYaw`] = lerp(base[`${strongSide}AnkleYaw`] || 0, 0.35 * weakSign * (0.5 + 0.5 * sweepPulse), slideEnv);
    state[`${strongSide}AnkleRoll`] = 0;

    // Weak (support/sled) leg: externally rotated (hipYaw = 1.04) & bent 112° (kneePitch = 1.95)
    // so outer thigh, outer shin & outer edge of shoe all slide flat on the turf simultaneously!
    const crouchWeakHip = isStandingLaunch ? (0.52 * crouchEnv) : 0;
    const crouchWeakKnee = isStandingLaunch ? (0.85 * crouchEnv) : 0;
    state[`${weakSide}HipPitch`] = lerp(base[`${weakSide}HipPitch`] + crouchWeakHip, 0.86 + pelvisPitchDelta * 0.65, slideEnv);
    state[`${weakSide}HipSwingYaw`] = 0;
    state[`${weakSide}HipYaw`] = lerp(base[`${weakSide}HipYaw`] || 0, 1.04 * weakSign, slideEnv);
    state[`${weakSide}HipRoll`] = lerp(base[`${weakSide}HipRoll`], -0.06 * weakSign, slideEnv);
    state[`${weakSide}KneePitch`] = lerp(base[`${weakSide}KneePitch`] + crouchWeakKnee, 1.95, slideEnv);
    state[`${weakSide}AnklePitch`] = lerp(base[`${weakSide}AnklePitch`], 0.14, slideEnv);
    state[`${weakSide}AnkleYaw`] = 0;
    state[`${weakSide}AnkleRoll`] = 0;

    // Strong-foot arm: raised high upward, progressively bending ~20° (0.35 rad) toward the forehead
    // across the central slide so it stays organically alive rather than frozen in place.
    const armFoldRad = 0.35 * slideProgress; // ~20 deg
    state[`${strongSide}ShoulderPitch`] = lerp(base[`${strongSide}ShoulderPitch`], -2.42 + 0.16 * slideProgress, slideEnv);
    state[`${strongSide}ShoulderYaw`] = lerp(base[`${strongSide}ShoulderYaw`] || 0, (0.14 - 0.10 * slideProgress) * strongSign, slideEnv);
    state[`${strongSide}ShoulderRoll`] = lerp(base[`${strongSide}ShoulderRoll`], strongSign * (0.42 - 0.06 * slideProgress), slideEnv);
    state[`${strongSide}ElbowPitch`] = lerp(base[`${strongSide}ElbowPitch`], 0.40 + armFoldRad, slideEnv);

    // Weak-foot arm: bracing low back-outward near the turf behind the weak hip (~3-7 cm clearance)
    state[`${weakSide}ShoulderPitch`] = lerp(base[`${weakSide}ShoulderPitch`], 0.28 + 0.14 * slideProgress, slideEnv);
    state[`${weakSide}ShoulderYaw`] = 0;
    state[`${weakSide}ShoulderRoll`] = lerp(base[`${weakSide}ShoulderRoll`], weakSign * 0.88, slideEnv);
    state[`${weakSide}ElbowPitch`] = lerp(base[`${weakSide}ElbowPitch`], 0.45, slideEnv);

    return state;
  }

  /**
   * Theatrical swept-off-feet sideways fall into GF (S/W/J/R/Sb/Wb/Jb/Rb -> GF, variants 'sideLeft' / FSL
   * & 'sideRight' / FSR):
   *   - fallSign = +1 (FSR): swept from right (-X) -> feet kick up left (+X), shoulders fall right (-X)
   *     while twisting CW (-90°) around the spine so shoulders land parallel to the turf face-down in GF
   *     with final facing rotated by -90°.
   *   - fallSign = -1 (FSL): exact mirror (swept from left -> feet kick right, shoulders fall left, CCW +90°).
   *   1. Reflex Hop (0..18%): brief mini-hop lifting both feet slightly with bent knees as if jumping a low sweep.
   *   2. Double Rotation Around High Torso Pivot (18..66%): simultaneous 90° lateral tilt + 90° axial spine twist
   *      pivoting near the shoulders/mid-torso so the legs & hips whip upward dramatically; arms spread wide
   *      (rising-feet-side arm stretched upward, opposite arm flung backward); legs & feet stay asymmetrical and
   *      chaotic, knees flexing to ~90° at turf impact.
   *   3. Impact & Slow Extension (66..100%): CoM coasts smoothly along the original running heading to a stop
   *      while legs straighten slowly and arms settle seamlessly into GF (with zero-pop root+facing handoff).
   */
  #evaluateSideFallToGroundFront(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const vCfg = tr.variantConfig || tr.transitionConfig?.variants?.[tr.variant] || {};
    const fallSign = vCfg.fallSign ?? (tr.variant === 'sideLeft' ? -1 : 1);
    // Side where the feet kick upward (+1 = left for FSR, -1 = right for FSL)
    const riseSign = fallSign;
    const riseSide = riseSign > 0 ? 'left' : 'right';
    const backSide = riseSign > 0 ? 'right' : 'left';
    const backSign = -riseSign;

    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    // Emit dramatic shouted "AAAAAAGH!" vocalization early as the player is swept off their feet
    if (!tr.sideFallSoundEmitted && t >= 0.06) {
      tr.sideFallSoundEmitted = true;
      this.pendingSoundCues.push({
        type: 'voice.collision',
        kind: 'sideFall',
        fallPose: 'groundFront',
        intensity: 0.85
      });
    }

    // Center of mass continues along initial planar movement vector (forward, backward, or lateral)
    // and smoothly decelerates on turf contact.
    const fromFwd = fromState.translationalSpeed || 0;
    const fromLat = fromState.lateralSpeed || 0;
    const fromPlanarSpeed = Math.hypot(fromFwd, fromLat);
    const maxRunSpeed = Math.max(1.0, (Config.poses.running?.translationalSpeed ?? 6.8) * legScale);
    const speedFrac = clamp01(fromPlanarSpeed / maxRunSpeed); // 0 for S, ~0.2 W/omniW, ~0.55 J/omniJ, ~1.0 R
    const speedCarryScale = vCfg.speedCarryScale ?? 0.90;
    const impactT = 0.66;
    const carryDecay = t <= impactT
      ? (1 - 0.14 * (t / impactT))
      : 0.86 * Math.pow(Math.max(0, 1 - (t - impactT) / Math.max(0.05, 1 - impactT)), 2.0);
    const translationalSpeed = Math.abs(fromFwd) <= 0.001 ? 0.0 : fromFwd * speedCarryScale * carryDecay;
    const lateralSpeed = Math.abs(fromLat) <= 0.001 ? 0.0 : fromLat * speedCarryScale * carryDecay;

    // Phase envelopes (crisp lightning-fast initial shin-snap reflex ~70 ms, unchanged total duration)
    const hopAttack = smoothstep(clamp01(t / 0.055));
    const hopDecay = 1 - smoothstep(clamp01((t - 0.075) / 0.115));
    const hopEnv = hopAttack * hopDecay;
    const rotU = smoothstep(clamp01((t - 0.08) / 0.58));      // 0 -> 1 across 8%..66%
    const airEnv = smoothstep(clamp01((t - 0.07) / 0.14)) * (1 - smoothstep(clamp01((t - 0.64) / 0.34)));
    const impactEnv = smoothstep(clamp01((t - 0.12) / 0.54)) * (1 - smoothstep(clamp01((t - 0.68) / 0.32)));
    const settleU = smoothstep(clamp01((t - 0.66) / 0.34));   // 0 -> 1 across 66%..100%

    // Exact double rotation: M(u) = Rz(fallSign * a) * Ry(-fallSign * a), a in [0, pi/2]
    const a = fallSign * rotU * Math.PI * 0.5;
    const ca = Math.cos(a * 0.5);
    const sa = Math.sin(a * 0.5);
    // Quaternion product qZ(a) * qY(-a): qZ = [0, 0, sa, ca], qY = [0, -sa, 0, ca]
    const qx = sa * sa;
    const qy = -ca * sa;
    const qz = ca * sa;
    const qw = ca * ca;

    // Exact Three.js Euler('YXZ') extraction from [qx, qy, qz, qw]
    const m02 = 2 * (qx * qz + qy * qw);
    const m10 = 2 * (qx * qy + qz * qw);
    const m11 = 1 - 2 * (qx * qx + qz * qz);
    const m12 = 2 * (qy * qz - qx * qw);
    const m22 = 1 - 2 * (qx * qx + qy * qy);
    const pelvisPitchRot = Math.asin(Math.max(-1, Math.min(1, -m12)));
    let pelvisYawRot;
    let pelvisRollRot;
    if (Math.abs(m12) < 0.9995) {
      pelvisYawRot = Math.atan2(m02, m22);
      pelvisRollRot = Math.atan2(m10, m11);
    } else {
      pelvisYawRot = -fallSign * Math.PI * 0.5;
      pelvisRollRot = 0;
    }

    // Pivot center near upper torso / shoulders so the legs & pelvis whip dramatically UP-and-sideways
    // while the upper body rotates into the grass before gravity drops the whole horizontal body flat.
    const pivotH = d.pelvisHeight * 0.5 + d.chestHeight * 0.72;
    const gfPelvisY = toState.pelvisOffsetY + standingPelvisHeight;
    const startPivotY = standingPelvisHeight + pivotH;
    const hopLiftY = (0.12 + 0.03 * speedFrac) * legScale * hopEnv;
    // Gravity drop accelerates cleanly from apex (t ~ 0.16) to turf impact (t = 0.66), plus tiny bounce
    const dropFrac = Math.pow(clamp01((t - 0.14) / 0.54), 1.85);
    const impactBounce = t > 0.64 && t < 0.80
      ? Math.sin(((t - 0.64) / 0.16) * Math.PI) * 0.032 * legScale
      : 0;
    const pivotY = lerp(startPivotY + hopLiftY, gfPelvisY, dropFrac) + impactBounce;

    const absA = Math.abs(a);
    const rawPelvisY = pivotY - pivotH * Math.cos(absA);
    const pelvisOffsetY = lerp(
      Math.max(gfPelvisY, rawPelvisY) - standingPelvisHeight,
      toState.pelvisOffsetY,
      settleU
    );

    // Lateral swing of pelvis toward rising-feet side (+fallSign) around the upper-torso pivot
    const endOffsetX = fallSign * pivotH * 0.58;
    const pelvisOffsetX = lerp(
      fromState.pelvisOffsetX || 0,
      fallSign * pivotH * Math.sin(absA) * lerp(0.92, 0.58, settleU),
      smoothstep(clamp01(t / 0.68))
    );
    const pelvisOffsetZ = (fromState.pelvisOffsetZ || 0) * (1 - smoothstep(clamp01(t / 0.25)));

    // Register exact zero-pop world handoff on completion into GF (facing += -fallSign * pi/2)
    const gfFwdZ = toState.pelvisOffsetZ || (0.72 * legScale);
    tr.completionRootTransform = {
      facingDelta: -fallSign * Math.PI * 0.5,
      localShiftX: endOffsetX + fallSign * gfFwdZ,
      localShiftZ: 0
    };

    const entryBlend = smoothstep(clamp01(t / 0.16));
    const pelvisPitch = lerp(fromState.pelvisPitch || 0, pelvisPitchRot, entryBlend);
    const pelvisYaw = lerp(fromState.pelvisYaw || 0, pelvisYawRot, entryBlend);
    const pelvisRoll = lerp(fromState.pelvisRoll || 0, pelvisRollRot, entryBlend);

    // Subtle chest arch & reactive head look during the airborne tumble, easing cleanly into GF
    const chestPitch = lerp(
      lerp(fromState.chestPitch || 0, -0.18 * airEnv, entryBlend),
      toState.chestPitch || 0,
      settleU
    );
    const chestYaw = lerp(fromState.chestYaw || 0, -0.18 * fallSign * airEnv, entryBlend) * (1 - settleU);
    const chestRoll = 0.14 * fallSign * airEnv * (1 - settleU);
    const headPitch = lerp(
      lerp(fromState.headPitch || 0, -0.26 * airEnv, entryBlend),
      toState.headPitch || 0,
      settleU
    );
    const headYaw = lerp(fromState.headYaw || 0, 0.30 * fallSign * airEnv, entryBlend) * (1 - settleU);
    const headRoll = 0;

    // Legs: lightning-fast reflex snap folding SHINS back (~70 ms attack, knees stay low; foot height scales
    // from S up to ~40 cm at R); the leg on the swept-from side (backSide) pulls its knee backward (-20° at R)
    // and rotates its lower leg inward proportionally to speed, then both legs stay chaotic/asymmetrical (~90° at impact).
    const legEntryBlend = smoothstep(clamp01(t / 0.055));
    const hopKneeFlex = 0.58 + 0.72 * speedFrac; // ~33° on S, ~75° on R -> crisp ~40 cm shin snap
    const sweptBackHipOffset = -0.40 * speedFrac; // ~-20° backward thigh pull on swept side at R (0° at S)
    const sweptInwardYaw = backSign * 0.42 * speedFrac; // rotates bent shin inward toward midline proportionally to speed

    const riseHip = lerp(
      lerp(fromState[`${riseSide}HipPitch`] || 0, 0.08 * hopEnv + 0.54 * impactEnv, legEntryBlend),
      toState[`${riseSide}HipPitch`] || 0,
      settleU
    );
    const backHip = lerp(
      lerp(fromState[`${backSide}HipPitch`] || 0, (0.04 + sweptBackHipOffset) * hopEnv + (-0.18 + sweptBackHipOffset * 0.85) * impactEnv, legEntryBlend),
      toState[`${backSide}HipPitch`] || 0,
      settleU
    );
    const riseKnee = lerp(
      lerp(fromState[`${riseSide}KneePitch`] || 0, hopKneeFlex * hopEnv + 1.66 * impactEnv, legEntryBlend),
      toState[`${riseSide}KneePitch`] || 0,
      settleU
    );
    const backKnee = lerp(
      lerp(fromState[`${backSide}KneePitch`] || 0, (hopKneeFlex * 0.94) * hopEnv + 1.42 * impactEnv, legEntryBlend),
      toState[`${backSide}KneePitch`] || 0,
      settleU
    );
    const riseHipRoll = lerp(
      lerp(fromState[`${riseSide}HipRoll`] || 0, riseSign * (0.10 * hopEnv + 0.36 * impactEnv), legEntryBlend),
      toState[`${riseSide}HipRoll`] || 0,
      settleU
    );
    const backHipRoll = lerp(
      lerp(fromState[`${backSide}HipRoll`] || 0, backSign * (0.08 * hopEnv + 0.22 * impactEnv), legEntryBlend),
      toState[`${backSide}HipRoll`] || 0,
      settleU
    );
    const backHipYaw = sweptInwardYaw * Math.max(hopEnv, impactEnv) * (1 - settleU);
    const riseAnklePitch = lerp(0.32 * impactEnv, toState[`${riseSide}AnklePitch`] || 0, settleU);
    const backAnklePitch = lerp(-0.24 * impactEnv, toState[`${backSide}AnklePitch`] || 0, settleU);
    const riseAnkleYaw = 0.26 * riseSign * impactEnv * (1 - settleU);
    const backAnkleYaw = (backSign * 0.26 * speedFrac * Math.max(hopEnv, impactEnv) - 0.14 * backSign * impactEnv) * (1 - settleU);

    // Arms: wide out from body; rising-feet-side arm stretches upward (-2.35 pitch), opposite arm
    // flings backward (+0.85 pitch), then both glide smoothly into GF's braced prone arms!
    const riseShPitch = lerp(
      lerp(fromState[`${riseSide}ShoulderPitch`] || 0, -2.35, airEnv),
      toState[`${riseSide}ShoulderPitch`] || 0,
      settleU
    );
    const riseShRoll = lerp(
      lerp(fromState[`${riseSide}ShoulderRoll`] || 0, riseSign * 0.78, airEnv),
      toState[`${riseSide}ShoulderRoll`] || 0,
      settleU
    );
    const riseShYaw = lerp(fromState[`${riseSide}ShoulderYaw`] || 0, toState[`${riseSide}ShoulderYaw`] || 0, settleU);
    const riseElb = lerp(
      lerp(fromState[`${riseSide}ElbowPitch`] || 0, 0.36, airEnv),
      toState[`${riseSide}ElbowPitch`] || 0,
      settleU
    );

    const backShPitch = lerp(
      lerp(fromState[`${backSide}ShoulderPitch`] || 0, 0.85, airEnv),
      toState[`${backSide}ShoulderPitch`] || 0,
      settleU
    );
    const backShRoll = lerp(
      lerp(fromState[`${backSide}ShoulderRoll`] || 0, backSign * 0.86, airEnv),
      toState[`${backSide}ShoulderRoll`] || 0,
      settleU
    );
    const backShYaw = lerp(fromState[`${backSide}ShoulderYaw`] || 0, toState[`${backSide}ShoulderYaw`] || 0, settleU);
    const backElb = lerp(
      lerp(fromState[`${backSide}ElbowPitch`] || 0, 0.52, airEnv),
      toState[`${backSide}ElbowPitch`] || 0,
      settleU
    );

    return {
      pelvisOffsetX,
      pelvisOffsetY,
      pelvisOffsetZ,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      chestRoll,
      headPitch,
      headYaw,
      headRoll,
      [`${riseSide}HipPitch`]: riseHip,
      [`${riseSide}HipRoll`]: riseHipRoll,
      [`${riseSide}HipYaw`]: 0,
      [`${riseSide}HipSwingYaw`]: 0,
      [`${riseSide}KneePitch`]: riseKnee,
      [`${riseSide}AnklePitch`]: riseAnklePitch,
      [`${riseSide}AnkleYaw`]: riseAnkleYaw,
      [`${riseSide}AnkleRoll`]: 0,
      [`${backSide}HipPitch`]: backHip,
      [`${backSide}HipRoll`]: backHipRoll,
      [`${backSide}HipYaw`]: backHipYaw,
      [`${backSide}HipSwingYaw`]: 0,
      [`${backSide}KneePitch`]: backKnee,
      [`${backSide}AnklePitch`]: backAnklePitch,
      [`${backSide}AnkleYaw`]: backAnkleYaw,
      [`${backSide}AnkleRoll`]: 0,
      flatFootBlend: 0.0,
      [`${riseSide}ShoulderPitch`]: riseShPitch,
      [`${riseSide}ShoulderYaw`]: riseShYaw,
      [`${riseSide}ShoulderRoll`]: riseShRoll,
      [`${riseSide}ElbowPitch`]: riseElb,
      [`${backSide}ShoulderPitch`]: backShPitch,
      [`${backSide}ShoulderYaw`]: backShYaw,
      [`${backSide}ShoulderRoll`]: backShRoll,
      [`${backSide}ElbowPitch`]: backElb,
      translationalSpeed,
      lateralSpeed
    };
  }

  /**
   * Hurdle-hop self-transition ('HP') shared across S/W/J/R and Sb/Wb/Jb/Rb:
   * - 'stand' (S/Sb): brief SCb->SJb-style strong-foot scoop (0..28%) followed by a nearly
   *   two-footed ~50 cm forward hop clearing a low slide-tackle leg, with soft landing.
   * - 'walk' (W/Wb): compact nearly two-footed hop while maintaining walking forward speed.
   * - 'run' (J/Jb, R/Rb): minimal-prep athletic in-stride hurdle clearing a ~50 cm obstacle.
   */
  #evaluateHurdleHop(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const vCfg = tr.variantConfig || tr.transitionConfig || {};
    const mode = vCfg.mode || 'run';
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const weakSign = -prefSign;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const weakSide = isLeftPreferred ? 'right' : 'left';

    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const bell = (u, a, b) => {
      if (u <= a || u >= b) return 0;
      return Math.sin(Math.PI * ((u - a) / (b - a)));
    };

    const base = lerpPoseState(fromState, toState, smoothstep(t));

    if (mode === 'stand') {
      // Phase 1 (0.00 -> 0.28): brisk SCb->SJb-style toe-scoop with preferred foot while standing foot stays planted
      // Phase 2 (0.26 -> 0.80): nearly two-footed forward hop (~50 cm travel, ~45-50 cm foot clearance)
      // Phase 3 (0.78 -> 1.00): soft two-footed landing back into S / Sb
      const scoopEnd = 0.28;
      const hopStart = 0.26;
      const hopEnd = 0.80;

      const scoopEnv = smoothstep(clamp01(t / 0.08)) * (1 - smoothstep(clamp01((t - 0.24) / 0.12)));
      const hopU = clamp01((t - hopStart) / (hopEnd - hopStart));
      const airArc = (t > hopStart && t < hopEnd) ? Math.sin(hopU * Math.PI) : 0;
      const airLift = Math.pow(airArc, 0.86);
      const tuckEnv = (t > hopStart && t < hopEnd) ? Math.sin(Math.pow(hopU, 0.92) * Math.PI) : 0;
      const landBell = bell(t, 0.76, 1.00);

      // Forward translation during hop: exact sin^2 bell integrating to forwardHopDist * legScale (0.50 m on M)
      const moveStart = 0.24;
      const moveEnd = 0.82;
      const forwardDist = (vCfg.forwardHopDist ?? 0.50) * legScale;
      let translationalSpeed = 0.0;
      if (t > moveStart && t < moveEnd) {
        const moveU = (t - moveStart) / (moveEnd - moveStart);
        const moveSpan = (moveEnd - moveStart) * Math.max(0.1, tr.duration);
        const s = Math.sin(Math.PI * moveU);
        translationalSpeed = (forwardDist / (0.5 * moveSpan)) * s * s;
      }

      // Compute scoop-phase IK on preferred foot (flat foot sweeping 45 deg up-and-forward, echoing SCb->SJb)
      const scoopLeanBack = bell(t, 0.06, 0.30);
      const pelvisPitch = base.pelvisPitch - 0.10 * scoopLeanBack + 0.14 * airLift + 0.06 * landBell;
      const chestPitch = base.chestPitch - 0.14 * scoopLeanBack + 0.14 * airLift + 0.06 * landBell;
      const headPitch = base.headPitch + 0.24 * scoopLeanBack - 0.16 * airLift - 0.06 * landBell;

      // Grounded stance height during scoop phase
      const weakStandSpread = Math.abs(base[`${weakSide}HipRoll`] || 0.22);
      const weakStandHip = base[`${weakSide}HipPitch`] + 0.08 * scoopEnv;
      const weakStandKnee = base[`${weakSide}KneePitch`] + 0.14 * scoopEnv;
      const weakThighP = pelvisPitch - weakStandHip;
      const weakShinP = weakThighP + weakStandKnee;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(weakThighP) * Math.cos(weakStandSpread) +
        d.shinLength * Math.cos(weakShinP) * Math.cos(weakStandSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
      const scoopPelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
      const scoopPelvisY = standingPelvisHeight + scoopPelvisOffsetY;

      // Ankle waypoints for the rapid toe-under-ball 45-degree scoop
      const startAnkleY = d.footHeight + 0.01;
      const startAnkleZ = 0.02 * legScale;
      const tuckAnkleY = d.footHeight + 0.015;
      const tuckAnkleZ = -0.05 * legScale;
      const scoopPeakY = d.footHeight + 0.24 * legScale;
      const scoopPeakZ = 0.17 * legScale;

      let scoopAnkleY = startAnkleY;
      let scoopAnkleZ = startAnkleZ;
      if (t <= 0.10) {
        const u = smoothstep(t / 0.10);
        scoopAnkleY = lerp(startAnkleY, tuckAnkleY, u);
        scoopAnkleZ = lerp(startAnkleZ, tuckAnkleZ, u);
      } else {
        const u = smoothstep(clamp01((t - 0.10) / (scoopEnd - 0.10)));
        scoopAnkleY = lerp(tuckAnkleY, scoopPeakY, u);
        scoopAnkleZ = lerp(tuckAnkleZ, scoopPeakZ, u);
      }
      const prefSpreadScoop = Math.abs(base[`${prefSide}HipRoll`] || 0.16) * 0.55;
      const scoopIK = this.#solveLegIK(scoopPelvisY, pelvisPitch, scoopAnkleY, scoopAnkleZ, prefSpreadScoop);

      // Pelvis height: grounded during scoop, rising +25 cm in air, soft cushion dip on landing
      const airPelvisOffsetY = base.pelvisOffsetY + 0.25 * legScale * airLift - 0.055 * legScale * landBell;
      const pelvisOffsetY = lerp(airPelvisOffsetY, scoopPelvisOffsetY, scoopEnv * (1 - airLift));

      // Nearly two-footed tucked hop angles (tiny natural asymmetry)
      const hopPrefHip = lerp(base[`${prefSide}HipPitch`], 1.18, tuckEnv) + 0.16 * landBell;
      const hopWeakHip = lerp(base[`${weakSide}HipPitch`], 1.08, tuckEnv) + 0.16 * landBell;
      const hopPrefKnee = lerp(base[`${prefSide}KneePitch`], 1.66, tuckEnv) + 0.26 * landBell;
      const hopWeakKnee = lerp(base[`${weakSide}KneePitch`], 1.60, tuckEnv) + 0.26 * landBell;

      const prefHip = lerp(hopPrefHip, scoopIK.hipPitch, scoopEnv);
      const prefKnee = lerp(hopPrefKnee, scoopIK.kneePitch, scoopEnv);
      const weakHip = lerp(hopWeakHip, weakStandHip, scoopEnv);
      const weakKnee = lerp(hopWeakKnee, weakStandKnee, scoopEnv);

      const prefSpread = lerp(base[`${prefSide}HipRoll`], prefSign * 0.18, tuckEnv);
      const weakSpread = lerp(base[`${weakSide}HipRoll`], weakSign * 0.18, tuckEnv);

      const takeoffPlantar = bell(t, 0.24, 0.42);
      const prefAnkle = lerp(-0.22 * takeoffPlantar, 0, scoopEnv);
      const weakAnkle = -0.24 * takeoffPlantar;

      // Arms: reach slightly forward on scoop, then swing up/out cleanly clear of hips during hop
      const armReach = Math.max(scoopLeanBack * 0.8, airLift);
      const leftShPitch = lerp(base.leftShoulderPitch, -0.56, armReach * 0.85);
      const rightShPitch = lerp(base.rightShoulderPitch, -0.56, armReach * 0.85);
      const leftShRoll = base.leftShoulderRoll + 0.18 * scoopLeanBack + 0.24 * airLift;
      const rightShRoll = base.rightShoulderRoll - 0.18 * scoopLeanBack - 0.24 * airLift;
      const leftElb = lerp(base.leftElbowPitch, 0.92, airLift * 0.75);
      const rightElb = lerp(base.rightElbowPitch, 0.92, airLift * 0.75);

      return {
        ...base,
        pelvisOffsetY,
        pelvisPitch,
        chestPitch,
        headPitch,
        [`${prefSide}HipPitch`]: prefHip,
        [`${prefSide}HipRoll`]: lerp(prefSpread, prefSign * prefSpreadScoop, scoopEnv),
        [`${prefSide}KneePitch`]: prefKnee,
        [`${prefSide}AnklePitch`]: prefAnkle,
        [`${prefSide}FlatFootBlend`]: lerp(1.0 - 0.95 * airArc, 1.0, scoopEnv),
        [`${weakSide}HipPitch`]: weakHip,
        [`${weakSide}HipRoll`]: weakSpread,
        [`${weakSide}KneePitch`]: weakKnee,
        [`${weakSide}AnklePitch`]: weakAnkle,
        [`${weakSide}FlatFootBlend`]: lerp(1.0 - 0.95 * airArc, 1.0, scoopEnv),
        leftShoulderPitch: leftShPitch,
        leftShoulderRoll: leftShRoll,
        leftElbowPitch: leftElb,
        rightShoulderPitch: rightShPitch,
        rightShoulderRoll: rightShRoll,
        rightElbowPitch: rightElb,
        translationalSpeed,
        lateralSpeed: 0.0
      };
    }

    if (mode === 'walk') {
      // Compact nearly two-footed hop while continuing forward at walking speed
      const prepEnd = 0.15;
      const hopStart = 0.14;
      const hopEnd = 0.80;

      const prepBell = bell(t, 0.0, prepEnd + 0.04);
      const hopU = clamp01((t - hopStart) / (hopEnd - hopStart));
      const airArc = (t > hopStart && t < hopEnd) ? Math.sin(hopU * Math.PI) : 0;
      const airLift = Math.pow(airArc, 0.85);
      const tuckEnv = (t > hopStart && t < hopEnd) ? Math.sin(Math.pow(hopU, 0.92) * Math.PI) : 0;
      const landBell = bell(t, 0.78, 1.00);
      const takeoffPlantar = bell(t, 0.12, 0.30);

      const pelvisOffsetY = base.pelvisOffsetY - 0.055 * legScale * prepBell + 0.25 * legScale * airLift - 0.045 * legScale * landBell;
      const pelvisPitch = base.pelvisPitch + 0.12 * prepBell + 0.14 * airLift + 0.06 * landBell;
      const chestPitch = base.chestPitch + 0.12 * prepBell + 0.14 * airLift + 0.06 * landBell;
      const headPitch = base.headPitch - 0.14 * airLift - 0.06 * prepBell;

      // Nearly two-footed symmetrical tuck (tiny natural stagger)
      const prefHip = lerp(base[`${prefSide}HipPitch`], 1.16, tuckEnv) + 0.14 * prepBell + 0.14 * landBell;
      const weakHip = lerp(base[`${weakSide}HipPitch`], 1.06, tuckEnv) + 0.14 * prepBell + 0.14 * landBell;
      const prefKnee = lerp(base[`${prefSide}KneePitch`], 1.66, tuckEnv) + 0.26 * prepBell + 0.24 * landBell;
      const weakKnee = lerp(base[`${weakSide}KneePitch`], 1.60, tuckEnv) + 0.26 * prepBell + 0.24 * landBell;

      const prefRoll = lerp(base[`${prefSide}HipRoll`], prefSign * 0.16, tuckEnv);
      const weakRoll = lerp(base[`${weakSide}HipRoll`], weakSign * 0.16, tuckEnv);

      const fromSpeed = Math.max(0.5, fromState.translationalSpeed || (Config.poses.walking.translationalSpeed * legScale));
      const translationalSpeed = fromSpeed * (0.95 - 0.08 * prepBell - 0.06 * landBell);

      return {
        ...base,
        pelvisOffsetY,
        pelvisPitch,
        chestPitch,
        headPitch,
        [`${prefSide}HipPitch`]: prefHip,
        [`${prefSide}HipRoll`]: prefRoll,
        [`${prefSide}KneePitch`]: prefKnee,
        [`${prefSide}AnklePitch`]: lerp(base[`${prefSide}AnklePitch`], -0.24, takeoffPlantar),
        [`${weakSide}HipPitch`]: weakHip,
        [`${weakSide}HipRoll`]: weakRoll,
        [`${weakSide}KneePitch`]: weakKnee,
        [`${weakSide}AnklePitch`]: lerp(base[`${weakSide}AnklePitch`], -0.24, takeoffPlantar),
        leftShoulderPitch: lerp(base.leftShoulderPitch, -0.52, airLift * 0.80),
        leftShoulderRoll: base.leftShoulderRoll + 0.26 * airLift,
        leftElbowPitch: lerp(base.leftElbowPitch, 0.96, airLift * 0.80),
        rightShoulderPitch: lerp(base.rightShoulderPitch, -0.52, airLift * 0.80),
        rightShoulderRoll: base.rightShoulderRoll - 0.26 * airLift,
        rightElbowPitch: lerp(base.rightElbowPitch, 0.96, airLift * 0.80),
        translationalSpeed,
        lateralSpeed: 0.0
      };
    }

    // mode === 'run' (J/Jb & R/Rb): minimal-prep athletic in-stride hurdle clearing a ~50 cm obstacle
    const prepBell = bell(t, 0.0, 0.12);
    const hopStart = 0.09;
    const hopEnd = 0.84;
    const hopU = clamp01((t - hopStart) / (hopEnd - hopStart));
    const airArc = (t > hopStart && t < hopEnd) ? Math.sin(hopU * Math.PI) : 0;
    const airLift = Math.pow(airArc, 0.84);
    const landBell = bell(t, 0.82, 1.00);

    // Lead leg (preferred) drives forward-upward first, then drops into stride;
    // Trail leg (weak) pushes off briefly, then snaps up and tucks tight over the 50 cm hurdle.
    const leadDrive = bell(t, 0.07, 0.74);
    const trailPush = bell(t, 0.05, 0.24);
    const trailTuck = bell(t, 0.20, 0.86);

    const pelvisOffsetY = base.pelvisOffsetY - 0.032 * legScale * prepBell + 0.29 * legScale * airLift - 0.035 * legScale * landBell;
    const pelvisPitch = base.pelvisPitch + 0.08 * airLift + 0.04 * landBell;
    const chestPitch = base.chestPitch + 0.10 * airLift + 0.04 * landBell;
    const pelvisYaw = lerp(base.pelvisYaw || 0, prefSign * 0.10 * (leadDrive - 0.5 * trailTuck), airArc);
    const chestYaw = lerp(base.chestYaw || 0, -prefSign * 0.14 * leadDrive + prefSign * 0.08 * trailTuck, airArc);
    const headPitch = base.headPitch - 0.14 * airLift;

    const prefHip = lerp(base[`${prefSide}HipPitch`], 1.50, leadDrive);
    const prefKnee = lerp(base[`${prefSide}KneePitch`], 1.56, leadDrive) + 0.18 * landBell;
    const prefRoll = lerp(base[`${prefSide}HipRoll`], prefSign * 0.08, leadDrive);
    const prefAnkle = lerp(base[`${prefSide}AnklePitch`], -0.10, leadDrive);

    const weakPushHip = lerp(base[`${weakSide}HipPitch`], -0.44, trailPush);
    const weakPushKnee = lerp(base[`${weakSide}KneePitch`], 0.36, trailPush);
    const weakHip = lerp(weakPushHip, 0.94, trailTuck);
    const weakKnee = lerp(weakPushKnee, 1.94, trailTuck);
    const weakRoll = lerp(base[`${weakSide}HipRoll`], weakSign * 0.24, trailTuck);
    const weakAnkle = lerp(base[`${weakSide}AnklePitch`], -0.34 * trailPush - 0.16 * trailTuck, Math.max(trailPush, trailTuck));

    // Athletic hurdle arms: opposite arm drives forward-upward, lead-side arm counterbalances back/out
    const oppShPitch = lerp(base[`${weakSide}ShoulderPitch`], -1.16, airLift * 0.85);
    const oppShRoll = base[`${weakSide}ShoulderRoll`] + weakSign * 0.28 * airLift;
    const oppElb = lerp(base[`${weakSide}ElbowPitch`], 1.12, airLift * 0.75);

    const leadShPitch = lerp(base[`${prefSide}ShoulderPitch`], 0.56, airLift * 0.80);
    const leadShRoll = base[`${prefSide}ShoulderRoll`] + prefSign * 0.30 * airLift;
    const leadElb = lerp(base[`${prefSide}ElbowPitch`], 1.38, airLift * 0.70);

    const fromSpeed = Math.max(1.0, fromState.translationalSpeed || (Config.poses.jogging.translationalSpeed * legScale));
    const translationalSpeed = fromSpeed * (0.97 - 0.04 * prepBell - 0.04 * landBell);

    return {
      ...base,
      pelvisOffsetY,
      pelvisPitch,
      pelvisYaw,
      chestPitch,
      chestYaw,
      headPitch,
      [`${prefSide}HipPitch`]: prefHip,
      [`${prefSide}HipRoll`]: prefRoll,
      [`${prefSide}KneePitch`]: prefKnee,
      [`${prefSide}AnklePitch`]: prefAnkle,
      [`${weakSide}HipPitch`]: weakHip,
      [`${weakSide}HipRoll`]: weakRoll,
      [`${weakSide}KneePitch`]: weakKnee,
      [`${weakSide}AnklePitch`]: weakAnkle,
      [`${weakSide}ShoulderPitch`]: oppShPitch,
      [`${weakSide}ShoulderRoll`]: oppShRoll,
      [`${weakSide}ElbowPitch`]: oppElb,
      [`${prefSide}ShoulderPitch`]: leadShPitch,
      [`${prefSide}ShoulderRoll`]: leadShRoll,
      [`${prefSide}ElbowPitch`]: leadElb,
      translationalSpeed,
      lateralSpeed: 0.0
    };
  }

  #evaluateFallToGroundFront(fromState, toState, t, tr) {
    if (tr.variant === 'sideLeft' || tr.variant === 'sideRight') {
      return this.#evaluateSideFallToGroundFront(fromState, toState, t, tr);
    }
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const vCfg = tr.variantConfig || tr.transitionConfig?.variants?.pushBack;
    const fallDuration = vCfg?.fallDuration ?? 0.48;
    const fallRatio = tr.duration > 0 ? Math.min(0.9, Math.max(0.1, fallDuration / tr.duration)) : 0.63;

    // Incoming forward speed drives airborne dive extension and post-impact turf slide
    const fromSpeed = Math.max(0, fromState.translationalSpeed || 0);
    const maxRefSpeed = (Config.poses.running.translationalSpeed || 5.25) * legScale;
    const speedFactor = Math.min(1, fromSpeed / Math.max(0.1, maxRefSpeed));
    const speedCarry = fromSpeed * (vCfg?.speedCarryScale ?? 0.9);
    const impactT = fallRatio * 0.76;
    const translationalSpeed = speedCarry <= 0.001
      ? 0.0
      : t <= impactT
        ? speedCarry * (1 - 0.08 * (t / Math.max(0.05, impactT)))
        : speedCarry * 0.92 * Math.pow(Math.max(0, 1 - (t - impactT) / Math.max(0.05, 1 - impactT)), 2.2);

    // Impact state at the moment the player hits the turf face-down after being pushed from behind
    const evalFallPose = (u) => {
      // Sudden jolt from behind, accelerating rapidly into a face-down impact + slight rebound
      const pitchWhip = 1 - Math.pow(1 - u, 2.35);
      const dropCurve = Math.pow(u, 1.55 + 0.35 * speedFactor);
      const joltPulse = Math.sin(Math.min(1, u / 0.55) * Math.PI);
      const diveArc = Math.sin(Math.min(1, u / 0.76) * Math.PI);
      const reachPulse = Math.sin(Math.min(1, u / 0.85) * Math.PI);
      const impactBounce = u > 0.78
        ? Math.sin(((u - 0.78) / 0.22) * Math.PI) * (0.032 + 0.022 * speedFactor)
        : 0;

      const pronePelvisY = d.torsoDepth * 0.5 + impactBounce;
      const diveLift = 0.14 * speedFactor * legScale * diveArc;
      const pelvisOffsetY = lerp(fromState.pelvisOffsetY, pronePelvisY - standingPelvisHeight, dropCurve) + diveLift;
      const pelvisOffsetZ = (vCfg?.forwardImpulseDistance ?? 0.78) * legScale * pitchWhip;

      const pelvisPitch = lerp(fromState.pelvisPitch, toState.pelvisPitch, pitchWhip);
      // Push from behind snaps chest forward immediately, then flattens on impact
      const chestPitch = lerp(fromState.chestPitch, toState.chestPitch, pitchWhip) + (0.34 + 0.12 * speedFactor) * joltPulse;
      // Brief inertial head whiplash backward on push, then drops toward ground and lifts slightly on landing
      const headPitch = lerp(fromState.headPitch, toState.headPitch, pitchWhip) - (0.42 + 0.10 * speedFactor) * joltPulse;

      // Legs trail behind during the sudden pitch forward; higher speed kicks them off the ground in an extended dive
      const legSpread = lerp(fromState.leftHipRoll, toState.leftHipRoll, pitchWhip);
      const leftHipPitch = lerp(fromState.leftHipPitch, toState.leftHipPitch, pitchWhip) - (0.24 + 0.22 * speedFactor) * joltPulse - 0.14 * speedFactor * diveArc;
      const rightHipPitch = lerp(fromState.rightHipPitch, toState.rightHipPitch, pitchWhip) - (0.12 + 0.16 * speedFactor) * joltPulse - 0.22 * speedFactor * diveArc;
      const leftKneePitch = lerp(fromState.leftKneePitch, toState.leftKneePitch, pitchWhip) + 0.32 * joltPulse + 0.42 * speedFactor * diveArc;
      const rightKneePitch = lerp(fromState.rightKneePitch, toState.rightKneePitch, pitchWhip) + 0.46 * joltPulse + 0.26 * speedFactor * diveArc;
      const leftAnklePitch = lerp(fromState.leftAnklePitch, toState.leftAnklePitch, pitchWhip);
      const rightAnklePitch = lerp(fromState.rightAnklePitch, toState.rightAnklePitch, pitchWhip);

      // Reflexive arms: shoot forward/outward to brace the dive, then transition into overhead GF arm posture
      const armReach = smoothstep(Math.min(1, u / 0.38));
      const armProne = smoothstep(Math.max(0, (u - 0.36) / 0.64));

      const bracePitch = -1.42 - 0.36 * speedFactor;
      const braceRoll = 0.46 - 0.10 * speedFactor;
      const braceElbow = 0.52 - 0.24 * speedFactor;

      const leftShoulderPitch = lerp(lerp(fromState.leftShoulderPitch, bracePitch, armReach), toState.leftShoulderPitch, armProne) - (0.14 + 0.12 * speedFactor) * reachPulse;
      const rightShoulderPitch = lerp(lerp(fromState.rightShoulderPitch, bracePitch, armReach), toState.rightShoulderPitch, armProne) - (0.14 + 0.12 * speedFactor) * reachPulse;
      const leftShoulderYaw = lerp(fromState.leftShoulderYaw, toState.leftShoulderYaw, armProne);
      const rightShoulderYaw = lerp(fromState.rightShoulderYaw, toState.rightShoulderYaw, armProne);
      const leftShoulderRoll = lerp(lerp(fromState.leftShoulderRoll, braceRoll, armReach), toState.leftShoulderRoll, armProne);
      const rightShoulderRoll = lerp(lerp(fromState.rightShoulderRoll, -braceRoll, armReach), toState.rightShoulderRoll, armProne);
      const leftElbowPitch = lerp(lerp(fromState.leftElbowPitch, braceElbow, armReach), toState.leftElbowPitch, armProne);
      const rightElbowPitch = lerp(lerp(fromState.rightElbowPitch, braceElbow, armReach), toState.rightElbowPitch, armProne);

      return {
        pelvisOffsetY,
        pelvisOffsetX: fromState.pelvisOffsetX * (1 - pitchWhip),
        pelvisOffsetZ,
        pelvisPitch,
        pelvisYaw: fromState.pelvisYaw * (1 - pitchWhip),
        pelvisRoll: fromState.pelvisRoll * (1 - pitchWhip) + (0.04 + 0.04 * speedFactor) * joltPulse,
        chestPitch,
        chestYaw: fromState.chestYaw * (1 - pitchWhip) - (0.06 + 0.06 * speedFactor) * joltPulse,
        headPitch,
        headYaw: 0,
        leftHipPitch,
        leftHipRoll: legSpread,
        leftKneePitch,
        leftAnklePitch,
        leftAnkleRoll: 0,
        rightHipPitch,
        rightHipRoll: -legSpread,
        rightKneePitch,
        rightAnklePitch,
        rightAnkleRoll: 0,
        flatFootBlend: 1 - smoothstep(Math.min(1, u / 0.30)),
        leftShoulderPitch,
        leftShoulderYaw,
        leftShoulderRoll,
        leftElbowPitch,
        rightShoulderPitch,
        rightShoulderYaw,
        rightShoulderRoll,
        rightElbowPitch,
        translationalSpeed
      };
    };

    if (t <= fallRatio) {
      return evalFallPose(t / fallRatio);
    }

    const settleT = (t - fallRatio) / Math.max(0.05, 1 - fallRatio);
    const settled = lerpPoseState(evalFallPose(1), toState, smoothstep(settleT));
    settled.translationalSpeed = translationalSpeed;
    return settled;
  }

  #evaluateStandUpFromFront(fromState, toState, t) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const weakSide = isLeftPreferred ? 'right' : 'left';

    // Three-phase envelopes:
    // Phase 1 (0.00 -> 0.40):
    //   1a (0.00 -> 0.16): slide hands beside shoulders along the turf, then lift elbows up into push-up bottom
    //   1b (0.16 -> 0.40): push-up chest lift with hands and toes anchored on the turf
    // Phase 2 (0.40 -> 0.72):
    //   2a (0.40 -> 0.56): lift pelvis into a low forward-pitched bridge (hands stay on the turf)
    //   2b (0.50 -> 0.72): drive strong knee toward chest and plant strong foot flat on the turf
    // Phase 3 (0.72 -> 1.00):
    //   release hands and stand up pushing predominantly with the planted strong leg
    const armSlide = smoothstep(t / 0.14);
    const armYawUntwist = smoothstep((t - 0.02) / 0.10);
    const pushUp = smoothstep((t - 0.16) / 0.24);
    const hipLift = smoothstep((t - 0.38) / 0.18);
    const kneeDrive = smoothstep((t - 0.48) / 0.24);
    const standDrive = smoothstep((t - 0.72) / 0.28);
    const weakStepIn = smoothstep((t - 0.78) / 0.22);
    const handRelease = smoothstep((t - 0.72) / 0.16);

    const pelvisOffsetZ = lerp(
      lerp(fromState.pelvisOffsetZ, fromState.pelvisOffsetZ * 0.52, hipLift),
      toState.pelvisOffsetZ,
      standDrive
    );

    // Torso pitch keeps shoulders within arm-reach of the ground through Phase 1 & Phase 2,
    // then uncurls upright in Phase 3 as the strong leg drives the player up.
    const pelvisPitch = lerp(
      lerp(lerp(fromState.pelvisPitch, 1.38, pushUp), 1.30, hipLift),
      toState.pelvisPitch,
      standDrive
    );
    const chestPitch = lerp(
      lerp(lerp(fromState.chestPitch, -0.26, pushUp), 0.24, hipLift),
      toState.chestPitch,
      standDrive
    );
    const headPitch = lerp(
      lerp(lerp(fromState.headPitch, -0.28, pushUp), -0.58, hipLift),
      toState.headPitch,
      standDrive
    );

    // Subtle asymmetric twist/shift emphasizing the strong-leg lunge and push-off
    const lungeEnv = kneeDrive * (1 - standDrive);
    const pushDriveEnv = Math.sin(standDrive * Math.PI);
    const pelvisYaw = -prefSign * (0.10 * lungeEnv + 0.08 * pushDriveEnv);
    const chestYaw = prefSign * (0.12 * lungeEnv + 0.10 * pushDriveEnv);
    const pelvisRoll = -prefSign * (0.04 * lungeEnv + 0.05 * pushDriveEnv);
    const pelvisOffsetX = prefSign * 0.04 * pushDriveEnv;

    // Strong leg (prefSide): prone -> stays on toe during push-up -> drives knee deeply under chest -> stands up
    const prefSpread = lerp(fromState.leftHipRoll, toState.leftHipRoll, kneeDrive);
    const prefHipPitch = lerp(
      lerp(lerp(fromState.leftHipPitch, 0.06, pushUp), 0.36, hipLift),
      lerp(2.40, toState.leftHipPitch, standDrive),
      kneeDrive
    );
    const prefKneePitch = lerp(
      lerp(lerp(fromState.leftKneePitch, 0.24, pushUp), 0.64, hipLift),
      lerp(1.98, toState.leftKneePitch, standDrive),
      kneeDrive
    ) + 0.52 * Math.sin(kneeDrive * Math.PI);
    const prefAnklePitch = lerp(
      lerp(fromState.leftAnklePitch, 0.18, pushUp),
      0.0,
      kneeDrive
    );
    const prefFlatFootBlend = smoothstep((t - 0.58) / 0.14);

    // Weak leg (weakSide): prone -> toe-anchored during push-up & hip lift -> trails during strong-leg drive -> steps into S
    const weakSpread = lerp(fromState.leftHipRoll, toState.leftHipRoll, weakStepIn);
    const weakHipPitch = lerp(
      lerp(lerp(fromState.leftHipPitch, 0.06, pushUp), 0.38, hipLift),
      toState.leftHipPitch,
      weakStepIn
    );
    const weakKneePitch = lerp(
      lerp(lerp(fromState.leftKneePitch, 0.24, pushUp), 0.72, hipLift),
      toState.leftKneePitch,
      weakStepIn
    );
    const weakAnklePitch = lerp(
      lerp(fromState.leftAnklePitch, 0.18, pushUp),
      0.0,
      weakStepIn
    );
    const weakFlatFootBlend = smoothstep((t - 0.80) / 0.18);

    // Pelvis height solved analytically from the ground-anchored legs at every phase:
    // - Phase 1 & 2a: weak/plank toes stay on y = 0 (never penetrating the turf)
    // - Phase 2b & 3: planted strong foot stays glued to y = 0 while driving the player up to S
    const pronePelvisY = d.torsoDepth * 0.5;

    const weakThighWorldPitch = pelvisPitch - weakHipPitch;
    const weakShinWorldPitch = weakThighWorldPitch + weakKneePitch;
    const weakFootWorldPitch = weakShinWorldPitch - weakAnklePitch;
    const toeAnchoredPelvisY = Math.max(
      pronePelvisY,
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(weakThighWorldPitch) * Math.cos(weakSpread) +
      d.shinLength * Math.cos(weakShinWorldPitch) * Math.cos(weakSpread) +
      (d.footLength * 0.72) * Math.sin(Math.max(0, weakFootWorldPitch))
    );

    const prefThighWorldPitch = pelvisPitch - prefHipPitch;
    const prefShinWorldPitch = prefThighWorldPitch + prefKneePitch;
    const plantedStrongPelvisY = Math.max(
      pronePelvisY,
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(prefThighWorldPitch) * Math.cos(prefSpread) +
      d.shinLength * Math.cos(prefShinWorldPitch) * Math.cos(prefSpread) +
      d.footHeight
    );

    const phase12PelvisY = lerp(pronePelvisY, toeAnchoredPelvisY, pushUp);
    const pelvisWorldY = lerp(phase12PelvisY, plantedStrongPelvisY, kneeDrive);
    const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;

    // Arm kinematics:
    // 1a: slide arms along turf (keeping yaw = +-pi/2 while pitching elbows back beside ribs),
    //     then untwist yaw -> 0 so elbows point up/back with hands planted beside shoulders.
    // 1b & Phase 2: 2-link ground-contact IK keeps both hands planted on the turf.
    // Phase 3: release hands smoothly into S stance.
    const totalTorsoPitch = pelvisPitch + chestPitch;
    const spineWorldY = pelvisWorldY + (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
    const shoulderJointY = spineWorldY + (d.chestHeight * 0.92) * Math.cos(totalTorsoPitch);

    const supportRollAbs = lerp(0.28, 0.20, pushUp);
    const supportElbow = lerp(lerp(1.88, 0.18, pushUp), 0.16, hipLift);
    const armA = d.upperArmLength + d.forearmLength * Math.cos(supportElbow);
    const armB = d.forearmLength * Math.sin(supportElbow);
    const armReach = Math.hypot(armA, armB);
    const armAlpha = Math.atan2(armB, armA);
    const targetArmDrop = Math.max(0, (shoulderJointY - d.forearmRadius) / Math.cos(supportRollAbs));
    const cosTerm = Math.max(-1, Math.min(1, targetArmDrop / Math.max(0.05, armReach)));
    const supportWorldUpperArmPitch = armAlpha + Math.acos(cosTerm);
    const supportShoulderPitch = supportWorldUpperArmPitch - totalTorsoPitch;

    const leftShoulderPitch = lerp(lerp(fromState.leftShoulderPitch, supportShoulderPitch, armSlide), toState.leftShoulderPitch, handRelease);
    const rightShoulderPitch = lerp(lerp(fromState.rightShoulderPitch, supportShoulderPitch, armSlide), toState.rightShoulderPitch, handRelease);
    const leftShoulderYaw = lerp(lerp(fromState.leftShoulderYaw, 0.0, armYawUntwist), toState.leftShoulderYaw, handRelease);
    const rightShoulderYaw = lerp(lerp(fromState.rightShoulderYaw, 0.0, armYawUntwist), toState.rightShoulderYaw, handRelease);
    const leftShoulderRoll = lerp(lerp(fromState.leftShoulderRoll, supportRollAbs, armYawUntwist), toState.leftShoulderRoll, handRelease);
    const rightShoulderRoll = lerp(lerp(fromState.rightShoulderRoll, -supportRollAbs, armYawUntwist), toState.rightShoulderRoll, handRelease);
    const leftElbowPitch = lerp(lerp(fromState.leftElbowPitch, supportElbow, armSlide), toState.leftElbowPitch, handRelease);
    const rightElbowPitch = lerp(lerp(fromState.rightElbowPitch, supportElbow, armSlide), toState.rightElbowPitch, handRelease);

    return {
      pelvisOffsetY,
      pelvisOffsetX,
      pelvisOffsetZ,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      headPitch,
      headYaw: 0,
      [`${prefSide}HipPitch`]: prefHipPitch,
      [`${prefSide}HipRoll`]: prefSign * prefSpread,
      [`${prefSide}KneePitch`]: prefKneePitch,
      [`${prefSide}AnklePitch`]: prefAnklePitch,
      [`${prefSide}AnkleRoll`]: 0,
      [`${prefSide}FlatFootBlend`]: prefFlatFootBlend,
      [`${weakSide}HipPitch`]: weakHipPitch,
      [`${weakSide}HipRoll`]: -prefSign * weakSpread,
      [`${weakSide}KneePitch`]: weakKneePitch,
      [`${weakSide}AnklePitch`]: weakAnklePitch,
      [`${weakSide}AnkleRoll`]: 0,
      [`${weakSide}FlatFootBlend`]: weakFlatFootBlend,
      flatFootBlend: weakFlatFootBlend,
      leftShoulderPitch,
      leftShoulderYaw,
      leftShoulderRoll,
      leftElbowPitch,
      rightShoulderPitch,
      rightShoulderYaw,
      rightShoulderRoll,
      rightElbowPitch,
      translationalSpeed: 0.0
    };
  }

  #evaluateStandUpFromFrontToJog(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const isLeftPreferred = this.preferredFoot === 'left';
    const prefSign = isLeftPreferred ? 1 : -1;
    const prefSide = isLeftPreferred ? 'left' : 'right';
    const weakSide = isLeftPreferred ? 'right' : 'left';

    const prefHipKey = `${prefSide}HipPitch`;
    const prefRollKey = `${prefSide}HipRoll`;
    const prefKneeKey = `${prefSide}KneePitch`;
    const prefAnkleKey = `${prefSide}AnklePitch`;
    const weakHipKey = `${weakSide}HipPitch`;
    const weakRollKey = `${weakSide}HipRoll`;
    const weakKneeKey = `${weakSide}KneePitch`;
    const weakAnkleKey = `${weakSide}AnklePitch`;

    const toPrefSpread = Math.abs(toState[prefRollKey] || 0.02);
    const toWeakSpread = Math.abs(toState[weakRollKey] || 0.02);
    const phase4Start = 0.64;

    // Evaluate all posture/leg kinematics at normalized time tau in [0, 1]
    // so translationalSpeed in Phase 4 can lock the planted strong foot to the turf.
    const evalCore = (tau) => {
      const u = Math.max(0, Math.min(1, tau));
      // Faster Phases 1-3 (0.00 -> 0.64) mirroring GF->S:
      // 1 (0.00 -> 0.13): slide elbows/hands beside shoulders
      // 2 (0.13 -> 0.34): rapid push-up
      // 3 (0.32 -> 0.64): lift hips & tuck strong knee under chest, planting strong foot firmly
      // 4 (0.64 -> 1.00): explosive sprint drive from planted strong foot with torso kept pitched deeply forward
      const armSlide = smoothstep(u / 0.12);
      const armYawUntwist = smoothstep((u - 0.02) / 0.08);
      const pushUp = smoothstep((u - 0.13) / 0.21);
      const hipLift = smoothstep((u - 0.32) / 0.16);
      const kneeDrive = smoothstep((u - 0.42) / 0.22);

      const rawDrive = u <= phase4Start ? 0 : (u - phase4Start) / (1 - phase4Start);
      const driveSmooth = smoothstep(rawDrive);
      const drivePush = Math.pow(rawDrive, 1.55);
      const driveArc = Math.sin(rawDrive * Math.PI);
      const handRelease = smoothstep((u - 0.60) / 0.16);

      const pelvisOffsetZ = lerp(
        lerp(fromState.pelvisOffsetZ, fromState.pelvisOffsetZ * 0.52, hipLift),
        toState.pelvisOffsetZ,
        driveSmooth
      );

      // Keep torso leaning strongly forward throughout Phase 4 sprint acceleration
      // (monotonically rising from ~88 deg crouch toward running's ~34 deg sprint lean)
      const torsoRise = Math.pow(rawDrive, 1.40);
      const pelvisPitch = lerp(
        lerp(lerp(fromState.pelvisPitch, 1.38, pushUp), 1.30, hipLift),
        toState.pelvisPitch,
        torsoRise
      );
      const chestPitch = lerp(
        lerp(lerp(fromState.chestPitch, -0.26, pushUp), 0.24, hipLift),
        toState.chestPitch,
        driveSmooth
      ) + 0.14 * driveArc;
      const headPitch = lerp(
        lerp(lerp(fromState.headPitch, -0.28, pushUp), -0.58, hipLift),
        toState.headPitch,
        driveSmooth
      ) - 0.12 * driveArc;

      const lungeEnv = kneeDrive * (1 - driveSmooth);
      const pelvisYaw = lerp(-prefSign * 0.10 * lungeEnv, toState.pelvisYaw, driveSmooth);
      const chestYaw = lerp(prefSign * 0.12 * lungeEnv, toState.chestYaw, driveSmooth);
      const pelvisRoll = lerp(-prefSign * 0.04 * lungeEnv, toState.pelvisRoll, driveSmooth);
      const pelvisOffsetX = lerp(prefSign * 0.03 * driveArc, toState.pelvisOffsetX, driveSmooth * driveSmooth);

      // Strong leg (prefSide): planted under chest at t=0.64, pushes off powerfully backward into running toe-off
      const prefSpread = lerp(fromState.leftHipRoll, toPrefSpread, Math.max(kneeDrive * 0.7, driveSmooth));
      const prefHipPitch = lerp(
        lerp(lerp(fromState.leftHipPitch, 0.06, pushUp), 0.36, hipLift),
        lerp(2.40, toState[prefHipKey], drivePush),
        kneeDrive
      );
      const prefKneePitch = lerp(
        lerp(lerp(fromState.leftKneePitch, 0.24, pushUp), 0.64, hipLift),
        lerp(1.98, toState[prefKneeKey], driveSmooth),
        kneeDrive
      ) + 0.52 * Math.sin(kneeDrive * Math.PI);
      const prefAnklePitch = lerp(
        lerp(fromState.leftAnklePitch, 0.18, pushUp),
        lerp(0.0, toState[prefAnkleKey], smoothstep((rawDrive - 0.42) / 0.58)),
        kneeDrive
      );
      const prefFlatFootBlend =
        smoothstep((u - 0.50) / 0.12) * (1 - smoothstep((rawDrive - 0.36) / 0.40));

      // Weak leg (weakSide): trails during Phases 1-3, then whips forward with a high-knee sprint drive in Phase 4
      const weakSpread = lerp(fromState.leftHipRoll, toWeakSpread, driveSmooth);
      const weakHipPitch = lerp(
        lerp(lerp(fromState.leftHipPitch, 0.06, pushUp), 0.38, hipLift),
        toState[weakHipKey],
        driveSmooth
      );
      const weakKneePitch = lerp(
        lerp(lerp(fromState.leftKneePitch, 0.24, pushUp), 0.72, hipLift),
        toState[weakKneeKey],
        driveSmooth
      ) + 1.18 * driveArc;
      const weakAnklePitch = lerp(
        lerp(fromState.leftAnklePitch, 0.18, pushUp),
        toState[weakAnkleKey],
        driveSmooth
      );
      const weakFlatFootBlend = 0.0;

      // Ground-anchored pelvis height across Phases 1-3 and planted-foot push-off in Phase 4
      const pronePelvisY = d.torsoDepth * 0.5;

      const weakThighWorldPitch = pelvisPitch - weakHipPitch;
      const weakShinWorldPitch = weakThighWorldPitch + weakKneePitch;
      const weakFootWorldPitch = weakShinWorldPitch - weakAnklePitch;
      const toeAnchoredPelvisY = Math.max(
        pronePelvisY,
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(weakThighWorldPitch) * Math.cos(weakSpread) +
        d.shinLength * Math.cos(weakShinWorldPitch) * Math.cos(weakSpread) +
        (d.footLength * 0.72) * Math.sin(Math.max(0, weakFootWorldPitch))
      );

      const prefThighWorldPitch = pelvisPitch - prefHipPitch;
      const prefShinWorldPitch = prefThighWorldPitch + prefKneePitch;
      const prefAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(prefThighWorldPitch) * Math.cos(prefSpread) +
        d.shinLength * Math.cos(prefShinWorldPitch) * Math.cos(prefSpread);
      const prefAnkleLocalZ =
        -prefSign * d.hipOffset * Math.sin(pelvisYaw) -
        (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) -
        d.thighLength * Math.sin(prefThighWorldPitch) * Math.cos(prefSpread) -
        d.shinLength * Math.sin(prefShinWorldPitch) * Math.cos(prefSpread);

      const heelPeelLift = smoothstep((rawDrive - 0.36) / 0.44) * d.footLength * 0.28;
      const plantedStrongPelvisY = Math.max(pronePelvisY, prefAnkleDrop + d.footHeight + heelPeelLift);

      const phase12PelvisY = lerp(pronePelvisY, toeAnchoredPelvisY, pushUp);
      const phase13PelvisY = lerp(phase12PelvisY, plantedStrongPelvisY, kneeDrive);
      const toeOffBlend = smoothstep((rawDrive - 0.74) / 0.26);
      const pelvisWorldY = lerp(phase13PelvisY, standingPelvisHeight + toState.pelvisOffsetY, toeOffBlend);
      const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;

      return {
        armSlide, armYawUntwist, pushUp, hipLift, handRelease, rawDrive, toeOffBlend,
        pelvisOffsetY, pelvisOffsetX, pelvisOffsetZ, pelvisWorldY,
        pelvisPitch, pelvisYaw, pelvisRoll, chestPitch, chestYaw, headPitch,
        prefSpread, prefHipPitch, prefKneePitch, prefAnklePitch, prefFlatFootBlend,
        weakSpread, weakHipPitch, weakKneePitch, weakAnklePitch, weakFlatFootBlend,
        prefAnkleLocalZ
      };
    };

    const curr = evalCore(t);

    // Match root forward speed in Phase 4 to the planted strong foot's backward sweep (zero foot slip)
    let translationalSpeed = 0.0;
    if (t > phase4Start) {
      const eps = 0.004;
      const prevT = Math.max(phase4Start, t - eps);
      const prev = evalCore(prevT);
      const dtEps = Math.max(1e-4, (t - prevT) * tr.duration);
      const prevTotalAnkleZ = prev.pelvisOffsetZ + prev.prefAnkleLocalZ;
      const currTotalAnkleZ = curr.pelvisOffsetZ + curr.prefAnkleLocalZ;
      const lockedSpeed = Math.max(0, (prevTotalAnkleZ - currTotalAnkleZ) / dtEps);
      const clampedLockedSpeed = Math.min((toState.translationalSpeed || 5.25) * 1.15, lockedSpeed);
      translationalSpeed = lerp(clampedLockedSpeed, toState.translationalSpeed || 0, curr.toeOffBlend);
    }

    // Arm kinematics: Phases 1-3 identical 2-link ground-contact push-up IK,
    // Phase 4 releases hands directly into energetic sprint arm pump.
    const totalTorsoPitch = curr.pelvisPitch + curr.chestPitch;
    const spineWorldY = curr.pelvisWorldY + (d.pelvisHeight * 0.5) * Math.cos(curr.pelvisPitch);
    const shoulderJointY = spineWorldY + (d.chestHeight * 0.92) * Math.cos(totalTorsoPitch);

    const supportRollAbs = lerp(0.28, 0.20, curr.pushUp);
    const supportElbow = lerp(lerp(1.88, 0.18, curr.pushUp), 0.16, curr.hipLift);
    const armA = d.upperArmLength + d.forearmLength * Math.cos(supportElbow);
    const armB = d.forearmLength * Math.sin(supportElbow);
    const armReach = Math.hypot(armA, armB);
    const armAlpha = Math.atan2(armB, armA);
    const targetArmDrop = Math.max(0, (shoulderJointY - d.forearmRadius) / Math.cos(supportRollAbs));
    const cosTerm = Math.max(-1, Math.min(1, targetArmDrop / Math.max(0.05, armReach)));
    const supportWorldUpperArmPitch = armAlpha + Math.acos(cosTerm);
    const supportShoulderPitch = supportWorldUpperArmPitch - totalTorsoPitch;

    const leftShoulderPitch = lerp(lerp(fromState.leftShoulderPitch, supportShoulderPitch, curr.armSlide), toState.leftShoulderPitch, curr.handRelease);
    const rightShoulderPitch = lerp(lerp(fromState.rightShoulderPitch, supportShoulderPitch, curr.armSlide), toState.rightShoulderPitch, curr.handRelease);
    const leftShoulderYaw = lerp(lerp(fromState.leftShoulderYaw, 0.0, curr.armYawUntwist), toState.leftShoulderYaw, curr.handRelease);
    const rightShoulderYaw = lerp(lerp(fromState.rightShoulderYaw, 0.0, curr.armYawUntwist), toState.rightShoulderYaw, curr.handRelease);
    const leftShoulderRoll = lerp(lerp(fromState.leftShoulderRoll, supportRollAbs, curr.armYawUntwist), toState.leftShoulderRoll, curr.handRelease);
    const rightShoulderRoll = lerp(lerp(fromState.rightShoulderRoll, -supportRollAbs, curr.armYawUntwist), toState.rightShoulderRoll, curr.handRelease);
    const leftElbowPitch = lerp(lerp(fromState.leftElbowPitch, supportElbow, curr.armSlide), toState.leftElbowPitch, curr.handRelease);
    const rightElbowPitch = lerp(lerp(fromState.rightElbowPitch, supportElbow, curr.armSlide), toState.rightElbowPitch, curr.handRelease);

    return {
      pelvisOffsetY: curr.pelvisOffsetY,
      pelvisOffsetX: curr.pelvisOffsetX,
      pelvisOffsetZ: curr.pelvisOffsetZ,
      pelvisPitch: curr.pelvisPitch,
      pelvisYaw: curr.pelvisYaw,
      pelvisRoll: curr.pelvisRoll,
      chestPitch: curr.chestPitch,
      chestYaw: curr.chestYaw,
      headPitch: curr.headPitch,
      headYaw: 0,
      [`${prefSide}HipPitch`]: curr.prefHipPitch,
      [`${prefSide}HipRoll`]: prefSign * curr.prefSpread,
      [`${prefSide}KneePitch`]: curr.prefKneePitch,
      [`${prefSide}AnklePitch`]: curr.prefAnklePitch,
      [`${prefSide}AnkleRoll`]: 0,
      [`${prefSide}FlatFootBlend`]: curr.prefFlatFootBlend,
      [`${weakSide}HipPitch`]: curr.weakHipPitch,
      [`${weakSide}HipRoll`]: -prefSign * curr.weakSpread,
      [`${weakSide}KneePitch`]: curr.weakKneePitch,
      [`${weakSide}AnklePitch`]: curr.weakAnklePitch,
      [`${weakSide}AnkleRoll`]: 0,
      [`${weakSide}FlatFootBlend`]: curr.weakFlatFootBlend,
      flatFootBlend: curr.weakFlatFootBlend,
      leftShoulderPitch,
      leftShoulderYaw,
      leftShoulderRoll,
      leftElbowPitch,
      rightShoulderPitch,
      rightShoulderYaw,
      rightShoulderRoll,
      rightElbowPitch,
      translationalSpeed
    };
  }

  /**
   * Exact 2-bone analytical arm IK in the chest local frame, matching Mannequin.#updateArm
   * (YXZ Euler shoulderPitch/Yaw/Roll + -elbowPitch around X).
   */
  #solveArmToChestTarget(d, sign, targetX, targetY, targetZ, isTopArm = false, poleOverride = null) {
    const Lu = Math.max(0.08, d.upperArmLength);
    const Lf = Math.max(0.08, d.forearmLength);
    const sx = sign * d.shoulderOffset;
    const sy = d.chestHeight * 0.42;
    const sz = 0;

    let dx = targetX - sx;
    let dy = targetY - sy;
    let dz = targetZ - sz;
    let dist = Math.hypot(dx, dy, dz);
    const maxReach = (Lu + Lf) * 0.985;
    const minReach = Math.max(Math.abs(Lu - Lf) + 0.02, 0.06);
    if (dist > maxReach && dist > 1e-4) {
      const s = maxReach / dist;
      dx *= s; dy *= s; dz *= s;
      dist = maxReach;
    } else if (dist < minReach && dist > 1e-4) {
      const s = minReach / dist;
      dx *= s; dy *= s; dz *= s;
      dist = minReach;
    }

    const dirX = dx / Math.max(1e-5, dist);
    const dirY = dy / Math.max(1e-5, dist);
    const dirZ = dz / Math.max(1e-5, dist);

    const a = (Lu * Lu - Lf * Lf + dist * dist) / (2 * Math.max(1e-5, dist));
    const h = Math.sqrt(Math.max(0.0001, Lu * Lu - a * a));

    let px = poleOverride ? poleOverride.x : (sign * 0.90);
    let py = poleOverride ? poleOverride.y : (isTopArm ? -0.10 : -0.22);
    let pz = poleOverride ? poleOverride.z : 0.42;
    const pDotD = px * dirX + py * dirY + pz * dirZ;
    px -= pDotD * dirX;
    py -= pDotD * dirY;
    pz -= pDotD * dirZ;
    const pLen = Math.hypot(px, py, pz) || 1;
    px /= pLen; py /= pLen; pz /= pLen;

    const ex = sx + dirX * a + px * h;
    const ey = sy + dirY * a + py * h;
    const ez = sz + dirZ * a + pz * h;

    const ux = (ex - sx) / Lu;
    const uy = (ey - sy) / Lu;
    const uz = (ez - sz) / Lu;

    const wx = sx + dx;
    const wy = sy + dy;
    const wz = sz + dz;
    const fx = (wx - ex) / Lf;
    const fy = (wy - ey) / Lf;
    const fz = (wz - ez) / Lf;

    const cosElbow = Math.max(-0.999, Math.min(0.999, ux * fx + uy * fy + uz * fz));
    const elbowPitch = Math.acos(cosElbow);

    const yax = -ux;
    const yay = -uy;
    const yaz = -uz;

    let zax = fx - cosElbow * ux;
    let zay = fy - cosElbow * uy;
    let zaz = fz - cosElbow * uz;
    const zaLen = Math.hypot(zax, zay, zaz) || 1;
    zax /= zaLen; zay /= zaLen; zaz /= zaLen;

    const xay = yaz * zax - yax * zaz;
    const shoulderPitch = Math.asin(Math.max(-0.999, Math.min(0.999, -zay)));
    const shoulderYaw = Math.atan2(zax, zaz);
    const shoulderRoll = Math.atan2(xay, yay);

    return { shoulderPitch, shoulderYaw, shoulderRoll, elbowPitch };
  }

  /**
   * Two-phase stand-up from kneeling (SK -> S):
   * - Phase 1 (0.00..0.30): torso leans forward ~15 deg while hands press on the raised strong knee.
   * - Phase 2 (0.30..1.00): strong foot stays planted flat in world space while the strong leg
   *   straightens upright, weak leg accompanies smoothly up to S, and hands release cleanly to S.
   */
  #evaluateStandUpFromKneeling(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const pref = this.preferredFoot === 'left' ? 'left' : 'right';
    const weak = pref === 'left' ? 'right' : 'left';
    const prefSign = pref === 'left' ? 1 : -1;
    const weakSign = -prefSign;

    const prefHipKey = `${pref}HipPitch`;
    const prefRollKey = `${pref}HipRoll`;
    const prefKneeKey = `${pref}KneePitch`;
    const weakHipKey = `${weak}HipPitch`;
    const weakRollKey = `${weak}HipRoll`;
    const weakKneeKey = `${weak}KneePitch`;
    const weakAnkleKey = `${weak}AnklePitch`;

    const phase1End = 0.30;

    const prefThigh0 = fromState.pelvisPitch - (fromState[prefHipKey] || 0);
    const prefThigh1 = toState.pelvisPitch - (toState[prefHipKey] || 0);
    const prefShin0 = prefThigh0 + (fromState[prefKneeKey] || 0);
    const prefShin1 = prefThigh1 + (toState[prefKneeKey] || 0);

    const weakThigh0 = fromState.pelvisPitch - (fromState[weakHipKey] || 0);
    const weakThigh1 = toState.pelvisPitch - (toState[weakHipKey] || 0);
    const weakKnee0 = fromState[weakKneeKey] || 0;
    const weakKnee1 = toState[weakKneeKey] || 0;

    const evalCore = (u) => {
      const cu = Math.max(0, Math.min(1, u));
      const u1 = smoothstep(Math.min(1, cu / phase1End));
      const u2 = smoothstep(Math.max(0, (cu - phase1End) / (1 - phase1End)));
      const leanEnv = u1 * (1 - u2);

      // Phase 1 leans forward ~15 deg (0.262 rad = 0.10 pelvis + 0.162 chest) onto the strong knee
      const pelvisPitch = lerp(fromState.pelvisPitch, toState.pelvisPitch, u2) + 0.10 * leanEnv;
      const chestPitch = lerp(fromState.chestPitch, toState.chestPitch, u2) + 0.162 * leanEnv;
      const headPitch = lerp(fromState.headPitch, toState.headPitch, u2) - 0.12 * leanEnv;

      // Strong leg stays planted flat on y = 0; straightens monotonically across Phase 2 so root speed locks foot Z cleanly
      const prefSpread = lerp(fromState[prefRollKey] || 0, toState[prefRollKey] || 0, u2);
      const prefThighWorldPitch = lerp(prefThigh0, prefThigh1, u2);
      const prefShinWorldPitch = lerp(prefShin0, prefShin1, u2);
      const prefHipPitch = pelvisPitch - prefThighWorldPitch;
      const prefKneePitch = prefShinWorldPitch - prefThighWorldPitch;

      const prefAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(prefThighWorldPitch) * Math.cos(prefSpread) +
        d.shinLength * Math.cos(prefShinWorldPitch) * Math.cos(prefSpread);
      const pelvisWorldY = prefAnkleDrop + d.footHeight;
      const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;

      const prefAnkleLocalZ =
        -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) -
        d.thighLength * Math.sin(prefThighWorldPitch) * Math.cos(prefSpread) -
        d.shinLength * Math.sin(prefShinWorldPitch) * Math.cos(prefSpread);

      // Weak leg stays tucked on turf during Phase 1, then lifts and steps smoothly up alongside strong leg
      const weakSpread = lerp(fromState[weakRollKey] || 0, toState[weakRollKey] || 0, u2);
      const liftArc = Math.sin(u2 * Math.PI);
      const weakThighWorldPitch = lerp(weakThigh0, weakThigh1, u2) - 0.18 * liftArc;
      const weakKneePitch = lerp(weakKnee0, weakKnee1, smoothstep(u2)) + 0.24 * liftArc * (1 - 0.45 * u2);
      const weakHipPitch = pelvisPitch - weakThighWorldPitch;
      const weakAnklePitch = lerp(fromState[weakAnkleKey] || 0, toState[weakAnkleKey] || 0, smoothstep(u2));
      const weakFlatFootBlend = smoothstep((u2 - 0.52) / 0.48);

      return {
        u1, u2,
        pelvisOffsetY, pelvisWorldY, pelvisPitch, chestPitch, headPitch,
        prefSpread, prefThighWorldPitch, prefHipPitch, prefKneePitch, prefAnkleLocalZ,
        weakSpread, weakHipPitch, weakKneePitch, weakAnklePitch, weakFlatFootBlend
      };
    };

    const curr = evalCore(t);

    // Match root forward speed in Phase 2 to -d(prefAnkleLocalZ)/dt so the planted strong foot stays fixed in place
    let translationalSpeed = 0.0;
    if (t > phase1End) {
      const eps = 0.004;
      const prevT = Math.max(phase1End, t - eps);
      const prev = evalCore(prevT);
      const dtEps = Math.max(1e-4, (t - prevT) * tr.duration);
      translationalSpeed = Math.max(0, (prev.prefAnkleLocalZ - curr.prefAnkleLocalZ) / dtEps);
    }

    // Arms: stay anchored on top of the strong knee during Phase 1 push-load, then peel cleanly out to S
    const torsoPitch = curr.pelvisPitch + curr.chestPitch;
    const hipY = curr.pelvisWorldY - (d.pelvisHeight * 0.5) * Math.cos(curr.pelvisPitch);
    const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(curr.pelvisPitch);
    const prefKneeWorldX = prefSign * d.hipOffset;
    const prefKneeWorldY = hipY - d.thighLength * Math.cos(curr.prefThighWorldPitch) * Math.cos(curr.prefSpread);
    const prefKneeWorldZ = hipZ - d.thighLength * Math.sin(curr.prefThighWorldPitch) * Math.cos(curr.prefSpread);
    const prefKneeTopWorldY = prefKneeWorldY + Math.max(d.thighRadius * 0.80, d.shinRadius * 1.12);

    const chestWorldY =
      curr.pelvisWorldY +
      (d.pelvisHeight * 0.5) * Math.cos(curr.pelvisPitch) +
      (d.chestHeight * 0.5) * Math.cos(torsoPitch);
    const chestWorldZ =
      (d.pelvisHeight * 0.5) * Math.sin(curr.pelvisPitch) +
      (d.chestHeight * 0.5) * Math.sin(torsoPitch);
    const cosT = Math.cos(torsoPitch);
    const sinT = Math.sin(torsoPitch);
    const worldToChest = (wx, wy, wz) => {
      const ry = wy - chestWorldY;
      const rz = wz - chestWorldZ;
      return [wx, ry * cosT + rz * sinT, -ry * sinT + rz * cosT];
    };

    const [prefTX, prefTY, prefTZ] = worldToChest(
      prefKneeWorldX + prefSign * d.forearmRadius * 0.25,
      prefKneeTopWorldY + d.forearmRadius * 1.15,
      prefKneeWorldZ + d.forearmRadius * 0.10
    );
    const [weakTX, weakTY, weakTZ] = worldToChest(
      prefKneeWorldX - prefSign * d.forearmRadius * 0.35,
      prefKneeTopWorldY + d.forearmRadius * 2.10,
      prefKneeWorldZ + d.forearmRadius * 0.35
    );
    const prefArmIK = this.#solveArmToChestTarget(d, prefSign, prefTX, prefTY, prefTZ, false);
    const weakArmIK = this.#solveArmToChestTarget(d, weakSign, weakTX, weakTY, weakTZ, true);
    const leftIK = pref === 'left' ? prefArmIK : weakArmIK;
    const rightIK = pref === 'right' ? prefArmIK : weakArmIK;

    const releaseU = smoothstep(Math.min(1, curr.u2 / 0.62));
    const clearArc = Math.sin(releaseU * Math.PI);

    return {
      pelvisOffsetY: curr.pelvisOffsetY,
      pelvisOffsetX: 0,
      pelvisOffsetZ: 0,
      pelvisPitch: curr.pelvisPitch,
      pelvisYaw: 0,
      pelvisRoll: 0,
      chestPitch: curr.chestPitch,
      chestYaw: lerp(fromState.chestYaw || 0, toState.chestYaw || 0, curr.u2),
      headPitch: curr.headPitch,
      headYaw: 0,
      [prefHipKey]: curr.prefHipPitch,
      [prefRollKey]: curr.prefSpread,
      [prefKneeKey]: curr.prefKneePitch,
      [`${pref}AnklePitch`]: 0,
      [`${pref}AnkleRoll`]: 0,
      [`${pref}FlatFootBlend`]: 1.0,
      [weakHipKey]: curr.weakHipPitch,
      [weakRollKey]: curr.weakSpread,
      [weakKneeKey]: curr.weakKneePitch,
      [weakAnkleKey]: curr.weakAnklePitch,
      [`${weak}AnkleRoll`]: 0,
      [`${weak}FlatFootBlend`]: curr.weakFlatFootBlend,
      flatFootBlend: curr.weakFlatFootBlend,
      leftShoulderPitch: lerp(leftIK.shoulderPitch, toState.leftShoulderPitch, releaseU),
      leftShoulderYaw: lerp(leftIK.shoulderYaw, toState.leftShoulderYaw || 0, releaseU),
      leftShoulderRoll: lerp(leftIK.shoulderRoll, toState.leftShoulderRoll, releaseU) + 0.22 * clearArc,
      leftElbowPitch: lerp(leftIK.elbowPitch, toState.leftElbowPitch, releaseU),
      rightShoulderPitch: lerp(rightIK.shoulderPitch, toState.rightShoulderPitch, releaseU),
      rightShoulderYaw: lerp(rightIK.shoulderYaw, toState.rightShoulderYaw || 0, releaseU),
      rightShoulderRoll: lerp(rightIK.shoulderRoll, toState.rightShoulderRoll, releaseU) - 0.22 * clearArc,
      rightElbowPitch: lerp(rightIK.elbowPitch, toState.rightElbowPitch, releaseU),
      translationalSpeed
    };
  }

  /**
   * Two-phase kneel-down from standing (S -> SK):
   * - Phase 1 (0.00..0.28): raises both forearms roughly horizontal in front for balance.
   * - Phase 2 (0.28..1.00): steps forward with the strong foot, plants it in place while bending
   *   its knee to ~90 deg; weak foot stays on the ground rolling smoothly from flat sole to toe-tip
   *   as the weak knee lowers to the turf, and both wrists settle onto the raised strong knee.
   */
  #evaluateKneelFromStanding(fromState, toState, t) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const pref = this.preferredFoot === 'left' ? 'left' : 'right';
    const weak = pref === 'left' ? 'right' : 'left';
    const prefSign = pref === 'left' ? 1 : -1;

    const prefHipKey = `${pref}HipPitch`;
    const prefRollKey = `${pref}HipRoll`;
    const prefKneeKey = `${pref}KneePitch`;
    const weakHipKey = `${weak}HipPitch`;
    const weakRollKey = `${weak}HipRoll`;
    const weakKneeKey = `${weak}KneePitch`;
    const weakAnkleKey = `${weak}AnklePitch`;

    const phase1End = 0.28;
    const p1 = smoothstep(Math.min(1, t / phase1End));
    const p2 = smoothstep(Math.max(0, (t - phase1End) / (1 - phase1End)));

    // Torso: slight balance readiness in Phase 1, then leans smoothly into SK across Phase 2
    const pelvisPitch = lerp(fromState.pelvisPitch, toState.pelvisPitch, p2) + 0.02 * p1 * (1 - p2);
    const chestPitch = lerp(fromState.chestPitch, toState.chestPitch, p2) + 0.03 * p1 * (1 - p2);
    const chestYaw = lerp(fromState.chestYaw || 0, toState.chestYaw || 0, p2);
    const headPitch = lerp(fromState.headPitch, toState.headPitch, p2);

    // Weak leg: knee descends smoothly to turf while foot rolls continuously from full sole (beta=0) to toe-tip (beta=PI/2)
    const weakSpread0 = fromState[weakRollKey] || 0;
    const weakSpread = lerp(weakSpread0, toState[weakRollKey] || 0, p2);
    const weakThigh0 = fromState.pelvisPitch - (fromState[weakHipKey] || 0);
    const weakThigh1 = toState.pelvisPitch - (toState[weakHipKey] || 0);
    const weakThighWorldPitch = lerp(weakThigh0, weakThigh1, p2);
    const weakHipPitch = pelvisPitch - weakThighWorldPitch;

    const weakShin0 = weakThigh0 + (fromState[weakKneeKey] || 0);
    const weakKneeY0 = d.footHeight + d.shinLength * Math.cos(weakShin0) * Math.cos(weakSpread0);
    const weakKneeY1 = Math.max(d.shinRadius * 1.10, d.thighRadius * 0.78);
    const weakKneeY = lerp(weakKneeY0, weakKneeY1, p2);

    const beta = p2 * (Math.PI * 0.5);
    const weakAnkleTargetY = d.footHeight * Math.cos(beta) + 0.72 * d.footLength * Math.sin(beta);
    const cosWeakShin = Math.max(
      -0.82,
      Math.min(1.0, (weakKneeY - weakAnkleTargetY) / Math.max(0.05, d.shinLength * Math.cos(weakSpread)))
    );
    const weakShinWorldPitch = Math.acos(cosWeakShin);
    const weakKneePitch = weakShinWorldPitch - weakThighWorldPitch;
    const weakAnklePitch = weakShinWorldPitch - beta;
    const weakFlatFootBlend = 1 - smoothstep(Math.min(1, p2 / 0.14));

    // Exact ground-anchored pelvis height from the descending weak knee & rolling weak foot
    const hipY = weakKneeY + d.thighLength * Math.cos(weakThighWorldPitch) * Math.cos(weakSpread);
    const pelvisWorldY = hipY + (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
    const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;
    const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);

    // Strong leg: steps forward onto its target plant spot in the first half of Phase 2, then bends knee to ~90 deg in place
    const prefSpread0 = fromState[prefRollKey] || 0;
    const prefSpread = lerp(prefSpread0, toState[prefRollKey] || 0, p2);
    const prefThigh0 = fromState.pelvisPitch - (fromState[prefHipKey] || 0);
    const prefShin0 = prefThigh0 + (fromState[prefKneeKey] || 0);
    const hipZ0 = -(d.pelvisHeight * 0.5) * Math.sin(fromState.pelvisPitch);
    const prefAnkleZ0 =
      hipZ0 -
      d.thighLength * Math.sin(prefThigh0) * Math.cos(prefSpread0) -
      d.shinLength * Math.sin(prefShin0) * Math.cos(prefSpread0);

    const prefThigh1 = toState.pelvisPitch - (toState[prefHipKey] || 0);
    const prefShin1 = prefThigh1 + (toState[prefKneeKey] || 0);
    const hipZ1 = -(d.pelvisHeight * 0.5) * Math.sin(toState.pelvisPitch);
    const prefAnkleZ1 =
      hipZ1 -
      d.thighLength * Math.sin(prefThigh1) * Math.cos(toState[prefRollKey] || 0) -
      d.shinLength * Math.sin(prefShin1) * Math.cos(toState[prefRollKey] || 0);

    const stepU = smoothstep(Math.min(1, p2 / 0.52));
    const targetAnkleZ = lerp(prefAnkleZ0, prefAnkleZ1, stepU);
    const stepLift = Math.sin(stepU * Math.PI) * 0.08 * this.#getLegScale();
    const targetAnkleY = d.footHeight + stepLift;

    const cosPrefSpread = Math.cos(prefSpread);
    const dy = (hipY - targetAnkleY) / Math.max(0.2, cosPrefSpread);
    const dz = (targetAnkleZ - hipZ) / Math.max(0.2, cosPrefSpread);
    const l1 = d.thighLength;
    const l2 = d.shinLength;
    const reach = Math.max(Math.abs(l1 - l2) + 0.02, Math.min(0.995 * (l1 + l2), Math.hypot(dy, dz)));
    const cosKnee = Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - reach * reach) / (2 * l1 * l2)));
    const ikPrefKnee = Math.PI - Math.acos(cosKnee);
    const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
    const thighForward = Math.atan2(dz, dy) + Math.acos(cosAlpha);
    const ikPrefHip = pelvisPitch + thighForward;

    const legIkBlend = smoothstep(Math.min(1, p2 / 0.12));
    const prefHipPitch = lerp(fromState[prefHipKey] || 0, ikPrefHip, legIkBlend);
    const prefKneePitch = lerp(fromState[prefKneeKey] || 0, ikPrefKnee, legIkBlend);

    // Arms: Phase 1 raises both forearms horizontally in front/slightly out for balance
    // (slight forward upper-arm lift -0.32 + elbow bend 1.25 = ~90 deg horizontal forearm, clear of rising thigh)
    const balShoulderPitch = -0.32;
    const balShoulderRollAbs = 0.48;
    const balElbowPitch = 1.25;

    const leftBalPitch = lerp(fromState.leftShoulderPitch, balShoulderPitch, p1);
    const leftBalYaw = lerp(fromState.leftShoulderYaw || 0, 0, p1);
    const leftBalRoll = lerp(fromState.leftShoulderRoll, balShoulderRollAbs, p1);
    const leftBalElbow = lerp(fromState.leftElbowPitch, balElbowPitch, p1);

    const rightBalPitch = lerp(fromState.rightShoulderPitch, balShoulderPitch, p1);
    const rightBalYaw = lerp(fromState.rightShoulderYaw || 0, 0, p1);
    const rightBalRoll = lerp(fromState.rightShoulderRoll, -balShoulderRollAbs, p1);
    const rightBalElbow = lerp(fromState.rightElbowPitch, balElbowPitch, p1);

    const armSettle = smoothstep(Math.max(0, (p2 - 0.42) / 0.58));
    const settleArc = Math.sin(armSettle * Math.PI);

    return {
      pelvisOffsetY,
      pelvisOffsetX: 0,
      pelvisOffsetZ: 0,
      pelvisPitch,
      pelvisYaw: 0,
      pelvisRoll: 0,
      chestPitch,
      chestYaw,
      headPitch,
      headYaw: 0,
      [prefHipKey]: prefHipPitch,
      [prefRollKey]: prefSpread,
      [prefKneeKey]: prefKneePitch,
      [`${pref}AnklePitch`]: 0,
      [`${pref}AnkleRoll`]: 0,
      [`${pref}FlatFootBlend`]: 1.0,
      [weakHipKey]: weakHipPitch,
      [weakRollKey]: weakSpread,
      [weakKneeKey]: weakKneePitch,
      [weakAnkleKey]: weakAnklePitch,
      [`${weak}AnkleRoll`]: 0,
      [`${weak}FlatFootBlend`]: weakFlatFootBlend,
      flatFootBlend: weakFlatFootBlend,
      leftShoulderPitch: lerp(leftBalPitch, toState.leftShoulderPitch, armSettle) - 0.28 * settleArc,
      leftShoulderYaw: lerp(leftBalYaw, toState.leftShoulderYaw || 0, armSettle),
      leftShoulderRoll: lerp(leftBalRoll, toState.leftShoulderRoll, armSettle) + 0.18 * settleArc,
      leftElbowPitch: lerp(leftBalElbow, toState.leftElbowPitch, armSettle),
      rightShoulderPitch: lerp(rightBalPitch, toState.rightShoulderPitch, armSettle) - 0.28 * settleArc,
      rightShoulderYaw: lerp(rightBalYaw, toState.rightShoulderYaw || 0, armSettle),
      rightShoulderRoll: lerp(rightBalRoll, toState.rightShoulderRoll, armSettle) - 0.18 * settleArc,
      rightElbowPitch: lerp(rightBalElbow, toState.rightElbowPitch, armSettle),
      translationalSpeed: 0.0
    };
  }

  #evaluatePose(poseName, phi) {
    const pose = Config.poses[poseName];
    const d = this.bodyDimensions;
    const legScale = this.#getLegScale();
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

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

    if (poseName === 'groundFront') {
      const breathe = Math.sin(phi);
      const pelvisPitch = pose.pelvisPitch;
      const pelvisWorldY = d.torsoDepth * 0.5;
      const pelvisOffsetY = pelvisWorldY - standingPelvisHeight;
      const pelvisOffsetZ = pose.pelvisForwardOffset * legScale;

      const legSpread = pose.hipStanceSpread;
      const cosSpread = Math.cos(legSpread);

      // Thigh rests flat along the turf; knee center sits at kneeRestY above ground
      const kneeRestY = Math.min(pelvisWorldY, d.thighRadius * 0.90);
      const hipPitch = Math.asin(Math.max(-0.5, Math.min(0.5, (pelvisWorldY - kneeRestY) / Math.max(0.05, d.thighLength * cosSpread))));

      // Shin angles slightly upward so the ankle sits at y = 0.72 * footLength,
      // allowing the foot to stand perpendicular to the ground with its toe right at y = 0.
      const targetAnkleY = d.footLength * 0.72;
      const shinTilt = Math.asin(Math.max(-0.85, Math.min(0.85, (targetAnkleY - kneeRestY) / Math.max(0.05, d.shinLength * cosSpread))));
      const kneePitch = hipPitch + shinTilt;
      const anklePitch = kneePitch - hipPitch;

      // Overhead arms splayed outward by alpha (~60 deg) with 120 deg interior elbow angle
      // so forearms lie parallel to the body axis (+Z) and parallel to the ground.
      const alpha = pose.armSpreadAngle ?? (Math.PI / 3);
      const shoulderPitch = -(Math.PI - alpha);
      const shoulderYawAbs = Math.PI * 0.5;
      const shoulderRollDrop = pose.armGroundDropRoll ?? 0.10;
      const elbowPitch = alpha;

      return {
        pelvisOffsetY,
        pelvisOffsetX: 0,
        pelvisOffsetZ,
        pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch: pose.chestBasePitch - pose.chestBreatheAmplitude * breathe,
        chestYaw: 0,
        headPitch: pose.headBasePitch - pose.headNodAmplitude * breathe,
        headYaw: 0,
        leftHipPitch: hipPitch,
        leftHipRoll: legSpread,
        leftKneePitch: kneePitch,
        leftAnklePitch: anklePitch,
        leftAnkleRoll: 0,
        rightHipPitch: hipPitch,
        rightHipRoll: -legSpread,
        rightKneePitch: kneePitch,
        rightAnklePitch: anklePitch,
        rightAnkleRoll: 0,
        flatFootBlend: 0.0,
        leftShoulderPitch: shoulderPitch,
        leftShoulderYaw: shoulderYawAbs,
        leftShoulderRoll: -shoulderRollDrop,
        leftElbowPitch: elbowPitch,
        rightShoulderPitch: shoulderPitch,
        rightShoulderYaw: -shoulderYawAbs,
        rightShoulderRoll: shoulderRollDrop,
        rightElbowPitch: elbowPitch,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'standingJugglingBall') {
      const tapWave = Math.cos(phi); // +1 at phi=0 (foot UP tapping ball), -1 at phi=pi (foot DOWN, ball at apex)
      const lift = 0.5 + 0.5 * tapWave;
      const u = ((phi % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI;
      const ballParabola = 4 * u * (1 - u); // 0 at foot tap, 1 at hip-height apex

      const isLeftPreferred = this.preferredFoot === 'left';
      const prefSign = isLeftPreferred ? 1 : -1;
      const prefSide = isLeftPreferred ? 'left' : 'right';
      const standSide = isLeftPreferred ? 'right' : 'left';
      const oppSide = standSide;

      // Standing leg stays bent with foot planted flat on y = 0
      const standKnee = pose.kneeFlexion - pose.kneeBounceAmplitude * tapWave;
      const standHip = pose.hipBaseFlexion - pose.kneeBounceAmplitude * 0.5 * tapWave;
      const standSpread = pose.hipStanceSpread;
      const prefSpread = pose.prefHipSpread ?? 0.02;
      const pelvisPitch = pose.pelvisLean;
      const chestPitch = pose.chestLean;
      const chestYaw = -prefSign * pose.chestYawAmplitude * tapWave;

      const standThighPitch = pelvisPitch - standHip;
      const standShinPitch = standThighPitch + standKnee;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(standThighPitch) * Math.cos(standSpread) +
        d.shinLength * Math.cos(standShinPitch) * Math.cos(standSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
      const pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
      const pelvisWorldY = standingPelvisHeight + pelvisOffsetY;

      // Juggling leg: almost fully extended with foot strictly parallel to the ground;
      // rises and dips smoothly while keeping the foot directly below the ball's vertical line
      const anchor = computeJugglingAnchor(d);
      const targetAnkleY = lerp(anchor.lowSoleY, anchor.tapSoleY, lift) + d.footHeight;
      const targetAnkleZ = anchor.ankleZ;

      const hipY = pelvisWorldY - (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
      const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);
      const cosPrefSpread = Math.cos(prefSpread);
      const dy = (hipY - targetAnkleY) / cosPrefSpread;
      const dz = (targetAnkleZ - hipZ) / cosPrefSpread;

      const l1 = d.thighLength;
      const l2 = d.shinLength;
      const reach = Math.max(Math.abs(l1 - l2) + 0.02, Math.min(0.996 * (l1 + l2), Math.hypot(dy, dz)));
      const cosKnee = Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - reach * reach) / (2 * l1 * l2)));
      const prefKnee = Math.PI - Math.acos(cosKnee);
      const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
      const thighForward = Math.atan2(dz, dy) + Math.acos(cosAlpha);
      const prefHip = pelvisPitch + thighForward;

      // Arms alternate with the juggling rhythm (elbows slightly bent):
      // when juggling foot is UP tapping the ball (tapWave = +1), opposite arm is FORWARD (pitch < 0)
      const oppArmPitch = -pose.shoulderSwingAmplitude * tapWave;
      const prefArmPitch = pose.shoulderSwingAmplitude * tapWave;
      const oppElbow = pose.elbowBaseFlexion + pose.elbowSwingAmplitude * Math.max(0, tapWave);
      const prefElbow = pose.elbowBaseFlexion + pose.elbowSwingAmplitude * Math.max(0, -tapWave);

      return {
        pelvisOffsetY,
        pelvisOffsetX: -prefSign * 0.06,
        pelvisOffsetZ: 0,
        pelvisPitch,
        pelvisYaw: -prefSign * 0.03,
        pelvisRoll: prefSign * 0.04,
        chestPitch,
        chestYaw,
        headPitch: pose.headLookDownPitch - pose.headTrackAmplitude * ballParabola,
        headYaw: 0,
        [`${standSide}HipPitch`]: standHip,
        [`${standSide}HipRoll`]: -prefSign * standSpread,
        [`${standSide}KneePitch`]: standKnee,
        [`${standSide}AnklePitch`]: 0,
        [`${standSide}AnkleRoll`]: 0,
        [`${standSide}FlatFootBlend`]: 1.0,
        [`${prefSide}HipPitch`]: prefHip,
        [`${prefSide}HipRoll`]: prefSign * prefSpread,
        [`${prefSide}KneePitch`]: prefKnee,
        [`${prefSide}AnklePitch`]: 0,
        [`${prefSide}AnkleRoll`]: 0,
        [`${prefSide}FlatFootBlend`]: 1.0,
        flatFootBlend: 1.0,
        [`${oppSide}ShoulderPitch`]: oppArmPitch,
        [`${oppSide}ShoulderYaw`]: 0,
        [`${oppSide}ShoulderRoll`]: -prefSign * pose.shoulderAbduction,
        [`${oppSide}ElbowPitch`]: oppElbow,
        [`${prefSide}ShoulderPitch`]: prefArmPitch,
        [`${prefSide}ShoulderYaw`]: 0,
        [`${prefSide}ShoulderRoll`]: prefSign * pose.shoulderAbduction,
        [`${prefSide}ElbowPitch`]: prefElbow,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'standingControlBall') {
      const twist = Math.sin(phi);
      const isLeftPreferred = this.preferredFoot === 'left';
      const prefSign = isLeftPreferred ? 1 : -1;
      const prefSide = isLeftPreferred ? 'left' : 'right';
      const standSide = isLeftPreferred ? 'right' : 'left';

      const standKnee = pose.kneeFlexion + pose.kneeOscillationAmplitude * twist;
      const standHip = pose.hipBaseFlexion + pose.kneeOscillationAmplitude * 0.5 * twist;
      const standSpread = pose.hipStanceSpread;
      const prefSpread = pose.prefHipSpread ?? 0.10;
      const pelvisPitch = pose.pelvisLean;
      const chestPitch = pose.chestLean + pose.chestPitchAmplitude * twist;
      const chestYaw = pose.chestYawAmplitude * twist;

      // Keep standing foot firmly anchored on y = 0
      const standThighPitch = pelvisPitch - standHip;
      const standShinPitch = standThighPitch + standKnee;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(standThighPitch) * Math.cos(standSpread) +
        d.shinLength * Math.cos(standShinPitch) * Math.cos(standSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
      const pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
      const pelvisWorldY = standingPelvisHeight + pelvisOffsetY;

      // Analytical 2-link leg IK placing the strong foot sole squarely on top of the stationary ball
      const ballRadius = Config.ball.radius;
      const ballGap = Config.ball.dribble.standingControlBall?.gap ?? 0.05;
      const ballZ = d.footLength * 0.72 + ballRadius + ballGap;
      const targetAnkleY = ballRadius * 2 + d.footHeight;
      const targetAnkleZ = ballZ - d.footLength * 0.22;

      const hipY = pelvisWorldY - (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
      const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);
      const cosPrefSpread = Math.cos(prefSpread);
      const dy = (hipY - targetAnkleY) / cosPrefSpread;
      const dz = (targetAnkleZ - hipZ) / cosPrefSpread;

      const l1 = d.thighLength;
      const l2 = d.shinLength;
      const reach = Math.max(Math.abs(l1 - l2) + 0.02, Math.min(0.995 * (l1 + l2), Math.hypot(dy, dz)));
      const cosKnee = Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - reach * reach) / (2 * l1 * l2)));
      const prefKnee = Math.PI - Math.acos(cosKnee);
      const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
      const thighForward = Math.atan2(dz, dy) + Math.acos(cosAlpha);
      const prefHip = pelvisPitch + thighForward;

      return {
        pelvisOffsetY,
        pelvisOffsetX: -prefSign * 0.045,
        pelvisOffsetZ: 0,
        pelvisPitch,
        pelvisYaw: -prefSign * 0.04,
        pelvisRoll: prefSign * 0.035,
        chestPitch,
        chestYaw,
        headPitch: pose.headPitchCompensation - pose.chestPitchAmplitude * 0.5 * twist,
        headYaw: 0,
        [`${standSide}HipPitch`]: standHip,
        [`${standSide}HipRoll`]: -prefSign * standSpread,
        [`${standSide}KneePitch`]: standKnee,
        [`${standSide}AnklePitch`]: 0,
        [`${standSide}AnkleRoll`]: 0,
        [`${standSide}FlatFootBlend`]: 1.0,
        [`${prefSide}HipPitch`]: prefHip,
        [`${prefSide}HipRoll`]: prefSign * prefSpread,
        [`${prefSide}KneePitch`]: prefKnee,
        [`${prefSide}AnklePitch`]: 0,
        [`${prefSide}AnkleRoll`]: 0,
        [`${prefSide}FlatFootBlend`]: 1.0,
        flatFootBlend: 1.0,
        leftShoulderPitch: pose.shoulderBasePitch + 0.09 * twist,
        leftShoulderYaw: -pose.shoulderCounterYaw * twist,
        leftShoulderRoll: pose.shoulderAbduction,
        leftElbowPitch: pose.elbowFlexion + 0.05 * twist,
        rightShoulderPitch: pose.shoulderBasePitch - 0.09 * twist,
        rightShoulderYaw: -pose.shoulderCounterYaw * twist,
        rightShoulderRoll: -pose.shoulderAbduction,
        rightElbowPitch: pose.elbowFlexion - 0.05 * twist,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'standingWide') {
      const nod = Math.sin(phi);
      const pelvisPitch = pose.pelvisLean;
      const hipFlex = pose.hipBaseFlexion;
      const kneeFlex = pose.kneeFlexion;
      const legSpread = pose.hipStanceSpread;

      const thighWorldPitch = pelvisPitch - hipFlex;
      const shinWorldPitch = thighWorldPitch + kneeFlex;
      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(thighWorldPitch) * Math.cos(legSpread) +
        d.shinLength * Math.cos(shinWorldPitch) * Math.cos(legSpread);
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;

      return {
        pelvisOffsetY: actualAnkleDrop - nominalAnkleDrop,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch: pose.chestLean,
        chestYaw: 0,
        headPitch: pose.headBasePitch + pose.headNodAmplitude * nod,
        headYaw: 0,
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
        // Crossed arms at chest height: analytically place elbows & wrists from body dimensions so
        // each wrist lands near the midpoint of the opposite forearm (x_W = -x_E / 3 -> x_E = 0.75 * dx_f)
        // whenever arm length permits, and wrists simply approach the chest center on wide-shoulder / short-arm physiques.
        ...(() => {
          const solveCrossedArm = (sign, isUpper) => {
            const Lu = Math.max(0.08, d.upperArmLength);
            const Lf = Math.max(0.08, d.forearmLength);
            const sOff = d.shoulderOffset;
            const yShoulder = d.chestHeight * 0.42;
            const zChestFront = d.torsoDepth * 0.5;

            // Keep elbow comfortably at mid/lower chest height and always clear of the pelvis
            const yElbowMin = -d.chestHeight * 0.34;
            const yElbowDesired = Math.max(yElbowMin, yShoulder - Math.min(Lu * 0.80, d.chestHeight * 0.66));

            const chestT = Math.max(0, Math.min(1, yElbowDesired / Math.max(0.05, d.chestHeight) + 0.5));
            const chestHalfWAtE = 0.5 * lerp(d.chestBottomWidth, d.chestTopWidth, chestT);

            // Ideal elbow lateral position xE = 0.75 * Lf * 0.97 places wrist at -xE/3 (midpoint of opposite forearm)
            const xEIdeal = 0.75 * Lf * 0.97;
            const xEMin = Math.max(chestHalfWAtE * 0.82, sOff - Lu * 0.45);
            const xEMax = sOff + Lu * 0.46;
            const xEAbs = Math.max(xEMin, Math.min(xEMax, xEIdeal));

            // Ensure shoulder-to-elbow vector fits within Lu with enough forward Z clearance in front of chest
            const dxU = xEAbs - sOff;
            const minZElbow = zChestFront + d.upperArmRadius * 0.55;
            const maxReachXY = Math.sqrt(Math.max(0.0004, Lu * Lu - Math.min(minZElbow * minZElbow, Lu * Lu * 0.75)));
            let dyU = yElbowDesired - yShoulder;
            const maxAbsDy = Math.sqrt(Math.max(0.0004, maxReachXY * maxReachXY - dxU * dxU));
            if (Math.abs(dyU) > maxAbsDy) {
              dyU = -maxAbsDy;
            }
            const yE = yShoulder + dyU;
            const zE = Math.sqrt(Math.max(0.0004, Lu * Lu - dxU * dxU - dyU * dyU));

            // Wrist target slightly in front of chest (left forearm stacked lightly above/in front of right)
            const zWTarget = zChestFront + d.forearmRadius * (isUpper ? 2.55 : 1.45);
            const yWTarget = yE + d.forearmRadius * (isUpper ? 1.15 : -0.25);

            // Clamp dz/dy so forearm can reach horizontally toward the opposite side
            const dyF = Math.max(-Lf * 0.45, Math.min(Lf * 0.45, yWTarget - yE));
            const dzF = Math.max(-Lf * 0.55, Math.min(Lf * 0.55, zWTarget - zE));
            const dxFAbs = Math.sqrt(Math.max(0.0004, Lf * Lf - dyF * dyF - dzF * dzF));

            // Exact unit vectors u (shoulder->elbow) and f (elbow->wrist) in chest local frame
            const ux = (sign * dxU) / Lu;
            const uy = dyU / Lu;
            const uz = zE / Lu;

            const fx = (-sign * dxFAbs) / Lf;
            const fy = dyF / Lf;
            const fz = dzF / Lf;

            // Exact 2-bone IK -> YXZ Euler (pitch, yaw, roll) + elbowPitch matching Mannequin.#updateArm
            const cosElbow = Math.max(-0.999, Math.min(0.999, ux * fx + uy * fy + uz * fz));
            const elbowPitch = Math.acos(cosElbow);

            // Upper-arm local basis: Y_a = -u, Z_a = normalize(f - (u.f)*u), X_a = Y_a x Z_a
            const yax = -ux;
            const yay = -uy;
            const yaz = -uz;

            let zax = fx - cosElbow * ux;
            let zay = fy - cosElbow * uy;
            let zaz = fz - cosElbow * uz;
            const zaLen = Math.hypot(zax, zay, zaz) || 1;
            zax /= zaLen;
            zay /= zaLen;
            zaz /= zaLen;

            const xay = yaz * zax - yax * zaz;

            const shoulderPitch = Math.asin(Math.max(-0.999, Math.min(0.999, -zay)));
            const shoulderYaw = Math.atan2(zax, zaz);
            const shoulderRoll = Math.atan2(xay, yay);

            return { shoulderPitch, shoulderYaw, shoulderRoll, elbowPitch };
          };

          const L = solveCrossedArm(1, true);
          const R = solveCrossedArm(-1, false);
          return {
            leftShoulderPitch: L.shoulderPitch,
            leftShoulderYaw: L.shoulderYaw,
            leftShoulderRoll: L.shoulderRoll,
            leftElbowPitch: L.elbowPitch,
            rightShoulderPitch: R.shoulderPitch,
            rightShoulderYaw: R.shoulderYaw,
            rightShoulderRoll: R.shoulderRoll,
            rightElbowPitch: R.elbowPitch
          };
        })(),
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'standingKneeling') {
      const nod = Math.sin(phi);
      const pref = this.preferredFoot === 'left' ? 'left' : 'right';
      const weak = pref === 'left' ? 'right' : 'left';
      const prefSign = pref === 'left' ? 1 : -1;
      const weakSign = -prefSign;

      const pelvisPitch = pose.pelvisLean;
      const chestPitch = pose.chestLean;
      const torsoPitch = pelvisPitch + chestPitch;

      const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;

      // 1. Weak (non-strong) leg: knee resting directly on ground beneath pelvis, ~90-105 deg bend,
      //    trailing shin angled slightly up to the ankle so the tucked toe plants cleanly on y = 0.
      const weakThighWorldPitch = -0.04;
      const kneeGroundY = Math.max(d.shinRadius * 1.10, d.thighRadius * 0.78);
      const hipY = kneeGroundY + d.thighLength * Math.cos(weakThighWorldPitch);
      const pelvisY = hipY + (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
      const pelvisOffsetY = pelvisY - standingPelvisHeight;

      const weakHipPitch = pelvisPitch - weakThighWorldPitch;
      // Foot toe extends 0.72 * footLength below ankle when foot world pitch = PI/2 (toe planted on turf)
      const weakAnkleTargetY = 0.72 * d.footLength;
      const cosWeakShin = Math.max(-0.82, Math.min(0.25, (kneeGroundY - weakAnkleTargetY) / Math.max(0.05, d.shinLength)));
      const weakShinWorldPitch = Math.acos(cosWeakShin);
      const weakKneePitch = weakShinWorldPitch - weakThighWorldPitch;
      const weakAnklePitch = weakShinWorldPitch - Math.PI * 0.5;

      // 2. Strong (preferred) leg: foot flat on ground, vertical shin (0 deg), thigh nearly horizontal
      const prefKneeY = d.footHeight + d.shinLength;
      const cosPrefThigh = Math.max(-0.65, Math.min(0.65, (hipY - prefKneeY) / Math.max(0.05, d.thighLength)));
      const prefThighWorldPitch = -Math.acos(cosPrefThigh); // ~ -90 deg (thigh forward, nearly horizontal)
      const prefHipPitch = pelvisPitch - prefThighWorldPitch;
      const prefKneePitch = 0 - prefThighWorldPitch; // ~90 deg so shin stays perpendicular to ground

      // 3. Exact 3D position of the top surface of the raised strong knee in world & chest frames
      const hipZ = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);
      const prefKneeWorldX = prefSign * d.hipOffset;
      const prefKneeTopWorldY = prefKneeY + Math.max(d.thighRadius * 0.80, d.shinRadius * 1.12);
      const prefKneeWorldZ = hipZ + d.thighLength * Math.sin(-prefThighWorldPitch);

      const chestWorldY =
        pelvisY +
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        (d.chestHeight * 0.5) * Math.cos(torsoPitch);
      const chestWorldZ =
        (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) +
        (d.chestHeight * 0.5) * Math.sin(torsoPitch);

      const cosT = Math.cos(torsoPitch);
      const sinT = Math.sin(torsoPitch);
      const worldToChest = (wx, wy, wz) => {
        const rx = wx;
        const ry = wy - chestWorldY;
        const rz = wz - chestWorldZ;
        return [rx, ry * cosT + rz * sinT, -ry * sinT + rz * cosT];
      };

      // 4. Exact 2-bone analytical IK placing both wrists right on top of the raised strong knee (SW-like elbow poise)
      const [prefTX, prefTY, prefTZ] = worldToChest(
        prefKneeWorldX + prefSign * d.forearmRadius * 0.25,
        prefKneeTopWorldY + d.forearmRadius * 1.15,
        prefKneeWorldZ + d.forearmRadius * 0.10
      );
      const [weakTX, weakTY, weakTZ] = worldToChest(
        prefKneeWorldX - prefSign * d.forearmRadius * 0.35,
        prefKneeTopWorldY + d.forearmRadius * 2.10,
        prefKneeWorldZ + d.forearmRadius * 0.35
      );
      const prefArm = this.#solveArmToChestTarget(d, prefSign, prefTX, prefTY, prefTZ, false);
      const weakArm = this.#solveArmToChestTarget(d, weakSign, weakTX, weakTY, weakTZ, true);

      const leftArm = pref === 'left' ? prefArm : weakArm;
      const rightArm = pref === 'right' ? prefArm : weakArm;

      return {
        pelvisOffsetY,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch,
        chestYaw: 0,
        headPitch: pose.headBasePitch + pose.headNodAmplitude * nod,
        headYaw: 0,
        [`${pref}HipPitch`]: prefHipPitch,
        [`${pref}HipRoll`]: 0,
        [`${pref}KneePitch`]: prefKneePitch,
        [`${pref}AnklePitch`]: 0,
        [`${pref}AnkleRoll`]: 0,
        [`${pref}FlatFootBlend`]: 1.0,
        [`${weak}HipPitch`]: weakHipPitch,
        [`${weak}HipRoll`]: 0,
        [`${weak}KneePitch`]: weakKneePitch,
        [`${weak}AnklePitch`]: weakAnklePitch,
        [`${weak}AnkleRoll`]: 0,
        [`${weak}FlatFootBlend`]: 0.0,
        flatFootBlend: 0.0,
        leftShoulderPitch: leftArm.shoulderPitch,
        leftShoulderYaw: leftArm.shoulderYaw,
        leftShoulderRoll: leftArm.shoulderRoll,
        leftElbowPitch: leftArm.elbowPitch,
        rightShoulderPitch: rightArm.shoulderPitch,
        rightShoulderYaw: rightArm.shoulderYaw,
        rightShoulderRoll: rightArm.shoulderRoll,
        rightElbowPitch: rightArm.elbowPitch,
        translationalSpeed: 0.0
      };
    }

    if (
      poseName === 'standing' || poseName === 'standingBall' || poseName === 'gkStanding' ||
      poseName === 'refereeStanding' || poseName === 'refereePointing' ||
      poseName === 'refereePointLeft' || poseName === 'refereePointRight'
    ) {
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
      const isOfficial =
        poseName === 'refereeStanding' || poseName === 'refereePointing' ||
        poseName === 'refereePointLeft' || poseName === 'refereePointRight';
      const armOsc = isOfficial ? 0.025 : (poseName === 'gkStanding' ? 0.06 : 0.14);
      const elbowOsc = isOfficial ? 0.02 : 0.08;

      const state = {
        pelvisOffsetY: actualAnkleDrop - nominalAnkleDrop,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        pelvisPitch: pose.pelvisLean,
        pelvisYaw: 0,
        pelvisRoll: 0,
        chestPitch,
        chestYaw,
        headPitch: pose.headPitchCompensation - pose.chestPitchAmplitude * 0.6 * twist,
        headYaw: 0,
        headRoll: 0,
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
        leftShoulderPitch: pose.shoulderBasePitch + armOsc * twist,
        leftShoulderYaw: -pose.shoulderCounterYaw * twist,
        leftShoulderRoll: pose.shoulderAbduction,
        leftElbowPitch: pose.elbowFlexion + elbowOsc * twist,
        rightShoulderPitch: pose.shoulderBasePitch - armOsc * twist,
        rightShoulderYaw: -pose.shoulderCounterYaw * twist,
        rightShoulderRoll: -pose.shoulderAbduction,
        rightElbowPitch: pose.elbowFlexion - elbowOsc * twist,
        translationalSpeed: 0.0
      };

      if (poseName === 'refereePointing') {
        const isLeftStrong = this.preferredFoot === 'left';
        const strongSide = isLeftStrong ? 'left' : 'right';
        const strongSign = isLeftStrong ? 1 : -1;
        // Compensate torso pitch & chest yaw so the extended strong arm is strictly horizontal along facing
        state[`${strongSide}ShoulderPitch`] = -Math.PI * 0.5 - (pose.pelvisLean + chestPitch) + 0.02;
        state[`${strongSide}ShoulderYaw`] = -chestYaw;
        state[`${strongSide}ShoulderRoll`] = strongSign * 0.04;
        state[`${strongSide}ElbowPitch`] = 0.04;
      } else if (poseName === 'refereePointLeft' || poseName === 'refereePointRight') {
        const isLeft = poseName === 'refereePointLeft';
        const side = isLeft ? 'left' : 'right';
        const sign = isLeft ? 1 : -1;
        // Extended straight laterally and horizontally parallel to turf (±90° shoulder abduction)
        state[`${side}ShoulderPitch`] = 0.0;
        state[`${side}ShoulderYaw`] = -chestYaw;
        state[`${side}ShoulderRoll`] = sign * Math.PI * 0.5;
        state[`${side}ElbowPitch`] = 0.04;
      }

      return state;
    }

    if (poseName === 'gkCurledLeftBall' || poseName === 'gkCurledRightBall') {
      const lieSign = pose.lieSign ?? (poseName === 'gkCurledLeftBall' ? 1 : -1);
      const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
      const info = computeGkCurledBallLocalPos(d, lieSign, phi);
      const ballR = Config.ball.radius;
      const breath = Math.sin(phi);
      const wristHalfX = ballR * 0.86 + d.forearmRadius * 0.85;
      const wristY = info.chestLocal.y + ballR * 0.42;
      const wristZ = info.chestLocal.z + ballR * 0.30;
      // Elbows tucked close to waist/abdomen & lifted slightly away from turf (-lieSign X = upward)
      // so upper arms flank the ball, forearms wrap around it, and bottom elbow never digs into grass
      const bottomPole = { x: -lieSign * 0.56, y: -0.56, z: 0.61 };
      const topPole = { x: -lieSign * 0.16, y: -0.74, z: 0.65 };
      const leftArm = this.#solveArmToChestTarget(d, 1, info.chestLocal.x + wristHalfX, wristY, wristZ, false, lieSign > 0 ? bottomPole : topPole);
      const rightArm = this.#solveArmToChestTarget(d, -1, info.chestLocal.x - wristHalfX, wristY, wristZ, false, lieSign < 0 ? bottomPole : topPole);
      const bottomSide = lieSign > 0 ? 'left' : 'right';
      const topSide = lieSign > 0 ? 'right' : 'left';
      return {
        pelvisOffsetY: info.pelvisY - standingPelvisHeight,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        pelvisPitch: info.pelvisPitch,
        pelvisYaw: 0,
        pelvisRoll: info.pelvisRoll,
        chestPitch: info.chestPitch,
        chestYaw: 0,
        headPitch: 0.24 + 0.03 * breath,
        headYaw: 0,
        headRoll: 0,
        [`${bottomSide}HipPitch`]: 1.06 + 0.02 * breath,
        [`${bottomSide}HipRoll`]: -lieSign * Math.min(0.62, info.tiltFromFlat * 0.90),
        [`${bottomSide}KneePitch`]: 1.52,
        [`${bottomSide}AnklePitch`]: 0.12,
        [`${bottomSide}AnkleRoll`]: 0,
        [`${topSide}HipPitch`]: 1.28 + 0.02 * breath,
        [`${topSide}HipRoll`]: -lieSign * Math.min(0.55, info.tiltFromFlat * 0.72 + 0.04),
        [`${topSide}KneePitch`]: 1.66,
        [`${topSide}AnklePitch`]: 0.14,
        [`${topSide}AnkleRoll`]: 0,
        flatFootBlend: 0.0,
        leftShoulderPitch: leftArm.shoulderPitch,
        leftShoulderYaw: leftArm.shoulderYaw,
        leftShoulderRoll: leftArm.shoulderRoll,
        leftElbowPitch: leftArm.elbowPitch,
        rightShoulderPitch: rightArm.shoulderPitch,
        rightShoulderYaw: rightArm.shoulderYaw,
        rightShoulderRoll: rightArm.shoulderRoll,
        rightElbowPitch: rightArm.elbowPitch,
        translationalSpeed: 0.0
      };
    }

    if (poseName === 'gkStandBall' || poseName === 'gkWalkBall') {
      const isWalk = poseName === 'gkWalkBall';
      const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
      const hb = computeGkHandBounceBallLocalPos(d, phi);
      const ballR = Config.ball.radius;
      const pelvisPitch = pose.pelvisLean ?? 0.10;
      const chestPitch = pose.chestLean ?? 0.14;
      const torsoPitch = pelvisPitch + chestPitch;

      let legState;
      let pelvisOffsetY;
      let pelvisOffsetX = 0;
      let pelvisYaw = 0;
      let pelvisRoll = 0;
      let chestYaw = 0;
      let translationalSpeed = 0.0;

      if (isWalk) {
        const left = this.#evaluateLeg(phi, pose);
        const right = this.#evaluateLeg((phi + Math.PI) % TWO_PI, pose);
        const bobWave = Math.cos(2 * phi);
        pelvisOffsetY = (pose.pelvisBobAmplitude * legScale) * (bobWave - 1.0);
        const swayWave = Math.sin(phi);
        pelvisOffsetX = (pose.pelvisSwayAmplitude * legScale) * swayWave;
        pelvisYaw = pose.pelvisYawAmplitude * swayWave;
        pelvisRoll = -0.03 * swayWave;
        chestYaw = -pose.chestYawAmplitude * swayWave;
        translationalSpeed = pose.translationalSpeed * legScale;
        legState = {
          leftHipPitch: left.hipPitch,
          leftHipRoll: 0.03,
          leftKneePitch: left.kneePitch,
          leftAnklePitch: left.anklePitch,
          leftAnkleRoll: 0,
          rightHipPitch: right.hipPitch,
          rightHipRoll: -0.03,
          rightKneePitch: right.kneePitch,
          rightAnklePitch: right.anklePitch,
          rightAnkleRoll: 0,
          flatFootBlend: 0.0
        };
      } else {
        const bounceDip = Math.max(0, (hb.holdY - hb.handY) / Math.max(0.08, 0.16 * legScale));
        const dynKnee = (pose.kneeFlexion ?? 0.54) + 0.12 * bounceDip;
        const dynHip = (pose.hipBaseFlexion ?? 0.28) + 0.06 * bounceDip;
        const legSpread = pose.hipStanceSpread ?? 0.24;
        const thighWorldPitch = pelvisPitch - dynHip;
        const shinWorldPitch = thighWorldPitch + dynKnee;
        const actualAnkleDrop =
          (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
          d.thighLength * Math.cos(thighWorldPitch) * Math.cos(legSpread) +
          d.shinLength * Math.cos(shinWorldPitch) * Math.cos(legSpread);
        const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
        pelvisOffsetY = actualAnkleDrop - nominalAnkleDrop;
        legState = {
          leftHipPitch: dynHip,
          leftHipRoll: legSpread,
          leftKneePitch: dynKnee,
          leftAnklePitch: 0,
          leftAnkleRoll: 0,
          rightHipPitch: dynHip,
          rightHipRoll: -legSpread,
          rightKneePitch: dynKnee,
          rightAnklePitch: 0,
          rightAnkleRoll: 0,
          flatFootBlend: 1.0
        };
      }

      const pelvisY = standingPelvisHeight + pelvisOffsetY;
      const chestWorldY =
        pelvisY +
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        (d.chestHeight * 0.5) * Math.cos(torsoPitch);
      const chestWorldZ =
        (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) +
        (d.chestHeight * 0.5) * Math.sin(torsoPitch);
      const cosT = Math.cos(torsoPitch);
      const sinT = Math.sin(torsoPitch);
      const ry = hb.handY - chestWorldY;
      const rz = hb.z - chestWorldZ;
      const targetYChest = ry * cosT + rz * sinT;
      const targetZChest = -ry * sinT + rz * cosT;
      const wristHalfX = ballR + d.forearmRadius * 1.48;
      const leftArm = this.#solveArmToChestTarget(d, 1, wristHalfX, targetYChest, targetZChest, false);
      const rightArm = this.#solveArmToChestTarget(d, -1, -wristHalfX, targetYChest, targetZChest, false);

      return {
        pelvisOffsetY,
        pelvisOffsetX,
        pelvisOffsetZ: 0,
        pelvisPitch,
        pelvisYaw,
        pelvisRoll,
        chestPitch,
        chestYaw,
        headPitch: -(pelvisPitch + chestPitch),
        headYaw: 0,
        headRoll: 0,
        ...legState,
        leftShoulderPitch: leftArm.shoulderPitch,
        leftShoulderYaw: leftArm.shoulderYaw,
        leftShoulderRoll: leftArm.shoulderRoll,
        leftElbowPitch: leftArm.elbowPitch,
        rightShoulderPitch: rightArm.shoulderPitch,
        rightShoulderYaw: rightArm.shoulderYaw,
        rightShoulderRoll: rightArm.shoulderRoll,
        rightElbowPitch: rightArm.elbowPitch,
        translationalSpeed
      };
    }

    if (
      poseName === 'walkingLeft' || poseName === 'walkingRight' ||
      poseName === 'joggingLeft' || poseName === 'joggingRight' ||
      poseName === 'gkLeft' || poseName === 'gkRight'
    ) {
      const dirSign = (poseName === 'walkingLeft' || poseName === 'joggingLeft' || poseName === 'gkLeft') ? 1 : -1;
      return this.#evaluateSideLocomotion(phi, pose, dirSign, legScale);
    }

    if (poseName === 'walkingBack' || poseName === 'joggingBack' || poseName === 'gkBack') {
      return this.#evaluateBackLocomotion(phi, pose, legScale);
    }

    const left = this.#evaluateLeg(phi, pose);
    const right = this.#evaluateLeg((phi + Math.PI) % TWO_PI, pose);

    const bounceMult = pose.pelvisBounceFrequencyMultiplier || 2;
    const bobWave = Math.cos(bounceMult * phi);
    let crouchOffsetY = 0;
    if (pose.crouchStance) {
      const thP = (pose.pelvisLean || 0) - (pose.thighForwardBias || 0);
      const shP = thP + (pose.kneeBaseFlexion || 0) + (pose.kneeStanceFlexion || 0) * 0.65;
      const actualDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pose.pelvisLean || 0) +
        d.thighLength * Math.cos(thP) +
        d.shinLength * Math.cos(shP);
      crouchOffsetY = actualDrop - (d.pelvisHeight * 0.5 + d.thighLength + d.shinLength);
    }
    const pelvisOffsetY = crouchOffsetY + (pose.pelvisBobAmplitude * legScale) * (bobWave - 1.0);

    const swayWave = Math.sin(phi);
    const yawWave = Math.sin(phi);

    const elbowOscLeft = pose.elbowSwingAmplitude * Math.max(0, Math.sin(phi + Math.PI));
    const elbowOscRight = pose.elbowSwingAmplitude * Math.max(0, Math.sin(phi));

    const state = {
      pelvisOffsetY,
      pelvisOffsetX: (pose.pelvisSwayAmplitude * legScale) * swayWave,
      pelvisOffsetZ: 0,
      pelvisPitch: pose.pelvisLean,
      pelvisYaw: pose.pelvisYawAmplitude * yawWave,
      pelvisRoll: -0.04 * swayWave,
      chestPitch: pose.chestLean,
      chestYaw: -pose.chestYawAmplitude * yawWave,
      headPitch: pose.headPitchCompensation,
      headYaw: 0,
      headRoll: 0,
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
      leftShoulderPitch: (pose.shoulderBasePitch || 0) + pose.shoulderSwingAmplitude * Math.sin(phi + Math.PI),
      leftShoulderYaw: 0,
      leftShoulderRoll: pose.shoulderAbduction,
      leftElbowPitch: pose.elbowBaseFlexion + elbowOscLeft,
      rightShoulderPitch: (pose.shoulderBasePitch || 0) + pose.shoulderSwingAmplitude * Math.sin(phi),
      rightShoulderYaw: 0,
      rightShoulderRoll: -pose.shoulderAbduction,
      rightElbowPitch: pose.elbowBaseFlexion + elbowOscRight,
      translationalSpeed: pose.translationalSpeed * legScale * this.#getPoseSpeedScale(poseName)
    };

    // Running Calling (RC): sprint with upright torso, strong-foot arm raised ~45° upward with
    // gently bent elbow, and head turned ~60° toward the weak-foot side holding a level gaze.
    if (poseName === 'runningCall') {
      const isLeftStrong = this.preferredFoot === 'left';
      const strongSide = isLeftStrong ? 'left' : 'right';
      const strongSign = isLeftStrong ? 1 : -1;
      const weakSign = -strongSign; // +1 = left, -1 = right
      const callBounce = 0.07 * Math.sin(phi);

      state[`${strongSide}ShoulderPitch`] = (pose.callArmShoulderPitch ?? -2.55) + callBounce;
      state[`${strongSide}ShoulderYaw`] = strongSign * 0.14;
      state[`${strongSide}ShoulderRoll`] = strongSign * (pose.callArmShoulderRoll ?? 0.30);
      state[`${strongSide}ElbowPitch`] = (pose.callArmElbowPitch ?? 0.44) + 0.04 * Math.sin(phi);

      // Turn head ~60° toward weak-foot side with compensated pitch/roll so gaze stays level straight ahead
      state.headYaw = weakSign * (pose.callHeadYaw ?? 1.05) + 0.03 * yawWave;
      state.headPitch = pose.callHeadPitch ?? -0.22;
      state.headRoll = weakSign * (pose.callHeadRoll ?? -0.34);
    }

    return state;
  }

  /**
   * Procedural 3-phase elongated forward-lateral standing tackle (S->S, W->W, J->W, R->W):
   *   1. Plant & Lateral Push-Off (0..52%): weak plant foot turns slightly outward on the turf and
   *      pushes off laterally & backward while matching root (translationalSpeed, lateralSpeed) to
   *      the exact plant-ankle kinematic derivative so the plant foot stays glued to the turf with
   *      zero slip; the whole mannequin translates forward and laterally toward the strong side
   *      (to the right for right strong foot, left for left strong foot).
   *   2. Peak Outward Lunge (24..54%, peak ~38%): strong leg opens wide forward-outward to the
   *      strong side with inside-of-foot block face; pelvis rotates ~24 deg CCW (right foot) to open
   *      the strong hip while chest counter-rotates slightly to stay aligned with the original travel axis.
   *   3. Recovery (54..100%): steps cleanly onto the lunging foot and blends smoothly into S/W
   *      (or promoted Sb/Wb on clean steal), decelerating from J/R down into W.
   */
  #evaluateStandingTackle(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const isLeftStrong = (tr.tackleSide || this.preferredFoot) === 'left';
    const strongSide = isLeftStrong ? 'left' : 'right';
    const weakSide = isLeftStrong ? 'right' : 'left';
    const strongSign = isLeftStrong ? 1 : -1;
    const weakSign = -strongSign;
    // +1 => CCW from above for right strong foot; -1 => CW mirror for left strong foot
    const ccwSign = -strongSign;

    const legScale = d ? (d.hipHeight / REFERENCE_LEG_LENGTH) : 1.0;
    const fromSpeed = Math.abs(fromState.translationalSpeed || 0);
    const toSpeed = Math.abs(toState.translationalSpeed || 0);
    const speedNorm = Math.min(1, fromSpeed / Math.max(1, (Config.poses.running?.translationalSpeed ?? 6.8) * legScale));

    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const lungeEnv = (u) => {
      const cu = clamp01(u);
      const lIn = smoothstep(clamp01(cu / 0.34));
      const lOut = 1 - smoothstep(clamp01((cu - 0.50) / 0.50));
      return lIn * lOut;
    };

    const weakHipKey = `${weakSide}HipPitch`;
    const weakKneeKey = `${weakSide}KneePitch`;
    const weakRollKey = `${weakSide}HipRoll`;

    // Evaluate exact plant-leg kinematics at normalized time u in [0, 1] so root velocity matches
    // -d(ankleLocalX, ankleLocalZ)/dt during the plant/push-off phase (eliminating initial plant-foot slip!).
    const evalPlantKinematics = (u) => {
      const cu = clamp01(u);
      const env = lungeEnv(cu);
      // Monotone lateral & longitudinal drive during plant stance (0..0.52), recovering smoothly after 0.52
      const pushU = smoothstep(clamp01(cu / 0.52));
      const recU = smoothstep(clamp01((cu - 0.52) / 0.48));
      const plantBase = lerp(fromState[weakHipKey], toState[weakHipKey], smoothstep(cu));

      const pelvisPitch = lerp(lerp(fromState.pelvisPitch, toState.pelvisPitch, smoothstep(cu)), 0.32 + 0.08 * speedNorm, env);
      const pelvisYaw = lerp(lerp(fromState.pelvisYaw || 0, toState.pelvisYaw || 0, smoothstep(cu)), 0.44 * ccwSign, env);
      // Deep lateral push-off stance: plant leg bends lower and abducts strongly outward (+weakSign)
      // so the pelvis drops and drives noticeably laterally toward the strong side with zero slip!
      const weakHip = lerp(lerp(fromState[weakHipKey], -0.24 - 0.10 * speedNorm, pushU), plantBase, recU);
      const weakKnee = lerp(lerp(fromState[weakKneeKey], 0.54 + 0.12 * speedNorm, env), toState[weakKneeKey], recU * 0.85);
      const weakRoll = lerp(lerp(fromState[weakRollKey], weakSign * 0.68, pushU), toState[weakRollKey], recU);

      if (!d) {
        return { pelvisPitch, pelvisYaw, weakHip, weakKnee, weakRoll, ankleLocalX: 0, ankleLocalZ: 0, actualAnkleDrop: 0 };
      }

      const spread = Math.abs(weakRoll);
      const thighWorldPitch = pelvisPitch - weakHip;
      const shinWorldPitch = thighWorldPitch + weakKnee;

      const legReachZ =
        -d.thighLength * Math.sin(thighWorldPitch) * Math.cos(spread) -
        d.shinLength * Math.sin(shinWorldPitch) * Math.cos(spread);
      const legReachX =
        weakSign * (
          d.thighLength * Math.cos(thighWorldPitch) * Math.sin(spread) +
          d.shinLength * Math.cos(shinWorldPitch) * Math.sin(spread)
        );

      const hipX = weakSign * d.hipOffset * Math.cos(pelvisYaw);
      const hipZ = -weakSign * d.hipOffset * Math.sin(pelvisYaw) - (d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);

      const cosY = Math.cos(pelvisYaw);
      const sinY = Math.sin(pelvisYaw);
      const ankleLocalX = hipX + legReachX * cosY + legReachZ * sinY;
      const ankleLocalZ = hipZ - legReachX * sinY + legReachZ * cosY;

      const actualAnkleDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
        d.thighLength * Math.cos(thighWorldPitch) * Math.cos(spread) +
        d.shinLength * Math.cos(shinWorldPitch) * Math.cos(spread);

      return { pelvisPitch, pelvisYaw, weakHip, weakKnee, weakRoll, ankleLocalX, ankleLocalZ, actualAnkleDrop };
    };

    const curr = evalPlantKinematics(t);
    const eps = 0.004;
    const prev = evalPlantKinematics(Math.max(0, t - eps));
    const dtEps = Math.max(1e-4, (t - Math.max(0, t - eps)) * tr.duration);

    const lunge = lungeEnv(t);
    const reachPulse = Math.sin(Math.PI * clamp01((t - 0.14) / 0.48));
    const plantReleaseBlend = smoothstep(clamp01((t - 0.46) / 0.14));

    // Lock plant (weak) foot to turf during push-off (0..50%): strictly pushes toward strong side
    // (negative local X = right for right strong foot, positive = left for left strong foot) and
    // NEVER reverses during recovery; then during 50..88% weight transfers onto the wide strong foot
    // planted on the strong side so the pelvis glides smoothly over the landing foot!
    const rawLockedLat = (prev.ankleLocalX - curr.ankleLocalX) / dtEps;
    const pushLatMag = Math.max(0, Math.min(2.6 * legScale, strongSign * rawLockedLat));
    const landingTransferMag = 1.15 * legScale * Math.sin(Math.PI * clamp01((t - 0.46) / 0.42));
    const lateralSpeed = strongSign * (pushLatMag * (1 - plantReleaseBlend) + landingTransferMag);

    const rawLockedFwd = Math.max(0, (prev.ankleLocalZ - curr.ankleLocalZ) / dtEps);
    let transSpeed;
    if (fromSpeed < 0.25) {
      // Standing tackle (S -> S): plant-locked forward lunge step, stopping cleanly in S
      transSpeed = lerp(Math.min(2.2 * legScale, rawLockedFwd), 0, plantReleaseBlend);
    } else if (fromSpeed <= toSpeed + 0.35) {
      // Walking tackle (W -> W): plant-locked forward step blending back into W
      transSpeed = lerp(Math.min(2.8 * legScale, Math.max(toSpeed * 0.65, rawLockedFwd)), toSpeed, plantReleaseBlend);
    } else {
      // Jogging / Sprinting tackle (J/R -> W): firm braking deceleration from J/R down into W
      transSpeed = lerp(fromSpeed, toSpeed, smoothstep(clamp01(t / 0.72)));
    }

    const base = lerpPoseState(fromState, toState, smoothstep(t));

    // Torso: unmistakable athletic forward bend (~45–50° combined pelvis+chest lean) with strong hip opening
    // toward the tackling leg while chest stays oriented forward and eyes stay level on the ball.
    const pelvisYaw = curr.pelvisYaw;
    const chestYaw = lerp(base.chestYaw || 0, -0.16 * ccwSign, lunge);
    const headYaw = lerp(base.headYaw || 0, -0.32 * ccwSign, lunge);

    const pelvisPitch = curr.pelvisPitch;
    const chestPitch = lerp(base.chestPitch, 0.42 + 0.08 * speedNorm, lunge);
    const pelvisRoll = lerp(base.pelvisRoll || 0, 0.14 * strongSign, lunge);
    const headPitch = lerp(base.headPitch, -0.56 - 0.08 * speedNorm, lunge);

    let pelvisOffsetY = lerp(base.pelvisOffsetY, -(0.22 + 0.04 * speedNorm) * legScale, lunge);
    if (d) {
      const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
      const plantedPelvisY = curr.actualAnkleDrop - nominalAnkleDrop;
      pelvisOffsetY = lerp(plantedPelvisY, toState.pelvisOffsetY, plantReleaseBlend);
    }

    const state = {
      ...base,
      pelvisOffsetX: base.pelvisOffsetX || 0,
      pelvisOffsetY,
      pelvisOffsetZ: base.pelvisOffsetZ || 0,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      headPitch,
      headYaw,
      translationalSpeed: transSpeed,
      lateralSpeed
    };

    // Strong (tackling) leg: bold, widely splayed & nearly-straight lunging leg out to the tackling side
    state[`${strongSide}HipPitch`] = lerp(base[`${strongSide}HipPitch`], 1.10 + 0.14 * reachPulse, lunge);
    state[`${strongSide}HipSwingYaw`] = lerp(base[`${strongSide}HipSwingYaw`] || 0, 0.80 * ccwSign, lunge);
    state[`${strongSide}HipYaw`] = 0;
    state[`${strongSide}HipRoll`] = lerp(base[`${strongSide}HipRoll`], strongSign * 0.56, lunge);
    state[`${strongSide}KneePitch`] = lerp(base[`${strongSide}KneePitch`], 0.12 - 0.06 * reachPulse, lunge);
    state[`${strongSide}AnklePitch`] = lerp(base[`${strongSide}AnklePitch`], -0.26, lunge);
    state[`${strongSide}AnkleYaw`] = lerp(base[`${strongSide}AnkleYaw`] || 0, -0.36 * ccwSign, lunge);
    state[`${strongSide}AnkleRoll`] = lerp(base[`${strongSide}AnkleRoll`] || 0, 0, lunge);
    state[`${strongSide}FlatFootBlend`] = lerp(base[`${strongSide}FlatFootBlend`] ?? base.flatFootBlend ?? 0, 0.0, lunge);

    // Weak (plant) leg: foot rotated outward (~24 deg) to brace & push off laterally toward strong side
    state[`${weakSide}HipPitch`] = curr.weakHip;
    state[`${weakSide}HipSwingYaw`] = 0;
    state[`${weakSide}HipYaw`] = lerp(base[`${weakSide}HipYaw`] || 0, 0.24 * weakSign, lunge);
    state[`${weakSide}HipRoll`] = curr.weakRoll;
    state[`${weakSide}KneePitch`] = curr.weakKnee;
    state[`${weakSide}AnklePitch`] = lerp(base[`${weakSide}AnklePitch`], 0.38, lunge);
    state[`${weakSide}AnkleYaw`] = lerp(base[`${weakSide}AnkleYaw`] || 0, 0.38 * weakSign, lunge);
    state[`${weakSide}AnkleRoll`] = 0;
    state[`${weakSide}FlatFootBlend`] = lerp(base[`${weakSide}FlatFootBlend`] ?? base.flatFootBlend ?? 0, 0.92, 1 - plantReleaseBlend);

    // Arms: tackling-side arm stretches boldly forward over the lunging leg (negative pitch = forward),
    // while plant-side arm sweeps backward & outward for unmistakable athletic counterbalance.
    state[`${strongSide}ShoulderPitch`] = lerp(base[`${strongSide}ShoulderPitch`], -1.12, lunge);
    state[`${strongSide}ShoulderYaw`] = lerp(base[`${strongSide}ShoulderYaw`] || 0, 0.18 * strongSign, lunge);
    state[`${strongSide}ShoulderRoll`] = lerp(base[`${strongSide}ShoulderRoll`], strongSign * 0.54, lunge);
    state[`${strongSide}ElbowPitch`] = lerp(base[`${strongSide}ElbowPitch`], 0.26, lunge);

    state[`${weakSide}ShoulderPitch`] = lerp(base[`${weakSide}ShoulderPitch`], 0.68, lunge);
    state[`${weakSide}ShoulderYaw`] = lerp(base[`${weakSide}ShoulderYaw`] || 0, -0.14 * weakSign, lunge);
    state[`${weakSide}ShoulderRoll`] = lerp(base[`${weakSide}ShoulderRoll`], weakSign * 0.58, lunge);
    state[`${weakSide}ElbowPitch`] = lerp(base[`${weakSide}ElbowPitch`], 0.58, lunge);

    return state;
  }

  /**
   * Dramatic 3-step semi-lateral near-fall stumble (W/J/R/Wb/Jb/Rb -> S, variant 'stumble' / ST)
   * triggered when a moving player suffers a foul without falling:
   *   1. Step 1 (0..28%): sudden semi-lateral forward lurch (~45° forward + sideways torso tilt),
   *      floppy head pitching downward, loose flailing arms, first rapid deeply bent-knee catch step.
   *   2. Step 2 (28..58%): peak theatrical off-balance slump with a second rapid bent-knee scramble
   *      step and wide counterbalance arm fling.
   *   3. Step 3 (58..100%): wide bracing third step arresting forward/lateral drift and recovering
   *      cleanly upright into S.
   */
  #evaluateStumbleToStand(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = d ? (d.hipHeight / REFERENCE_LEG_LENGTH) : 1.0;
    const isLeftStumble = (tr.stumbleSide || this.preferredFoot) === 'left';
    const sideSign = isLeftStumble ? 1 : -1; // +1 = lurch toward local +X (left), -1 = local -X (right)
    const leadSide = isLeftStumble ? 'left' : 'right';   // side falling toward (Steps 1 & 3)
    const trailSide = isLeftStumble ? 'right' : 'left';  // opposite side (Step 2)

    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const bell = (u, a, b) => {
      if (u <= a || u >= b) return 0;
      return Math.sin(Math.PI * ((u - a) / (b - a)));
    };

    const fromSpeed = Math.abs(fromState.translationalSpeed || 0);
    const speedNorm = Math.min(1, fromSpeed / Math.max(1, (Config.poses.running?.translationalSpeed ?? 6.8) * legScale));

    // Overall stumble envelope: ramps in sharply (0..12%), holds dramatic slump through Steps 1 & 2,
    // then unrolls smoothly back upright into S during 64..100%.
    const envIn = smoothstep(clamp01(t / 0.12));
    const envOut = 1 - smoothstep(clamp01((t - 0.64) / 0.36));
    const env = envIn * envOut;

    // Peak off-balance wave peaking on Steps 1 & 2
    const peakSlump = env * (0.78 + 0.22 * bell(t, 0.14, 0.64));

    // 3-step pulses: Step 1 (lead leg 0.04..0.34), Step 2 (trail leg 0.26..0.60), Step 3 (lead brace 0.54..0.88)
    const s1 = bell(t, 0.02, 0.34);
    const s2 = bell(t, 0.26, 0.60);
    const s3 = bell(t, 0.52, 0.90);

    const base = lerpPoseState(fromState, toState, smoothstep(t));

    // Semi-lateral ~45° forward + sideways torso bend (remember +pelvisRoll tilts top toward -X right,
    // so -sideSign * roll tilts torso INTO the stumble direction!)
    const pelvisPitch = lerp(base.pelvisPitch, 0.42 + 0.08 * speedNorm, peakSlump);
    const chestPitch = lerp(base.chestPitch, 0.46 + 0.08 * speedNorm, peakSlump);
    const pelvisRoll = lerp(base.pelvisRoll || 0, -sideSign * (0.48 + 0.10 * s2), env);
    const pelvisYaw = lerp(base.pelvisYaw || 0, sideSign * (-0.28 + 0.36 * s2 - 0.22 * s1), env);
    const chestYaw = lerp(base.chestYaw || 0, sideSign * (0.22 - 0.28 * s2 + 0.18 * s1), env);

    // Floppy head pitching loosely forward/downward with double bob on Steps 1 & 2
    const headBob = 0.16 * s1 + 0.20 * s2 - 0.06 * s3;
    const headPitch = lerp(base.headPitch, 0.52 + headBob, env);
    const headYaw = lerp(base.headYaw || 0, -sideSign * 0.20 * (s1 + s2), env);

    // Deeply lowered pelvis matching the heavily bent knees on Steps 1 & 2, rising cleanly on Step 3
    const dropPulse = 0.20 + 0.08 * s1 + 0.10 * s2 + 0.04 * s3;
    const pelvisOffsetY = lerp(base.pelvisOffsetY, -dropPulse * legScale, env);

    // Forward momentum decays across the 3 stumble steps; noticeable lateral lurch on Steps 1 & 2
    const fwdDecay = 1 - smoothstep(clamp01((t - 0.12) / 0.72));
    const transSpeed = Math.max(0.85 * legScale * (1 - smoothstep(clamp01((t - 0.45) / 0.40))), fromSpeed * 0.85 * fwdDecay) * (1 - smoothstep(clamp01((t - 0.72) / 0.18)));
    const latPulse = bell(t, 0.04, 0.74);
    const lateralSpeed = sideSign * (1.25 + 0.45 * speedNorm) * legScale * latPulse;

    const state = {
      ...base,
      pelvisOffsetX: base.pelvisOffsetX || 0,
      pelvisOffsetY,
      pelvisOffsetZ: base.pelvisOffsetZ || 0,
      pelvisPitch,
      pelvisYaw,
      pelvisRoll,
      chestPitch,
      chestYaw,
      headPitch,
      headYaw,
      translationalSpeed: Math.max(0, transSpeed),
      lateralSpeed
    };

    // Lead leg (stumble side): rapid bent-knee catch on Step 1, pushes behind on Step 2, wide recovery brace on Step 3
    const leadHip = 1.04 * s1 - 0.36 * s2 + 0.70 * s3;
    const leadKnee = 1.08 * s1 + 0.86 * s2 + 0.74 * s3;
    const leadRoll = sideSign * (0.34 * s1 + 0.12 * s2 + 0.36 * s3);
    state[`${leadSide}HipPitch`] = lerp(base[`${leadSide}HipPitch`], leadHip, env);
    state[`${leadSide}KneePitch`] = lerp(base[`${leadSide}KneePitch`], leadKnee, env);
    state[`${leadSide}HipRoll`] = lerp(base[`${leadSide}HipRoll`], leadRoll, env);
    state[`${leadSide}HipYaw`] = 0;
    state[`${leadSide}HipSwingYaw`] = 0;
    state[`${leadSide}AnklePitch`] = lerp(base[`${leadSide}AnklePitch`], -0.24 * s1 + 0.28 * s2 - 0.12 * s3, env);
    state[`${leadSide}AnkleYaw`] = 0;
    state[`${leadSide}AnkleRoll`] = 0;
    state[`${leadSide}FlatFootBlend`] = lerp(base[`${leadSide}FlatFootBlend`] ?? 0, s3 > 0.2 ? 0.85 : 0.20, env);

    // Trail leg (opposite side): trails bent on Step 1, rapid high-knee scramble on Step 2, steps cleanly to S on Step 3
    const trailHip = -0.34 * s1 + 1.12 * s2 - 0.16 * s3;
    const trailKnee = 0.84 * s1 + 1.12 * s2 + 0.42 * s3;
    const trailRoll = -sideSign * (0.14 * s1 + 0.24 * s2 + 0.14 * s3);
    state[`${trailSide}HipPitch`] = lerp(base[`${trailSide}HipPitch`], trailHip, env);
    state[`${trailSide}KneePitch`] = lerp(base[`${trailSide}KneePitch`], trailKnee, env);
    state[`${trailSide}HipRoll`] = lerp(base[`${trailSide}HipRoll`], trailRoll, env);
    state[`${trailSide}HipYaw`] = 0;
    state[`${trailSide}HipSwingYaw`] = 0;
    state[`${trailSide}AnklePitch`] = lerp(base[`${trailSide}AnklePitch`], 0.26 * s1 - 0.22 * s2 + 0.10 * s3, env);
    state[`${trailSide}AnkleYaw`] = 0;
    state[`${trailSide}AnkleRoll`] = 0;
    state[`${trailSide}FlatFootBlend`] = lerp(base[`${trailSide}FlatFootBlend`] ?? 0, t > 0.72 ? 0.90 : 0.15, env);

    // Floppy / flailing balance arms (generously abducted to guarantee zero arm-hip clash across all 135 physiques)
    const armFlop = Math.sin(t * Math.PI * 5.0);
    // Low-side arm: dangles forward-outward like catching a fall
    state[`${leadSide}ShoulderPitch`] = lerp(base[`${leadSide}ShoulderPitch`], -0.82 + 0.26 * armFlop, env);
    state[`${leadSide}ShoulderYaw`] = lerp(base[`${leadSide}ShoulderYaw`] || 0, sideSign * 0.18, env);
    state[`${leadSide}ShoulderRoll`] = lerp(base[`${leadSide}ShoulderRoll`], sideSign * (0.76 + 0.18 * s2), env);
    state[`${leadSide}ElbowPitch`] = lerp(base[`${leadSide}ElbowPitch`], 0.44 + 0.18 * s1, env);

    // High-side arm: flings wide & loose for dramatic tightrope counterbalance
    state[`${trailSide}ShoulderPitch`] = lerp(base[`${trailSide}ShoulderPitch`], -0.34 - 0.34 * armFlop, env);
    state[`${trailSide}ShoulderYaw`] = lerp(base[`${trailSide}ShoulderYaw`] || 0, -sideSign * 0.20, env);
    state[`${trailSide}ShoulderRoll`] = lerp(base[`${trailSide}ShoulderRoll`], -sideSign * (1.06 + 0.22 * s2), env);
    state[`${trailSide}ElbowPitch`] = lerp(base[`${trailSide}ElbowPitch`], 0.52 - 0.14 * armFlop, env);

    return state;
  }

  #evaluateSideLocomotion(phi, pose, dirSign, legScale) {
    const d = this.bodyDimensions;
    const spreadMin = pose.hipSpreadMin ?? 0.07;
    const spreadMax = pose.hipSpreadMax ?? 0.46;
    const midSpread = 0.5 * (spreadMin + spreadMax);
    const ampSpread = 0.5 * (spreadMax - spreadMin);
    const spread = midSpread + ampSpread * Math.sin(phi);

    // Phase A (cos(phi) > 0, sin rising): lead leg steps outward in air (SWING) while trail pushes on ground (STANCE)
    // Phase B (cos(phi) < 0, sin falling): trail leg gathers inward in air (SWING) while lead pulls on ground (STANCE)
    const cosPhi = Math.cos(phi);
    const leadSwing = Math.max(0, cosPhi);
    const trailSwing = Math.max(0, -cosPhi);
    const leadLift = Math.pow(leadSwing, 1.25);
    const trailLift = Math.pow(trailSwing, 1.25);

    const hipBase = pose.hipBaseFlexion ?? 0.22;
    const hipExtra = pose.hipSwingExtra ?? 0.18;
    const kneeStance = pose.kneeStanceFlexion ?? 0.32;
    const kneeExtra = pose.kneeSwingExtra ?? 0.46;

    const leadHip = hipBase + hipExtra * leadLift;
    const leadKnee = kneeStance + kneeExtra * leadLift;
    const trailHip = hipBase + hipExtra * trailLift;
    const trailKnee = kneeStance + kneeExtra * trailLift;

    const pelvisPitch = pose.pelvisLean ?? 0.10;
    const thighWorldPitch = pelvisPitch - hipBase;
    const shinWorldPitch = thighWorldPitch + kneeStance;
    const stanceAnkleDrop =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(thighWorldPitch) * Math.cos(spread) +
      d.shinLength * Math.cos(shinWorldPitch) * Math.cos(spread);
    const nominalAnkleDrop = d.pelvisHeight * 0.5 + d.thighLength + d.shinLength;
    const hopLift = (pose.hopAmplitude || 0) * legScale * Math.pow(Math.abs(cosPhi), 1.35);
    const pelvisOffsetY = (stanceAnkleDrop - nominalAnkleDrop) + hopLift;

    const isLeftLead = dirSign > 0;
    const leftHipPitch = isLeftLead ? leadHip : trailHip;
    const leftKneePitch = isLeftLead ? leadKnee : trailKnee;
    const rightHipPitch = isLeftLead ? trailHip : leadHip;
    const rightKneePitch = isLeftLead ? trailKnee : leadKnee;

    const leftAnklePitch = -0.14 * (isLeftLead ? leadLift : trailLift);
    const rightAnklePitch = -0.14 * (isLeftLead ? trailLift : leadLift);

    const armWave = Math.sin(phi);
    const shAbduct = pose.shoulderAbduction ?? 0.26;
    const shBase = pose.shoulderBasePitch ?? -0.08;
    const shSwing = pose.shoulderSwingAmplitude ?? 0.12;
    const elbowBase = pose.elbowBaseFlexion ?? 0.58;

    return {
      pelvisOffsetY,
      pelvisOffsetX: 0,
      pelvisOffsetZ: 0,
      pelvisPitch,
      pelvisYaw: 0.04 * dirSign * Math.sin(phi),
      pelvisRoll: -0.05 * dirSign * cosPhi,
      chestPitch: pose.chestLean ?? 0.11,
      chestYaw: -(pose.chestYawAmplitude ?? 0.06) * dirSign * Math.sin(phi),
      headPitch: pose.headPitchCompensation ?? -0.14,
      headYaw: 0,
      headRoll: 0,
      leftHipPitch,
      leftHipRoll: spread,
      leftKneePitch,
      leftAnklePitch,
      leftAnkleRoll: -spread * 0.55,
      rightHipPitch,
      rightHipRoll: -spread,
      rightKneePitch,
      rightAnklePitch,
      rightAnkleRoll: spread * 0.55,
      flatFootBlend: 0.0,
      leftShoulderPitch: shBase + shSwing * armWave,
      leftShoulderYaw: 0,
      leftShoulderRoll: shAbduct + 0.06 * Math.abs(cosPhi),
      leftElbowPitch: elbowBase + 0.08 * Math.max(0, armWave),
      rightShoulderPitch: shBase - shSwing * armWave,
      rightShoulderYaw: 0,
      rightShoulderRoll: -(shAbduct + 0.06 * Math.abs(cosPhi)),
      rightElbowPitch: elbowBase + 0.08 * Math.max(0, -armWave),
      translationalSpeed: 0.0,
      lateralSpeed: (pose.lateralSpeed || 0) * legScale
    };
  }

  #evaluateBackLocomotion(phi, pose, legScale) {
    // Reversed stride cycle: swing reaches backward (-Z) while stance sweeps forward (+Z) pushing root -Z
    const revPhi = ((TWO_PI - phi) % TWO_PI + TWO_PI) % TWO_PI;
    const left = this.#evaluateLeg(revPhi, pose);
    const right = this.#evaluateLeg((revPhi + Math.PI) % TWO_PI, pose);

    const bounceMult = pose.pelvisBounceFrequencyMultiplier || 2;
    const bobWave = Math.cos(bounceMult * phi);
    let crouchOffsetY = 0;
    if (pose.crouchStance) {
      const d = this.bodyDimensions;
      const thP = (pose.pelvisLean || 0) - (pose.thighForwardBias || 0);
      const shP = thP + (pose.kneeBaseFlexion || 0) + (pose.kneeStanceFlexion || 0) * 0.65;
      const actualDrop =
        (d.pelvisHeight * 0.5) * Math.cos(pose.pelvisLean || 0) +
        d.thighLength * Math.cos(thP) +
        d.shinLength * Math.cos(shP);
      crouchOffsetY = actualDrop - (d.pelvisHeight * 0.5 + d.thighLength + d.shinLength);
    }
    const pelvisOffsetY = crouchOffsetY + (pose.pelvisBobAmplitude * legScale) * (bobWave - 1.0) - 0.015 * legScale;

    const swayWave = Math.sin(revPhi);
    const yawWave = Math.sin(revPhi);

    const elbowOscLeft = pose.elbowSwingAmplitude * Math.max(0, Math.sin(revPhi + Math.PI));
    const elbowOscRight = pose.elbowSwingAmplitude * Math.max(0, Math.sin(revPhi));

    return {
      pelvisOffsetY,
      pelvisOffsetX: (pose.pelvisSwayAmplitude * legScale) * swayWave,
      pelvisOffsetZ: 0,
      pelvisPitch: pose.pelvisLean,
      pelvisYaw: pose.pelvisYawAmplitude * yawWave,
      pelvisRoll: -0.035 * swayWave,
      chestPitch: pose.chestLean,
      chestYaw: -pose.chestYawAmplitude * yawWave,
      headPitch: pose.headPitchCompensation,
      headYaw: 0,
      headRoll: 0,
      leftHipPitch: left.hipPitch,
      leftHipRoll: 0.03,
      leftKneePitch: left.kneePitch,
      leftAnklePitch: -left.anklePitch * 0.7,
      leftAnkleRoll: 0,
      rightHipPitch: right.hipPitch,
      rightHipRoll: -0.03,
      rightKneePitch: right.kneePitch,
      rightAnklePitch: -right.anklePitch * 0.7,
      rightAnkleRoll: 0,
      flatFootBlend: 0.0,
      leftShoulderPitch: (pose.shoulderBasePitch ?? -0.08) + pose.shoulderSwingAmplitude * Math.sin(revPhi + Math.PI),
      leftShoulderYaw: 0,
      leftShoulderRoll: pose.shoulderAbduction,
      leftElbowPitch: pose.elbowBaseFlexion + elbowOscLeft,
      rightShoulderPitch: (pose.shoulderBasePitch ?? -0.08) + pose.shoulderSwingAmplitude * Math.sin(revPhi),
      rightShoulderYaw: 0,
      rightShoulderRoll: -pose.shoulderAbduction,
      rightElbowPitch: pose.elbowBaseFlexion + elbowOscRight,
      translationalSpeed: (pose.translationalSpeed || 0) * legScale,
      lateralSpeed: 0.0
    };
  }

  /**
   * Three-phase GK rise from curled ground save (GCLb / GCRb -> GSb):
   *   - Phase 1 (0.00..0.34): tuck knees closer and roll smoothly onto both knees & forearms over the ball.
   *   - Phase 2 (0.34..0.66): weak arm clutches ball to chest while strong arm plants on turf and pushes torso
   *     upright onto both knees (thigh-to-torso angle practically flat).
   *   - Phase 3 (0.66..1.00): lift strong knee to plant strong foot flat on turf (brief SK-like half-kneel at 0.80)
   *     then stand up over the planted strong foot while both arms carry the ball into GSb(pi).
   */
  #evaluateGkRiseFromCurled(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const lieSign = Config.poses[tr.fromPose]?.lieSign ?? 1;
    const pref = this.preferredFoot === 'left' ? 'left' : 'right';
    const weak = pref === 'left' ? 'right' : 'left';
    const prefSign = pref === 'left' ? 1 : -1;
    const weakSign = -prefSign;
    const ballR = Config.ball.radius;

    const k = computeGkRiseKinematics(d, lieSign, pref, t);
    const { t1, t2, t2b } = k;

    // Match root forward speed in Phase 3b (t > t2b) so the planted strong foot stays fixed on turf
    let translationalSpeed = 0.0;
    if (t > t2b) {
      const eps = 0.004;
      const prevT = Math.max(t2b, t - eps);
      const prevK = computeGkRiseKinematics(d, lieSign, pref, prevT);
      const dtEps = Math.max(1e-4, (t - prevT) * tr.duration);
      translationalSpeed = Math.max(0, (prevK.prefAnkleLocalZ - k.prefAnkleLocalZ) / dtEps);
    }

    // Solve weak arm (continuously cradling the ball across all 3 phases)
    const uToGsb = smoothstep(Math.max(0, (t - t2b) / (1 - t2b)));
    const uRollOpen = smoothstep(Math.min(1, t / 0.14)) * (1 - uToGsb);
    const baseWristX = lerp(ballR * 0.86 + d.forearmRadius * 0.85, ballR + d.forearmRadius * 1.48, uToGsb);
    const wristHalfX = baseWristX + (0.045 + d.forearmRadius * 0.40) * uRollOpen;
    const bc = k.ballChest;
    const curlLiftY = lerp(ballR * 0.42, 0.0, uToGsb);
    const curlFwdZ = lerp(ballR * 0.28, 0.0, uToGsb);
    const weakTargetX = bc.x + weakSign * wristHalfX;
    const weakTargetY = bc.y + curlLiftY;
    const weakTargetZ = bc.z + curlFwdZ;
    const weakPole = {
      x: lerp(weakSign * 0.14, weakSign * 0.85, uToGsb),
      y: lerp(-0.74, -0.22, uToGsb),
      z: lerp(0.65, 0.46, uToGsb)
    };
    const weakArmIK = this.#solveArmToChestTarget(d, weakSign, weakTargetX, weakTargetY, weakTargetZ, false, weakPole);

    // Solve strong arm:
    //   - Phase 1 (0..t1): cradles strong side of ball alongside weak arm
    //   - Phase 2 (t1..t2): releases ball -> plants hand firmly on turf to push torso upright -> lifts off grass
    //   - Phase 3 (t2..1): rejoins strong side of ball and lifts cleanly into two-handed GSb(pi)
    const prefBallTarget = {
      x: bc.x + prefSign * wristHalfX,
      y: bc.y + curlLiftY,
      z: bc.z + curlFwdZ
    };
    const prefTurfWorld = {
      x: prefSign * (Math.max(d.shoulderOffset, d.pelvisWidth * 0.56) + 0.16),
      y: d.forearmRadius + 0.03,
      z: 0.24
    };
    const prefTurfChest = gkWorldToChestLocal(
      d, k.pelvisY, k.pelvisPitch, k.pelvisRoll, k.chestPitch,
      prefTurfWorld.x, prefTurfWorld.y, prefTurfWorld.z
    );

    // Smooth turf-push blend: ramps 0->1 over [t1, t1+0.10], holds 1 over [t1+0.10, t2-0.06], ramps 1->0 over [t2-0.06, t2+0.10]
    const pushIn = smoothstep(Math.max(0, Math.min(1, (t - t1) / 0.10)));
    const pushOut = 1 - smoothstep(Math.max(0, Math.min(1, (t - (t2 - 0.06)) / 0.16)));
    const turfBlend = pushIn * pushOut;
    // Slight lateral clearance arc while strong arm moves between ball and turf so it never grazes ball or hip
    const swingClearX = prefSign * 0.20 * Math.sin(turfBlend * Math.PI);

    const prefTargetX = lerp(prefBallTarget.x, prefTurfChest.x, turfBlend) + swingClearX;
    const prefTargetY = lerp(prefBallTarget.y, prefTurfChest.y, turfBlend);
    const prefTargetZ = lerp(prefBallTarget.z, prefTurfChest.z, turfBlend);
    const prefPole = {
      x: lerp(lerp(prefSign * 0.14, prefSign * 0.85, uToGsb), prefSign * 0.88, turfBlend),
      y: lerp(lerp(-0.74, -0.22, uToGsb), -0.10, turfBlend),
      z: lerp(lerp(0.65, 0.46, uToGsb), -0.45, turfBlend)
    };
    const prefArmIK = this.#solveArmToChestTarget(d, prefSign, prefTargetX, prefTargetY, prefTargetZ, false, prefPole);

    const leftArm = pref === 'left' ? prefArmIK : weakArmIK;
    const rightArm = pref === 'right' ? prefArmIK : weakArmIK;

    // Smoothly blend arm angles directly into exact fromState (t<0.05) and toState (t>0.95) for C1 continuity
    const sStart = smoothstep(Math.min(1, t / 0.05));
    const sEnd = smoothstep(Math.max(0, (t - 0.95) / 0.05));
    const blendArm = (val, fromVal, toVal) => lerp(lerp(fromVal, val, sStart), toVal, sEnd);

    const state = {
      pelvisOffsetY: k.pelvisY - standingPelvisHeight,
      pelvisOffsetX: 0,
      pelvisOffsetZ: 0,
      pelvisPitch: k.pelvisPitch,
      pelvisYaw: 0,
      pelvisRoll: k.pelvisRoll,
      chestPitch: k.chestPitch,
      chestYaw: 0,
      headPitch: k.headPitch,
      headYaw: 0,
      headRoll: 0,
      [`${pref}HipPitch`]: k.prefHipPitch,
      [`${pref}HipRoll`]: k.prefHipRoll,
      [`${pref}KneePitch`]: k.prefKneePitch,
      [`${pref}AnklePitch`]: k.prefAnklePitch,
      [`${pref}AnkleRoll`]: 0,
      [`${pref}FlatFootBlend`]: k.prefFlat,
      [`${weak}HipPitch`]: k.weakHipPitch,
      [`${weak}HipRoll`]: k.weakHipRoll,
      [`${weak}KneePitch`]: k.weakKneePitch,
      [`${weak}AnklePitch`]: k.weakAnklePitch,
      [`${weak}AnkleRoll`]: 0,
      [`${weak}FlatFootBlend`]: k.weakFlat,
      flatFootBlend: 0.0,
      leftShoulderPitch: blendArm(leftArm.shoulderPitch, fromState.leftShoulderPitch, toState.leftShoulderPitch),
      leftShoulderYaw: blendArm(leftArm.shoulderYaw, fromState.leftShoulderYaw || 0, toState.leftShoulderYaw || 0),
      leftShoulderRoll: blendArm(leftArm.shoulderRoll, fromState.leftShoulderRoll, toState.leftShoulderRoll),
      leftElbowPitch: blendArm(leftArm.elbowPitch, fromState.leftElbowPitch, toState.leftElbowPitch),
      rightShoulderPitch: blendArm(rightArm.shoulderPitch, fromState.rightShoulderPitch, toState.rightShoulderPitch),
      rightShoulderYaw: blendArm(rightArm.shoulderYaw, fromState.rightShoulderYaw || 0, toState.rightShoulderYaw || 0),
      rightShoulderRoll: blendArm(rightArm.shoulderRoll, fromState.rightShoulderRoll, toState.rightShoulderRoll),
      rightElbowPitch: blendArm(rightArm.elbowPitch, fromState.rightElbowPitch, toState.rightElbowPitch),
      translationalSpeed
    };

    return state;
  }

  /**
   * Smoothly lowers and drops the ball from GK hands (GSb) down onto the turf in front of the strong foot (Sb).
   */
  #evaluateGkDropBallToFeet(fromState, toState, t) {
    const legScale = this.#getLegScale();
    const dropBell = Math.sin(Math.min(1, t / 0.72) * Math.PI);
    const base = lerpPoseState(fromState, toState, smoothstep(t));
    return {
      ...base,
      pelvisOffsetY: base.pelvisOffsetY - 0.045 * legScale * dropBell,
      pelvisPitch: base.pelvisPitch + 0.14 * dropBell,
      chestPitch: base.chestPitch + 0.16 * dropBell,
      headPitch: base.headPitch + 0.22 * dropBell,
      leftKneePitch: base.leftKneePitch + 0.16 * dropBell,
      rightKneePitch: base.rightKneePitch + 0.16 * dropBell,
      translationalSpeed: 0.0
    };
  }

  /**
   * Unified parametric evaluator for all 27 GK diving saves (`dir ∈ {L,C,R}` x `height ∈ {H,M,L}` x `reach ∈ {S,M,L}`),
   * supporting both `catch` (`-> GSb / GCLb / GCRb`) and `parry` (`-> GKS`) outcomes.
   * Ground dives use absolute elapsed time against `contactTime` and `landTime` so flight & landing kinematics
   * are 100% identical between `parry` and `catch` (enabling zero-pop in-place promotion in Phase 2).
   */
  #evaluateGkDive(fromState, toState, t, tr) {
    const d = this.bodyDimensions;
    const standingPelvisHeight = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
    const p = tr.diveProfile || computeGkDiveProfile(
      'CMS', this.strengthRating, this.agilityRating, d, tr.diveOutcome || 'catch', this.preferredFoot
    );
    const elapsed = t * tr.duration;
    const dirSign = p.dirSign; // +1 left, 0 center, -1 right
    const lieSign = p.lieSign; // +1 left side, -1 right side
    const isCatch = p.outcome === 'catch';
    const pref = this.preferredFoot === 'left' ? 'left' : 'right';
    const weak = pref === 'left' ? 'right' : 'left';
    const prefSign = pref === 'left' ? 1 : -1;

    // Explosive front-loaded velocity pulse integrating to exact `p.travelDist` over [0, moveDur]
    const moveDur = p.isStandingSave ? Math.max(0.18, p.landTime * 0.85) : Math.max(0.24, p.landTime * 0.94);
    const uMove = Math.max(0, Math.min(1, elapsed / moveDur));
    const travelVel = uMove < 1
      ? (p.travelDist / moveDur) * 12 * uMove * (1 - uMove) * (1 - uMove)
      : 0;
    const lateralSpeed = dirSign !== 0 ? dirSign * travelVel : 0;
    const translationalSpeed = dirSign === 0 ? travelVel : 0;

    // Peak contact envelope: ramps 0->1 across [0, contactTime], settles 1->0 across [contactTime, landTime]
    const uTakeoff = smoothstep(Math.min(1, elapsed / Math.max(0.08, p.contactTime)));
    const uSettle = smoothstep(Math.max(0, Math.min(1, (elapsed - p.contactTime) / Math.max(0.10, p.landTime - p.contactTime))));
    const peakEnv = uTakeoff * (1 - uSettle);

    // =========================================================================
    // FAMILY 1 & 2: STANDING SAVES (LHS, LMS, RHS, RMS, CHS, CHM, CMS, CMM, CLS)
    // =========================================================================
    if (p.isStandingSave) {
      const base = lerpPoseState(fromState, toState, smoothstep(t));
      const fromPelvisY = standingPelvisHeight + (fromState.pelvisOffsetY || 0);
      const toPelvisY = standingPelvisHeight + (toState.pelvisOffsetY || 0);

      // Smooth parabolic pelvis height peaking at contactTime
      const targetPelvisY = lerp(fromPelvisY, toPelvisY, smoothstep(t));
      const pelvisY = lerp(targetPelvisY, p.peakPelvisY, peakEnv);
      const state = {
        ...base,
        pelvisOffsetY: pelvisY - standingPelvisHeight,
        pelvisOffsetX: 0,
        pelvisOffsetZ: 0,
        translationalSpeed,
        lateralSpeed
      };

      if (p.dir === 'C') {
        if (p.height === 'H') {
          // High claim / tip-over leap with classic raised strong knee protection & overhead reach
          state.pelvisPitch = lerp(base.pelvisPitch, -0.06, peakEnv);
          state.chestPitch = lerp(base.chestPitch, -0.10, peakEnv);
          state.headPitch = lerp(base.headPitch, -0.45, peakEnv);
          state[`${pref}HipPitch`] = lerp(base[`${pref}HipPitch`], 1.32, peakEnv);
          state[`${pref}KneePitch`] = lerp(base[`${pref}KneePitch`], 1.48, peakEnv);
          state[`${weak}HipPitch`] = lerp(base[`${weak}HipPitch`], 0.14, peakEnv);
          state[`${weak}KneePitch`] = lerp(base[`${weak}KneePitch`], 0.24, peakEnv);
          state.flatFootBlend = lerp(base.flatFootBlend ?? 0, 0.0, peakEnv);
          state.leftShoulderPitch = lerp(base.leftShoulderPitch, -2.78, peakEnv);
          state.rightShoulderPitch = lerp(base.rightShoulderPitch, -2.78, peakEnv);
          state.leftShoulderRoll = lerp(base.leftShoulderRoll, 0.22, peakEnv);
          state.rightShoulderRoll = lerp(base.rightShoulderRoll, -0.22, peakEnv);
          state.leftElbowPitch = lerp(base.leftElbowPitch, 0.20, peakEnv);
          state.rightElbowPitch = lerp(base.rightElbowPitch, 0.20, peakEnv);
        } else if (p.height === 'M') {
          // Square chest-height block/catch
          state.pelvisPitch = lerp(base.pelvisPitch, 0.18, peakEnv);
          state.chestPitch = lerp(base.chestPitch, 0.18, peakEnv);
          state.headPitch = lerp(base.headPitch, -0.26, peakEnv);
          state.leftHipPitch = lerp(base.leftHipPitch, 0.52, peakEnv);
          state.rightHipPitch = lerp(base.rightHipPitch, 0.52, peakEnv);
          state.leftKneePitch = lerp(base.leftKneePitch, 0.72, peakEnv);
          state.rightKneePitch = lerp(base.rightKneePitch, 0.72, peakEnv);
          state.leftShoulderPitch = lerp(base.leftShoulderPitch, -1.24, peakEnv);
          state.rightShoulderPitch = lerp(base.rightShoulderPitch, -1.24, peakEnv);
          state.leftShoulderRoll = lerp(base.leftShoulderRoll, 0.48, peakEnv);
          state.rightShoulderRoll = lerp(base.rightShoulderRoll, -0.48, peakEnv);
          state.leftElbowPitch = lerp(base.leftElbowPitch, 0.78, peakEnv);
          state.rightElbowPitch = lerp(base.rightElbowPitch, 0.78, peakEnv);
        } else {
          // CLS: classic textbook low-knee ground scoop & rise
          state.pelvisPitch = lerp(base.pelvisPitch, 0.58, peakEnv);
          state.chestPitch = lerp(base.chestPitch, 0.52, peakEnv);
          state.headPitch = lerp(base.headPitch, -0.30, peakEnv);
          state[`${pref}HipPitch`] = lerp(base[`${pref}HipPitch`], 1.38, peakEnv);
          state[`${pref}KneePitch`] = lerp(base[`${pref}KneePitch`], 1.48, peakEnv);
          state[`${pref}HipRoll`] = lerp(base[`${pref}HipRoll`], prefSign * 0.28, peakEnv);
          state[`${weak}HipPitch`] = lerp(base[`${weak}HipPitch`], 0.96, peakEnv);
          state[`${weak}KneePitch`] = lerp(base[`${weak}KneePitch`], 1.72, peakEnv);
          state[`${weak}HipRoll`] = lerp(base[`${weak}HipRoll`], -prefSign * 0.26, peakEnv);
          state.leftShoulderPitch = lerp(base.leftShoulderPitch, -1.10, peakEnv);
          state.rightShoulderPitch = lerp(base.rightShoulderPitch, -1.10, peakEnv);
          state.leftShoulderRoll = lerp(base.leftShoulderRoll, 0.30, peakEnv);
          state.rightShoulderRoll = lerp(base.rightShoulderRoll, -0.30, peakEnv);
          state.leftElbowPitch = lerp(base.leftElbowPitch, 0.32, peakEnv);
          state.rightElbowPitch = lerp(base.rightElbowPitch, 0.32, peakEnv);
        }
        return state;
      }

      // Standing Lateral (LHS, LMS, RHS, RMS)
      const isHigh = p.height === 'H';
      const leanRoll = -dirSign * (isHigh ? 0.34 : 0.28);
      state.pelvisRoll = lerp(base.pelvisRoll || 0, leanRoll, peakEnv);
      state.pelvisPitch = lerp(base.pelvisPitch, isHigh ? 0.04 : 0.22, peakEnv);
      state.chestPitch = lerp(base.chestPitch, isHigh ? 0.06 : 0.20, peakEnv);
      state.headPitch = lerp(base.headPitch, isHigh ? -0.32 : -0.24, peakEnv);
      state.headYaw = lerp(base.headYaw || 0, dirSign * 0.38, peakEnv);

      const leadSide = dirSign > 0 ? 'left' : 'right';
      const trailSide = dirSign > 0 ? 'right' : 'left';
      state[`${leadSide}HipPitch`] = lerp(base[`${leadSide}HipPitch`], isHigh ? 0.56 : 0.78, peakEnv);
      state[`${leadSide}KneePitch`] = lerp(base[`${leadSide}KneePitch`], isHigh ? 0.72 : 1.06, peakEnv);
      state[`${leadSide}HipRoll`] = lerp(base[`${leadSide}HipRoll`], dirSign * 0.42, peakEnv);
      state[`${trailSide}HipPitch`] = lerp(base[`${trailSide}HipPitch`], isHigh ? 0.16 : 0.46, peakEnv);
      state[`${trailSide}KneePitch`] = lerp(base[`${trailSide}KneePitch`], isHigh ? 0.26 : 0.62, peakEnv);
      state[`${trailSide}HipRoll`] = lerp(base[`${trailSide}HipRoll`], -dirSign * 0.30, peakEnv);
      if (isHigh) {
        state.flatFootBlend = lerp(base.flatFootBlend ?? 0, 0.0, peakEnv);
      }

      // Both arms reach boldly toward the ball side
      const leadShPitch = isHigh ? -2.62 : -1.52;
      const trailShPitch = isHigh ? -2.52 : -1.42;
      state[`${leadSide}ShoulderPitch`] = lerp(base[`${leadSide}ShoulderPitch`], leadShPitch, peakEnv);
      state[`${leadSide}ShoulderRoll`] = lerp(base[`${leadSide}ShoulderRoll`], dirSign * (isHigh ? 0.45 : 0.78), peakEnv);
      state[`${leadSide}ShoulderYaw`] = lerp(base[`${leadSide}ShoulderYaw`] || 0, 0, peakEnv);
      state[`${leadSide}ElbowPitch`] = lerp(base[`${leadSide}ElbowPitch`], 0.22, peakEnv);

      state[`${trailSide}ShoulderPitch`] = lerp(base[`${trailSide}ShoulderPitch`], trailShPitch, peakEnv);
      state[`${trailSide}ShoulderRoll`] = lerp(base[`${trailSide}ShoulderRoll`], -dirSign * (isHigh ? 0.18 : 0.24), peakEnv);
      state[`${trailSide}ShoulderYaw`] = lerp(base[`${trailSide}ShoulderYaw`] || 0, dirSign * 0.46, peakEnv);
      state[`${trailSide}ElbowPitch`] = lerp(base[`${trailSide}ElbowPitch`], 0.30, peakEnv);
      return state;
    }

    // =========================================================================
    // FAMILY 3: GROUND DIVING SAVES (L/R x M/L + LLS/RLS + C x HL/ML/LM/LL)
    // =========================================================================
    const curledPoseName = lieSign > 0 ? 'gkCurledLeftBall' : 'gkCurledRightBall';
    const curledState = this.#evaluatePose(curledPoseName, 0);
    const curledInfo = computeGkCurledBallLocalPos(d, lieSign, 0);
    const fromPelvisY = standingPelvisHeight + (fromState.pelvisOffsetY || 0);

    // Emit soft turf landing slide/thud cue once as GK touches down on grass
    if (!tr.diveTurfCueEmitted && elapsed >= p.landTime * 0.76) {
      tr.diveTurfCueEmitted = true;
      this.pendingSoundCues.push({
        type: 'turf.slide',
        duration: 0.36,
        intensity: p.reach === 'L' ? 0.85 : (p.reach === 'M' ? 0.65 : 0.45)
      });
    }

    // Phase 3 (Parry only, elapsed > landTime): crisp athletic scramble from side-lying directly into GKS
    if (!isCatch && elapsed > p.landTime) {
      const uRec = smoothstep(Math.min(1, (elapsed - p.landTime) / Math.max(0.15, tr.duration - p.landTime)));
      const riseBell = Math.sin(uRec * Math.PI);
      const landPose = {
        ...curledState,
        // Slightly open arms for parry-ground landing before pushing back up to GKS
        leftShoulderRoll: curledState.leftShoulderRoll + 0.28,
        rightShoulderRoll: curledState.rightShoulderRoll - 0.28
      };
      const rec = lerpPoseState(landPose, toState, uRec);
      rec.pelvisPitch += 0.32 * riseBell;
      rec.chestPitch += 0.24 * riseBell;
      rec.leftHipPitch += 0.28 * riseBell;
      rec.rightHipPitch += 0.28 * riseBell;
      rec.leftKneePitch += 0.34 * riseBell;
      rec.rightKneePitch += 0.34 * riseBell;
      rec.leftShoulderRoll = Math.max(rec.leftShoulderRoll, 0.42 * riseBell);
      rec.rightShoulderRoll = Math.min(rec.rightShoulderRoll, -0.42 * riseBell);
      rec.translationalSpeed = 0.0;
      rec.lateralSpeed = 0.0;
      return rec;
    }

    // Flight & Landing (elapsed in [0, landTime]) — IDENTICAL for catch & parry!
    const uFlight = smoothstep(Math.min(1, elapsed / Math.max(0.08, p.landTime)));
    const endSideState = isCatch
      ? toState
      : {
          ...curledState,
          leftShoulderRoll: curledState.leftShoulderRoll + 0.28,
          rightShoulderRoll: curledState.rightShoulderRoll - 0.28
        };

    // Parabolic pelvis elevation: takeoff -> peakPelvisY at contactTime -> curledInfo.pelvisY at landTime
    let pelvisY;
    if (elapsed <= p.contactTime) {
      const u = elapsed / Math.max(0.06, p.contactTime);
      const rise = 1 - (1 - u) * (1 - u);
      pelvisY = lerp(fromPelvisY, p.peakPelvisY, rise);
    } else {
      const u = (elapsed - p.contactTime) / Math.max(0.08, p.landTime - p.contactTime);
      pelvisY = lerp(p.peakPelvisY, curledInfo.pelvisY, u * u);
    }

    const base = lerpPoseState(fromState, endSideState, uFlight);
    const state = {
      ...base,
      pelvisOffsetY: pelvisY - standingPelvisHeight,
      pelvisOffsetX: 0,
      pelvisOffsetZ: 0,
      flatFootBlend: lerp(fromState.flatFootBlend ?? 0, 0.0, Math.min(1, uTakeoff * 1.4)),
      translationalSpeed,
      lateralSpeed
    };

    if (p.dir === 'C') {
      // Forward diving saves (CHL, CML, CLM, CLL): dive prone/forward along +Z, then roll onto preferred side
      const divePitch = p.height === 'H' ? 0.92 : (p.height === 'M' ? 1.18 : 1.38);
      state.pelvisPitch = lerp(base.pelvisPitch, divePitch, peakEnv);
      state.chestPitch = lerp(base.chestPitch, 0.16, peakEnv);
      state.pelvisRoll = lerp(fromState.pelvisRoll || 0, curledInfo.pelvisRoll, smoothstep(Math.max(0, (elapsed - p.contactTime * 0.45) / Math.max(0.12, p.landTime - p.contactTime * 0.45))));
      state.headPitch = lerp(base.headPitch, -0.78, peakEnv);

      // Extended streamlined diving legs behind during flight, folding into curled legs on landing
      state.leftHipPitch = lerp(base.leftHipPitch, -0.10, peakEnv);
      state.rightHipPitch = lerp(base.rightHipPitch, -0.18, peakEnv);
      state.leftKneePitch = lerp(base.leftKneePitch, 0.26, peakEnv);
      state.rightKneePitch = lerp(base.rightKneePitch, 0.34, peakEnv);
      state.leftHipRoll = lerp(base.leftHipRoll, 0.14, peakEnv);
      state.rightHipRoll = lerp(base.rightHipRoll, -0.14, peakEnv);

      // Both arms stretched boldly forward-overhead toward the ball
      const armPitch = p.height === 'H' ? -2.72 : (p.height === 'M' ? -2.56 : -2.36);
      state.leftShoulderPitch = lerp(base.leftShoulderPitch, armPitch, peakEnv);
      state.rightShoulderPitch = lerp(base.rightShoulderPitch, armPitch, peakEnv);
      state.leftShoulderRoll = lerp(base.leftShoulderRoll, 0.26, peakEnv);
      state.rightShoulderRoll = lerp(base.rightShoulderRoll, -0.26, peakEnv);
      state.leftShoulderYaw = lerp(base.leftShoulderYaw || 0, 0, peakEnv);
      state.rightShoulderYaw = lerp(base.rightShoulderYaw || 0, 0, peakEnv);
      state.leftElbowPitch = lerp(base.leftElbowPitch, 0.18, peakEnv);
      state.rightElbowPitch = lerp(base.rightElbowPitch, 0.18, peakEnv);
      return state;
    }

    // Lateral diving saves (L/R x M/L + LLS/RLS): dramatic full-extension horizontal/oblique flight
    const leadSide = dirSign > 0 ? 'left' : 'right';
    const trailSide = dirSign > 0 ? 'right' : 'left';
    const peakRoll = -dirSign * (p.height === 'H' ? 1.24 : (p.height === 'M' ? 1.50 : 1.54));

    state.pelvisRoll = lerp(
      lerp(fromState.pelvisRoll || 0, peakRoll, uTakeoff),
      curledInfo.pelvisRoll,
      uSettle
    );
    state.pelvisPitch = lerp(base.pelvisPitch, 0.08, peakEnv);
    state.chestPitch = lerp(base.chestPitch, 0.12, peakEnv);
    state.pelvisYaw = lerp(base.pelvisYaw || 0, -dirSign * 0.14, peakEnv);
    state.headPitch = lerp(base.headPitch, -0.58, peakEnv);
    state.headYaw = lerp(base.headYaw || 0, dirSign * 0.22, peakEnv);

    // Streamlined athletic leg extension at flight apex (bottom leg slightly tucked on Low dives)
    const lowBend = p.height === 'L' ? 0.36 : 0.0;
    state[`${leadSide}HipPitch`] = lerp(base[`${leadSide}HipPitch`], 0.12 + lowBend, peakEnv);
    state[`${leadSide}KneePitch`] = lerp(base[`${leadSide}KneePitch`], 0.26 + lowBend * 1.1, peakEnv);
    state[`${leadSide}HipRoll`] = lerp(base[`${leadSide}HipRoll`], dirSign * 0.10, peakEnv);
    state[`${trailSide}HipPitch`] = lerp(base[`${trailSide}HipPitch`], -0.10 + lowBend * 0.4, peakEnv);
    state[`${trailSide}KneePitch`] = lerp(base[`${trailSide}KneePitch`], 0.22 + lowBend * 0.6, peakEnv);
    state[`${trailSide}HipRoll`] = lerp(base[`${trailSide}HipRoll`], -dirSign * 0.16, peakEnv);

    // Full overhead reach along the dive axis with both arms extended toward the ball
    const armReachPitch = p.height === 'H' ? -2.84 : (p.height === 'M' ? -2.74 : -2.62);
    state[`${leadSide}ShoulderPitch`] = lerp(base[`${leadSide}ShoulderPitch`], armReachPitch, peakEnv);
    state[`${leadSide}ShoulderRoll`] = lerp(base[`${leadSide}ShoulderRoll`], dirSign * 0.18, peakEnv);
    state[`${leadSide}ShoulderYaw`] = lerp(base[`${leadSide}ShoulderYaw`] || 0, 0, peakEnv);
    state[`${leadSide}ElbowPitch`] = lerp(base[`${leadSide}ElbowPitch`], 0.16, peakEnv);

    state[`${trailSide}ShoulderPitch`] = lerp(base[`${trailSide}ShoulderPitch`], armReachPitch + 0.12, peakEnv);
    state[`${trailSide}ShoulderRoll`] = lerp(base[`${trailSide}ShoulderRoll`], -dirSign * 0.22, peakEnv);
    state[`${trailSide}ShoulderYaw`] = lerp(base[`${trailSide}ShoulderYaw`] || 0, dirSign * 0.26, peakEnv);
    state[`${trailSide}ElbowPitch`] = lerp(base[`${trailSide}ElbowPitch`], 0.22, peakEnv);

    return state;
  }

  /**
   * Official moving-point self-transition (PT on W / WB / J / JB): keeps the underlying gait alive
   * while smoothly raising the strong arm horizontally straight ahead along facing, holding ~3.0 s,
   * and smoothly lowering it back into the live arm swing.
   */
  #evaluateOfficialPoint(baseState, t, tr) {
    const duration = Math.max(0.6, tr.duration || 3.50);
    const rampFrac = Math.min(0.22, 0.25 / duration);
    const raise = smoothstep(Math.min(1, t / rampFrac));
    const lower = 1 - smoothstep(Math.max(0, (t - (1 - rampFrac)) / rampFrac));
    const env = raise * lower;

    const isLeftStrong = this.preferredFoot === 'left';
    const strongSide = isLeftStrong ? 'left' : 'right';
    const strongSign = isLeftStrong ? 1 : -1;

    const torsoPitch = (baseState.pelvisPitch || 0) + (baseState.chestPitch || 0);
    const torsoYaw = (baseState.pelvisYaw || 0) + (baseState.chestYaw || 0);
    const targetShoulderPitch = -Math.PI * 0.5 - torsoPitch + 0.02;
    const targetShoulderYaw = -torsoYaw;
    const targetShoulderRoll = strongSign * 0.04;
    const targetElbowPitch = 0.04;

    return {
      ...baseState,
      [`${strongSide}ShoulderPitch`]: lerp(baseState[`${strongSide}ShoulderPitch`], targetShoulderPitch, env),
      [`${strongSide}ShoulderYaw`]:   lerp(baseState[`${strongSide}ShoulderYaw`] || 0, targetShoulderYaw, env),
      [`${strongSide}ShoulderRoll`]:  lerp(baseState[`${strongSide}ShoulderRoll`], targetShoulderRoll, env),
      [`${strongSide}ElbowPitch`]:    lerp(baseState[`${strongSide}ElbowPitch`], targetElbowPitch, env)
    };
  }

  /**
   * Official emphatic "No / Play On!" self-transition (NO on RS / S / W / J): keeps the underlying
   * stance or gait alive while raising the strong forearm nearly vertical ~40 cm in front of the face
   * and waving it dramatically left and right across ~3 full oscillations via exact 2-bone wrist IK.
   */
  #evaluateOfficialWaveNo(baseState, t, tr) {
    const d = this.bodyDimensions;
    const legScale = (d.thighLength + d.shinLength) / REFERENCE_LEG_LENGTH;
    const isLeftStrong = this.preferredFoot === 'left';
    const strongSide = isLeftStrong ? 'left' : 'right';
    const strongSign = isLeftStrong ? 1 : -1;

    // 0.00..0.15 raise forearm in front of face; 0.15..0.85 wave left-right (3 cycles); 0.85..1.00 lower
    const raise = smoothstep(Math.min(1, t / 0.15));
    const lower = 1 - smoothstep(Math.max(0, (t - 0.85) / 0.15));
    const env = raise * lower;

    const uWave = Math.max(0, Math.min(1, (t - 0.14) / 0.72));
    const waveWindow = Math.sin(uWave * Math.PI); // smoothly starts and ends centered
    const waveOsc = Math.sin(uWave * TWO_PI * 2.5) * smoothstep(Math.min(1, uWave / 0.12)) * (1 - smoothstep(Math.max(0, (uWave - 0.88) / 0.12)));

    // Position the wrist at face height (~0.38–0.40 m ahead of face/chest), oscillating laterally ±0.15 m
    // with the elbow pole directed downward (-Y) so the forearm stands nearly vertical and tilts left/right!
    const faceYChest = d.chestHeight * 0.5 + d.neckLength + d.headRadius * 0.72;
    const waveAmpX = 0.155 * legScale;
    const wristX = strongSign * 0.015 * legScale + strongSign * waveAmpX * waveOsc;
    const wristY = faceYChest - 0.028 * legScale * (waveOsc * waveOsc);
    const wristZ = Math.min((d.upperArmLength + d.forearmLength) * 0.74, 0.37 * legScale);

    // Keep elbow low and lightly centered in front of the upper chest so the forearm pivots cleanly like a metronome
    const elbowPole = {
      x: strongSign * (0.14 - 0.10 * waveOsc),
      y: -0.96,
      z: 0.22
    };
    const armIK = this.#solveArmToChestTarget(d, strongSign, wristX, wristY, wristZ, false, elbowPole);

    return {
      ...baseState,
      headYaw: (baseState.headYaw || 0) - strongSign * 0.11 * waveOsc * waveWindow,
      [`${strongSide}ShoulderPitch`]: lerp(baseState[`${strongSide}ShoulderPitch`], armIK.shoulderPitch, env),
      [`${strongSide}ShoulderYaw`]:   lerp(baseState[`${strongSide}ShoulderYaw`] || 0, armIK.shoulderYaw, env),
      [`${strongSide}ShoulderRoll`]:  lerp(baseState[`${strongSide}ShoulderRoll`], armIK.shoulderRoll, env),
      [`${strongSide}ElbowPitch`]:    lerp(baseState[`${strongSide}ElbowPitch`], armIK.elbowPitch, env)
    };
  }

  /**
   * Assistant referee (linesman) right-arm flag signals on RS -> RS (3.0 s hold + 0.25 s ramps):
   *  - `officialFlagUp` (FU): straight vertical right arm raised overhead above the right shoulder (ball out).
   *  - `officialFlagCorner` (FC): straight right arm extended 45° downward & laterally right (corner kick).
   */
  #evaluateOfficialFlagSignal(baseState, t, tr) {
    const duration = Math.max(0.6, tr.duration || 3.50);
    const rampFrac = Math.min(0.22, 0.25 / duration);
    const raise = smoothstep(Math.min(1, t / rampFrac));
    const lower = 1 - smoothstep(Math.max(0, (t - (1 - rampFrac)) / rampFrac));
    const env = raise * lower;

    const torsoPitch = (baseState.pelvisPitch || 0) + (baseState.chestPitch || 0);
    const torsoYaw = (baseState.pelvisYaw || 0) + (baseState.chestYaw || 0);

    if (tr.customCurve === 'officialFlagUp') {
      const targetPitch = -Math.PI - torsoPitch + 0.04;
      return {
        ...baseState,
        rightShoulderPitch: lerp(baseState.rightShoulderPitch, targetPitch, env),
        rightShoulderYaw:   lerp(baseState.rightShoulderYaw || 0, -torsoYaw, env),
        rightShoulderRoll:  lerp(baseState.rightShoulderRoll, -0.06, env),
        rightElbowPitch:    lerp(baseState.rightElbowPitch, 0.04, env)
      };
    }

    // officialFlagCorner: right arm straight, 45° downward & laterally outward to the right
    return {
      ...baseState,
      rightShoulderPitch: lerp(baseState.rightShoulderPitch, -0.06, env),
      rightShoulderYaw:   lerp(baseState.rightShoulderYaw || 0, -torsoYaw, env),
      rightShoulderRoll:  lerp(baseState.rightShoulderRoll, -Math.PI * 0.25, env),
      rightElbowPitch:    lerp(baseState.rightElbowPitch, 0.04, env)
    };
  }

  #evaluateLeg(phi, pose) {
    const bias = pose.thighForwardBias || 0;
    const hipPitch = bias + pose.thighSwingAmplitude * Math.sin(phi);

    const swingGate = Math.max(0, Math.sin(phi + Math.PI * 0.5));
    const stanceGate = Math.max(0, Math.sin(phi - Math.PI * 0.5));
    const kneePitch =
      (pose.kneeBaseFlexion || 0) +
      pose.kneeSwingFlexion * Math.pow(swingGate, 1.35) +
      pose.kneeStanceFlexion * Math.pow(stanceGate, 1.5);

    const pushOff = Math.max(0, Math.sin(phi - Math.PI * 0.85));
    const anklePitch = -pose.anklePushOffAmplitude * Math.pow(pushOff, 2);

    return { hipPitch, kneePitch, anklePitch };
  }
}
