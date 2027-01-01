import { Config } from './config.js';

/**
 * Ordered categories for high-impact runtime-configurable parameters exposed in the Parameters UI tab.
 */
export const PARAM_CATEGORIES = [
  { id: 'ballPhysics', label: 'Ball Physics',            description: 'Free-ball aerodynamics, gravity, bounce, and turf rolling.' },
  { id: 'locomotion',  label: 'Locomotion & Stamina',    description: 'Walk/sprint base speeds, steering turn rates, and stamina recovery.' },
  { id: 'kicks',       label: 'Kicks & First Touch',     description: 'Charge timing, aim cone, pass/shot speed curves, and first-touch reach.' },
  { id: 'collisions',   label: 'Collisions & Control',    description: 'Body-body knockback, fall thresholds, and ball capture/rebound rules.' },
  { id: 'offballAgent', label: 'Offball Agent',           description: 'Offball-agent-mover arrival hysteresis, sprint distance, and turn thresholds.' },
  { id: 'cpuGamer',     label: 'CPU Gamer',               description: 'CPU gamer intent/actuator frequencies, HOLD passing/evasion, and PRESS switching.' },
  { id: 'formations',   label: 'Formations',              description: 'Elastic tactical shape rules shared across all team formations.' },
  { id: 'matchRules',   label: 'Match Rules',             description: 'Stoppage drift delays and restart rules for goals, out-of-bounds, and fouls.' },
  { id: 'goalkeeper',   label: 'Goalkeeper',              description: 'Goalkeeper diving reach, reaction timing, and global quality scaling.' },
  { id: 'audio',               label: 'Audio',                   description: '3D camera-distance attenuation curve and spatial loudness bounds.' },
  { id: 'hud',                 label: 'HUD',                     description: 'On-screen and player-anchored placement for gameplay meters.' },
  { id: 'mannequinGeometrics', label: 'Mannequin Geometrics',    description: 'Parametric mannequin proportion rules shared across all actors.' },
  { id: 'visual',              label: 'Visual & Pitch',          description: 'Pitch grid overlay, shadow rendering, and camera lens FOV.' }
];

const HUD_BAR_POSITION_OPTIONS = [
  { value: 'bottom', label: 'Screen Bottom' },
  { value: 'above',  label: 'Above Player' },
  { value: 'below',  label: 'Below Player' }
];

const ON_OFF_OPTIONS = [
  { value: 'on',  label: 'On' },
  { value: 'off', label: 'Off' }
];

/**
 * Single authoritative catalog of the project's most impactful configurable parameters.
 * Each entry explicitly defines:
 *   - Role description (comment + `description`),
 *   - Default value (`default`),
 *   - Domain: numeric `{ min, max, step, unit }` or categorical `{ options }`,
 *   - Live `apply(value, runtime)` binding into `Config` and active subsystems.
 */
