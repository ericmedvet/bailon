import { TWO_PI, lerp } from './math.js';
import { Config } from './config.js';

function wrapPlayerAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Player gameplay controller wrapping a Mannequin:
 * translates an InputProvider state (8-way direction + A Pass / B Shoot / C Sprint)
 * into locomotion, heading steering, stamina management, and charge-and-aim kicks
 * releasing the ball into real free-physics trajectories.
 */
export class PlayerController {
  constructor(mannequin) {
    this.mannequin = mannequin;
    this.stamina = 1.0;       // 0..1
    this.isExhausted = false;

    this.chargeAction = null; // null | 'pass' | 'shoot'
    this.chargeLevel = 0.0;   // 0..1
    this.lockedHeading = 0;
    this.aimAngleRad = 0;
    this.loftFactor = 0;      // 0 = low (concorde), 0.5 = mid (neutral), 1 = high (discorde)
    this.loftLabel = 'MID';
    this.lastKickSummary = null;
  }

  reset() {
    this.stamina = 1.0;
    this.isExhausted = false;
    this.chargeAction = null;
    this.chargeLevel = 0.0;
    this.lockedHeading = this.mannequin.heading;
    this.aimAngleRad = 0;
    this.loftFactor = 0.25;
    this.loftLabel = 'LOW';
    this.lastKickSummary = null;
  }

  update(dt, input, hasBall) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const pCfg = Config.player;

    const currentPose = ctrl.currentPose;
    const activePoseName = ctrl.transition ? ctrl.transition.toPose : currentPose;
    const isGrounded = activePoseName === 'groundBack' || activePoseName === 'groundFront';
    const isRunning = activePoseName === 'running' || activePoseName === 'runningBall';
    const isWalking = activePoseName === 'walking' || activePoseName === 'walkingBall';
    const isReleasing = ctrl.transition && (
      ctrl.transition.customCurve === 'releaseBall' ||
      ctrl.transition.customCurve === 'firstTouchKick' ||
      ctrl.transition.customCurve === 'firstTouchRunKick'
    );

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

    // 2. Kick / Pass charge & aim state machine (while in possession)
    if (!hasBall || isGrounded || isReleasing) {
      this.chargeAction = null;
      this.chargeLevel = 0;
    } else {
      const wantsPass = Boolean(input.pass);
      const wantsShoot = Boolean(input.shoot);

      if (!this.chargeAction) {
        if (wantsPass || wantsShoot) {
          this.chargeAction = wantsShoot ? 'shoot' : 'pass';
          this.chargeLevel = 0;
          this.lockedHeading = m.heading;
          this.aimAngleRad = 0;
          this.loftFactor = 0.0;
          this.loftLabel = 'LOW';
        }
      }

      if (this.chargeAction) {
        const stillHolding = this.chargeAction === 'pass' ? wantsPass : wantsShoot;
        this.#updateChargeAim(input);

        if (stillHolding) {
          const chargeDur = Math.max(0.15, pCfg.kickChargeDuration ?? 0.75);
          this.chargeLevel = Math.min(1.0, this.chargeLevel + dt / chargeDur);
          // Lock mannequin heading while charging A or B (directional input steers kick aim & loft)
          m.heading = this.lockedHeading;
        } else {
          // Released A or B -> execute kick transition and launch real free ball!
          this.#executeChargedKick(currentPose);
          this.chargeAction = null;
          this.chargeLevel = 0;
          return;
        }
      }
    }

    // 3. Locomotion & Steering
    if (isGrounded) {
      if (!ctrl.isTransitioning() && (input.hasMove || input.sprint)) {
        if (currentPose === 'groundFront' && input.sprint && !this.isExhausted && ctrl.canTransitionTo('running')) {
          ctrl.requestPose('running');
        } else if (ctrl.canTransitionTo('standing')) {
          ctrl.requestPose('standing');
        }
      }
      return;
    }

    if (isReleasing) return;

    // While charging a kick, keep current heading & gait (do not turn mannequin with aim stick)
    if (this.chargeAction) {
      if (this.isExhausted && isRunning && !ctrl.isTransitioning()) {
        const fallback = hasBall ? 'walkingBall' : 'walking';
        if (ctrl.canTransitionTo(fallback)) ctrl.requestPose(fallback);
      }
      return;
    }

    if (input.hasMove) {
      const targetHeading = Math.atan2(input.moveX, input.moveZ);
      const diff = wrapPlayerAngle(targetHeading - m.heading);
      const turnRate = isRunning
        ? (pCfg.turnRateRun ?? 6.2)
        : isWalking
          ? (pCfg.turnRateWalk ?? 9.2)
          : (pCfg.turnRateStand ?? 10.5);
      const turnStep = Math.sign(diff) * Math.min(Math.abs(diff), turnRate * dt);
      m.heading += turnStep;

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
    // forward = (sin h, cos h), left = (cos h, -sin h) [positive yaw rotates CCW toward +X from +Z]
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

  #executeChargedKick(currentPose) {
    const m = this.mannequin;
    const ctrl = m.poseController;
    const pCfg = Config.player;
    const charge = Math.max(0.08, this.chargeLevel);
    const isShoot = this.chargeAction === 'shoot';

    // Map current ball pose to natural follow-through pose
    const targetPoseMap = {
      standingBall: 'standing',
      walkingBall: 'walking',
      runningBall: 'running'
    };
    const targetPose = targetPoseMap[currentPose];
    if (!targetPose || !ctrl.canTransitionTo(targetPose)) return;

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

    // Launch elevation angle from loftFactor (0 = low driven, 0.5 = medium, 1.0 = high lob)
    const minElevDeg = isShoot ? 6 : 0;
    const maxElevDeg = isShoot ? 30 : 34;
    const elevDeg = lerp(minElevDeg, maxElevDeg, this.loftFactor * (0.35 + 0.65 * charge));
    const elevRad = (elevDeg * Math.PI) / 180;

    const launchHeading = this.lockedHeading + this.aimAngleRad;
    const horizSpeed = totalSpeed * Math.cos(elevRad);
    const vy = totalSpeed * Math.sin(elevRad);
    const vx = Math.sin(launchHeading) * horizSpeed;
    const vz = Math.cos(launchHeading) * horizSpeed;

    ctrl.requestPose(targetPose, {
      kickSpeed: kickSpeedKey,
      angleRad: this.aimAngleRad,
      freeLaunchVelocity: { x: vx, y: vy, z: vz }
    });

    this.lastKickSummary = {
      action: isShoot ? 'SHOOT (B)' : 'PASS (A)',
      variant: kickSpeedKey === 'H' ? 'KPo' : kickSpeedKey === 'M' ? 'KS' : 'KPa',
      powerPct: Math.round(charge * 100),
      speed: Number(totalSpeed.toFixed(1)),
      angleDeg: Math.round((this.aimAngleRad * 180) / Math.PI),
      loft: this.loftLabel
    };
  }
}
