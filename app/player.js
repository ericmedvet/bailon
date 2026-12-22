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

  update(dt, input, hasBall, ball = null) {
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
        if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, pend)) {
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
          this.#executePossessionKick(currentPose);
          this.chargeAction = null;
          this.chargeMode = null;
          this.chargeLevel = 0;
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
              if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, snapshot)) {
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
              if (this.#executeFirstTouchKick(currentPose, ball, ballProx.worldPos, snapshot)) {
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

  #computeKickParams(action, charge, lockedHeading, aimAngleRad, loftFactor, loftLabel) {
    const m = this.mannequin;
    const pCfg = Config.player;
    const isShoot = action === 'shoot';

    let kickSpeedKey;
    let totalSpeed;
    if (isShoot) {
      kickSpeedKey = charge >= 0.45 ? 'H' : 'M';
      const maxTable = pCfg.shootMaxSpeedByStrength || [18.0, 20.5, 23.0, 25.5, 28.0];
      const maxShoot = maxTable[Math.max(0, Math.min(maxTable.length - 1, m.strength - 1))] ?? 23.0;
      totalSpeed = lerp(pCfg.shootMinSpeed ?? 10.0, maxShoot, charge);
    } else {
      kickSpeedKey = charge >= 0.60 ? 'M' : 'L';
      totalSpeed = lerp(pCfg.passMinSpeed ?? 6.5, pCfg.passMaxSpeed ?? 15.5, charge);
    }

    const minElevDeg = isShoot ? 6 : 0;
    const maxElevDeg = isShoot ? 30 : 34;
    const elevDeg = lerp(minElevDeg, maxElevDeg, loftFactor * (0.35 + 0.65 * charge));
    const elevRad = (elevDeg * Math.PI) / 180;

    const launchHeading = lockedHeading + aimAngleRad;
    const horizSpeed = totalSpeed * Math.cos(elevRad);
    const vy = totalSpeed * Math.sin(elevRad);
    const vx = Math.sin(launchHeading) * horizSpeed;
    const vz = Math.cos(launchHeading) * horizSpeed;

    return {
      isShoot,
      kickSpeedKey,
      totalSpeed,
      freeLaunchVelocity: { x: vx, y: vy, z: vz },
      variant: kickSpeedKey === 'H' ? 'KPo' : kickSpeedKey === 'M' ? 'KS' : 'KPa',
      powerPct: Math.round(charge * 100),
      angleDeg: Math.round((aimAngleRad * 180) / Math.PI),
      loft: loftLabel
    };
  }

  #executePossessionKick(currentPose) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const charge = Math.max(0.08, this.chargeLevel);

    const targetPoseMap = {
      standingBall: 'standing',
      walkingBall: 'walking',
      runningBall: 'running'
    };
    const targetPose = targetPoseMap[currentPose];
    if (!targetPose || !ctrl.canTransitionTo(targetPose)) return false;

    const params = this.#computeKickParams(
      this.chargeAction,
      charge,
      this.lockedHeading,
      this.aimAngleRad,
      this.loftFactor,
      this.loftLabel
    );

    ctrl.requestPose(targetPose, {
      kickSpeed: params.kickSpeedKey,
      kickAction: params.isShoot ? 'shoot' : 'pass',
      isMaxPowerShot: params.isShoot && params.powerPct >= 100,
      angleRad: this.aimAngleRad,
      freeLaunchVelocity: params.freeLaunchVelocity
    });

    this.lastKickSummary = {
      action: params.isShoot ? 'SHOOT (B)' : 'PASS (A)',
      variant: params.variant,
      powerPct: params.powerPct,
      speed: Number(params.totalSpeed.toFixed(1)),
      angleDeg: params.angleDeg,
      loft: params.loft
    };
    return true;
  }

  #executeFirstTouchKick(currentPose, ball, ballWorldPos, snap) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    if (!ball || !ctrl.canTransitionTo(currentPose)) return false;

    const params = this.#computeKickParams(
      snap.action,
      snap.charge,
      snap.lockedHeading,
      snap.aimAngleRad,
      snap.loftFactor,
      snap.loftLabel
    );

    const started = ctrl.requestPose(currentPose, {
      kickSpeed: params.kickSpeedKey,
      kickAction: params.isShoot ? 'shoot' : 'pass',
      isMaxPowerShot: params.isShoot && params.powerPct >= 100,
      angleRad: snap.aimAngleRad,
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
      loft: params.loft
    };
    return true;
  }
}