export const CONFIGURABLE_PARAMS = [
  // ===========================================================================
  // 1. BALL PHYSICS
  // ===========================================================================

  // Vertical gravitational acceleration affecting airborne balls and cannon-es world bodies.
  {
    id: 'physics.gravity',
    category: 'ballPhysics',
    label: 'Gravity',
    description: 'Vertical gravitational acceleration affecting airborne ball arcs and physics bodies.',
    type: 'number',
    default: -9.81,
    min: -16.0,
    max: -4.0,
    step: 0.1,
    unit: 'm/s²',
    apply(v, rt) {
      Config.physics.gravity = v;
      if (rt?.physicsWorld?.world) {
        rt.physicsWorld.world.gravity.set(0, v, 0);
      }
    }
  },
  // Exponential air drag decelerating airborne free balls.
  {
    id: 'ball.airDrag',
    category: 'ballPhysics',
    label: 'Air Drag',
    description: 'Exponential aerodynamic drag rate slowing airborne free balls.',
    type: 'number',
    default: 0.40,
    min: 0.00,
    max: 1.50,
    step: 0.05,
    unit: '1/s',
    apply(v) { Config.ball.freePhysics.airDrag = v; }
  },
  // Vertical restitution coefficient when a free ball bounces off the turf.
  {
    id: 'ball.groundRestitution',
    category: 'ballPhysics',
    label: 'Turf Bounce Restitution',
    description: 'Fraction of vertical speed preserved when a free ball bounces on grass.',
    type: 'number',
    default: 0.62,
    min: 0.10,
    max: 0.95,
    step: 0.02,
    unit: null,
    apply(v) { Config.ball.freePhysics.groundRestitution = v; }
  },
  // Horizontal speed retention factor applied on each turf bounce.
  {
    id: 'ball.groundBounceFriction',
    category: 'ballPhysics',
    label: 'Bounce Speed Retention',
    description: 'Fraction of horizontal speed retained each time the ball bounces on turf.',
    type: 'number',
    default: 0.84,
    min: 0.50,
    max: 1.00,
    step: 0.02,
    unit: null,
    apply(v) { Config.ball.freePhysics.groundBounceFriction = v; }
  },
  // Linear grass rolling deceleration slowing ground balls to rest.
  {
    id: 'ball.rollingFriction',
    category: 'ballPhysics',
    label: 'Turf Rolling Friction',
    description: 'Linear deceleration slowing a rolling ball on the pitch surface.',
    type: 'number',
    default: 8.0,
    min: 0.5,
    max: 14.0,
    step: 0.1,
    unit: 'm/s²',
    apply(v) { Config.ball.freePhysics.rollingFriction = v; }
  },
  // Restitution factor on invisible perimeter walls in test sandboxes.
  {
    id: 'ball.wallRestitution',
    category: 'ballPhysics',
    label: 'Perimeter Wall Restitution',
    description: 'Bounce elasticity when a free ball rebounds off the invisible pitch boundary.',
    type: 'number',
    default: 0.68,
    min: 0.10,
    max: 1.00,
    step: 0.02,
    unit: null,
    apply(v) { Config.ball.freePhysics.wallRestitution = v; }
  },

  // ===========================================================================
  // 2. LOCOMOTION & STAMINA
  // ===========================================================================

  // Base translational walking speed for both W and Wb poses (independent of Speed rating).
  {
    id: 'poses.walkSpeed',
    category: 'locomotion',
    label: 'Walk Speed (W / Wb)',
    description: 'Base translational speed when walking with or without the ball.',
    type: 'number',
    default: 1.56,
    min: 0.80,
    max: 3.00,
    step: 0.04,
    unit: 'm/s',
    apply(v) {
      Config.poses.walking.translationalSpeed = v;
      Config.poses.walkingBall.translationalSpeed = v;
    }
  },
  // Base translational jogging speed for both J and Jb poses (independent of Speed rating).
  {
    id: 'poses.jogSpeed',
    category: 'locomotion',
    label: 'Jog Speed (J / Jb)',
    description: 'Base translational speed when jogging with or without the ball (uniform across Speed stars).',
    type: 'number',
    default: 4.0,
    min: 2.00,
    max: 6.00,
    step: 0.05,
    unit: 'm/s',
    apply(v) {
      Config.poses.jogging.translationalSpeed = v;
      Config.poses.joggingBall.translationalSpeed = v;
    }
  },
  // Base 3-star sprint translational speed without ball (R), further scaled by player Speed stars.
  {
    id: 'poses.runSpeed',
    category: 'locomotion',
    label: 'Sprint Speed (R, 3★)',
    description: 'Baseline sprint speed without the ball for a 3-star Speed player.',
    type: 'number',
    default: 6.8,
    min: 4.00,
    max: 10.00,
    step: 0.05,
    unit: 'm/s',
    apply(v) { Config.poses.running.translationalSpeed = v; }
  },
  // Base 3-star dribbling sprint speed with ball (Rb), further scaled by player Speed stars.
  {
    id: 'poses.runBallSpeed',
    category: 'locomotion',
    label: 'Dribble Sprint Speed (Rb, 3★)',
    description: 'Baseline sprint speed while dribbling the ball for a 3-star Speed player.',
    type: 'number',
    default: 5.5,
    min: 3.00,
    max: 8.50,
    step: 0.05,
    unit: 'm/s',
    apply(v) { Config.poses.runningBall.translationalSpeed = v; }
  },
  // Maximum angular turn rate at 5★ Agility while standing without the ball (S).
  {
    id: 'player.turnRateStandMax',
    category: 'locomotion',
    label: 'Stand Turn Rate (5★, No Ball)',
    description: 'Reference 5★ Agility angular turn rate while standing without the ball (S; also governs S->* launch transitions).',
    type: 'number',
    default: 18.0,
    min: 6.0,
    max: 26.0,
    step: 0.5,
    unit: 'rad/s',
    apply(v) { Config.player.turnRateStandMax = v; }
  },
  // Maximum angular turn rate at 5★ Agility in GK ready stances (GKS/GKL/GKR/GKF/GKB) — midway between W and S.
  {
    id: 'player.turnRateGkMax',
    category: 'locomotion',
    label: 'GK Ready Turn Rate (5★)',
    description: 'Reference 5★ Agility angular turn rate in goalkeeper ready stances (GKS/GKL/GKR/GKF/GKB) — midway between W and S.',
    type: 'number',
    default: 13.25,
    min: 6.0,
    max: 24.0,
    step: 0.25,
    unit: 'rad/s',
    apply(v) { Config.player.turnRateGkMax = v; }
  },
  // Maximum angular turn rate at 5★ Agility while walking without the ball (W).
  {
    id: 'player.turnRateWalkMax',
    category: 'locomotion',
    label: 'Walk Turn Rate (5★, No Ball)',
    description: 'Reference 5★ Agility angular turn rate while walking without the ball (W).',
    type: 'number',
    default: 8.5,
    min: 3.0,
    max: 16.0,
    step: 0.25,
    unit: 'rad/s',
    apply(v) { Config.player.turnRateWalkMax = v; }
  },
  // Maximum angular turn rate at 5★ Agility while jogging without the ball (J).
  {
    id: 'player.turnRateJogMax',
    category: 'locomotion',
    label: 'Jog Turn Rate (5★, No Ball)',
    description: 'Reference 5★ Agility angular turn rate while jogging without the ball (J).',
    type: 'number',
    default: 5.0,
    min: 1.5,
    max: 10.0,
    step: 0.1,
    unit: 'rad/s',
    apply(v) { Config.player.turnRateJogMax = v; }
  },
  // Maximum angular turn rate at 5★ Agility while sprinting without the ball (R).
  {
    id: 'player.turnRateRunMax',
    category: 'locomotion',
    label: 'Sprint Turn Rate (5★, No Ball)',
    description: 'Reference 5★ Agility angular turn rate while sprinting without the ball (R).',
    type: 'number',
    default: 2.1,
    min: 1.0,
    max: 8.0,
    step: 0.1,
    unit: 'rad/s',
    apply(v) { Config.player.turnRateRunMax = v; }
  },
  // Stick tilt percentage above which movement selects Jogging (J/Jb) instead of Walking (W/Wb).
  {
    id: 'player.stickJogThreshold',
    category: 'locomotion',
    label: 'Stick Jog Threshold',
    description: 'Stick inclination percentage above which movement switches from Walk (W) to Jog (J).',
    type: 'number',
    default: 80,
    min: 45,
    max: 95,
    step: 5,
    unit: '%',
    apply(v) { Config.player.stickJogThreshold = v / 100; }
  },
  // Turn-rate multiplier for a 1★ Agility player without the ball (linear scaling from 1★ to 5★ = 1.0×).
  {
    id: 'player.agilityTurnMinFactorNoBall',
    category: 'locomotion',
    label: 'Agility Min Turn Factor (1★, No Ball)',
    description: 'Turn-rate multiplier for 1★ Agility without the ball relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.60,
    min: 0.20,
    max: 0.95,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.agilityTurnMinFactorNoBall = v; }
  },
  // Turn-rate multiplier for a 1★ Agility player in ball possession (linear scaling from 1★ to 5★ = 1.0×).
  {
    id: 'player.agilityTurnMinFactorBall',
    category: 'locomotion',
    label: 'Agility Min Turn Factor (1★, Ball)',
    description: 'Turn-rate multiplier for 1★ Agility in ball possession relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.40,
    min: 0.20,
    max: 0.95,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.agilityTurnMinFactorBall = v; }
  },
  // Per-gait turn-rate multipliers applied in ball possession (Sb/SJb, Wb, Jb, Rb).
  {
    id: 'player.ballPossessionTurnFactorStand',
    category: 'locomotion',
    label: 'Stand Ball Turn Factor',
    description: 'Turn-rate multiplier applied whenever standing in ball possession (Sb, SJb).',
    type: 'number',
    default: 0.78,
    min: 0.30,
    max: 1.00,
    step: 0.02,
    unit: '×',
    apply(v) { Config.player.ballPossessionTurnFactorStand = v; }
  },
  {
    id: 'player.ballPossessionTurnFactorWalk',
    category: 'locomotion',
    label: 'Walk Ball Turn Factor',
    description: 'Turn-rate multiplier applied whenever walking in ball possession (Wb).',
    type: 'number',
    default: 0.78,
    min: 0.30,
    max: 1.00,
    step: 0.02,
    unit: '×',
    apply(v) { Config.player.ballPossessionTurnFactorWalk = v; }
  },
  {
    id: 'player.ballPossessionTurnFactorJog',
    category: 'locomotion',
    label: 'Jog Ball Turn Factor',
    description: 'Turn-rate multiplier applied whenever jogging in ball possession (Jb).',
    type: 'number',
    default: 0.56,
    min: 0.30,
    max: 1.00,
    step: 0.02,
    unit: '×',
    apply(v) { Config.player.ballPossessionTurnFactorJog = v; }
  },
  {
    id: 'player.ballPossessionTurnFactorRun',
    category: 'locomotion',
    label: 'Sprint Ball Turn Factor',
    description: 'Turn-rate multiplier applied whenever sprinting in ball possession (Rb).',
    type: 'number',
    default: 0.78,
    min: 0.30,
    max: 1.00,
    step: 0.02,
    unit: '×',
    apply(v) { Config.player.ballPossessionTurnFactorRun = v; }
  },
  // Continuous sprint duration (100% -> 0% stamina) for a 5★ Stamina player (interpolates linearly from 1★).
  {
    id: 'player.staminaSprintMaxSec',
    category: 'locomotion',
    label: 'Sprint Duration (5★ Stamina)',
    description: 'Continuous sprint duration from full to empty stamina for a 5-star Stamina player.',
    type: 'number',
    default: 20.0,
    min: 8.0,
    max: 40.0,
    step: 1.0,
    unit: 's',
    apply(v) {
      Config.player.staminaSprintMaxSec = v;
      const lo = Math.min(Config.player.staminaSprintMinSec ?? 6.0, v);
      const hi = Math.max(Config.player.staminaSprintMinSec ?? 6.0, v);
      Config.player.staminaDrainSeconds = [0, 1, 2, 3, 4].map((i) => lo + (i / 4) * (hi - lo));
    }
  },
  // Continuous sprint duration (100% -> 0% stamina) for a 1★ Stamina player (interpolates linearly to 5★).
  {
    id: 'player.staminaSprintMinSec',
    category: 'locomotion',
    label: 'Sprint Duration (1★ Stamina)',
    description: 'Continuous sprint duration from full to empty stamina for a 1-star Stamina player.',
    type: 'number',
    default: 6.0,
    min: 2.0,
    max: 20.0,
    step: 0.5,
    unit: 's',
    apply(v) {
      Config.player.staminaSprintMinSec = v;
      const lo = Math.min(v, Config.player.staminaSprintMaxSec ?? 20.0);
      const hi = Math.max(v, Config.player.staminaSprintMaxSec ?? 20.0);
      Config.player.staminaDrainSeconds = [0, 1, 2, 3, 4].map((i) => lo + (i / 4) * (hi - lo));
    }
  },
  // Percentage of stamina recovered per second while standing still.
  {
    id: 'player.staminaRecoverStandRate',
    category: 'locomotion',
    label: 'Stamina Recovery (Stand)',
    description: 'Stamina recharge rate per second while standing still.',
    type: 'number',
    default: 24,
    min: 5,
    max: 60,
    step: 1,
    unit: '%/s',
    apply(v) { Config.player.staminaRecoverStandRate = v / 100; }
  },
  // Percentage of stamina recovered per second while walking.
  {
    id: 'player.staminaRecoverWalkRate',
    category: 'locomotion',
    label: 'Stamina Recovery (Walk)',
    description: 'Stamina recharge rate per second while walking.',
    type: 'number',
    default: 14,
    min: 2,
    max: 40,
    step: 1,
    unit: '%/s',
    apply(v) { Config.player.staminaRecoverWalkRate = v / 100; }
  },
  // Percentage of stamina changed per second while jogging (J / Jb); 0%/s neither drains nor recovers.
  {
    id: 'player.staminaRecoverJogRate',
    category: 'locomotion',
    label: 'Stamina Change (Jog J/Jb)',
    description: 'Stamina change rate per second while jogging (J / Jb); 0%/s neither drains nor recovers.',
    type: 'number',
    default: 0,
    min: -10,
    max: 20,
    step: 1,
    unit: '%/s',
    apply(v) { Config.player.staminaRecoverJogRate = v / 100; }
  },
  // Minimum stamina percentage required after exhaustion before sprinting is re-enabled.
  {
    id: 'player.staminaExhaustedThreshold',
    category: 'locomotion',
    label: 'Exhaustion Recovery Gate',
    description: 'Stamina level required after emptying before sprint can resume.',
    type: 'number',
    default: 18,
    min: 5,
    max: 50,
    step: 1,
    unit: '%',
    apply(v) { Config.player.staminaExhaustedThreshold = v / 100; }
  },
  // Heading error above which a player jogging/sprinting (J/Jb/R/Rb) automatically brakes to S/Sb before pivoting rapidly.
  {
    id: 'player.reverseStopAngleDeg',
    category: 'locomotion',
    label: 'Reverse Stop-Pivot Angle',
    description: 'Stick reversal angle above which J/Jb/R/Rb automatically brakes to S/Sb before relaunching with fast standing pivot (human, CPU & offball).',
    type: 'number',
    default: 120,
    min: 75,
    max: 170,
    step: 5,
    unit: '°',
    apply(v) { Config.player.reverseStopAngleDeg = v; }
  },

  // ===========================================================================
  // 3. KICKS & FIRST TOUCH
  // ===========================================================================

  // Hold time required to fill the pass/shoot power bar from 0% to 100%.
  {
    id: 'player.kickChargeDuration',
    category: 'kicks',
    label: 'Full Charge Time',
    description: 'Seconds holding Pass (A) or Shoot (B) to reach 100% power.',
    type: 'number',
    default: 0.25,
    min: 0.15,
    max: 1.20,
    step: 0.025,
    unit: 's',
    apply(v) { Config.player.kickChargeDuration = v; }
  },
  // Maximum left/right aiming deflection relative to locked player heading during kick charge.
  {
    id: 'player.maxKickAimAngleDeg',
    category: 'kicks',
    label: 'Max Kick Aim Deflection',
    description: 'Maximum left/right angular deflection while aiming a charged pass or shot.',
    type: 'number',
    default: 45,
    min: 15,
    max: 75,
    step: 5,
    unit: '°',
    apply(v) { Config.player.maxKickAimAngleDeg = v; }
  },
  // Launch speed of a minimum-charge tap pass.
  {
    id: 'player.passMinSpeed',
    category: 'kicks',
    label: 'Pass Min Speed',
    description: 'Initial ball speed for a quick tap pass (A).',
    type: 'number',
    default: 8.0,
    min: 3.0,
    max: 14.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) { Config.player.passMinSpeed = v; }
  },
  // Launch speed of a 100%-charged low ground pass (A).
  {
    id: 'player.passMaxSpeed',
    category: 'kicks',
    label: 'Pass Max Speed (Low)',
    description: 'Initial ball speed for a fully charged low ground pass (A).',
    type: 'number',
    default: 25.0,
    min: 14.0,
    max: 38.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) { Config.player.passMaxSpeed = v; }
  },
  // Launch speed of a 100%-charged high lofted pass (A), blended smoothly by loftFactor.
  {
    id: 'player.passMaxSpeedHigh',
    category: 'kicks',
    label: 'Pass Max Speed (High)',
    description: 'Initial ball speed for a fully charged high lofted pass (A), blended smoothly by loft angle.',
    type: 'number',
    default: 44.0,
    min: 20.0,
    max: 55.0,
    step: 1.0,
    unit: 'm/s',
    apply(v) { Config.player.passMaxSpeedHigh = v; }
  },
  // Launch speed of a minimum-charge tap shot.
  {
    id: 'player.shootMinSpeed',
    category: 'kicks',
    label: 'Shot Min Speed',
    description: 'Initial ball speed for a quick tap shot (B).',
    type: 'number',
    default: 10.0,
    min: 5.0,
    max: 18.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) { Config.player.shootMinSpeed = v; }
  },
  // 3-star maximum shot speed; shifts the entire 1★–5★ Strength curve preserving ±2.5 m/s per star.
  {
    id: 'player.shootMaxSpeedBase',
    category: 'kicks',
    label: 'Shot Max Speed (3★ Strength)',
    description: 'Full-charge shot speed for 3★ Strength (shifts the 1★–5★ Strength curve uniformly).',
    type: 'number',
    default: 40.0,
    min: 18.0,
    max: 50.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) {
      const spread = 2.5;
      Config.player.shootMaxSpeedByStrength = [
        Math.max(8, v - 2 * spread),
        Math.max(9, v - spread),
        v,
        v + spread,
        v + 2 * spread
      ];
    }
  },
  // Maximum angular half-cone around stick direction within which Pass (A) snaps toward a teammate.
  {
    id: 'player.passAssistConeDeg',
    category: 'kicks',
    label: 'Pass Assist Cone',
    description: 'Max angular offset from stick direction to snap Pass (A) toward a teammate (0° = manual).',
    type: 'number',
    default: 40,
    min: 0,
    max: 60,
    step: 5,
    unit: '°',
    apply(v) { Config.player.passAssistConeDeg = v; }
  },
  // Maximum angular offset outside the opponent goal mouth within which Shoot (B) pulls toward the frame.
  {
    id: 'player.shotAssistConeDeg',
    category: 'kicks',
    label: 'Shot Assist Cone',
    description: 'Max angular offset outside the goal posts to pull Shoot (B) back on target (0° = manual).',
    type: 'number',
    default: 40,
    min: 0,
    max: 60,
    step: 5,
    unit: '°',
    apply(v) { Config.player.shotAssistConeDeg = v; }
  },
  // Deterministic aim-assist interpolation weight toward the optimal target for a 5★ Technique player.
  {
    id: 'player.aimAssistMaxFix5s',
    category: 'kicks',
    label: 'Aim Assist Max Fix (5★)',
    description: 'Interpolation weight toward the ideal pass/shot direction at 5★ Technique (1.0 = exact snap).',
    type: 'number',
    default: 0.95,
    min: 0.50,
    max: 1.00,
    step: 0.05,
    unit: null,
    apply(v) { Config.player.aimAssistMaxFix5s = v; }
  },
  // Aim-assist multiplier for a 1★ Technique player relative to 5★ (linear scaling 1★..5★ -> min..1.0×).
  {
    id: 'player.aimAssistMinFactor1s',
    category: 'kicks',
    label: 'Aim Assist Min Factor (1★)',
    description: 'Aim-assist multiplier at 1★ Technique relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.40,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.aimAssistMinFactor1s = v; }
  },
  // Deterministic pass-power assist interpolation weight toward ideal teammate speed at 5★ Technique.
  {
    id: 'player.passPowerAssistMaxFix5s',
    category: 'kicks',
    label: 'Power Assist Max Fix (5★)',
    description: 'Interpolation weight toward the ideal pass speed for the targeted teammate at 5★ Technique.',
    type: 'number',
    default: 0.85,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: null,
    apply(v) { Config.player.passPowerAssistMaxFix5s = v; }
  },
  // Pass-power assist multiplier for a 1★ Technique player relative to 5★ (linear scaling 1★..5★ -> min..1.0×).
  {
    id: 'player.passPowerAssistMinFactor1s',
    category: 'kicks',
    label: 'Power Assist Min Factor (1★)',
    description: 'Pass-power assist multiplier at 1★ Technique relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.40,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.passPowerAssistMinFactor1s = v; }
  },
  // Deterministic shot-elevation assist interpolation weight toward under-crossbar angle at 5★ Technique.
  {
    id: 'player.shotElevAssistMaxFix5s',
    category: 'kicks',
    label: 'Shot Elev Assist Max Fix (5★)',
    description: 'Interpolation weight pulling over-crossbar shots down into the goal frame at 5★ Technique.',
    type: 'number',
    default: 0.90,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: null,
    apply(v) { Config.player.shotElevAssistMaxFix5s = v; }
  },
  // Shot-elevation assist multiplier for a 1★ Technique player relative to 5★ (linear scaling 1★..5★ -> min..1.0×).
  {
    id: 'player.shotElevAssistMinFactor1s',
    category: 'kicks',
    label: 'Shot Elev Assist Min Factor (1★)',
    description: 'Shot-elevation assist multiplier at 1★ Technique relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.40,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.shotElevAssistMinFactor1s = v; }
  },
  // Maximum launch angle bend (deg) for inside-foot passes at 5★ Technique (outside-foot is 0.5x).
  {
    id: 'player.passCurveMaxAngleDeg',
    category: 'kicks',
    label: 'Pass Curve Max Angle (5★)',
    description: 'Maximum launch angle offset (deg) for automatic inside-foot pass curl at 5★ Technique (outside-foot is half).',
    type: 'number',
    default: 30,
    min: 0,
    max: 45,
    step: 1,
    unit: '°',
    apply(v) { Config.player.passCurveMaxAngleDeg = v; }
  },
  // 1★ Technique multiplier for automatic pass curl relative to 5★ (linear scaling 1★..5★ -> min..1.0x).
  {
    id: 'player.passCurveMinTechFactor',
    category: 'kicks',
    label: 'Pass Curve Min Factor (1★)',
    description: 'Pass curve multiplier at 1★ Technique relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.30,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.passCurveMinTechFactor = v; }
  },
  // Natural pass exit speed (m/s) below which automatic pass curl is zero.
  {
    id: 'player.passCurveMinSpeed',
    category: 'kicks',
    label: 'Pass Curve Min Speed',
    description: 'Natural pass exit speed below which automatic curve is 0; ramps linearly to max speed.',
    type: 'number',
    default: 14.0,
    min: 8.0,
    max: 30.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) { Config.player.passCurveMinSpeed = v; }
  },
  // Maximum aftertouch Magnus spin (rad/s) for inside-foot shots at 5★ Technique (outside-foot is 0.5x).
  {
    id: 'player.shotCurveMaxSpin',
    category: 'kicks',
    label: 'Shot Curve Max Spin (5★)',
    description: 'Maximum aftertouch Magnus spin rate (rad/s) on inside-foot shots at 5★ Technique (outside-foot is half).',
    type: 'number',
    default: 0.85,
    min: 0.0,
    max: 2.0,
    step: 0.05,
    unit: 'rad/s',
    apply(v) { Config.player.shotCurveMaxSpin = v; }
  },
  // 1★ Technique multiplier for shot aftertouch spin relative to 5★ (linear scaling 1★..5★ -> min..1.0x).
  {
    id: 'player.shotCurveMinTechFactor',
    category: 'kicks',
    label: 'Shot Curve Min Factor (1★)',
    description: 'Shot aftertouch spin multiplier at 1★ Technique relative to 5★ (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.30,
    min: 0.00,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.player.shotCurveMinTechFactor = v; }
  },
  // Shot speed (m/s) below which aftertouch spin is zero.
  {
    id: 'player.shotCurveMinSpeed',
    category: 'kicks',
    label: 'Shot Curve Min Speed',
    description: 'Shot exit speed below which aftertouch spin is 0; ramps linearly up to max shot speed.',
    type: 'number',
    default: 14.0,
    min: 8.0,
    max: 30.0,
    step: 0.5,
    unit: 'm/s',
    apply(v) { Config.player.shotCurveMinSpeed = v; }
  },
  // Post-launch time window (s) during which lateral stick input adds aftertouch spin to a shot.
  {
    id: 'player.shotAftertouchWindowSec',
    category: 'kicks',
    label: 'Shot Aftertouch Window',
    description: 'Duration after ball strike during which holding the stick laterally relative to the shot adds Magnus curl.',
    type: 'number',
    default: 0.35,
    min: 0.10,
    max: 0.80,
    step: 0.05,
    unit: 's',
    apply(v) { Config.player.shotAftertouchWindowSec = v; }
  },
  // Distance from the goal line beyond which shots always enforce a minimum elevation floor.
  {
    id: 'player.shotLongRangeDist',
    category: 'kicks',
    label: 'Long-Range Shot Distance',
    description: 'Goal-line distance beyond which shots always enforce at least Long-Range Shot Min Elev.',
    type: 'number',
    default: 16.0,
    min: 8.0,
    max: 30.0,
    step: 1.0,
    unit: 'm',
    apply(v) { Config.player.shotLongRangeDist = v; }
  },
  // Minimum launch elevation angle enforced for long-range shots (capped below the crossbar).
  {
    id: 'player.shotLongRangeMinElevDeg',
    category: 'kicks',
    label: 'Long-Range Shot Min Elev',
    description: 'Minimum launch elevation enforced on long-range shots so distant strikes stay off the turf.',
    type: 'number',
    default: 10,
    min: 6,
    max: 20,
    step: 1,
    unit: '°',
    apply(v) { Config.player.shotLongRangeMinElevDeg = v; }
  },
  // Maximum horizontal distance from a free ball at which holding A/B starts arming a first-touch kick.
  {
    id: 'player.firstTouchChargeRange',
    category: 'kicks',
    label: 'First-Touch Charge Range',
    description: 'Max horizontal distance to a free ball to start charging a first-touch kick (free steering until Aim-Lock Range).',
    type: 'number',
    default: 6.0,
    min: 2.0,
    max: 10.0,
    step: 0.25,
    unit: 'm',
    apply(v) {
      Config.player.firstTouchChargeRange = v;
      Config.player.firstTouchCancelRange = Math.max(v + 1.5, 7.5);
    }
  },
  // Distance below which first-touch charging locks body heading and switches the stick to aiming the kick.
  {
    id: 'player.firstTouchAimLockRange',
    category: 'kicks',
    label: 'First-Touch Aim-Lock Range',
    description: 'Distance to the ball below which stick switches from player steering to aiming the first-touch kick.',
    type: 'number',
    default: 2.2,
    min: 1.4,
    max: 4.5,
    step: 0.1,
    unit: 'm',
    apply(v) { Config.player.firstTouchAimLockRange = v; }
  },
  // Maximum horizontal distance from a free ball at which releasing A/B fires the first-touch kick.
  {
    id: 'player.firstTouchStrikeRange',
    category: 'kicks',
    label: 'First-Touch Strike Range',
    description: 'Max horizontal distance to the ball to execute a first-touch strike on release.',
    type: 'number',
    default: 1.45,
    min: 0.80,
    max: 2.50,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.player.firstTouchStrikeRange = v; }
  },
  // Maximum ball elevation playable with a first-touch foot kick.
  {
    id: 'player.firstTouchMaxHeight',
    category: 'kicks',
    label: 'First-Touch Max Height',
    description: 'Highest ball height eligible for a live first-touch foot kick.',
    type: 'number',
    default: 1.35,
    min: 0.60,
    max: 2.20,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.player.firstTouchMaxHeight = v; }
  },

  // ===========================================================================
  // 4. COLLISIONS & BALL CONTROL
  // ===========================================================================

  // Global multiplier converting normal relative impact velocity into body knockback displacement.
  {
    id: 'collisions.knockbackScale',
    category: 'collisions',
    label: 'Body Knockback Scale',
    description: 'Global scaling of relative impact speed into mannequin knockback impulse.',
    type: 'number',
    default: 0.82,
    min: 0.20,
    max: 1.80,
    step: 0.04,
    unit: null,
    apply(v) { Config.collisions.knockbackScale = v; }
  },
  // Exponential turf damping decaying root knockback velocity after a collision.
  {
    id: 'collisions.knockbackDamping',
    category: 'collisions',
    label: 'Knockback Turf Damping',
    description: 'Decay rate braking post-collision sliding velocity back to zero.',
    type: 'number',
    default: 5.2,
    min: 2.0,
    max: 10.0,
    step: 0.2,
    unit: '1/s',
    apply(v) { Config.collisions.knockbackDamping = v; }
  },
  // Upper incidence angle threshold for billiard-style glancing deflections between sprinters.
  {
    id: 'collisions.shallowAngleMaxDeg',
    category: 'collisions',
    label: 'Glancing Incidence Limit',
    description: 'Max trajectory incidence angle for high-speed glancing shoulder deflections.',
    type: 'number',
    default: 45,
    min: 20,
    max: 70,
    step: 5,
    unit: '°',
    apply(v) { Config.collisions.shallowAngleMaxDeg = v; }
  },
  // Lower incidence angle threshold defining head-on collisions.
  {
    id: 'collisions.headOnAngleMinDeg',
    category: 'collisions',
    label: 'Head-On Incidence Limit',
    description: 'Min trajectory incidence angle treated as a direct head-on clash.',
    type: 'number',
    default: 135,
    min: 110,
    max: 165,
    step: 5,
    unit: '°',
    apply(v) { Config.collisions.headOnAngleMinDeg = v; }
  },
  // Strength-weighted impact score above which a standing/walking player falls (GB) when hit by a runner.
  {
    id: 'collisions.asymmetricFallThreshold',
    category: 'collisions',
    label: 'R-vs-S/W Fall Threshold',
    description: 'Impact score above which a standing or walking player falls when struck by a sprinter.',
    type: 'number',
    default: 3.8,
    min: 1.5,
    max: 7.0,
    step: 0.1,
    unit: null,
    apply(v) { Config.collisions.asymmetricFallThreshold = v; }
  },
  // Extra radial foot reach added when capturing a free ball into possession.
  {
    id: 'collisions.ballControlReachExtra',
    category: 'collisions',
    label: 'Ball Control Extra Reach',
    description: 'Extra horizontal foot reach added around the mannequin when trapping a free ball.',
    type: 'number',
    default: 0.80,
    min: 0.00,
    max: 1.20,
    step: 0.02,
    unit: 'm',
    apply(v) { Config.collisions.ballControlReachExtra = v; }
  },
  // Half-angle of the frontal cone where an upright player traps incoming balls below max control speed.
  {
    id: 'collisions.ballFrontalConeDeg',
    category: 'collisions',
    label: 'Frontal Control Cone',
    description: 'Frontal arrival half-angle within which an upright player controls balls below the max control speed.',
    type: 'number',
    default: 65,
    min: 15,
    max: 110,
    step: 5,
    unit: '°',
    apply(v) { Config.collisions.ballFrontalConeDeg = v; }
  },
  // Hard relative-speed ceiling (m/s) above which balls at/above hip height always rebound instead of being trapped.
  {
    id: 'collisions.ballMaxControlSpeedHigh',
    category: 'collisions',
    label: 'Max Control Speed (High)',
    description: 'Relative ball speed above which balls at or above hip height cannot be controlled (cause rebound instead).',
    type: 'number',
    default: 30.0,
    min: 15.0,
    max: 45.0,
    step: 1.0,
    unit: 'm/s',
    apply(v) { Config.collisions.ballMaxControlSpeedHigh = v; }
  },
  // Hard relative-speed ceiling (m/s) above which balls below hip height always rebound instead of being trapped.
  {
    id: 'collisions.ballMaxControlSpeedLow',
    category: 'collisions',
    label: 'Max Control Speed (Low)',
    description: 'Relative ball speed above which balls below hip height cannot be controlled (cause rebound instead).',
    type: 'number',
    default: 25.0,
    min: 12.0,
    max: 40.0,
    step: 1.0,
    unit: 'm/s',
    apply(v) { Config.collisions.ballMaxControlSpeedLow = v; }
  },
  // Contact radius around the extended tackling foot during a standing tackle (A out of possession).
  {
    id: 'tackle.reachRadius',
    category: 'collisions',
    label: 'Tackle Reach Radius',
    description: 'Effective contact radius around the lunging foot during a standing tackle (A).',
    type: 'number',
    default: 0.92,
    min: 0.55,
    max: 1.40,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.tackle.reachRadius = v; }
  },
  // Minimum stick deflection from current heading to explicitly select right vs. left tackling leg.
  {
    id: 'tackle.sideDeltaDeg',
    category: 'collisions',
    label: 'Tackle Side Angle',
    description: 'Min stick angle offset from heading to select right/left tackle leg (inside uses preferred foot).',
    type: 'number',
    default: 15,
    min: 5,
    max: 45,
    step: 5,
    unit: '°',
    apply(v) { Config.tackle.sideDeltaDeg = v; }
  },
  // Minimum deterministic tackle quality score Q required for a clean steal (direct possession gain).
  {
    id: 'tackle.stealMinScore',
    category: 'collisions',
    label: 'Tackle Steal Threshold',
    description: 'Minimum deterministic tackle score Q (0..1+) needed to win clean possession instead of dislodging.',
    type: 'number',
    default: 0.60,
    min: 0.35,
    max: 0.85,
    step: 0.05,
    unit: null,
    apply(v) { Config.tackle.stealMinScore = v; }
  },
  // Contact radius around the extended sliding strong foot during a slide tackle (B out of possession).
  {
    id: 'slideTackle.reachRadius',
    category: 'collisions',
    label: 'Slide Reach Radius',
    description: 'Effective contact radius around the extended strong foot during a slide tackle (B).',
    type: 'number',
    default: 1.50,
    min: 0.65,
    max: 2.00,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.slideTackle.reachRadius = v; }
  },
  // Minimum deterministic slide score Q required to poke the ball free cleanly.
  {
    id: 'slideTackle.dislodgeMinScore',
    category: 'collisions',
    label: 'Slide Win Threshold',
    description: 'Minimum deterministic slide-tackle score Q (0..1+) needed to poke the ball loose instead of carrier hopping over.',
    type: 'number',
    default: 0.34,
    min: 0.15,
    max: 0.70,
    step: 0.05,
    unit: null,
    apply(v) { Config.slideTackle.dislodgeMinScore = v; }
  },
  // Rear arrival angle above which a high ball can never be controlled regardless of Technique.
  {
    id: 'collisions.ballRearBlockDeg',
    category: 'collisions',
    label: 'Rear No-Control Angle',
    description: 'Rear arrival angle above which high balls always rebound instead of being trapped.',
    type: 'number',
    default: 150,
    min: 110,
    max: 175,
    step: 5,
    unit: '°',
    apply(v) { Config.collisions.ballRearBlockDeg = v; }
  },
  // Damped restitution when a free ball rebounds off a mannequin body without control.
  {
    id: 'collisions.ballReboundRestitution',
    category: 'collisions',
    label: 'Body Rebound Restitution',
    description: 'Elasticity of a free ball bouncing off a mannequin without being controlled.',
    type: 'number',
    default: 0.30,
    min: 0.05,
    max: 0.80,
    step: 0.05,
    unit: null,
    apply(v) { Config.collisions.ballReboundRestitution = v; }
  },

  // ===========================================================================
  // 5. OFFBALL AGENT
  // ===========================================================================

  // Update frequency of offball-agent-mover converting target position into (direction, sprint).
  {
    id: 'offballAgent.moverFreqHz',
    category: 'offballAgent',
    label: 'Mover Frequency',
    description: 'Update cadence of offball-agent-mover converting target position into motor actions (ZOH between ticks).',
    type: 'number',
    default: 15.0,
    min: 5.0,
    max: 30.0,
    step: 1.0,
    unit: 'Hz',
    apply(v) { Config.offballAgent.moverFreqHz = v; }
  },
  // Reference planner update frequency for a 5★ Intelligence player.
  {
    id: 'offballAgent.plannerFreqMaxHz',
    category: 'offballAgent',
    label: 'Planner Frequency (5★ Intel)',
    description: 'Decision cadence of offball-agent-planner for a 5-star Intelligence player.',
    type: 'number',
    default: 5.0,
    min: 0.5,
    max: 12.0,
    step: 0.25,
    unit: 'Hz',
    apply(v) { Config.offballAgent.plannerFreqMaxHz = v; }
  },
  // Planner frequency multiplier for a 1★ Intelligence player relative to 5★ (linear scaling 1★..5★ -> min..1.0×).
  {
    id: 'offballAgent.plannerFreqMinFactor',
    category: 'offballAgent',
    label: 'Planner Min Freq Factor (1★)',
    description: 'Planner frequency multiplier for 1-star Intelligence relative to 5-star (scales linearly up to 1.0× at 5★).',
    type: 'number',
    default: 0.25,
    min: 0.10,
    max: 0.90,
    step: 0.05,
    unit: '×',
    apply(v) { Config.offballAgent.plannerFreqMinFactor = v; }
  },
  // Distance threshold within which offball-agent-mover stops (d = idle) upon reaching its target.
  {
    id: 'offballAgent.arriveStopRadius',
    category: 'offballAgent',
    label: 'Arrive Stop Radius',
    description: 'Distance to target below which offball-agent-mover stops moving and holds standing posture.',
    type: 'number',
    default: 0.45,
    min: 0.15,
    max: 1.50,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.offballAgent.arriveStopRadius = v; }
  },
  // Hysteresis distance above which a stopped offball-agent-mover resumes moving toward a shifted target.
  {
    id: 'offballAgent.arriveResumeRadius',
    category: 'offballAgent',
    label: 'Arrive Resume Radius',
    description: 'Hysteresis distance beyond which a stopped offball-agent-mover starts moving again.',
    type: 'number',
    default: 0.95,
    min: 0.30,
    max: 2.50,
    step: 0.05,
    unit: 'm',
    apply(v) { Config.offballAgent.arriveResumeRadius = v; }
  },
  // Proximity radius within which offball-agent-mover predicts linear CPA trajectories to steer around nearby players & goalposts.
  {
    id: 'offballAgent.avoidRadius',
    category: 'offballAgent',
    label: 'Obstacle Avoid Radius',
    description: 'Distance within which offball-agent-mover predicts linear encounters with nearby players and goalposts (0 = off).',
    type: 'number',
    default: 5.0,
    min: 0.0,
    max: 10.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.offballAgent.avoidRadius = v; }
  },
  // Target distance below which a non-urgent offball-agent-mover walks (W) instead of jogging (J).
  {
    id: 'offballAgent.walkDistanceThreshold',
    category: 'offballAgent',
    label: 'Walk Distance Threshold',
    description: 'Target distance below which a non-urgent offball-agent-mover walks (W) instead of jogging (J).',
    type: 'number',
    default: 1.25,
    min: 0.5,
    max: 8.0,
    step: 0.25,
    unit: 'm',
    apply(v) { Config.offballAgent.walkDistanceThreshold = v; }
  },
  // Max distance from T target within which outfield players keep facing the ball via lateral/backward gaits.
  {
    id: 'offballAgent.targetFacingMaxDistance',
    category: 'offballAgent',
    label: 'Target Facing Max Distance',
    description: 'Max distance from tactical target (T) within which outfield players face the ball using lateral/backward gaits (goalkeepers always face the ball).',
    type: 'number',
    default: 12.0,
    min: 0.0,
    max: 40.0,
    step: 1.0,
    unit: 'm',
    apply(v) { Config.offballAgent.targetFacingMaxDistance = v; }
  },
  // Narrow heading alignment cone required for an urgent offball-agent-mover to sprint (R).
  {
    id: 'offballAgent.sprintMaxTurnAngleDeg',
    category: 'offballAgent',
    label: 'Sprint Max Turn Angle',
    description: 'Maximum heading error allowing an urgent offball-agent-mover to sprint (R); otherwise jogs (J).',
    type: 'number',
    default: 30,
    min: 10,
    max: 90,
    step: 5,
    unit: '°',
    apply(v) { Config.offballAgent.sprintMaxTurnAngleDeg = v; }
  },
  // Number of closest non-GK teammates (n) entering Block (B) against an opponent ball carrier (exit hysteresis n+1).
  {
    id: 'offballAgent.blockPressCount',
    category: 'offballAgent',
    label: 'Block Press Count (n)',
    description: 'Closest non-GK teammates entering Block (B) against an opponent ball carrier (exit rank = n + 1).',
    type: 'number',
    default: 1,
    min: 1,
    max: 3,
    step: 1,
    unit: null,
    apply(v) { Config.offballAgent.blockPressCount = Math.round(v); }
  },
  // Receiver circle radius truncating the estimated free-ball trajectory segment in Intercept (I).
  {
    id: 'offballAgent.interceptReceiverRadius',
    category: 'offballAgent',
    label: 'Intercept Receiver Radius',
    description: 'Circle radius around opponent receivers truncating the estimated ball trajectory in Intercept (I).',
    type: 'number',
    default: 2.0,
    min: 0.5,
    max: 5.0,
    step: 0.25,
    unit: 'm',
    apply(v) { Config.offballAgent.interceptReceiverRadius = v; }
  },
  // Distance below which an opponent is considered marked by another non-GK teammate in Mark (M).
  {
    id: 'offballAgent.markDistance',
    category: 'offballAgent',
    label: 'Mark Distance',
    description: 'Distance threshold below which an opponent is considered marked by another teammate.',
    type: 'number',
    default: 2.0,
    min: 0.8,
    max: 6.0,
    step: 0.2,
    unit: 'm',
    apply(v) { Config.offballAgent.markDistance = v; }
  },
  // Defensive longitudinal zone depth from own goal (0% = own goal, 100% = opponent goal) where Mark (M) activates.
  {
    id: 'offballAgent.markZoneFraction',
    category: 'offballAgent',
    label: 'Mark Zone Depth',
    description: 'Defensive longitudinal pitch fraction from own goal (0% = own goal) enabling man-marking (M).',
    type: 'number',
    default: 30,
    min: 10,
    max: 75,
    step: 5,
    unit: '%',
    apply(v) { Config.offballAgent.markZoneFraction = v / 100; }
  },
  // Maximum lateral distance from the estimated free-ball trajectory ray for a teammate to enter Receive (R).
  {
    id: 'offballAgent.receiveCorridorRadius',
    category: 'offballAgent',
    label: 'Receive Corridor Radius',
    description: 'Maximum lateral tolerance from the forward ball trajectory ray for a teammate to enter Receive (R).',
    type: 'number',
    default: 5.0,
    min: 1.0,
    max: 10.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.offballAgent.receiveCorridorRadius = v; }
  },
  // Number of closest non-GK teammates (excluding the carrier) entering Passing Lane (L); exit hysteresis n+1.
  {
    id: 'offballAgent.laneSupportCount',
    category: 'offballAgent',
    label: 'Lane Support Count (n)',
    description: 'Closest non-GK teammates to the ball carrier entering Passing Lane (L) (exit rank = n + 1).',
    type: 'number',
    default: 2,
    min: 1,
    max: 5,
    step: 1,
    unit: null,
    apply(v) { Config.offballAgent.laneSupportCount = Math.round(v); }
  },
  // Radius of the 1st concentric support ring in Passing Lane (L); 2nd = R1 + 5m, 3rd = R1 + 11m.
  {
    id: 'offballAgent.laneRing1Radius',
    category: 'offballAgent',
    label: 'Lane 1st Ring Radius',
    description: 'Radius of the closest concentric support ring in Passing Lane (L); outer rings shift rigidly (+5m, +11m).',
    type: 'number',
    default: 9.0,
    min: 4.0,
    max: 15.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.offballAgent.laneRingRadii = [v, v + 5.0, v + 11.0]; }
  },
  // Minimum angular clearance on each side (P'-C-P* and P*-C-P'') when choosing an open bisector on the concentric ring in L.
  {
    id: 'offballAgent.laneMinAngleDeg',
    category: 'offballAgent',
    label: 'Lane Min Angle',
    description: 'Minimum angular clearance on each side of the passing lane bisector in Passing Lane (L).',
    type: 'number',
    default: 25,
    min: 10,
    max: 60,
    step: 5,
    unit: '°',
    apply(v) { Config.offballAgent.laneMinAngleDeg = v; }
  },
  // Maximum distance to the nearest opponent A1 to consider oneself marked and enter Free (F).
  {
    id: 'offballAgent.freeMarkedDistance',
    category: 'offballAgent',
    label: 'Free Marked Distance',
    description: 'Maximum distance to nearest opponent A1 to enter Free (F) (stay hysteresis 1.6x).',
    type: 'number',
    default: 2.5,
    min: 1.0,
    max: 6.0,
    step: 0.25,
    unit: 'm',
    apply(v) { Config.offballAgent.freeMarkedDistance = v; }
  },
  // Maximum speed of nearest opponent A1 to consider them settled/marking rather than sprinting past.
  {
    id: 'offballAgent.freeMarkerMaxSpeed',
    category: 'offballAgent',
    label: 'Free Marker Max Speed',
    description: 'Maximum translational speed of marker A1 to trigger Free (F).',
    type: 'number',
    default: 2.5,
    min: 0.5,
    max: 5.0,
    step: 0.25,
    unit: 'm/s',
    apply(v) { Config.offballAgent.freeMarkerMaxSpeed = v; }
  },
  // Maximum distance from the player's natural tactical target (T) to enter or stay in Free (F).
  {
    id: 'offballAgent.freeTacticMaxDistance',
    category: 'offballAgent',
    label: 'Free Tactic Radius',
    description: 'Maximum distance from natural tactical target (T) allowed while in Free (F); beyond this returns to T.',
    type: 'number',
    default: 3.0,
    min: 1.0,
    max: 10.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.offballAgent.freeTacticMaxDistance = v; }
  },
  // Perpendicular peel-off distance d from marker A1 (orthogonal to A2-A1) used as target N in Free (F).
  {
    id: 'offballAgent.freePeelDistance',
    category: 'offballAgent',
    label: 'Free Peel Distance (d)',
    description: 'Perpendicular peel-off distance from marker A1 (orthogonal to A2-A1) to compute target N in Free (F).',
    type: 'number',
    default: 5.0,
    min: 2.0,
    max: 12.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.offballAgent.freePeelDistance = v; }
  },

  // ===========================================================================
  // 5b. CPU GAMER
  // ===========================================================================

  // High-level strategic FSM cadence for cpu-gamer-intent (clamped <= actuator frequency).
  {
    id: 'cpuGamer.intentFreqHz',
    category: 'cpuGamer',
    label: 'Intent Frequency',
    description: 'High-level strategic FSM frequency for cpu-gamer-intent (clamped <= actuator frequency).',
    type: 'number',
    default: 2.0,
    min: 0.5,
    max: 6.0,
    step: 0.5,
    unit: 'Hz',
    apply(v) { Config.cpuGamer.intentFreqHz = v; }
  },
  // Maximum consolidation time in HOLD before cpu-gamer-intent accelerates into ADV (future coach & score/clock knob).
  {
    id: 'cpuGamer.holdMaxDurationSec',
    category: 'cpuGamer',
    label: 'HOLD Max Consolidation',
    description: 'Maximum seconds spent consolidating in HOLD before transitioning to ADV (shorter = more vertical).',
    type: 'number',
    default: 2.8,
    min: 0.5,
    max: 10.0,
    step: 0.2,
    unit: 's',
    apply(v) { Config.cpuGamer.holdMaxDurationSec = v; }
  },
  // Forward longitudinal pass progression bonus applied in ADV (max at +18m forward gain).
  {
    id: 'cpuGamer.advPassFwdBonus',
    category: 'cpuGamer',
    label: 'ADV Forward Pass Bonus',
    description: 'Score bonus added to forward passes (at +18m longitudinal gain) during ADV intent.',
    type: 'number',
    default: 0.20,
    min: 0.00,
    max: 0.40,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.advPassFwdBonus = v; }
  },
  // Backward longitudinal pass regression penalty applied in ADV (max at -18m backward loss).
  {
    id: 'cpuGamer.advPassBackPenalty',
    category: 'cpuGamer',
    label: 'ADV Backward Pass Penalty',
    description: 'Score penalty subtracted from backward passes (at -18m longitudinal loss) during ADV intent.',
    type: 'number',
    default: 0.45,
    min: 0.00,
    max: 0.80,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.advPassBackPenalty = v; }
  },
  // Goal-attraction vector weight driving carrier forward during ADV dribble (Ad).
  {
    id: 'cpuGamer.advGoalAttractWeight',
    category: 'cpuGamer',
    label: 'ADV Goal Drive Weight',
    description: 'Goal-attraction vector strength steering the carrier toward the opponent goal in ADV.',
    type: 'number',
    default: 1.15,
    min: 0.20,
    max: 2.50,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.advGoalAttractWeight = v; }
  },
  // Max distance from opponent goal center to enter SHOOT intent.
  {
    id: 'cpuGamer.shootIntentMaxDist',
    category: 'cpuGamer',
    label: 'SHOOT Intent Range',
    description: 'Maximum distance from the opponent goal center for cpu-gamer-intent to enter SHOOT.',
    type: 'number',
    default: 26.0,
    min: 14.0,
    max: 36.0,
    step: 1.0,
    unit: 'm',
    apply(v) {
      Config.cpuGamer.shootIntentMaxDist = v;
      Config.cpuGamer.shootIntentExitDist = v + 4.0;
    }
  },
  // Minimum 3-target shot score (center / left corner / right corner) required to fire immediately in Sh.
  {
    id: 'cpuGamer.shootMinScore',
    category: 'cpuGamer',
    label: 'SHOOT Min Score',
    description: 'Minimum 3-target shot score (0.25 dist + 0.45 angle + 0.30 lane) required to trigger instant shot (Sh).',
    type: 'number',
    default: 0.45,
    min: 0.20,
    max: 0.85,
    step: 0.02,
    unit: null,
    apply(v) { Config.cpuGamer.shootMinScore = v; }
  },
  // Low-level tactical FSM cadence for cpu-gamer-actuator at 5-star CPU skill.
  {
    id: 'cpuGamer.actuatorFreqMaxHz',
    category: 'cpuGamer',
    label: 'Actuator Frequency (5★)',
    description: 'Decision frequency of cpu-gamer-actuator at 5★ CPU skill (linearly scaled down to 1★).',
    type: 'number',
    default: 6.0,
    min: 1.0,
    max: 15.0,
    step: 0.5,
    unit: 'Hz',
    apply(v) { Config.cpuGamer.actuatorFreqMaxHz = v; }
  },
  // Minimum actuator frequency ratio at 1-star CPU skill relative to 5-star frequency.
  {
    id: 'cpuGamer.actuatorFreqMinFactor',
    category: 'cpuGamer',
    label: 'Actuator 1★ Min Factor',
    description: 'Actuator frequency multiplier at 1★ CPU skill relative to 5★.',
    type: 'number',
    default: 0.25,
    min: 0.10,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.cpuGamer.actuatorFreqMinFactor = v; }
  },
  // Nearest opponent distance below which HOLD prefers passing to a clean teammate over evading.
  {
    id: 'cpuGamer.holdPassPressureDist',
    category: 'cpuGamer',
    label: 'HOLD Pass Pressure Dist',
    description: 'Nearest opponent distance below which HOLD actively passes to an open teammate.',
    type: 'number',
    default: 8.5,
    min: 1.5,
    max: 16.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.cpuGamer.holdPassPressureDist = v; }
  },
  // Minimum teammate distance evaluated for possession passes in HOLD.
  {
    id: 'cpuGamer.holdPassMinDist',
    category: 'cpuGamer',
    label: 'HOLD Pass Min Distance',
    description: 'Minimum distance to a teammate considered for a possession pass in HOLD.',
    type: 'number',
    default: 5.0,
    min: 2.0,
    max: 12.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.cpuGamer.holdPassMinDist = v; }
  },
  // Maximum teammate distance evaluated for safe possession passes in HOLD.
  {
    id: 'cpuGamer.holdPassMaxDist',
    category: 'cpuGamer',
    label: 'HOLD Pass Max Distance',
    description: 'Maximum distance to a teammate considered for a safe possession pass in HOLD.',
    type: 'number',
    default: 30.0,
    min: 8.0,
    max: 45.0,
    step: 2.0,
    unit: 'm',
    apply(v) { Config.cpuGamer.holdPassMaxDist = v; }
  },
  // Opponent interception time margin yielding full lane safety score (1.0) in HOLD.
  {
    id: 'cpuGamer.holdPassSafeMarginSec',
    category: 'cpuGamer',
    label: 'HOLD Safe Time Margin',
    description: 'Opponent interception time margin (t_opp - t_ball) yielding full lane safety score (1.0) in HOLD.',
    type: 'number',
    default: 1.0,
    min: 0.2,
    max: 2.0,
    step: 0.1,
    unit: 's',
    apply(v) { Config.cpuGamer.holdPassSafeMarginSec = v; }
  },
  // Minimum unified 4-factor pass score (plus low/high style bias) required to execute a pass (Pa) in HOLD.
  {
    id: 'cpuGamer.holdPassMinScore',
    category: 'cpuGamer',
    label: 'HOLD Pass Min Score',
    description: 'Minimum unified pass score (0.15 ease + 0.45 lane + 0.25 openness + 0.15 receiver + type bias) to pass in HOLD.',
    type: 'number',
    default: 0.55,
    min: 0.10,
    max: 0.90,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.holdPassMinScore = v; }
  },
  // Additive score bias applied to open-space first-touch passes (under pressure, full holdPassMinScore applies directly).
  {
    id: 'cpuGamer.holdFirstTouchBias',
    category: 'cpuGamer',
    label: 'HOLD First-Touch Bias',
    description: 'Open-space first-touch score bias (negative requires an unusually high pass score; ignored when pressured).',
    type: 'number',
    default: -0.20,
    min: -0.45,
    max: 0.15,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.holdFirstTouchBias = v; }
  },
  // Fixed style bonus/malus added to low ground pass scores inside unified Pass (Pa).
  {
    id: 'cpuGamer.holdLowPassBias',
    category: 'cpuGamer',
    label: 'HOLD Low Pass Bias',
    description: 'Fixed bonus/malus added to low ground pass scores in HOLD to shape possession playing style.',
    type: 'number',
    default: 0.00,
    min: -0.50,
    max: 0.30,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.holdLowPassBias = v; }
  },
  // Fixed style bonus/malus added to high lofted pass scores inside unified Pass (Pa).
  {
    id: 'cpuGamer.holdHighPassBias',
    category: 'cpuGamer',
    label: 'HOLD High Pass Bias',
    description: 'Fixed bonus/malus added to high lofted pass scores in HOLD to shape direct/switch-play style.',
    type: 'number',
    default: -0.10,
    min: -0.50,
    max: 0.30,
    step: 0.05,
    unit: null,
    apply(v) { Config.cpuGamer.holdHighPassBias = v; }
  },
  // Maximum teammate distance evaluated for a high lofted pass inside unified Pass (Pa).
  {
    id: 'cpuGamer.holdLoftMaxDist',
    category: 'cpuGamer',
    label: 'HOLD Loft Max Distance',
    description: 'Maximum distance to a teammate considered for a high lofted pass in HOLD.',
    type: 'number',
    default: 75.0,
    min: 40.0,
    max: 95.0,
    step: 5.0,
    unit: 'm',
    apply(v) { Config.cpuGamer.holdLoftMaxDist = v; }
  },
  // Minimum cooldown after gaining ball control or completing a pass before initiating another pass.
  {
    id: 'cpuGamer.holdPassCooldown',
    category: 'cpuGamer',
    label: 'HOLD Pass Cooldown',
    description: 'Minimum seconds after receiving or releasing the ball before HOLD initiates a new pass.',
    type: 'number',
    default: 0.45,
    min: 0.15,
    max: 2.50,
    step: 0.05,
    unit: 's',
    apply(v) { Config.cpuGamer.holdPassCooldown = v; }
  },
  // Opponent proximity below which the carrier actively dribbles away in HOLD Evade.
  {
    id: 'cpuGamer.holdEvadeMinDist',
    category: 'cpuGamer',
    label: 'HOLD Evade Radius',
    description: 'Opponent distance below which the ball carrier actively evades during HOLD.',
    type: 'number',
    default: 9.0,
    min: 2.5,
    max: 18.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.cpuGamer.holdEvadeMinDist = v; }
  },
  // Distance advantage required for a closer teammate before PRESS taps D to switch defenders.
  {
    id: 'cpuGamer.pressSwitchMargin',
    category: 'cpuGamer',
    label: 'PRESS Switch Margin',
    description: 'Distance advantage required for a closer teammate before PRESS taps D to switch defenders.',
    type: 'number',
    default: 2.5,
    min: 0.5,
    max: 8.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.cpuGamer.pressSwitchMargin = v; }
  },
  // Minimum time between consecutive manual D switch taps in PRESS.
  {
    id: 'cpuGamer.pressSwitchCooldown',
    category: 'cpuGamer',
    label: 'PRESS Switch Cooldown',
    description: 'Minimum cooldown between consecutive manual switch (D) taps in PRESS.',
    type: 'number',
    default: 0.55,
    min: 0.20,
    max: 2.00,
    step: 0.05,
    unit: 's',
    apply(v) { Config.cpuGamer.pressSwitchCooldown = v; }
  },

  // ===========================================================================
  // 6. FORMATIONS
  // ===========================================================================

  // Lateral compression factor narrowing the outfield block when out of possession.
  {
    id: 'formations.defenseWidthScale',
    category: 'formations',
    label: 'Defense Width Scale',
    description: 'Lateral compression factor narrowing the outfield team block when out of possession.',
    type: 'number',
    default: 0.72,
    min: 0.45,
    max: 1.00,
    step: 0.02,
    unit: '×',
    apply(v) { Config.formations.defenseWidthScale = v; }
  },
  // Distance-weighted pull compressing far-side outfield players toward the ball when defending.
  {
    id: 'formations.defenseFarPull',
    category: 'formations',
    label: 'Defense Far-Player Pull',
    description: 'Strength of nonlinear pull drawing distant outfield players toward the ball when defending.',
    type: 'number',
    default: 0.34,
    min: 0.00,
    max: 0.65,
    step: 0.02,
    unit: '×',
    apply(v) { Config.formations.defenseFarPull = v; }
  },
  // Extra outward stretch applied to opposite-flank players when the ball is in an outer 33% flank band in possession.
  {
    id: 'formations.attackFlankFarStretch',
    category: 'formations',
    label: 'Attack Far-Flank Stretch',
    description: 'Outward lateral stretch for opposite-flank players when the ball is wide (outer 33%) in possession.',
    type: 'number',
    default: 0.26,
    min: 0.00,
    max: 0.55,
    step: 0.02,
    unit: null,
    apply(v) { Config.formations.attackFlankFarStretch = v; }
  },
  // Extra support pull bringing nearby teammates closer when the ball is in an outer 33% flank band in possession.
  {
    id: 'formations.attackFlankNearSupport',
    category: 'formations',
    label: 'Attack Near-Ball Support',
    description: 'Inward support pull for nearby players when the ball is wide (outer 33%) in possession.',
    type: 'number',
    default: 0.30,
    min: 0.00,
    max: 0.60,
    step: 0.02,
    unit: '×',
    apply(v) { Config.formations.attackFlankNearSupport = v; }
  },

  // ===========================================================================
  // 6b. MATCH RULES
  // ===========================================================================

  // Post-goal natural ball drift duration before moving the ball to center for kickoff.
  {
    id: 'matchRules.goalStoppageSec',
    category: 'matchRules',
    label: 'Goal Stoppage Delay',
    description: 'Natural ball drift duration after a goal whistle before setting up the center kickoff.',
    type: 'number',
    default: 5.0,
    min: 0.5,
    max: 12.0,
    step: 0.5,
    unit: 's',
    apply(v) { Config.matchRules.goalStoppageSec = v; }
  },
  // Post-out-of-bounds / foul natural ball drift duration before setting up the restart.
  {
    id: 'matchRules.outStoppageSec',
    category: 'matchRules',
    label: 'Out / Foul Stoppage Delay',
    description: 'Natural ball drift duration after out-of-bounds or foul whistle before setting up the restart.',
    type: 'number',
    default: 2.5,
    min: 0.5,
    max: 10.0,
    step: 0.5,
    unit: 's',
    apply(v) { Config.matchRules.outStoppageSec = v; }
  },
  // Realistic human referee reaction delay before blowing the foul whistle.
  {
    id: 'matchRules.foulWhistleDelaySec',
    category: 'matchRules',
    label: 'Foul Whistle Reaction Delay',
    description: 'Realistic referee reaction delay between foul contact and blowing the stoppage whistle.',
    type: 'number',
    default: 0.28,
    min: 0.0,
    max: 1.0,
    step: 0.02,
    unit: 's',
    apply(v) { Config.matchRules.foulWhistleDelaySec = v; }
  },

  // ===========================================================================
  // 6c. GOALKEEPER
  // ===========================================================================

  // Master goalkeeper quality multiplier scaling both dive reach and dive execution speed globally.
  {
    id: 'goalkeeper.quality',
    category: 'goalkeeper',
    label: 'GK Overall Quality',
    description: 'Global goalkeeper quality multiplier scaling both diving reach and dive reaction/extension speed.',
    type: 'number',
    default: 1.00,
    min: 0.50,
    max: 1.50,
    step: 0.05,
    unit: 'x',
    apply(v) { Config.goalkeeper.quality = v; }
  },
  // Quantized dive reach multiplier at 1★ Strength.
  {
    id: 'goalkeeper.strengthReachMinFactor',
    category: 'goalkeeper',
    label: 'Dive Reach (1★ Strength)',
    description: 'Dive travel and jump reach multiplier at 1★ Strength (linearly quantized up to 5★).',
    type: 'number',
    default: 0.84,
    min: 0.60,
    max: 1.00,
    step: 0.02,
    unit: 'x',
    apply(v) { Config.goalkeeper.strengthReachMinFactor = v; }
  },
  // Quantized dive reach multiplier at 5★ Strength.
  {
    id: 'goalkeeper.strengthReachMaxFactor',
    category: 'goalkeeper',
    label: 'Dive Reach (5★ Strength)',
    description: 'Dive travel and jump reach multiplier at 5★ Strength (linearly quantized from 1★).',
    type: 'number',
    default: 1.16,
    min: 1.00,
    max: 1.45,
    step: 0.02,
    unit: 'x',
    apply(v) { Config.goalkeeper.strengthReachMaxFactor = v; }
  },
  // Quantized dive execution speed multiplier at 1★ Agility.
  {
    id: 'goalkeeper.agilitySpeedMinFactor',
    category: 'goalkeeper',
    label: 'Dive Speed (1★ Agility)',
    description: 'Dive takeoff and extension speed multiplier at 1★ Agility (linearly quantized up to 5★).',
    type: 'number',
    default: 0.84,
    min: 0.60,
    max: 1.00,
    step: 0.02,
    unit: 'x',
    apply(v) { Config.goalkeeper.agilitySpeedMinFactor = v; }
  },
  // Quantized dive execution speed multiplier at 5★ Agility.
  {
    id: 'goalkeeper.agilitySpeedMaxFactor',
    category: 'goalkeeper',
    label: 'Dive Speed (5★ Agility)',
    description: 'Dive takeoff and extension speed multiplier at 5★ Agility (linearly quantized from 1★).',
    type: 'number',
    default: 1.18,
    min: 1.00,
    max: 1.45,
    step: 0.02,
    unit: 'x',
    apply(v) { Config.goalkeeper.agilitySpeedMaxFactor = v; }
  },
  // Extra glove catch reach margin (m) around goalkeeper hands/forearms.
  {
    id: 'goalkeeper.handCatchRadius',
    category: 'goalkeeper',
    label: 'GK Hand Catch Margin',
    description: 'Extra glove capture envelope (m) around the goalkeeper hands/forearms for catching saves.',
    type: 'number',
    default: 0.16,
    min: 0.04,
    max: 0.35,
    step: 0.02,
    unit: 'm',
    apply(v) { Config.goalkeeper.handCatchRadius = v; }
  },
  // Maximum relative shot speed (m/s) that a goalkeeper can cleanly catch instead of parrying.
  {
    id: 'goalkeeper.catchMaxSpeed',
    category: 'goalkeeper',
    label: 'GK Max Catch Speed',
    description: 'Maximum relative ball speed (m/s) that can be caught cleanly; faster shots always parry off the 5-cylinder proxy.',
    type: 'number',
    default: 32.0,
    min: 18.0,
    max: 45.0,
    step: 1.0,
    unit: 'm/s',
    apply(v) { Config.goalkeeper.catchMaxSpeed = v; }
  },
  // Elastic restitution for arm/hand parry deflections.
  {
    id: 'goalkeeper.parryRestitution',
    category: 'goalkeeper',
    label: 'GK Parry Restitution',
    description: 'Elasticity of ball deflections off goalkeeper arms and gloves.',
    type: 'number',
    default: 0.54,
    min: 0.20,
    max: 0.90,
    step: 0.02,
    unit: null,
    apply(v) { Config.goalkeeper.parryRestitution = v; }
  },

  // ===========================================================================
  // 7. AUDIO
  // ===========================================================================

  // Output volume multiplier for all ball sounds (kicks, bounces, traps, rebounds, dribble, post, net).
  {
    id: 'audio.ballGain',
    category: 'audio',
    label: 'Ball Sounds Level',
    description: 'Volume multiplier for all ball sounds (kicks, turf bounces, traps, rebounds, dribble, goal post & net).',
    type: 'number',
    default: 1.30,
    min: 0.00,
    max: 2.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.audio.ballGain = v; }
  },
  // Output volume multiplier for all mannequin vocalizations (collision bumps, falls, and max-power shot shouts).
  {
    id: 'audio.voiceGain',
    category: 'audio',
    label: 'Vocalizations Level',
    description: 'Volume multiplier for all player vocalizations (collision bumps, falls, and max-power shot efforts).',
    type: 'number',
    default: 0.70,
    min: 0.00,
    max: 2.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.audio.voiceGain = v; }
  },
  // Enables or bypasses 3D camera-distance tanh attenuation on field sound events.
  {
    id: 'audio.distanceAttenuationMode',
    category: 'audio',
    label: 'Distance Attenuation',
    description: 'Toggle smooth 3D camera-distance volume scaling on field sounds.',
    type: 'categorical',
    default: 'on',
    options: ON_OFF_OPTIONS,
    apply(v) { Config.audio.distanceAttenuationMode = v; }
  },
  // Camera distance at which field sound gain equals the midpoint (1.0x baseline).
  {
    id: 'audio.refDistance',
    category: 'audio',
    label: 'Attenuation Center Distance',
    description: '3D camera distance where field sound volume equals the 1.0× reference baseline.',
    type: 'number',
    default: 15.0,
    min: 5.0,
    max: 30.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.audio.refDistance = v; }
  },
  // Smoothness transition scale inside the tanh distance curve.
  {
    id: 'audio.distanceScale',
    category: 'audio',
    label: 'Attenuation Softness',
    description: 'Distance scale controlling how gradually volume transitions from close to far.',
    type: 'number',
    default: 8.5,
    min: 2.0,
    max: 20.0,
    step: 0.5,
    unit: 'm',
    apply(v) { Config.audio.distanceScale = v; }
  },
  // Minimum volume multiplier for distant field events.
  {
    id: 'audio.minDistanceGain',
    category: 'audio',
    label: 'Min Distant Gain',
    description: 'Lower volume floor for far-away pitch sounds.',
    type: 'number',
    default: 0.55,
    min: 0.10,
    max: 1.00,
    step: 0.05,
    unit: '×',
    apply(v) { Config.audio.minDistanceGain = v; }
  },
  // Maximum volume multiplier for close-up field events.
  {
    id: 'audio.maxDistanceGain',
    category: 'audio',
    label: 'Max Close-Up Gain',
    description: 'Upper volume ceiling for close-up pitch sounds.',
    type: 'number',
    default: 1.45,
    min: 1.00,
    max: 2.20,
    step: 0.05,
    unit: '×',
    apply(v) { Config.audio.maxDistanceGain = v; }
  },

  // ===========================================================================
  // 6. HUD
  // ===========================================================================

  // Screen or player-anchored position for the stamina meter in Play mode.
  {
    id: 'hud.staminaBarPosition',
    category: 'hud',
    label: 'Stamina Bar Position',
    description: 'Placement of the stamina meter: fixed at screen bottom, or floating above/below the player.',
    type: 'categorical',
    default: 'bottom',
    options: HUD_BAR_POSITION_OPTIONS,
    apply(v) { Config.hud.staminaBarPosition = v; }
  },
  // Screen or player-anchored position for the kick power meter in Play mode.
  {
    id: 'hud.powerBarPosition',
    category: 'hud',
    label: 'Kick Power Bar Position',
    description: 'Placement of the kick power meter: fixed at screen bottom, or floating above/below the player.',
    type: 'categorical',
    default: 'above',
    options: HUD_BAR_POSITION_OPTIONS,
    apply(v) { Config.hud.powerBarPosition = v; }
  },

  // ===========================================================================
  // 7. MANNEQUIN GEOMETRICS
  // ===========================================================================

  // Controls whether head size scales with upper-body physique proportions ('on') or stays fixed at reference M size ('off').
  {
    id: 'mannequin.variableHeadSize',
    category: 'mannequinGeometrics',
    label: 'Variable Head Size',
    description: 'On: head scales with mannequin height/hip proportions; Off: fixed reference (M) head size.',
    type: 'categorical',
    default: 'off',
    options: ON_OFF_OPTIONS,
    apply(v, rt) {
      Config.mannequinGeometrics.variableHeadSize = v;
      rt?.refreshMannequinDimensions?.();
    }
  },

  // ===========================================================================
  // 8. VISUAL & PITCH
  // ===========================================================================

  // Toggles the light-green 1 m / 20 cm pitch measurement grid overlay.
  {
    id: 'visual.measurementGrid',
    category: 'visual',
    label: 'Pitch Measurement Grid',
    description: 'Show or hide the 1 m primary / 20 cm secondary measurement grid on the turf.',
    type: 'categorical',
    default: 'on',
    options: ON_OFF_OPTIONS,
    apply(v, rt) {
      Config.visual.measurementGrid = v;
      rt?.sceneRenderer?.setMeasurementGridVisible(v === 'on');
    }
  },
  // Toggles the 8-triangle landing reticle at the estimated first bounce of long airborne ball flights (> 1 s).
  {
    id: 'visual.ballLandingMarker',
    category: 'visual',
    label: 'Ball Landing Marker',
    description: 'Show or hide the 8-triangle ground reticle at the estimated first-bounce spot on long airborne flights (> 1 s), aligned with arrival direction.',
    type: 'categorical',
    default: 'on',
    options: ON_OFF_OPTIONS,
    apply(v) {
      Config.visual.ballLandingMarker = v;
    }
  },
  // Enables or disables dynamic directional shadow casting in the 3D scene.
  {
    id: 'visual.shadowQuality',
    category: 'visual',
    label: 'Shadow Quality',
    description: 'Enable soft directional shadows or disable shadows for flat inspection.',
    type: 'categorical',
    default: 'soft',
    options: [
      { value: 'off',  label: 'Off' },
      { value: 'soft', label: 'Soft' }
    ],
    apply(v, rt) {
      Config.visual.shadowQuality = v;
      rt?.sceneRenderer?.setShadowQuality(v);
    }
  },
  // Vertical perspective field-of-view angle of the Three.js camera (Free, Stadium, Follow).
  {
    id: 'visual.cameraFov',
    category: 'visual',
    label: 'Camera Field of View',
    description: 'Vertical perspective FOV angle for Free, Stadium, and Player Follow cameras.',
    type: 'number',
    default: 42,
    min: 28,
    max: 65,
    step: 1,
    unit: '°',
    apply(v, rt) {
      Config.visual.cameraFov = v;
      rt?.sceneRenderer?.setCameraFov(v);
    }
  },
  // Vertical perspective FOV for the TV-Wide broadcast rail camera.
  {
    id: 'visual.tvWideFov',
    category: 'visual',
    label: 'TV-Wide FOV',
    description: 'Vertical perspective FOV angle for the TV-Wide sideline dolly broadcast camera.',
    type: 'number',
    default: 34,
    min: 24,
    max: 55,
    step: 1,
    unit: '°',
    apply(v, rt) {
      Config.visual.tvWideFov = v;
      rt?.sceneRenderer?.syncActiveCameraFov?.();
    }
  },
  // Vertical perspective FOV for the TV-Narrow telephoto broadcast rail camera.
  {
    id: 'visual.tvNarrowFov',
    category: 'visual',
    label: 'TV-Narrow FOV',
    description: 'Vertical perspective FOV angle for the tighter TV-Narrow telephoto broadcast camera.',
    type: 'number',
    default: 22,
    min: 14,
    max: 36,
    step: 1,
    unit: '°',
    apply(v, rt) {
      Config.visual.tvNarrowFov = v;
      rt?.sceneRenderer?.syncActiveCameraFov?.();
    }
  },
  // Look-ahead anticipation time (s) shifting TV-Wide / TV-Narrow cameras along ball movement direction.
  {
    id: 'visual.tvLeadTime',
    category: 'visual',
    label: 'TV Ball Lead Time',
    description: 'Look-ahead anticipation duration along ball velocity for TV-Wide and TV-Narrow cameras.',
    type: 'number',
    default: 0.55,
    min: 0.0,
    max: 1.50,
    step: 0.05,
    unit: 's',
    apply(v) { Config.visual.tvLeadTime = v; }
  }
];

function countStepDecimals(step) {
  if (!Number.isFinite(step)) return 2;
  const s = String(step);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/**
 * Formats a parameter value cleanly with its unit (when dimensional) or categorical label.
 */
export function formatParamValue(param, value) {
  if (!param) return String(value ?? '');
  if (param.type === 'categorical') {
    const match = param.options?.find((o) => o.value === value);
    return match ? match.label : String(value);
  }
  const decimals = countStepDecimals(param.step ?? 0.01);
  const numStr = Number(value).toFixed(decimals);
  if (!param.unit) return numStr;
  return param.unit === '°' || param.unit === '%' || param.unit === '×'
    ? `${numStr}${param.unit}`
    : `${numStr} ${param.unit}`;
}

/**
 * Live runtime registry managing all configurable parameters in memory (no persistence).
 * Applies every edit immediately to `Config` and live subsystems, and notifies UI subscribers.
 */
export class ParamRegistry {
  constructor(runtime = {}) {
    this.runtime = runtime;
    this.paramMap = new Map();
    this.values = new Map();
    this.listeners = new Set();

    for (const def of CONFIGURABLE_PARAMS) {
      this.paramMap.set(def.id, def);
      this.values.set(def.id, def.default);
      def.apply(def.default, this.runtime);
    }
  }

  getDefinition(id) {
    return this.paramMap.get(id) || null;
  }

  get(id) {
    return this.values.get(id);
  }

  set(id, rawValue) {
    const def = this.paramMap.get(id);
    if (!def) return false;

    let nextValue;
    if (def.type === 'categorical') {
      const valid = def.options?.some((o) => o.value === rawValue);
      if (!valid) return false;
      nextValue = rawValue;
    } else {
      const n = Number(rawValue);
      if (!Number.isFinite(n)) return false;
      const clamped = Math.max(def.min, Math.min(def.max, n));
      const decimals = countStepDecimals(def.step ?? 0.01);
      nextValue = Number(clamped.toFixed(decimals));
    }

    if (this.values.get(id) === nextValue) return false;
    this.values.set(id, nextValue);
    def.apply(nextValue, this.runtime);
    this.#notify(id, nextValue);
    return true;
  }

  reset(id) {
    const def = this.paramMap.get(id);
    if (!def) return false;
    return this.set(id, def.default);
  }

  resetCategory(categoryId) {
    let changed = false;
    for (const def of CONFIGURABLE_PARAMS) {
      if (def.category === categoryId && this.values.get(def.id) !== def.default) {
        this.values.set(def.id, def.default);
        def.apply(def.default, this.runtime);
        changed = true;
      }
    }
    if (changed) this.#notify('*', null);
    return changed;
  }

  resetAll() {
    let changed = false;
    for (const def of CONFIGURABLE_PARAMS) {
      if (this.values.get(def.id) !== def.default) {
        this.values.set(def.id, def.default);
        def.apply(def.default, this.runtime);
        changed = true;
      }
    }
    if (changed) this.#notify('*', null);
    return changed;
  }

  isModified(id) {
    const def = this.paramMap.get(id);
    if (!def) return false;
    if (def.type === 'number') {
      return Math.abs(Number(this.values.get(id)) - Number(def.default)) > 1e-6;
    }
    return this.values.get(id) !== def.default;
  }

  getModifiedCount(categoryId = null) {
    let count = 0;
    for (const def of CONFIGURABLE_PARAMS) {
      if (categoryId && def.category !== categoryId) continue;
      if (this.isModified(def.id)) count++;
    }
    return count;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  #notify(id, value) {
    for (const fn of this.listeners) {
      fn(id, value);
    }
  }
}
