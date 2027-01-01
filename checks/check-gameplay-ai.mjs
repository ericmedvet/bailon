import assert from 'node:assert/strict';
import { Config, computeBodyDimensions, GK_DIVE_SPECS, GK_DIVE_SOURCES, computeGkDiveProfile } from '../app/config.js';
import { computeTvAutoFov } from '../app/math.js';
import { ParamRegistry, CONFIGURABLE_PARAMS } from '../app/params.js';
import {
  CollisionEngine,
  resolveBallGoalCollisions,
  resolveMannequinGoalCollisions,
  resolveStandingTackleContact,
  resolveSlideTackleContact,
  resolveGkSmotherContact,
  evaluateCollisionFoul,
  closestPointsSegmentSegment3D,
  testSweptBallEllipticalCapsule,
  buildFallbackGkCapsules,
  computeGkBallControlEvaluation,
  selectBestGkDiveForShot
} from '../app/collisions.js';
import { OffballAgent, OffballAgentPlanner, OffballAgentMover, buildMoverObstaclesNorm, predictBallAtGoalPlane } from '../app/offball-agent.js';
import { CpuGamer, computeCpuGamerActuatorFreqHz, evaluateCpuSlideTackleScore, computeHoldRepeatPassPenalty } from '../app/cpu-gamer.js';
import { MatchRulesEngine, MATCH_PHASES, RESTART_TYPES, projectTargetForR4, separateKickoffTeamTargets } from '../app/match-rules.js';
import {
  computePlayerTurnRate,
  getActiveMaxTurnRate,
  PlayerController,
  estimatePassDistance,
  computePassElevationRad,
  computeAimAssistFixFactor,
  computePassPowerAssistFixFactor,
  solveIdealPassSpeed,
  computeAssistedKickHeading,
  computeShotElevAssistFixFactor,
  estimateBallHeightAtDistance,
  solveMaxGoalShotElevation,
  computePassCurve,
  computeShotAftertouchSpinStep,
  estimateCurvedPassChordDir,
  estimateAirborneFirstBounce,
  computeBallReceiveTarget,
  selectProbableReceiver,
  selectManualSwitchPlayer
} from '../app/player.js';
import { FORMATIONS, listFormations, evaluateRoleNormalizedTarget, assignTeamPlayersToFormation } from '../app/formations.js';
import {
  RefereePlanner,
  LinesmanPlanner,
  OfficialController,
  evaluateRefereeArcPoint,
  findRefereeRestartTarget,
  chooseLateralPointPose,
  deriveOfficialKit
} from '../app/officials.js';
import { DynamicPoseController } from '../app/poses.js';

const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
const halfL = 52.5;
const halfW = 34.0;

// 1. ParamRegistry integrity & live apply/reset
{
  const reg = new ParamRegistry();
  assert.ok(CONFIGURABLE_PARAMS.length >= 77, `Expected >= 77 params, got ${CONFIGURABLE_PARAMS.length}`);
  const ids = new Set();
  for (const p of CONFIGURABLE_PARAMS) {
    assert.ok(!ids.has(p.id), `Duplicate param id: ${p.id}`);
    ids.add(p.id);
    assert.equal(reg.get(p.id), p.default, `Initial value must equal default for ${p.id}`);
  }
  assert.equal(Config.ball.freePhysics.airDrag, 0.40);
  assert.equal(Config.player.kickChargeDuration, 0.25);
  assert.equal(Config.player.passMinSpeed, 8.0);
  assert.equal(Config.player.passMaxSpeed, 25.0);
  assert.equal(Config.player.passMaxSpeedHigh, 44.0);
  assert.equal(computePassElevationRad(0.0, 0.0), 0, 'Low pass <= 50% charge must have 0 deg elevation');
  assert.equal(computePassElevationRad(0.5, 0.0), 0, 'Low pass at 50% charge must have 0 deg elevation');
  assert.ok(Math.abs((computePassElevationRad(0.75, 0.0) * 180) / Math.PI - 5.0) < 1e-6, 'Low pass at 75% charge must lift 5 deg');
  assert.ok(Math.abs((computePassElevationRad(1.0, 0.0) * 180) / Math.PI - 10.0) < 1e-6, 'Low pass at 100% charge must lift 10 deg');
  assert.ok(Math.abs((computePassElevationRad(1.0, 1.0) * 180) / Math.PI - 34.0) < 1e-6, 'High pass at 100% charge must preserve 34 deg max loft');
  assert.equal(Config.player.shootMaxSpeedByStrength[2], 40.0);
  reg.set('offballAgent.markZoneFraction', 45);
  assert.equal(Config.offballAgent.markZoneFraction, 0.45);
  reg.set('offballAgent.laneMinAngleDeg', 35);
  assert.equal(Config.offballAgent.laneMinAngleDeg, 35);
  reg.set('visual.tvWideFov', 38);
  reg.set('visual.tvNarrowFov', 20);
  reg.set('visual.tvLeadTime', 0.80);
  reg.set('player.passAssistConeDeg', 30);
  reg.set('player.aimAssistMaxFix5s', 0.90);
  assert.equal(Config.visual.tvWideFov, 38);
  assert.equal(Config.visual.tvNarrowFov, 20);
  assert.equal(Config.visual.tvLeadTime, 0.80);
  assert.equal(Config.player.passAssistConeDeg, 30);
  assert.equal(Config.player.aimAssistMaxFix5s, 0.90);
  reg.resetAll();
  assert.equal(Config.offballAgent.markZoneFraction, 0.30);
  assert.equal(Config.offballAgent.laneMinAngleDeg, 25);
  assert.equal(Config.visual.tvWideFov, 34);
  assert.equal(Config.visual.tvNarrowFov, 22);
  assert.equal(Config.visual.tvLeadTime, 0.55);
  assert.equal(Config.player.passAssistConeDeg, 40);
  assert.equal(Config.player.aimAssistMaxFix5s, 0.95);
  assert.equal(Config.player.passPowerAssistMaxFix5s, 0.85);
  assert.equal(Config.collisions.ballControlReachExtra, 0.80);
}

// 2. Regulation FIFA goal physics (posts, crossbar, back/side nets, clean mouth)
{
  const r = Config.ball.radius;
  const L = Config.fullField.length;
  const g = Config.goals;

  const pPost = { x: 52.5 - 0.12, y: 1.0, z: 3.72 };
  const vPost = { x: 15, y: 0, z: 0 };
  assert.equal(resolveBallGoalCollisions(pPost, vPost, r, L, g)?.hit, 'post');
  assert.ok(vPost.x < -11.5 && vPost.x > -12.5);

  const pBar = { x: 52.5 - 0.12, y: 2.50, z: 0 };
  const vBar = { x: 16, y: 0, z: 0 };
  assert.equal(resolveBallGoalCollisions(pBar, vBar, r, L, g)?.hit, 'post');
  assert.ok(vBar.x < -12.4 && vBar.x > -13.2);

  const pNet = { x: 52.5 + g.depth - 0.04, y: 1.0, z: 0.5 };
  const vNet = { x: 20, y: 2, z: 4 };
  assert.equal(resolveBallGoalCollisions(pNet, vNet, r, L, g)?.hit, 'net');
  assert.ok(Math.abs(vNet.x + 20 * g.netRestitution) < 1e-6);
  assert.ok(Math.abs(vNet.z - 4 * g.netTangentialDamp) < 1e-6);

  const pCenter = { x: 52.5, y: 1.0, z: 0 };
  const vCenter = { x: 22, y: 0, z: 0 };
  assert.equal(resolveBallGoalCollisions(pCenter, vCenter, r, L, g), null);

  // Single-goal half-pitch ([1]): +X goal collides, -X end does not
  const pLeftPost = { x: -22.5 + 0.12, y: 1.0, z: 3.72 };
  const vLeftPost = { x: -15, y: 0, z: 0 };
  assert.equal(resolveBallGoalCollisions(pLeftPost, vLeftPost, r, 45, g, [1]), null);
  const pRightPost = { x: 22.5 - 0.12, y: 1.0, z: 3.72 };
  const vRightPost = { x: 15, y: 0, z: 0 };
  assert.equal(resolveBallGoalCollisions(pRightPost, vRightPost, r, 45, g, [1])?.hit, 'post');

  // Mannequin vs goalposts & crossbar: zero interpenetration + gentle kinetic restitution
  const makeMockMannequin = (x, z, heading, speed, yMin = 0, yMax = 1.80, radius = 0.26) => {
    const m = {
      visible: true,
      rootPosition: { x, y: 0, z },
      heading,
      lastTranslationalSpeed: speed,
      knockbackVelocity: { x: 0, z: 0 },
      getCollisionProxy() {
        return { x: this.rootPosition.x, z: this.rootPosition.z, radius, yMin, yMax };
      },
      getHorizontalVelocity(out = { x: 0, y: 0, z: 0 }) {
        out.x = Math.sin(this.heading) * this.lastTranslationalSpeed + this.knockbackVelocity.x;
        out.y = 0;
        out.z = Math.cos(this.heading) * this.lastTranslationalSpeed + this.knockbackVelocity.z;
        return out;
      },
      applyCollisionImpulse(dvx, dvz) {
        this.knockbackVelocity.x += dvx;
        this.knockbackVelocity.z += dvz;
      }
    };
    return m;
  };

  // (a) Running straight into +X right post (x = 52.5, z = +3.72): pushed out, bounces back
  const mPost = makeMockMannequin(52.5 - 0.18, 3.72, Math.PI * 0.5, 6.0);
  const evPost = resolveMannequinGoalCollisions([mPost], L, g, [-1, 1]);
  assert.equal(evPost.length, 1);
  assert.equal(evPost[0].hit, 'post');
  const distPost = Math.hypot(mPost.rootPosition.x - 52.5, mPost.rootPosition.z - 3.72);
  assert.ok(distPost >= 0.26 + g.postRadius - 1e-6, `Mannequin must not penetrate post (dist=${distPost})`);
  const vAfter = mPost.getHorizontalVelocity();
  const expectedRebound = -6.0 * g.mannequinPostRestitution;
  assert.ok(
    Math.abs(vAfter.x - expectedRebound) < 1e-5,
    `Expected gentle restitution vx=${expectedRebound}, got ${vAfter.x}`
  );

  // (b) Running cleanly through goal mouth under crossbar (yMax = 2.15 < 2.44): unobstructed
  const mUnder = makeMockMannequin(52.5, 0.0, Math.PI * 0.5, 5.0, 0, 2.15);
  assert.equal(resolveMannequinGoalCollisions([mUnder], L, g, [-1, 1]).length, 0);

  // (c) Airborne mannequin clipping crossbar (yMax = 2.60 > 2.44): pushed clear + restitution
  const mBar = makeMockMannequin(52.5 - 0.15, 0.0, Math.PI * 0.5, 4.0, 0.8, 2.60);
  const evBar = resolveMannequinGoalCollisions([mBar], L, g, [-1, 1]);
  assert.equal(evBar.length, 1);
  assert.equal(evBar[0].hit, 'crossbar');
  assert.ok(52.5 - mBar.rootPosition.x >= 0.26 + g.postRadius - 1e-6);
}

// 3. OffballAgentPlanner total-priority FSM: Defensive (B ~ I > M > T) & Offensive (R ~ L > T)
{
  const planner = new OffballAgentPlanner();
  const teammates = [
    { id: 'GK',  posNorm: { u: -0.95, v: 0.0 }, isGk: true,  sprintSpeed: 5.0 },
    { id: 'CM',  posNorm: { u: 0.10,  v: 0.0 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'LCB', posNorm: { u: -0.60, v: 0.0 }, isGk: false, sprintSpeed: 5.25 }
  ];
  const oppCarrier = { id: 'O_CAR', posNorm: { u: 0.15, v: 0.0 }, isGk: false };
  const oppAtt = { id: 'O_ATT', posNorm: { u: -0.58, v: 0.05 }, isGk: false };

  // Enter M on unmarked attacker in defensive 30%
  const planM = planner.observeAndPlan({
    ballNorm: oppCarrier.posNorm, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false, ballCarrierNorm: oppCarrier.posNorm,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates, opponents: [oppCarrier, oppAtt]
  }, fieldOpts);
  assert.equal(planner.stateCode, 'M');
  assert.equal(planM.urgent, false);

  // Direct M -> B preemption when opponent carrier dribbles close to LCB
  oppCarrier.posNorm = { u: -0.56, v: 0.0 };
  const planB = planner.observeAndPlan({
    ballNorm: oppCarrier.posNorm, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false, ballCarrierNorm: oppCarrier.posNorm,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates, opponents: [oppCarrier, oppAtt]
  }, fieldOpts);
  assert.equal(planner.stateCode, 'B');
  assert.equal(planB.urgent, true);

  // Direct B -> I when free ball travels past LCB
  const planI = planner.observeAndPlan({
    ballNorm: { u: -0.60, v: -0.05 }, ballVelNorm: { u: 0, v: 6.0 },
    hasTeamPossession: false, ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates, opponents: [oppCarrier, oppAtt]
  }, fieldOpts);
  assert.equal(planner.stateCode, 'I');
  assert.equal(planI.urgent, true);

  // Offensive L (Passing Lane): concentric rings (9m / 14m / 20m) + exact angular bisector (Option 1)
  // Place carrier in own half (u = -0.40) so all 3 support teammates have u < 0 (isolating L from opponent-half D)
  const pLane = new OffballAgentPlanner();
  const pLane2 = new OffballAgentPlanner();
  const pLane3 = new OffballAgentPlanner();
  const savedLaneN = Config.offballAgent.laneSupportCount;
  Config.offballAgent.laneSupportCount = 3;
  const cLaneU = -0.40;
  const cLaneMeters = cLaneU * halfL;
  const offTeammates = [
    { id: 'CAR', posNorm: { u: cLaneU, v: 0.0 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'TM1', posNorm: { u: (cLaneMeters + 6.0) / halfL,  v: 0.0 }, isGk: false, sprintSpeed: 5.25 }, // rank 1 -> 9m ring
    { id: 'TM2', posNorm: { u: cLaneU, v: 16.0 / halfW }, isGk: false, sprintSpeed: 5.25 }, // rank 2 -> 14m ring
    { id: 'TM3', posNorm: { u: (cLaneMeters - 22.0) / halfL, v: 0.0 }, isGk: false, sprintSpeed: 5.25 } // rank 3 -> 20m ring
  ];
  // Two opponents at +30 deg and -30 deg around C -> exact bisector between them is 0 deg (halfGap = 30 deg >= 25 deg!)
  const deg30 = Math.PI / 6;
  const offOpps = [
    { id: 'O1', posNorm: { u: (cLaneMeters + 7.0 * Math.cos(deg30)) / halfL,  v: (7.0 * Math.sin(deg30)) / halfW },  speed: 0, isGk: false },
    { id: 'O2', posNorm: { u: (cLaneMeters + 7.0 * Math.cos(-deg30)) / halfL, v: (7.0 * Math.sin(-deg30)) / halfW }, speed: 0, isGk: false }
  ];
  const obsLane = {
    ballNorm: { u: cLaneU, v: 0 }, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: { u: cLaneU, v: 0 },
    formationId: '4-4-2', isGk: false,
    teammates: offTeammates, opponents: offOpps
  };
  const planL  = pLane.observeAndPlan({ ...obsLane, roleCode: 'RCM', selfId: 'TM1' }, fieldOpts);
  const planL2 = pLane2.observeAndPlan({ ...obsLane, roleCode: 'RM',  selfId: 'TM2' }, fieldOpts);
  const planL3 = pLane3.observeAndPlan({ ...obsLane, roleCode: 'LCM', selfId: 'TM3' }, fieldOpts);
  Config.offballAgent.laneSupportCount = savedLaneN;

  assert.equal(pLane.stateCode, 'L');
  assert.equal(pLane2.stateCode, 'L');
  assert.equal(pLane3.stateCode, 'L');
  assert.equal(planL.urgent, false);
  const r1 = Math.hypot(planL.targetNorm.u * halfL - cLaneMeters, planL.targetNorm.v * halfW);
  const r2 = Math.hypot(planL2.targetNorm.u * halfL - cLaneMeters, planL2.targetNorm.v * halfW);
  const r3 = Math.hypot(planL3.targetNorm.u * halfL - cLaneMeters, planL3.targetNorm.v * halfW);
  assert.ok(Math.abs(r1 - 9.0) < 0.05, `Rank 1 must sit on 9m ring, got ${r1}`);
  assert.ok(Math.abs(r2 - 14.0) < 0.05, `Rank 2 must sit on 14m ring, got ${r2}`);
  assert.ok(Math.abs(r3 - 20.0) < 0.05, `Rank 3 must sit on 20m ring, got ${r3}`);
  // TM1 at 0 deg between +30 deg and -30 deg must land on exact 0 deg bisector (qv ~ 0, qu ~ cLaneMeters + 9m)
  assert.ok(Math.abs((planL.targetNorm.u * halfL - cLaneMeters) - 9.0) < 0.05 && Math.abs(planL.targetNorm.v * halfW) < 0.05,
    'Rank 1 must pick exact 0 deg bisector between +/-30 deg opponents');

  // If opponents narrow to +/-15 deg (halfGap = 15 deg < 25 deg), TM1 must swing out to the wider open bisector!
  const deg15 = Math.PI / 12;
  const planLNarrow = pLane.observeAndPlan({
    ...obsLane, roleCode: 'RCM', selfId: 'TM1',
    opponents: [
      { id: 'O1', posNorm: { u: (cLaneMeters + 4.0 * Math.cos(deg15)) / halfL,  v: (4.0 * Math.sin(deg15)) / halfW },  speed: 0, isGk: false },
      { id: 'O2', posNorm: { u: (cLaneMeters + 4.0 * Math.cos(-deg15)) / halfL, v: (4.0 * Math.sin(-deg15)) / halfW }, speed: 0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'L');
  assert.ok(planLNarrow.targetNorm.u * halfL - cLaneMeters < 0,
    'When forward gap is narrower than laneMinAngleDeg (15 < 25), TM1 must choose the wide open bisector');

  // Direct L -> R on pass release toward TM1:
  // (a) with nearby opponents (offOpps ~5m from meet), dynamic time urgency sets urgent === true!
  const planR = pLane.observeAndPlan({
    ballNorm: { u: (cLaneMeters + 0.5) / halfL, v: 0 }, ballVelNorm: { u: 12.0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'TM1',
    teammates: offTeammates, opponents: offOpps
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'R');
  assert.equal(planR.urgent, true, 'Contested state R (Receive) with close opponents must set urgent === true');

  // (b) with distant opponents (uncontested pass), state R stays urgent === false to save stamina!
  const planROpen = pLane.observeAndPlan({
    ballNorm: { u: (cLaneMeters + 0.5) / halfL, v: 0 }, ballVelNorm: { u: 12.0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'TM1',
    teammates: offTeammates,
    opponents: [{ id: 'OFAR', posNorm: { u: 0.6, v: 0.6 }, speed: 0, isGk: false }]
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'R');
  assert.equal(planROpen.urgent, false, 'Uncontested state R (Receive) must stay urgent === false');

  // State F (Free / Get Open): priority R ~ L > F > T
  const pFree = new OffballAgentPlanner();
  // Carrier back in own half with 2 closer teammates taking L -> LF is rank 3 (eligible for F, not L)
  const ballBack = { u: -0.40, v: 0.0 };
  // Compute LF natural target in 4-4-2 when possessing at ballBack = (-0.40, 0)
  const lfTactic = pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF',
    teammates: [
      { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'LF',  posNorm: { u: -0.05, v: -0.2 }, isGk: false, sprintSpeed: 5.25 }
    ],
    opponents: []
  }, fieldOpts).targetNorm;

  const freeTeammates = [
    { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
    { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'RW',  posNorm: { u: lfTactic.u, v: 0.70 }, isGk: false, sprintSpeed: 5.25 }, // wide-open teammate takes D slot so marked LF evaluates F
    { id: 'LF',  posNorm: { ...lfTactic }, isGk: false, sprintSpeed: 5.25 }
  ];

  // (a) Fast marker (> 2.5 m/s) -> must NOT enter F
  const a1Pos = { u: lfTactic.u + 1.5 / halfL, v: lfTactic.v };
  const a2Pos = { u: a1Pos.u, v: a1Pos.v + 8.0 / halfW }; // lateral line A2-A1 -> perpendiculars point +u and -u
  const oppGk = { id: 'OGK', posNorm: { u: 0.95, v: 0.0 }, speed: 0.0, isGk: true };
  pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF', selfNorm: lfTactic,
    teammates: freeTeammates,
    opponents: [
      oppGk,
      { id: 'A1', posNorm: a1Pos, speed: 4.5, isGk: false },
      { id: 'A2', posNorm: a2Pos, speed: 0.0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pFree.stateCode, 'T', 'Fast marker (>= 2.5 m/s) must not trigger F');

  // (b) Slow marker (< 2.5 m/s) with A1 & A2 as last defenders -> forward N is offside, so F picks pocket N (-u)!
  const planFOnsidePocket = pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF', selfNorm: lfTactic,
    teammates: freeTeammates,
    opponents: [
      oppGk,
      { id: 'A1', posNorm: a1Pos, speed: 1.0, isGk: false },
      { id: 'A2', posNorm: a2Pos, speed: 0.0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pFree.stateCode, 'F', 'Settled marker (< 2.5m, < 2.5m/s) near T must enter F');
  assert.equal(planFOnsidePocket.urgent, false, 'F must have urgent === false');
  assert.ok(planFOnsidePocket.targetNorm.u < a1Pos.u,
    'When forward N is offside, F must pick the onside pocket point (-u)');
  assert.ok(Math.abs((a1Pos.u - planFOnsidePocket.targetNorm.u) * halfL - 5.0) < 0.05,
    'Perpendicular distance from A1 must equal d = 5.0 m');

  // (c) Deeper defender keeps both perpendicular N1/N2 onside -> F picks forward (+u) closer to opponent goal!
  const deeperDef = { id: 'ODEF', posNorm: { u: a1Pos.u + 12.0 / halfL, v: 0.1 }, speed: 0.0, isGk: false };
  const planFDeep = pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF', selfNorm: lfTactic,
    teammates: freeTeammates,
    opponents: [
      oppGk,
      deeperDef,
      { id: 'A1', posNorm: a1Pos, speed: 0.5, isGk: false },
      { id: 'A2', posNorm: a2Pos, speed: 0.0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pFree.stateCode, 'F');
  assert.ok(planFDeep.targetNorm.u > a1Pos.u,
    'When both perpendicular points are legal, F must pick the one closer to opponent goal (+u)');

  // (d) Neither N is legal (one out-of-bounds over touchline, one offside) -> fall back to A2!
  const pFreeEdge = new OffballAgentPlanner();
  const nearTouchU = Math.max(0.25, lfTactic.u);
  const edgeSelf = { u: lfTactic.u, v: lfTactic.v };
  // Construct A1 near right touchline (v = (halfW - 2.0)/halfW) and A2 diagonally so one N is out-of-bounds (+v) and the other is offside (+u)
  // Actually simpler: place LF near right touchline in RM/RB or force tactic match with A1 at (u=0.35, v=32.5/34) and A2 at (u=0.35 - 3/52.5, v=32.5/34 - 3/34)
  // A2 - A1 = (-3, -3) -> perpendiculars are (+3.535, -3.535) [offside! +u] and (-3.535, +3.535) [v = 36.0 > 33.0 out of bounds!]
  const edgeA1 = { u: lfTactic.u, v: (halfW - 1.5) / halfW };
  const edgeA2 = { u: edgeA1.u - 3.0 / halfL, v: (halfW - 4.5) / halfW };
  // Use RM on the right flank whose tactic target is near right touchline, or test directly with freeTacticMaxDistance temporary bump
  const savedTacticR = Config.offballAgent.freeTacticMaxDistance;
  Config.offballAgent.freeTacticMaxDistance = 50.0;
  const planFFallback = pFreeEdge.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF',
    selfNorm: { u: edgeA1.u - 1.0 / halfL, v: edgeA1.v },
    teammates: [
      { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'LW',  posNorm: { u: edgeA1.u - 1.0 / halfL, v: -0.50 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'LF',  posNorm: { u: edgeA1.u - 1.0 / halfL, v: edgeA1.v }, isGk: false, sprintSpeed: 5.25 }
    ],
    opponents: [
      oppGk,
      { id: 'A1', posNorm: edgeA1, speed: 0.5, isGk: false },
      { id: 'A2', posNorm: edgeA2, speed: 0.0, isGk: false }
    ]
  }, fieldOpts);
  Config.offballAgent.freeTacticMaxDistance = savedTacticR;
  assert.equal(pFreeEdge.stateCode, 'F');
  assert.ok(Math.abs(planFFallback.targetNorm.u - edgeA2.u) < 1e-5 && Math.abs(planFFallback.targetNorm.v - edgeA2.v) < 1e-5,
    'When one N is offside and the other is out-of-bounds, F must fall back to A2');

  // (e) Drift > 3.0 m from natural T target -> exits F back to T
  const driftedSelf = { u: lfTactic.u - 3.6 / halfL, v: lfTactic.v };
  pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF', selfNorm: driftedSelf,
    teammates: freeTeammates,
    opponents: [
      oppGk,
      { id: 'A1', posNorm: { u: driftedSelf.u + 1.0 / halfL, v: driftedSelf.v }, speed: 0.5, isGk: false },
      { id: 'A2', posNorm: a2Pos, speed: 0.0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pFree.stateCode, 'T', 'Drifting > 3m from natural T target must exit F back to T');
}

// 4. OffballAgentMover 3-regime motor policy (W / J / R)
{
  const mover = new OffballAgentMover();
  const selfNorm = { u: 0, v: 0 };
  const targetClose = { u: 1.10 / halfL, v: 0 }; // 1.10m (< 1.25m walk threshold, > 0.95m resume) along +u (heading = pi/2)
  const targetFar   = { u: 15.0 / halfL, v: 0 }; // 15m along +u

  // Non-urgent + close (< 1.25m) -> Walk (W: moveMag < 0.80, sprint = false)
  const aWalkClose = mover.observeAndMove({ targetNorm: targetClose, urgent: false, selfNorm, selfHeadingNorm: Math.PI * 0.5 }, fieldOpts);
  assert.equal(aWalkClose.sprint, false);
  assert.ok(aWalkClose.moveMag < Config.player.stickJogThreshold, 'Non-urgent close target must walk (W)');

  // Non-urgent + far (15m) + aligned -> Jog (J: moveMag = 1.0, sprint = false — never sprints when !urgent!)
  const aJogFar = mover.observeAndMove({ targetNorm: targetFar, urgent: false, selfNorm, selfHeadingNorm: Math.PI * 0.5 }, fieldOpts);
  assert.equal(aJogFar.sprint, false, 'Non-urgent target must never sprint even when far');
  assert.ok(aJogFar.moveMag > Config.player.stickJogThreshold, 'Non-urgent far aligned target must jog (J)');

  // Radical direction reversal (180 deg) emits target dirNorm in J (sprint=false); PlayerController performs universal stop-and-pivot!
  const aRev = mover.observeAndMove({ targetNorm: targetFar, urgent: false, selfNorm, selfHeadingNorm: -Math.PI * 0.5 }, fieldOpts);
  assert.ok(aRev.dirNorm !== null && aRev.sprint === false && aRev.moveMag > Config.player.stickJogThreshold,
    'Reversal in mover must emit target dirNorm in J (sprint=false), delegating brake-to-S pivot to PlayerController');

  // Urgent + aligned (0 deg <= 30 deg) -> Sprint (R: sprint = true, moveMag = 1.0)
  const aSprint = mover.observeAndMove({ targetNorm: targetClose, urgent: true, selfNorm, selfHeadingNorm: Math.PI * 0.5 }, fieldOpts);
  assert.equal(aSprint.sprint, true, 'Urgent aligned target must sprint (R)');
  assert.equal(aSprint.moveMag, 1.0);

  // Urgent + misaligned (90 deg > 30 deg) -> Jog (J: sprint = false, moveMag = 1.0, never walks when urgent)
  const aUrgentTurn = mover.observeAndMove({ targetNorm: targetClose, urgent: true, selfNorm, selfHeadingNorm: 0 }, fieldOpts);
  assert.equal(aUrgentTurn.sprint, false, 'Urgent misaligned (>30 deg) must not sprint');
  assert.ok(aUrgentTurn.moveMag > Config.player.stickJogThreshold, 'Urgent misaligned must jog (J), not walk');

  // Settled ball-facing alignment (T incl. GK, L, F, M, CPU Rc):
  // Arrived player facing away (180 deg) from ball rotates via W (moveMag = 0.40), stops once <= 8 deg,
  // and does NOT ping-pong back to target after ~0.6m pivot drift (< 1.40 m ceiling)!
  const faceMover = new OffballAgentMover();
  const ballAhead = { u: 15.0 / halfL, v: 0 };
  const aFaceStart = faceMover.observeAndMove({
    targetNorm: selfNorm,
    urgent: false,
    selfNorm,
    selfHeadingNorm: -Math.PI * 0.5, // back turned to ball (+u)
    ballNorm: ballAhead
  }, fieldOpts);
  assert.ok(aFaceStart.dirNorm && aFaceStart.dirNorm.u > 0.99, 'Settled back-turned player must rotate toward ball');
  assert.equal(aFaceStart.sprint, false);
  assert.ok(aFaceStart.moveMag < Config.player.stickJogThreshold, 'Settled ball-facing rotation must use W (moveMag < 0.80)');

  // After pivoting to face the ball and drifting 1.05 m toward it, player stays settled in S (zero ping-pong!)
  const driftedSelf = { u: 1.05 / halfL, v: 0 };
  const aFaceDone = faceMover.observeAndMove({
    targetNorm: selfNorm,
    urgent: false,
    selfNorm: driftedSelf,
    selfHeadingNorm: Math.PI * 0.5, // now facing +u (0 deg err <= 8 deg)
    ballNorm: ballAhead
  }, fieldOpts);
  assert.equal(aFaceDone.dirNorm, null, 'Once aligned with ball after ~1.05m drift, player must settle in S without ping-ponging');

  // When tactical target actually shifts far (>= 1.50 m), mover resumes tracking targetNorm normally
  const aResume = faceMover.observeAndMove({
    targetNorm: { u: -1.5 / halfL, v: 0 },
    urgent: false,
    selfNorm: driftedSelf,
    selfHeadingNorm: Math.PI * 0.5,
    ballNorm: ballAhead
  }, fieldOpts);
  assert.ok(aResume.dirNorm && aResume.dirNorm.u < -0.99, 'Once target shifts beyond drift ceiling, mover must resume tracking target');
}

// 5. Per-pose & per-transition hard heading maxTurnRate caps (0 on GF/GB in/out, 0.8 on kicks, Infinity elsewhere)
{
  const ctrl = new DynamicPoseController('standing');
  assert.equal(getActiveMaxTurnRate(ctrl), Infinity, 'Standing must be unrestricted');

  ctrl.requestPose('groundFront');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'S -> GF must forbid turning (0)');

  ctrl.reset('groundFront');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GF must forbid turning (0)');
  ctrl.requestPose('jogging');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GF -> J stand-up must forbid turning (0)');

  ctrl.reset('groundBack');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GB must forbid turning (0)');
  ctrl.requestPose('standing');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GB -> S stand-up must forbid turning (0)');

  ctrl.reset('standingBall');
  ctrl.requestPose('standing', { speed: 'H' });
  assert.equal(getActiveMaxTurnRate(ctrl), 0.8, 'Kick release transition must cap turn rate to 0.8 rad/s');

  ctrl.reset('running');
  ctrl.requestPose('running', { speed: 'M' });
  assert.equal(getActiveMaxTurnRate(ctrl), 0.8, 'First-touch run kick must cap turn rate to 0.8 rad/s');

  ctrl.reset('jogging');
  ctrl.requestPose('jogging', { speed: 'M' });
  assert.equal(getActiveMaxTurnRate(ctrl), 0.8, 'First-touch jog kick must cap turn rate to 0.8 rad/s');

  // Verify 4-tier turn rates (S > W > J > R), per-gait ball-possession factors (J=5.0, Jb=2.80), and split Agility 1★ factors
  assert.ok(
    computePlayerTurnRate(0, false, 5) > computePlayerTurnRate(1, false, 5) &&
    computePlayerTurnRate(1, false, 5) > computePlayerTurnRate(2, false, 5) &&
    computePlayerTurnRate(2, false, 5) > computePlayerTurnRate(3, false, 5),
    'Turn rates must decrease strictly across S > W > J > R'
  );
  assert.ok(Math.abs(computePlayerTurnRate(2, false, 5) - 5.0) < 1e-6, 'J (5★, no ball) turn rate must be 5.0 rad/s');
  assert.ok(Math.abs(computePlayerTurnRate(2, true, 5) - 2.8) < 1e-6, 'Jb (5★, ball) turn rate must remain 2.80 rad/s (5.0 * 0.56)');
  {
    const prevNoBall = Config.player.agilityTurnMinFactorNoBall;
    const prevBall = Config.player.agilityTurnMinFactorBall;
    Config.player.agilityTurnMinFactorNoBall = 0.50;
    Config.player.agilityTurnMinFactorBall = 0.25;
    assert.ok(Math.abs(computePlayerTurnRate(2, false, 1) - 2.5) < 1e-6, '1★ no-ball turn rate must use agilityTurnMinFactorNoBall');
    assert.ok(Math.abs(computePlayerTurnRate(2, true, 1) - 0.7) < 1e-6, '1★ ball turn rate must use agilityTurnMinFactorBall');
    Config.player.agilityTurnMinFactorNoBall = prevNoBall;
    Config.player.agilityTurnMinFactorBall = prevBall;
  }
  const gaitMock = {
    poseController: new DynamicPoseController('standing'),
    heading: Math.PI * 0.5,
    agility: 3,
    stamina: 3,
    strength: 3,
    rootPosition: { x: 0, y: 0, z: 0 }
  };
  const gaitPc = new PlayerController(gaitMock);
  gaitPc.update(0.02, { moveX: 1, moveZ: 0, moveMag: 0.70, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'walking', 'Stick magnitude <= 0.80 must select W');
  gaitMock.poseController.reset('standing');
  gaitPc.update(0.02, { moveX: 1, moveZ: 0, moveMag: 0.85, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'jogging', 'Stick magnitude > 0.80 without sprint must select J');
  gaitMock.poseController.reset('jogging');
  gaitPc.stamina = 0.60;
  gaitPc.update(0.50, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(gaitPc.stamina, 0.60, 'Jogging (J) must neither drain nor recover stamina at default 0%/s');
  gaitPc.update(0.02, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: true }, false, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'running', 'Sprint (C) from J must select R');

  // Universal stop-and-pivot inside PlayerController (fair for human, CPU & offball):
  // Reversing stick 180 deg while in J, Jb, R, or Rb automatically brakes to S/Sb, then relaunches fast from S/Sb!
  gaitMock.poseController.reset('jogging');
  gaitMock.heading = Math.PI * 0.5; // facing +X
  gaitPc.update(0.02, { moveX: -1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'standing', '180 deg stick flip from J must brake to S');

  gaitMock.poseController.reset('joggingBall');
  gaitMock.heading = Math.PI * 0.5;
  gaitPc.update(0.02, { moveX: -1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'standingBall', '180 deg stick flip from Jb must brake to Sb');

  gaitMock.poseController.reset('running');
  gaitMock.heading = Math.PI * 0.5;
  gaitPc.update(0.02, { moveX: -1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: true }, false, null);
  assert.equal(gaitMock.poseController.transition?.toPose, 'standing', '180 deg stick flip from R must brake to S even with sprint held');

  // Walking (W) stays fluid on 180 deg turn without halting to S
  gaitMock.poseController.reset('walking');
  gaitMock.heading = Math.PI * 0.5;
  gaitPc.update(0.02, { moveX: -1, moveZ: 0, moveMag: 0.5, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(gaitMock.poseController.transition, null, '180 deg turn in W stays smoothly in W without halting to S');

  // Exercise PlayerController.update directly on standing, grounded stand-up (zero heading drift), and kick release
  const mockMannequin = {
    poseController: new DynamicPoseController('groundFront'),
    heading: 0.5,
    agility: 5,
    stamina: 3,
    strength: 3,
    rootPosition: { x: 0, y: 0, z: 0 }
  };
  const pc = new PlayerController(mockMannequin);
  const moveRight = { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false };
  pc.update(0.05, moveRight, false, null); // requests GF -> S, heading must NOT change
  assert.equal(mockMannequin.heading, 0.5, 'Heading must stay frozen during GF');
  pc.update(0.10, moveRight, false, null); // mid GF -> S stand-up, heading must STILL NOT change
  assert.equal(mockMannequin.heading, 0.5, 'Heading must stay frozen during GF -> S stand-up');
}

// 6. Pass distance estimation (low vs high loft), deterministic Technique aim assist & probable receiver switch
{
  const lowPass = estimatePassDistance(22.0, 0);
  const highPass = estimatePassDistance(44.0, (34 * Math.PI) / 180);
  assert.ok(lowPass.totalDist > 14 && lowPass.totalDist < 23, `Low 22 m/s pass dist expected ~18m at 8 m/s² friction, got ${lowPass.totalDist}`);
  assert.ok(highPass.totalDist > 65 && highPass.firstBounceDist > 55, `High 44 m/s pass must carry far, got ${highPass.totalDist}`);
  assert.ok(highPass.totalDist > lowPass.totalDist * 3.0);

  assert.ok(Math.abs(computeAimAssistFixFactor(5) - 0.95) < 1e-6);
  assert.ok(Math.abs(computeAimAssistFixFactor(1) - 0.38) < 1e-6);

  // Pass assist: two teammates nearly on +X ray (heading = pi/2): TM_NEAR at 7m, TM_FAR at 25m
  const kickerPos = { x: 0, z: 0 };
  const teammates = [
    { id: 'TM_NEAR', x: 7.0,  z: 0.4 },
    { id: 'TM_FAR',  x: 25.0, z: -1.0 }
  ];
  const tapRes = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos, totalSpeed: 8.5, elevRad: 0, technique: 5, teammates
  });
  assert.equal(tapRes.targetId, 'TM_NEAR', 'Light pass must select nearer teammate on same ray');
  assert.equal(tapRes.assisted, true);

  const longRes = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos, totalSpeed: 22.0, elevRad: 0, technique: 5, teammates
  });
  assert.equal(longRes.targetId, 'TM_FAR', 'Full-power pass must select farther teammate on same ray');

  // 1★ Technique corrects significantly less than 5★ Technique deterministically
  const res1s = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5 + 0.25, lockedHeading: Math.PI * 0.5,
    kickerPos, totalSpeed: 8.5, elevRad: 0, technique: 1, teammates: [{ id: 'TM', x: 8.0, z: 0 }]
  });
  const res5s = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5 + 0.25, lockedHeading: Math.PI * 0.5,
    kickerPos, totalSpeed: 8.5, elevRad: 0, technique: 5, teammates: [{ id: 'TM', x: 8.0, z: 0 }]
  });
  assert.ok(Math.abs(res5s.heading - Math.PI * 0.5) < Math.abs(res1s.heading - Math.PI * 0.5));

  // Shot assist: aiming 12 deg wide of goal at x=+26.25 gets pulled toward goal corner; aiming 60 deg away stays unassisted
  const goal = { x: 26.25, innerWidth: 7.32 };
  const shotWide = computeAssistedKickHeading({
    action: 'shoot', rawHeading: Math.PI * 0.5 + 0.35, lockedHeading: Math.PI * 0.5 + 0.20,
    kickerPos: { x: 8.75, z: 0 }, totalSpeed: 28, elevRad: 0.2, technique: 5, targetGoal: goal
  });
  assert.equal(shotWide.assisted, true);
  assert.ok(shotWide.heading < Math.PI * 0.5 + 0.35, 'Shot just outside post must be pulled back toward goal frame');

  const shotWayOff = computeAssistedKickHeading({
    action: 'shoot', rawHeading: -Math.PI * 0.5, lockedHeading: -Math.PI * 0.5,
    kickerPos: { x: 5.0, z: 0 }, totalSpeed: 28, elevRad: 0.2, technique: 5, targetGoal: goal
  });
  assert.equal(shotWayOff.assisted, false, 'Shot aimed backward away from goal must remain unassisted');
  assert.equal(shotWayOff.elevAssisted, false, 'Backward shot outside cone must not trigger elevation assist');
  assert.equal(shotWayOff.elevRad, 0.2);

  // Shot elevation assist:
  // (a) Over-crossbar blast from 12m (28 deg, 30 m/s): 5★ Technique pulls cleanly under 2.44m bar; 1★ pulls less
  const rawHighElev = (28 * Math.PI) / 180;
  const shotHigh5s = computeAssistedKickHeading({
    action: 'shoot', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 14.25, z: 0 }, totalSpeed: 30, elevRad: rawHighElev, technique: 5, targetGoal: goal
  });
  const shotHigh1s = computeAssistedKickHeading({
    action: 'shoot', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 14.25, z: 0 }, totalSpeed: 30, elevRad: rawHighElev, technique: 1, targetGoal: goal
  });
  assert.equal(shotHigh5s.elevAssisted, true);
  assert.ok(shotHigh5s.elevRad < shotHigh1s.elevRad && shotHigh1s.elevRad < rawHighElev,
    'Shot elevation assist must pull over-crossbar shots down more strongly at 5★ than 1★ Technique');
  const yAtGoal5s = estimateBallHeightAtDistance(30, shotHigh5s.elevRad, 12.0);
  assert.ok(yAtGoal5s > 0 && yAtGoal5s < 2.35, `5★ assisted high shot must cross under 2.44m crossbar, got y=${yAtGoal5s}`);

  // (b) Close-range low shot already cleanly under bar (10m, 8 deg): elevation stays untouched
  const rawCloseLow = (8 * Math.PI) / 180;
  const shotCloseLow = computeAssistedKickHeading({
    action: 'shoot', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 16.25, z: 0 }, totalSpeed: 24, elevRad: rawCloseLow, technique: 5, targetGoal: goal
  });
  assert.equal(shotCloseLow.elevAssisted, false, 'Close-range shot already under crossbar must preserve raw elevation');
  assert.equal(shotCloseLow.elevRad, rawCloseLow);

  // (c) Long-range shot (>= 16m, e.g. 22m) aimed flat at 6 deg: always lifted to at least 10 deg (even at 1★ Technique)
  const rawFlat = (6 * Math.PI) / 180;
  const shotLong1s = computeAssistedKickHeading({
    action: 'shoot', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 4.25, z: 0 }, totalSpeed: 28, elevRad: rawFlat, technique: 1, targetGoal: goal
  });
  assert.equal(shotLong1s.elevAssisted, true);
  assert.ok(
    shotLong1s.elevRad >= ((10 * Math.PI) / 180) - 1e-4,
    `Long-range shot (>=16m) must enforce >= 10 deg minimum elevation, got ${(shotLong1s.elevRad * 180) / Math.PI} deg`
  );
  assert.ok(computeShotElevAssistFixFactor(5) > computeShotElevAssistFixFactor(1));
  assert.ok(solveMaxGoalShotElevation(30, 12, 1.99) < rawHighElev);

  // Automatic probable receiver selection (excludes kicker, picks first along forward ray)
  const rec = selectProbableReceiver(
    { x: 0.5, z: 0 },
    { x: 14.0, y: 0, z: 0 },
    [
      { id: 'P1', x: 0, z: 0 },
      { id: 'P2', x: 12, z: 1.5 },
      { id: 'P3', x: 22, z: 0.2 }
    ],
    { kickerId: 'P1' }
  );
  assert.equal(rec?.id, 'P2', 'Probable receiver must pick first teammate along pass ray excluding kicker');

  // Very short pass whose estimated stopping point is within 33% of kicker->receiver distance stays on kicker
  const shortRec = selectProbableReceiver(
    { x: 0.5, z: 0 },
    { x: 4.5, y: 0, z: 0 },
    [
      { id: 'P1', x: 0, z: 0 },
      { id: 'P2', x: 12, z: 0.5 },
      { id: 'P3', x: 22, z: 0.2 }
    ],
    { kickerId: 'P1' }
  );
  assert.equal(shortRec?.id, 'P1', 'Very short pass (<33% of kicker->receiver distance) must keep control on kicker');

  // In-place locomotion transition promotion (S->W => Sb->Wb) preserves normalized progress; non-locomotion stays rejected
  const promoCtrl = new DynamicPoseController('standing');
  promoCtrl.requestPose('walking');
  promoCtrl.update(0.18); // 50% of 0.36s S->W
  assert.equal(promoCtrl.canPromoteLocomotionTransitionToBall(), true, 'S->W must be promotable to Sb->Wb');
  const promotedTo = promoCtrl.promoteLocomotionTransitionToBall();
  assert.equal(promotedTo, 'walkingBall');
  assert.equal(promoCtrl.transition.fromPose, 'standingBall');
  assert.equal(promoCtrl.transition.toPose, 'walkingBall');
  assert.ok(Math.abs(promoCtrl.transition.elapsed - 0.18) < 1e-6, 'Promoted S->W must preserve elapsed progress');
  promoCtrl.update(0.25); // finish transition
  assert.equal(promoCtrl.isTransitioning(), false);
  assert.equal(promoCtrl.currentPose, 'walkingBall', 'Promoted S->W must land cleanly in walkingBall');

  const fallCtrl = new DynamicPoseController('standing');
  fallCtrl.requestPose('groundFront');
  assert.equal(fallCtrl.canPromoteLocomotionTransitionToBall(), false, 'Fall transitions must never be promotable');

  // Mini OffballAgent fixed-target state T mode (used by non-active teammates in Play)
  const miniAgent = new OffballAgent();
  miniAgent.reset({ x: -14, z: 0 }, { teamSide: 1, fieldLength: 52.5, fieldWidth: 68.0 });
  const miniMove = miniAgent.stepWorld(0.1, {
    worldPos: { x: -4, z: 0 },
    worldHeading: -Math.PI * 0.5,
    fixedTargetWorld: { x: -14, z: 0 },
    teamSide: 1,
    fieldLength: 52.5,
    fieldWidth: 68.0
  });
  assert.equal(miniAgent.stateCode, 'T', 'Fixed-target OffballAgent must stay in state T');
  assert.equal(miniMove.hasMove, true, 'Displaced teammate must move back toward spawn');
  assert.ok(miniMove.moveX < -0.9, `Expected movement along -X toward spawn, got ${miniMove.moveX}`);

  // Buffered in-possession kick released mid-transition (e.g. while Sb->Wb is running) must fire right after transition ends
  const bufCtrl = new DynamicPoseController('standingBall');
  bufCtrl.requestPose('walkingBall'); // 0.36s transition in progress
  const bufMannequin = {
    poseController: bufCtrl,
    heading: Math.PI * 0.5,
    agility: 3,
    stamina: 3,
    strength: 3,
    technique: 3,
    rootPosition: { x: 0, y: 0, z: 0 }
  };
  const bufPc = new PlayerController(bufMannequin);
  // Hold A for 0.12s during Sb->Wb, then release while Sb->Wb is still running
  bufPc.update(0.12, { moveX: 1, moveZ: 0, hasMove: true, pass: true, shoot: false, sprint: false }, true, null);
  bufCtrl.update(0.12);
  bufPc.update(0.02, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false }, true, null);
  assert.ok(bufPc.pendingPossessionKick !== null, 'Kick released mid-transition must be buffered, not dropped');
  // Finish Sb->Wb transition, next update must fire releaseBall automatically
  bufCtrl.update(0.30);
  assert.equal(bufCtrl.isTransitioning(), false);
  assert.equal(bufCtrl.currentPose, 'walkingBall');
  bufPc.update(0.02, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(bufPc.pendingPossessionKick, null);
  assert.equal(bufCtrl.transition?.customCurve, 'releaseBall', 'Buffered kick must trigger releaseBall immediately after transition');

  // Two-stage first-touch kick: free steering while ball is in (aimLockRange, chargeRange],
  // then heading locks & stick aims the kick once ball enters <= aimLockRange!
  const ftMannequin = {
    poseController: new DynamicPoseController('jogging'),
    heading: 0.0, // initially facing +Z
    agility: 5,
    stamina: 3,
    strength: 3,
    technique: 5,
    spawnConfig: { id: 'FT1' },
    rootPosition: { x: 0, y: 0, z: 0 }
  };
  const ftBall = {
    enabled: true,
    mode: 'free',
    kickIgnoreTimer: 0,
    lastKickerId: null,
    freePosition: { x: 4.0, y: 0.15, z: 0 }, // 4.0m away (> 2.2m aimLockRange, <= 6.0m chargeRange)
    captured: false,
    captureForFirstTouch() { this.captured = true; }
  };
  const ftPc = new PlayerController(ftMannequin);
  // Press & hold A while steering toward +X (ball at 4.0m): charge builds AND heading turns freely toward +X!
  ftPc.update(0.15, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: true, shoot: false, sprint: false }, false, ftBall);
  assert.equal(ftPc.chargeMode, 'firstTouch', 'Must start charging first-touch at 4.0m');
  assert.equal(ftPc.firstTouchAimLocked, false, 'Heading must stay unlocked above aimLockRange (2.2m)');
  assert.ok(ftPc.chargeLevel > 0.35, `Power bar must charge freely during approach, got ${ftPc.chargeLevel}`);
  assert.ok(ftMannequin.heading > 0.3, `Player must still steer toward ball while pre-charging, got heading=${ftMannequin.heading}`);

  // Ball enters aimLockRange (1.8m <= 2.2m): heading locks and stick now deflects kick aim (left/right)!
  const headingAtLock = ftMannequin.heading;
  ftBall.freePosition.x = 1.8;
  ftPc.update(0.05, { moveX: 0, moveZ: 1, moveMag: 1.0, hasMove: true, pass: true, shoot: false, sprint: false }, false, ftBall);
  assert.equal(ftPc.firstTouchAimLocked, true, 'Heading must lock once ball enters aimLockRange (2.2m)');
  assert.equal(ftMannequin.heading, headingAtLock, 'Body heading must stay frozen inside aimLockRange');
  assert.ok(Math.abs(ftPc.aimAngleRad) > 0.15, 'Stick inside aimLockRange must steer the kick aim angle');

  // Release A at 1.2m (<= 1.45m strikeRange): fires J->J first-touch kick!
  ftBall.freePosition.x = 1.2;
  ftPc.update(0.02, { moveX: 0, moveZ: 1, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, false, ftBall);
  assert.equal(ftBall.captured, true, 'Releasing A inside strikeRange must fire the first-touch kick');
  assert.equal(ftMannequin.poseController.transition?.customCurve, 'firstTouchKick');

  // Deterministic pass-power assist (low ground & high aerial, scaling linearly with Technique 1★..5★)
  assert.ok(computePassPowerAssistFixFactor(5) > computePassPowerAssistFixFactor(1));
  const target18m = [{ id: 'TM_18', x: 18, z: 0 }];
  const weakTap5s = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 7.0, elevRad: 0.0, loftFactor: 0.0,
    minSpeed: 6.5, maxSpeed: 22.0, technique: 5, teammates: target18m
  });
  const weakTap1s = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 7.0, elevRad: 0.0, loftFactor: 0.0,
    minSpeed: 6.5, maxSpeed: 22.0, technique: 1, teammates: target18m
  });
  assert.equal(weakTap5s.powerAssisted, true);
  assert.ok(weakTap5s.speed > weakTap1s.speed && weakTap1s.speed > 7.0,
    `5★ power assist (${weakTap5s.speed}) must boost weak tap more than 1★ (${weakTap1s.speed})`);
  const highPass5s = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 40.0, elevRad: (30 * Math.PI) / 180, loftFactor: 0.95,
    minSpeed: 6.5, maxSpeed: 44.0, technique: 5, teammates: target18m
  });
  assert.ok(highPass5s.speed < 28.0, `High aerial pass to 18m teammate must dial down overcooked 40 m/s -> ${highPass5s.speed}`);
  const noTargetManual = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 12.0, elevRad: 0.0, loftFactor: 0.0,
    minSpeed: 6.5, maxSpeed: 22.0, technique: 5, teammates: []
  });
  assert.equal(noTargetManual.powerAssisted, false);
  assert.equal(noTargetManual.speed, 12.0, 'Without a teammate in cone, pass speed must stay strictly manual');

  // Velocity-lead inside computeAssistedKickHeading: teammate moving along +Z must shift assisted heading toward +Z
  const movingTm = [{ id: 'TM_RUN', x: 14, z: 0, vx: 0, vz: 5.0 }];
  const staticTm = [{ id: 'TM_STD', x: 14, z: 0, vx: 0, vz: 0.0 }];
  const leadAssist = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 12.0, elevRad: 0.0, loftFactor: 0.0,
    minSpeed: 6.5, maxSpeed: 22.0, technique: 5, teammates: movingTm
  });
  const staticAssist = computeAssistedKickHeading({
    action: 'pass', rawHeading: Math.PI * 0.5, lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 }, totalSpeed: 12.0, elevRad: 0.0, loftFactor: 0.0,
    minSpeed: 6.5, maxSpeed: 22.0, technique: 5, teammates: staticTm
  });
  assert.ok(leadAssist.heading < staticAssist.heading - 0.05,
    `Moving +Z teammate must pull heading toward +Z (smaller angle from +Z): ${leadAssist.heading} vs ${staticAssist.heading}`);

  // Origin-pose turn rate during transitions: S->J keeps standing pivot rate (18 rad/s), R->S keeps sprint rate (2.1 rad/s)
  const trStandMock = {
    poseController: new DynamicPoseController('standing'),
    heading: 0.0, agility: 5, stamina: 3, strength: 3, rootPosition: { x: 0, y: 0, z: 0 }
  };
  trStandMock.poseController.requestPose('jogging'); // S -> J transition active
  const trStandPc = new PlayerController(trStandMock);
  trStandPc.update(0.10, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.ok(trStandMock.heading > 1.4, `S->J must turn at origin S rate (~18 rad/s -> ~1.57 rad in 0.1s), got ${trStandMock.heading}`);

  const trRunMock = {
    poseController: new DynamicPoseController('running'),
    heading: 0.0, agility: 5, stamina: 3, strength: 3, rootPosition: { x: 0, y: 0, z: 0 }
  };
  trRunMock.poseController.requestPose('standing'); // R -> S transition active
  const trRunPc = new PlayerController(trRunMock);
  trRunPc.update(0.10, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.ok(trRunMock.heading < 0.28, `R->S must turn at origin R rate (~2.1 rad/s -> ~0.21 rad in 0.1s), got ${trRunMock.heading}`);

  // Shared computeBallReceiveTarget: on-line receiver steps slightly toward the incoming ball (facing it), not away
  const onLineMeet = computeBallReceiveTarget({
    playerPos: { x: 10, z: 0.3 },
    playerHeading: -Math.PI * 0.5,
    runnerSpeed: 4.0,
    ballPos: { x: 0, z: 0 },
    ballVel: { x: 12, z: 0 },
    halfL,
    halfW
  });
  assert.ok(onLineMeet.x < 10.0 && Math.abs(onLineMeet.z) < 0.05,
    `On-line receiver must step toward incoming ball on the line, got (${onLineMeet.x}, ${onLineMeet.z})`);

  // Shared manual player switch (button D): blocked when own team holds ball; toggles between 1st & 2nd closest to ball otherwise
  const squad = [
    { id: 'P1', x: -10, z: 0 },
    { id: 'P2', x:   2, z: 0 },
    { id: 'P3', x:   8, z: 0 }
  ];
  assert.equal(
    selectManualSwitchPlayer({ x: 3, z: 0 }, squad, { activePlayerId: 'P2', teamHasBallControl: true }),
    null,
    'Manual switch D must be forbidden when a teammate controls the ball'
  );
  // Closest to ball (x=3) is P2, 2nd closest is P3: if P1 is active -> picks P2 (1st closest)
  assert.equal(
    selectManualSwitchPlayer({ x: 3, z: 0 }, squad, { activePlayerId: 'P1', teamHasBallControl: false })?.id,
    'P2',
    'Manual switch D must pick closest controllable player when not already active'
  );
  // If P2 (1st closest) is already active -> picks P3 (2nd closest)
  assert.equal(
    selectManualSwitchPlayer({ x: 3, z: 0 }, squad, { activePlayerId: 'P2', teamHasBallControl: false })?.id,
    'P3',
    'Manual switch D must toggle to 2nd closest controllable player when 1st closest is already active'
  );
  // 3-player cycle (2 closest + soonest-approaching remaining player under linear velocity CPA):
  // P1 & P2 are closest to ball at (0,0) moving (+4,0); between P3 (stationary at x=-9) and
  // P4 (sprinting from x=11 toward ball at vx=-6, closing at 10 m/s -> meets in ~1.1 s), P4 wins 3rd slot!
  const dynSquad = [
    { id: 'P1', x:  2, z: 0, vx: 0,  vz: 0 },
    { id: 'P2', x: -3, z: 0, vx: 0,  vz: 0 },
    { id: 'P3', x: -9, z: 0, vx: 0,  vz: 0 },
    { id: 'P4', x: 11, z: 0, vx: -6, vz: 0 }
  ];
  const dynBallVel = { x: 4, z: 0 };
  assert.equal(
    selectManualSwitchPlayer({ x: 0, z: 0 }, dynSquad, { activePlayerId: 'P1', teamHasBallControl: false, ballVel: dynBallVel })?.id,
    'P2',
    '3-player manual switch D: 1st -> 2nd closest'
  );
  assert.equal(
    selectManualSwitchPlayer({ x: 0, z: 0 }, dynSquad, { activePlayerId: 'P2', teamHasBallControl: false, ballVel: dynBallVel })?.id,
    'P4',
    '3-player manual switch D: 2nd closest -> soonest-approaching remaining player (CPA over P3)'
  );
  assert.equal(
    selectManualSwitchPlayer({ x: 0, z: 0 }, dynSquad, { activePlayerId: 'P4', teamHasBallControl: false, ballVel: dynBallVel })?.id,
    'P1',
    '3-player manual switch D: 3rd candidate wraps cleanly back to 1st closest'
  );

  // Switching active player must suppress held B/A button memory so newly controlled player never auto-slides/tackles
  {
    const mNew = {
      spawnConfig: { id: 'SW_NEW' },
      poseController: new DynamicPoseController('jogging'),
      rootPosition: { x: 0, y: 0, z: 0 },
      facing: 0,
      preferredFoot: 'right',
      strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3, intelligence: 3
    };
    const pcNew = new PlayerController(mNew);
    pcNew.suppressHeldButtonsUntilRelease();
    // Next frame: B is still held from the previous player's shot -> must NOT trigger slide tackle!
    pcNew.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: false, shoot: true, sprint: false }, false, null);
    assert.notEqual(mNew.poseController.transition?.variant, 'slide', 'Held B from previous player must NOT trigger slide tackle after switch');
    // Release B -> clears latch; subsequent fresh B press triggers slide tackle normally
    pcNew.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: false, shoot: false, sprint: false }, false, null);
    pcNew.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: false, shoot: true, sprint: false }, false, null);
    assert.equal(mNew.poseController.transition?.variant, 'slide', 'Fresh B press after release must trigger slide tackle normally');
  }
}

// 9. CpuGamer 3-layer architecture (cpu-gamer-intent + cpu-gamer-actuator + cpu-gamer-presser)
{
  assert.ok(
    computeCpuGamerActuatorFreqHz(1) < computeCpuGamerActuatorFreqHz(3) &&
    computeCpuGamerActuatorFreqHz(3) < computeCpuGamerActuatorFreqHz(5),
    'CPU actuator frequency must increase monotonically from 1★ to 5★'
  );

  // HOLD -> Receive when free ball in team possession
  const cpu = new CpuGamer(5);
  cpu.reset(true);
  const rcInput = cpu.step(0.02, {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 10, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: null,
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, isGk: false, sprintSpeed: 5.25 },
    teammates: [{ id: 'A1', x: 0, z: 0, isGk: false }],
    opponents: [],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpu.intentCode, 'H');
  assert.equal(cpu.actuatorCode, 'Rc');
  assert.equal(rcInput.hasMove, true);
  assert.ok(rcInput.moveX > 0.9, 'Receive must move toward the free ball');

  // HOLD -> Evade when carrier is pressured with no open teammate
  const evInput = cpu.step(0.25, {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 0, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: -Math.PI * 0.5, isGk: false, sprintSpeed: 5.25 },
    teammates: [{ id: 'A1', x: 0, z: 0, isGk: false }],
    opponents: [{ id: 'B1', x: 3.0, z: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpu.actuatorCode, 'Ev');
  assert.ok(evInput.hasMove && evInput.moveX < -0.5, 'Evade must dribble away from opponent at +X');

  // HOLD -> Pass (quantized A hold & release via CpuGamerPresser) when pressured and clean teammate is ahead
  const cpuPass = new CpuGamer(5);
  cpuPass.reset(true);
  // Advance past initial post-receive cooldown (0.65 * 0.65 = 0.42s)
  const passObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 0, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, isGk: false, sprintSpeed: 5.25 },
    teammates: [
      { id: 'A1', x: 0, z: 0, isGk: false },
      { id: 'A2', x: 10, z: 0, isGk: false }
    ],
    opponents: [{ id: 'B1', x: -3.0, z: 1.0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  };
  let passHeldFrames = 0;
  let passReleasedAfterHold = false;
  let prevHeld = false;
  for (let i = 0; i < 60; i++) {
    const inp = cpuPass.step(0.02, passObs);
    if (inp.pass) passHeldFrames++;
    if (prevHeld && !inp.pass) {
      passReleasedAfterHold = true;
      break;
    }
    prevHeld = inp.pass;
  }
  assert.equal(cpuPass.actuatorCode, 'Pa');
  assert.ok(passHeldFrames >= 2, `Presser must physically hold A across multiple frames, got ${passHeldFrames}`);
  assert.equal(passReleasedAfterHold, true, 'Presser must cleanly release A once quantized hold duration completes');
  assert.equal(Object.keys(Config.cpuGamer.passChargeLevels).length, 5, 'Expected 5 quantized pass charge levels');

  // Velocity-lead test: teammate moving along +Z must shift pass aim toward +Z
  const cpuLead = new CpuGamer(5);
  cpuLead.reset(true);
  const leadObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 0, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, speed: 0, isGk: false, sprintSpeed: 5.25 },
    teammates: [
      { id: 'A1', x: 0, z: 0, vx: 0, vz: 0, isGk: false },
      { id: 'A2', x: 12, z: 0, vx: 0, vz: 5.0, isGk: false }
    ],
    opponents: [{ id: 'B1', x: -3.0, z: 0, vx: 0, vz: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  };
  let aimedMoveZ = 0;
  let lastMoveZ = 0;
  for (let i = 0; i < 40; i++) {
    const inp = cpuLead.step(0.02, leadObs);
    if (inp.hasMove) {
      lastMoveZ = inp.moveZ;
      // Rotate active heading toward requested pre-turn direction (simulating standing pivot)
      const targetH = Math.atan2(inp.moveX, inp.moveZ);
      leadObs.activePlayer.heading = targetH;
    }
    if (inp.pass) {
      aimedMoveZ = inp.moveZ;
      break;
    }
  }
  assert.ok(
    aimedMoveZ > 0.25 || lastMoveZ > 0.25,
    `Unified running-line pass must lead teammate sprinting at +5 m/s along +Z (not stale feet!), got aimedMoveZ=${aimedMoveZ}, lastMoveZ=${lastMoveZ}`
  );

  // Time-based interception test in Pa:
  // (a) Opponent 2m off-line near passer (x=1.5, z=2.0) facing away (+Z) CANNOT intercept -> CPU passes!
  const cpuNearBack = new CpuGamer(5);
  cpuNearBack.reset(true);
  const nearBackObs = {
    teamSide: 1, hasTeamPossession: true, teamHasBallControl: true, activeHasBall: true,
    ballPos: { x: 0, z: 0 }, ballVel: { x: 0, z: 0 }, ballCarrierPos: { x: 0, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: 0, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A2', x: 14, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false }
    ],
    opponents: [{ id: 'B1', x: 1.5, z: 2.0, vx: 0, vz: 0, heading: 0, sprintSpeed: 6.0, isGk: false }],
    fieldLength: 105, fieldWidth: 68
  };
  let passedPastNearOpp = false;
  for (let i = 0; i < 40; i++) {
    const inp = cpuNearBack.step(0.02, nearBackObs);
    if (inp.pass) { passedPastNearOpp = true; break; }
  }
  assert.equal(passedPastNearOpp, true, 'Back-turned opponent 2m off-line near passer must not block pass');

  // (b) Opponent 2m off-line near receiver (x=18, z=2.0) facing the line (-Z, heading=pi) CAN intercept -> CPU evades!
  const cpuFarFront = new CpuGamer(5);
  cpuFarFront.reset(true);
  const farFrontObs = {
    teamSide: 1, hasTeamPossession: true, teamHasBallControl: true, activeHasBall: true,
    ballPos: { x: 0, z: 0 }, ballVel: { x: 0, z: 0 }, ballCarrierPos: { x: 0, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: 0, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A2', x: 19, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false }
    ],
    opponents: [
      { id: 'B1', x: -3.0, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, sprintSpeed: 6.0, isGk: false },
      { id: 'B2', x: 18.0, z: 2.0, vx: 0, vz: 0, heading: Math.PI, sprintSpeed: 6.0, isGk: false }
    ],
    fieldLength: 105, fieldWidth: 68
  };
  let passedIntoInterceptor = false;
  for (let i = 0; i < 40; i++) {
    const inp = cpuFarFront.step(0.02, farFrontObs);
    if (inp.pass) { passedIntoInterceptor = true; break; }
  }
  assert.equal(passedIntoInterceptor, false, 'Frontal opponent 2m off-line at 18m must block pass via interception time');

  // (c) Unified Pass (Pa) high loft selection: when near teammates are blocked and a far outfield teammate at 44m
  //     is genuinely wide open (opponents only mid-field, >20m from landing spot), CPU selects high loft inside Pa!
  const cpuLoft = new CpuGamer(5);
  cpuLoft.reset(true);
  const loftObs = {
    teamSide: 1, hasTeamPossession: true, teamHasBallControl: true, activeHasBall: true,
    ballPos: { x: -20, z: 0 }, ballVel: { x: 0, z: 0 }, ballCarrierPos: { x: -20, z: 0 },
    activePlayer: { id: 'A1', x: -20, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: -20, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A_NEAR', x: -8, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false },  // marked tightly
      { id: 'A_FAR',  x: 24, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false }   // 44m away, wide open!
    ],
    opponents: [
      { id: 'B_PRESS', x: -25, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, sprintSpeed: 6.0, isGk: false },
      { id: 'B_MARK',  x: -8.5, z: 0.4, vx: 0, vz: 0, heading: 0, sprintSpeed: 6.0, isGk: false },
      { id: 'B_MID',   x: 2, z: 0, vx: 0, vz: 0, heading: 0, sprintSpeed: 6.0, isGk: false } // 22m from landing -> safe
    ],
    fieldLength: 105, fieldWidth: 68
  };
  let loftPressInput = null;
  for (let i = 0; i < 40; i++) {
    const inp = cpuLoft.step(0.02, loftObs);
    if (inp.pass) { loftPressInput = inp; break; }
  }
  assert.equal(cpuLoft.actuatorCode, 'Pa', 'Unified pass must stay in state Pa even for high lofted switch');
  assert.ok(loftPressInput && loftPressInput.moveX < -0.7,
    `High loft inside Pa must pull stick opposite (+X heading -> moveX < -0.7), got moveX=${loftPressInput?.moveX}`);

  // (d) 360-deg landing-zone race: an opponent 9m from the far receiver (who can sprint there during ~2.2s flight)
  //     must REJECT the reckless lofted pass, AND lofted passes to own GK (isGk: true) must also be rejected!
  const cpuRecklessLoft = new CpuGamer(5);
  cpuRecklessLoft.reset(true);
  const recklessLoftObs = {
    ...loftObs,
    opponents: [
      ...loftObs.opponents,
      { id: 'B_LAND', x: 15, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, sprintSpeed: 6.0, isGk: false } // 9m from A_FAR
    ]
  };
  let firedRecklessLoft = false;
  for (let i = 0; i < 40; i++) {
    if (cpuRecklessLoft.step(0.02, recklessLoftObs).pass) { firedRecklessLoft = true; break; }
  }
  assert.equal(firedRecklessLoft, false, 'Opponent 9m from landing spot must reject reckless 44m lofted pass');

  const cpuGkLoft = new CpuGamer(5);
  cpuGkLoft.reset(true);
  const gkLoftObs = {
    ...loftObs,
    teammates: [
      { id: 'A1', x: -20, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A_GK', x: 24, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: true }
    ]
  };
  let firedGkLoft = false;
  for (let i = 0; i < 40; i++) {
    if (cpuGkLoft.step(0.02, gkLoftObs).pass) { firedGkLoft = true; break; }
  }
  assert.equal(firedGkLoft, false, 'High lofted pass must never target own goalkeeper (isGk: true)');

  // (e) Per-CPU pass bias overrides: lowering both low & high biases to -0.50 makes CPU favor Evade over passing!
  const cpuDribbler = new CpuGamer(5);
  cpuDribbler.setPassBiases({ low: -0.50, high: -0.50 });
  cpuDribbler.reset(true);
  let dribblerPassed = false;
  for (let i = 0; i < 40; i++) {
    if (cpuDribbler.step(0.02, passObs).pass) { dribblerPassed = true; break; }
  }
  assert.equal(dribblerPassed, false, 'Lowering both low & high pass biases to -0.50 must suppress passing in favor of Evade');
  assert.equal(cpuDribbler.actuatorCode, 'Ev');

  // PRESS -> Switch (D tap) when another outfield teammate is much closer to the ball, then Chase
  const cpuDef = new CpuGamer(5);
  cpuDef.reset(false);
  const swInput = cpuDef.step(0.02, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 10, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 10, z: 0 },
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, isGk: false, sprintSpeed: 5.25 },
    teammates: [
      { id: 'A1', x: 0, z: 0, isGk: false },
      { id: 'A2', x: 8, z: 0, isGk: false }
    ],
    opponents: [{ id: 'B1', x: 10, z: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuDef.intentCode, 'P');
  assert.equal(cpuDef.actuatorCode, 'Sw');
  assert.equal(swInput.switchPlayer, true, 'PRESS must tap D when a teammate is much closer to the ball');

  // Next frame must clear single-frame D pulse and chase when active player is already closest
  const chInput = cpuDef.step(0.25, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 10, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 10, z: 0 },
    activePlayer: { id: 'A2', x: 6, z: 0, heading: Math.PI * 0.5, isGk: false, sprintSpeed: 5.25 },
    teammates: [
      { id: 'A1', x: 0, z: 0, isGk: false },
      { id: 'A2', x: 6, z: 0, isGk: false }
    ],
    opponents: [{ id: 'B1', x: 10, z: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(chInput.switchPlayer, false, 'D tap must be a single-frame impulse');
  assert.equal(cpuDef.actuatorCode, 'Ch');
  assert.equal(chInput.sprint, true, 'Chase must sprint toward opponent carrier when aligned');

  // Shared OffballAgentMover in CpuGamer (Ch): if chaser overshoots target (active x=14 > target x=10 while heading +X)
  // at 15 Hz mover cadence — even before the next actuator tick (dt = 0.08s) — it drops sprint and points back (-X)
  // so PlayerController immediately executes the universal stop-and-pivot brake to S!
  const chOvershootInput = cpuDef.step(0.08, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 10, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 10, z: 0 },
    activePlayer: { id: 'A2', x: 14, z: 0, heading: Math.PI * 0.5, speed: 5.5, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A2', x: 14, z: 0, isGk: false }],
    opponents: [{ id: 'B1', x: 10, z: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(chOvershootInput.hasMove, true, 'Chaser via shared mover must point back toward overshot target');
  assert.ok(chOvershootInput.moveX < -0.9, 'Overshot chaser must aim back along -X (triggering PlayerController brake-to-S)');
  assert.equal(chOvershootInput.sprint, false, 'Overshot chaser must immediately drop sprint');

  // Shared OffballAgentMover in CpuGamer (Rc): close receive target (<1.25m) with urgent=false must walk (moveMag < 0.80)
  const cpuRcWalk = new CpuGamer(5);
  cpuRcWalk.reset(true);
  const rcWalkInput = cpuRcWalk.step(0.02, {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 1.10, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: null,
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, speed: 0, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 0, z: 0, isGk: false }],
    opponents: [],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuRcWalk.actuatorCode, 'Rc');
  assert.equal(rcWalkInput.hasMove, true);
  assert.equal(rcWalkInput.sprint, false);
  assert.ok(rcWalkInput.moveMag < 0.80, `Close uncontested Rc via shared mover must walk (moveMag < 0.80), got ${rcWalkInput.moveMag}`);

  // Dynamic arrival-time urgency on contested Rc: when an opponent can reach the loose ball in time,
  // Rc flips urgent = true and sprints (R) on equal footing with Ch!
  const cpuRcContested = new CpuGamer(5);
  cpuRcContested.reset(true);
  const rcContestedInput = cpuRcContested.step(0.02, {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 6.0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: null,
    activePlayer: { id: 'A1', x: 0, z: 0, heading: Math.PI * 0.5, speed: 0, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 0, z: 0, isGk: false }],
    opponents: [{ id: 'B1', x: 13.0, z: 0, heading: -Math.PI * 0.5, sprintSpeed: 6.8, isGk: false }], // 7m away -> tOpp ~ 0.9s <= tSelfJog(1.5s) + 0.6s
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuRcContested.actuatorCode, 'Rc');
  assert.equal(rcContestedInput.sprint, true, 'Contested loose ball in Rc must sprint (urgent = true) to match Ch');

  // Two-stage first-touch pass in CpuGamer (HOLD, !activeHasBall):
  // A1 at (0, -1.2) runs along +Z/-X to meet an incoming pass rolling from (-3.8, 0) along +X (meet ~ (-0.49, 0) in 0.36s):
  // Stage 1 (ballDist ~ 3.98m > 2.2m) charges A while steering via mover along (-X, +Z) onto the ball line;
  // Stage 2 (ballDist <= 2.2m) keeps A held and switches stick to aim toward open teammate A2 at (+5, +12) (+X, +Z)!
  const cpuFt = new CpuGamer(5);
  cpuFt.reset(true);
  const ftBaseObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: -3.8, y: 0.11, z: 0 },
    ballVel: { x: 10.0, z: 0 },
    ballCarrierPos: null,
    activePlayer: { id: 'A1', x: 0, z: -1.2, heading: 0.0, speed: 3.5, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: 0, z: -1.2, vx: 0, vz: 3.5, heading: 0.0, isGk: false },
      { id: 'A2', x: 5, z: 12, vx: 0, vz: 0, heading: Math.PI, isGk: false } // inside ±55° cone of approach, wide open!
    ],
    opponents: [
      { id: 'B1', x: -2.0, z: 2.0, vx: 0, vz: 0, heading: Math.PI, sprintSpeed: 6.0, isGk: false } // pressuring near meet
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  const ftStage1 = cpuFt.step(0.02, ftBaseObs);
  assert.equal(cpuFt.actuatorCode, 'Pa', 'Incoming pass with wide-open teammate in approach cone under pressure must arm first-touch Pa');
  assert.equal(ftStage1.pass, true, 'Stage 1 first-touch must begin holding A before ball arrives');
  assert.ok(ftStage1.moveZ > 0.70 && ftStage1.moveX < 0,
    `Stage 1 (>2.2m) must keep mover steering along (-X, +Z) onto ball line, got (${ftStage1.moveX}, ${ftStage1.moveZ})`);

  // Ball arrives inside aimLockRange (dist ~ 1.4m <= 2.2m): presser switches to linearized aim stick toward A2 (+X, +Z)!
  const ftStage2 = cpuFt.step(0.02, {
    ...ftBaseObs,
    ballPos: { x: -1.5, y: 0.11, z: 0 },
    activePlayer: { ...ftBaseObs.activePlayer, x: -0.3, z: -0.7 }
  });
  assert.ok(ftStage2.moveX > 0.45 && ftStage2.moveZ > 0.35,
    `Stage 2 (<=2.2m) must emit linearized aim stick toward teammate (+X, +Z), got (${ftStage2.moveX}, ${ftStage2.moveZ})`);

  // Opponent running into the first-touch lane during tBallToMeet must reject the dirty one-touch pass!
  const cpuFtClosingOpp = new CpuGamer(5);
  cpuFtClosingOpp.reset(true);
  const ftBlockedInput = cpuFtClosingOpp.step(0.02, {
    ...ftBaseObs,
    opponents: [
      ...ftBaseObs.opponents,
      { id: 'B_CUT', x: 0.2, z: 4.5, vx: 3.5, vz: 0, heading: Math.PI * 0.5, sprintSpeed: 6.5, isGk: false }
    ]
  });
  assert.equal(cpuFtClosingOpp.actuatorCode, 'Rc', 'First-touch pass must be rejected when an opponent moves into the lane before strike');
  assert.equal(ftBlockedInput.pass, false);

  // Open-space first-touch guards:
  // teammate 180 deg behind approach heading (-Z) OR high ball (>1.35m) must stay in Rc!
  const cpuFtBack = new CpuGamer(5);
  cpuFtBack.reset(true);
  const ftBackInput = cpuFtBack.step(0.02, {
    ...ftBaseObs,
    teammates: [
      { id: 'A1', x: 0, z: -1.2, vx: 0, vz: 3.5, heading: 0.0, isGk: false },
      { id: 'A_BEHIND', x: 0, z: -14, vx: 0, vz: 0, heading: 0.0, isGk: false }
    ]
  });
  assert.equal(cpuFtBack.actuatorCode, 'Rc', 'First-touch pass must ignore teammate 180 deg behind approach heading');
  assert.equal(ftBackInput.pass, false);

  const cpuFtHigh = new CpuGamer(5);
  cpuFtHigh.reset(true);
  const ftHighInput = cpuFtHigh.step(0.02, {
    ...ftBaseObs,
    ballPos: { x: -3.8, y: 1.80, z: 0 }
  });
  assert.equal(cpuFtHigh.actuatorCode, 'Rc', 'First-touch pass must not arm when ball height exceeds firstTouchMaxHeight');
  assert.equal(ftHighInput.pass, false);

  // ADV strategic intent (HOLD <-> ADV) + parameterized forward-pass bias & goal-directed dribble (Ad):
  // 1. High-press recovery in opponent half (x = +10m, u > 0) enters ADV immediately and drives toward +X goal in Ad!
  const cpuAdv = new CpuGamer(5);
  cpuAdv.reset(false);
  const advDriveInput = cpuAdv.step(0.02, {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 10, y: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 10, z: 0 },
    activePlayer: { id: 'A1', x: 10, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 10, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false }],
    opponents: [
      { id: 'B1', x: 32, z: -12, isGk: false },
      { id: 'B2', x: 35, z:  12, isGk: false },
      { id: 'B3', x: 38, z:  -4, isGk: false },
      { id: 'B4', x: 40, z:   4, isGk: false },
      { id: 'B5', x: 42, z:   0, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuAdv.intentCode, 'A', 'Possession recovered in opponent half (u >= 0) must enter ADV immediately');
  assert.equal(cpuAdv.actuatorCode, 'Ad', 'Carrier with open turf in ADV must enter Ad (Advance Dribble)');
  assert.ok(advDriveInput.hasMove && advDriveInput.moveX > 0.85 && advDriveInput.sprint === true,
    `ADV open-turf dribble must sprint toward opponent goal (+X), got moveX=${advDriveInput.moveX}, sprint=${advDriveInput.sprint}`);

  // 2. In ADV, forward pass (+14m) beats an equally open backward pass (-14m) due to progression bonus & back penalty!
  const cpuAdvPass = new CpuGamer(5);
  cpuAdvPass.reset(false);
  const advPassObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 5, y: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 5, z: 0 },
    activePlayer: { id: 'A1', x: 5, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: 5, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A_BACK', x: -9, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A_FWD',  x: 19, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false }
    ],
    opponents: [
      { id: 'B1', x: 2, z: 3, isGk: false },
      { id: 'B2', x: 35, z: 12, isGk: false },
      { id: 'B3', x: 36, z: -12, isGk: false },
      { id: 'B4', x: 38, z: 6, isGk: false },
      { id: 'B5', x: 40, z: -6, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  let advPassDirX = 0;
  for (let i = 0; i < 40; i++) {
    const inp = cpuAdvPass.step(0.02, advPassObs);
    if (inp.pass) { advPassDirX = inp.moveX; break; }
  }
  assert.equal(cpuAdvPass.intentCode, 'A');
  assert.equal(cpuAdvPass.actuatorCode, 'Pa');
  assert.ok(advPassDirX > 0.85, `ADV pass must strongly choose forward teammate (+X), got moveX=${advPassDirX}`);

  // 3. Recovery in own half against set defense (>=5 opps ahead) enters HOLD, then transitions HOLD -> ADV after holdMaxDurationSec!
  const cpuHoldToAdv = new CpuGamer(5);
  cpuHoldToAdv.reset(false);
  const deepHoldObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: -25, y: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: -25, z: 0 },
    activePlayer: { id: 'A1', x: -25, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: -25, z: 0, isGk: false }],
    opponents: [
      { id: 'B1', x: -12, z: 0, isGk: false },
      { id: 'B2', x:  -5, z: 10, isGk: false },
      { id: 'B3', x:  -5, z: -10, isGk: false },
      { id: 'B4', x:  10, z: 5, isGk: false },
      { id: 'B5', x:  10, z: -5, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  cpuHoldToAdv.step(0.02, deepHoldObs);
  assert.equal(cpuHoldToAdv.intentCode, 'H', 'Own-half recovery against set defense must start in HOLD');
  for (let i = 0; i < 16; i++) {
    cpuHoldToAdv.step(0.20, deepHoldObs); // 3.2s > holdMaxDurationSec (2.8s)
  }
  assert.equal(cpuHoldToAdv.intentCode, 'A', 'Holding in HOLD beyond holdMaxDurationSec must transition into ADV');

  // SHOOT strategic intent (S -> Sh instant shot vs. Su setup shot) with 3-target scoring (center / left / right corner):
  // 1. Carrier at x=+38m (14.5m from +52.5m goal), facing +X, GK shifted to z=+1.8m -> fires immediately in Sh at open leftCorner (-Z)!
  const cpuShoot = new CpuGamer(5);
  cpuShoot.reset(false);
  const shootOpenObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 38, y: 0, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 38, z: 0 },
    activePlayer: { id: 'A1', x: 38, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 38, z: 0, isGk: false }],
    opponents: [
      { id: 'B_GK', x: 51.0, z: 1.8, heading: -Math.PI * 0.5, isGk: true } // covering right (+Z) post -> left (-Z) corner wide open!
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  const shootInp = cpuShoot.step(0.02, shootOpenObs);
  assert.equal(cpuShoot.intentCode, 'S', 'Carrier 14.5m from opponent goal must immediately enter SHOOT intent');
  assert.equal(cpuShoot.actuatorCode, 'Sh', 'Clean shot within aim cone must immediately trigger SHOOT_EXEC (Sh)');
  assert.equal(shootInp.shoot, true, 'Sh must press B (shoot) immediately');
  assert.ok(shootInp.moveZ < -0.1, `With GK covering +Z post, Sh must aim toward open -Z corner, got moveZ=${shootInp.moveZ}`);

  // 2. Carrier facing 180 deg away from goal -> enters SHOOT_SETUP (Su) to turn into angle before shooting!
  const cpuShootTurn = new CpuGamer(5);
  cpuShootTurn.reset(false);
  const setupTurnInp = cpuShootTurn.step(0.02, {
    ...shootOpenObs,
    activePlayer: { ...shootOpenObs.activePlayer, heading: -Math.PI * 0.5 } // back turned to goal!
  });
  assert.equal(cpuShootTurn.intentCode, 'S');
  assert.equal(cpuShootTurn.actuatorCode, 'Su', 'Back-turned carrier in shooting range must enter SHOOT_SETUP (Su)');
  assert.equal(setupTurnInp.shoot, false);
  assert.ok(setupTurnInp.hasMove && setupTurnInp.moveX > 0.7, 'Su must turn carrier toward goal');

  // 3. All 3 goal lines blocked by a wall of defenders 1.5m ahead -> enters SHOOT_SETUP (Su) and sidesteps laterally!
  const cpuShootBlocked = new CpuGamer(5);
  cpuShootBlocked.reset(false);
  const setupBlockInp = cpuShootBlocked.step(0.02, {
    ...shootOpenObs,
    opponents: [
      { id: 'B_GK', x: 51.0, z: 0.0, heading: -Math.PI * 0.5, isGk: true },
      { id: 'B1', x: 39.5, z: -0.6, heading: -Math.PI * 0.5, isGk: false },
      { id: 'B2', x: 39.5, z:  0.0, heading: -Math.PI * 0.5, isGk: false },
      { id: 'B3', x: 39.5, z:  0.6, heading: -Math.PI * 0.5, isGk: false }
    ]
  });
  assert.equal(cpuShootBlocked.intentCode, 'S');
  assert.equal(cpuShootBlocked.actuatorCode, 'Su', 'Fully blocked shooting lanes must trigger SHOOT_SETUP (Su)');
  assert.equal(setupBlockInp.shoot, false);
  assert.equal(setupBlockInp.hasMove, true);
}

// 10. MatchRulesEngine (full-ball line crossing, R1..R4 setup/ready lifecycle, whistles & CPU set-piece execution)
{
  const mr = new MatchRulesEngine({ fieldLength: 105, fieldWidth: 68 });
  assert.equal(mr.phase, MATCH_PHASES.LIVE);

  // (a) Partial sideline crossing (center inside +34.05, ball radius 0.11 -> NOT wholly out!) must stay LIVE
  const partialOut = mr.step(0.02, {
    ballPos: { x: 10, y: 0.11, z: 34.05 },
    ballMode: 'free',
    players: []
  });
  assert.equal(mr.phase, MATCH_PHASES.LIVE, 'Ball only partially over touchline must stay LIVE');
  assert.equal(partialOut.whistle, null);

  // (b) Full sideline crossing (z = 34.15 > 34 + 0.11) by Team A -> THROW_IN for Team B + stoppage whistle
  mr.recordTouch('A');
  const throwStep = mr.step(0.02, {
    ballPos: { x: 12.0, y: 0.11, z: 34.15 },
    ballMode: 'free',
    players: []
  });
  assert.equal(mr.phase, MATCH_PHASES.STOPPAGE_DRIFT);
  assert.equal(mr.restartType, RESTART_TYPES.THROW_IN);
  assert.equal(mr.restartTeam, 'B');
  assert.equal(throwStep.whistle?.kind, 'stoppage');

  // After outStoppageSec elapses -> RESTART_SETUP, ball teleports to touchline, closest outfield B player picked
  const samplePlayers = [
    { id: 'A_GK', teamId: 'A', teamSide:  1, isGk: true,  x: -50, z: 0,  hasBall: false, currentPose: 'standing', isTransitioning: false },
    { id: 'A_1',  teamId: 'A', teamSide:  1, isGk: false, x:  12, z: 33, hasBall: false, currentPose: 'standing', isTransitioning: false },
    { id: 'B_GK', teamId: 'B', teamSide: -1, isGk: true,  x:  50, z: 0,  hasBall: false, currentPose: 'standing', isTransitioning: false },
    { id: 'B_1',  teamId: 'B', teamSide: -1, isGk: false, x:  13, z: 30, hasBall: false, currentPose: 'standing', isTransitioning: false }
  ];
  const setupStep = mr.step(3.0, { ballPos: { x: 12, y: 0.11, z: 35 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_SETUP);
  assert.ok(setupStep.teleportBallTo && Math.abs(setupStep.teleportBallTo.z - 33.93) < 0.02);
  assert.equal(mr.takerId, 'B_1');

  // R4 projection for Throw-In pushes opponent A_1 >= 5.0m away from touchline spot
  const throwCtx = mr.getRestartContext();
  const projOppThrow = projectTargetForR4(
    { x: 12, z: 33.5 },
    { id: 'A_1', teamId: 'A', teamSide: 1, isTaker: false },
    throwCtx
  );
  assert.ok(
    Math.hypot(projOppThrow.x - throwCtx.restartPos.x, projOppThrow.z - throwCtx.restartPos.z) >= 5.0,
    'Throw-in R4 projection must hold opponent >= 5.0m from ball'
  );

  // Taker arrives within 1.08m (> arriveResumeRadius 0.95m, preventing mover-stop deadlock!) -> assignTakerBall
  samplePlayers[3].x = throwCtx.restartPos.x;
  samplePlayers[3].z = throwCtx.restartPos.z - 0.92;
  const assignStep = mr.step(0.02, { ballPos: throwCtx.restartPos, ballMode: 'free', players: samplePlayers });
  assert.equal(assignStep.assignTakerBall, 'B_1');
  samplePlayers[3].x = throwCtx.restartPos.x;
  samplePlayers[3].z = throwCtx.restartPos.z;

  samplePlayers[3].hasBall = true;
  samplePlayers[3].currentPose = 'standingBall';
  const readyStep = mr.step(0.02, { ballPos: throwCtx.restartPos, ballMode: 'in-control', players: samplePlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_READY);
  assert.equal(readyStep.whistle?.kind, 'ready', 'R3 satisfaction must emit ready whistle');

  // Once taker releases ball (ballMode === 'free') -> immediately returns to LIVE!
  const resumeStep = mr.step(0.02, { ballPos: throwCtx.restartPos, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.phase, MATCH_PHASES.LIVE);
  assert.equal(resumeStep.resumedLive, true);

  // (c) Endline crossing by attacking Team A -> GOAL_KICK for defending Team B (GK taker, R4 outside penalty box)
  mr.reset({ fieldLength: 105, fieldWidth: 68 });
  mr.recordTouch('A');
  mr.step(0.02, { ballPos: { x: 52.7, y: 0.11, z: 12.0 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.restartType, RESTART_TYPES.GOAL_KICK);
  assert.equal(mr.restartTeam, 'B');
  mr.step(3.0, { ballPos: { x: 53, y: 0.11, z: 12 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.takerId, 'B_GK', 'Goal kick must assign team GK as taker');
  const gkCtx = mr.getRestartContext();
  assert.ok(Math.abs(gkCtx.restartPos.x - (52.5 - 5.5)) < 0.05 && Math.abs(gkCtx.restartPos.z - 9.16) < 0.05,
    'Goal kick R1 must clamp to closest point on front edge of 6-yard box');
  const projOppGk = projectTargetForR4(
    { x: 46, z: 5 },
    { id: 'A_1', teamId: 'A', teamSide: 1, isTaker: false },
    gkCtx
  );
  assert.ok(projOppGk.x <= (52.5 - 16.5) + 0.01, `Goal kick R4 must push opponent outside penalty box, got x=${projOppGk.x}`);

  // (d) Endline crossing last touched by defending Team B -> CORNER for Team A (R4 >= 9.15m)
  mr.reset({ fieldLength: 105, fieldWidth: 68 });
  mr.recordTouch('B');
  mr.step(0.02, { ballPos: { x: 52.7, y: 0.11, z: -15.0 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.restartType, RESTART_TYPES.CORNER);
  assert.equal(mr.restartTeam, 'A');
  mr.step(3.0, { ballPos: { x: 53, y: 0.11, z: -15 }, ballMode: 'free', players: samplePlayers });
  const cornerCtx = mr.getRestartContext();
  const projOppCorner = projectTargetForR4(
    { x: 51, z: -32 },
    { id: 'B_1', teamId: 'B', teamSide: -1, isTaker: false },
    cornerCtx
  );
  assert.ok(
    Math.hypot(projOppCorner.x - cornerCtx.restartPos.x, projOppCorner.z - cornerCtx.restartPos.z) >= 9.15,
    'Corner R4 must keep opponents >= 9.15m from corner arc while staying inside pitch'
  );

  // (e) Goal scored in +X goal -> score A increments, KICKOFF for B, R3 blocks READY until own-half & 9.15m satisfied
  mr.reset({ fieldLength: 105, fieldWidth: 68 });
  mr.step(0.02, { ballPos: { x: 52.7, y: 1.0, z: 0.5 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.score.A, 1);
  assert.equal(mr.restartType, RESTART_TYPES.KICKOFF);
  assert.equal(mr.restartTeam, 'B');
  mr.step(6.0, { ballPos: { x: 53, y: 0.11, z: 0.5 }, ballMode: 'free', players: samplePlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_SETUP);

  // Taker B_1 on center spot in Sb, BUT opponent A_1 still in wrong half (x = +12) -> must NOT enter RESTART_READY!
  const koPlayers = [
    { id: 'A_1', teamId: 'A', teamSide:  1, isGk: false, x:  12, z: 0, hasBall: false, currentPose: 'standing', isTransitioning: false },
    { id: 'B_1', teamId: 'B', teamSide: -1, isGk: false, x:   0, z: 0, hasBall: true,  currentPose: 'standingBall', isTransitioning: false }
  ];
  mr.step(0.02, { ballPos: { x: 0, y: 0.11, z: 0 }, ballMode: 'in-control', players: koPlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_SETUP, 'Kickoff R3 must block READY while opponent is in wrong half');
  assert.equal(mr.isPlayerViolatingR3(koPlayers[0]), true);

  // Move A_1 to own half (-5, 0) — still inside 9.15m circle -> must STILL block!
  koPlayers[0].x = -5.0;
  mr.step(0.02, { ballPos: { x: 0, y: 0.11, z: 0 }, ballMode: 'in-control', players: koPlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_SETUP, 'Kickoff R3 must block READY while defending opponent is inside 9.15m circle');

  // Move A_1 outside 9.15m circle in own half (-10.0, 0) -> READY + ready whistle!
  koPlayers[0].x = -10.0;
  const koReady = mr.step(0.02, { ballPos: { x: 0, y: 0.11, z: 0 }, ballMode: 'in-control', players: koPlayers });
  assert.equal(mr.phase, MATCH_PHASES.RESTART_READY);
  assert.equal(koReady.whistle?.kind, 'ready');

  // (f) CpuGamer in restartLocked (locked Sb): must rotate & press A (never stall/dribble in Ev/Ad)!
  const cpuSetPiece = new CpuGamer(5);
  cpuSetPiece.reset(true);
  let setPiecePassFired = false;
  for (let i = 0; i < 60; i++) {
    const inp = cpuSetPiece.step(0.05, {
      teamSide: 1,
      hasTeamPossession: true,
      teamHasBallControl: true,
      activeHasBall: true,
      restartLocked: true,
      restartType: RESTART_TYPES.KICKOFF,
      ballPos: { x: 0, y: 0.11, z: 0 },
      ballVel: { x: 0, z: 0 },
      ballCarrierPos: { x: 0, z: 0 },
      activePlayer: { id: 'A1', x: 0, z: 0, heading: -Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
      teammates: [
        { id: 'A1', x: 0, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false },
        { id: 'A2', x: -12, z: 2, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false }
      ],
      opponents: [{ id: 'B1', x: 10, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false }],
      fieldLength: 105,
      fieldWidth: 68
    });
    if (inp.pass) {
      setPiecePassFired = true;
      break;
    }
  }
  assert.equal(setPiecePassFired, true, 'CpuGamer in restartLocked Sb must pass (A) without stalling in dribble');

  // (g) Height-aware high lofted passes (both passer speed & 3D airborne receiver positioning):
  // Ball launched at 28 m/s, 26 deg from (0, 0.11, 0) along +X:
  // XS (1.48m) receiver cannot intercept while ball is at 1.9m -> must position further along descent than XL (2.15m)!
  const loftElev = (26 * Math.PI) / 180;
  const loftVx = 28 * Math.cos(loftElev);
  const loftVy = 28 * Math.sin(loftElev);
  const meetXS = computeBallReceiveTarget({
    playerPos: { x: 28, z: 0 },
    playerHeight: 1.48,
    runnerSpeed: 5.5,
    ballPos: { x: 0, y: 0.11, z: 0 },
    ballVel: { x: loftVx, y: loftVy, z: 0 }
  });
  const meetXL = computeBallReceiveTarget({
    playerPos: { x: 28, z: 0 },
    playerHeight: 2.15,
    runnerSpeed: 5.5,
    ballPos: { x: 0, y: 0.11, z: 0 },
    ballVel: { x: loftVx, y: loftVy, z: 0 }
  });
  assert.ok(meetXS.x > meetXL.x, `XS receiver must wait further along descent than XL receiver (XS=${meetXS.x.toFixed(2)}, XL=${meetXL.x.toFixed(2)})`);
  const speedHigh = solveIdealPassSpeed(34.0, loftElev, 1.0, 6.5, 44.0, 1.48);
  const landEst = estimatePassDistance(speedHigh, loftElev);
  assert.ok(
    landEst.firstBounceDist >= 31.5 && landEst.firstBounceDist <= 34.0,
    `High lofted pass must land at ground level (feet) at ~0.96*targetDist (got firstBounceDist=${landEst.firstBounceDist.toFixed(2)}m)`
  );
}

// 11. Standing Tackle (TK): PlayerController Option 1 leg selection + deterministic 2-axis outcome resolver
{
  // (a) PlayerController Option 1: right-footed player in J pressing A while steering CCW (+30 deg left) -> left-leg TK!
  const mockM = {
    spawnConfig: { id: 'T1' },
    poseController: new DynamicPoseController('jogging'),
    rootPosition: { x: 0, y: 0, z: 0 },
    heading: 0,
    preferredFoot: 'right',
    strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3, intelligence: 3
  };
  const pc = new PlayerController(mockM);
  const leftRad = (30 * Math.PI) / 180;
  pc.update(0.016, { moveX: Math.sin(leftRad), moveZ: Math.cos(leftRad), moveMag: 1, hasMove: true, pass: true, shoot: false, sprint: false }, false, null);
  assert.equal(mockM.poseController.transition?.customCurve, 'standingTackle', 'A out of possession must trigger standingTackle');
  assert.equal(mockM.poseController.transition?.toPose, 'walking', 'Tackle from J must decelerate into W');
  assert.equal(mockM.poseController.transition?.tackleSide, 'left', 'CCW stick deflection > 15 deg must select left tackling leg even for right-footed player');

  // Holding A across a mid-tackle steal must NOT accidentally charge/buffer an in-possession pass until A is released!
  mockM.poseController.promoteTackleTransitionToBall();
  pc.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: true, shoot: false, sprint: false }, true, null);
  assert.equal(pc.chargeAction, null, 'Holding A from tackle into a steal must not arm an unintended pass');
  pc.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(pc.pendingPossessionKick, null, 'Releasing A after a tackle steal must not fire an unintended pass');

  // (b) Neutral / small delta (< 15 deg) uses natural preferredFoot
  const mockM2 = { ...mockM, poseController: new DynamicPoseController('running'), heading: 0, preferredFoot: 'right' };
  const pc2 = new PlayerController(mockM2);
  pc2.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: true, shoot: false, sprint: true }, false, null);
  assert.equal(mockM2.poseController.transition?.customCurve, 'standingTackle');
  assert.equal(mockM2.poseController.transition?.toPose, 'walking', 'Tackle from R must decelerate into W');
  assert.equal(mockM2.poseController.transition?.tackleSide, 'right');

  // (c) Deterministic resolver: frontal tackle ahead of carrier -> clean steal (no foul, no fall at low speed)
  const frontalSteal = resolveStandingTackleContact({
    tackler: { x: 0.3, z: 1.3, heading: Math.PI, speed: 1.5, strength: 3, preferredFoot: 'right' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 1.5, strength: 3, technique: 3 },
    targetHasBall: true,
    ballWorldPos: { x: 0.0, z: 0.45 },
    tackleSide: 'right',
    fromPose: 'walking'
  });
  assert.equal(frontalSteal?.outcome, 'steal');
  assert.equal(frontalSteal?.isFoul, false);
  assert.equal(frontalSteal?.fallPose, null, 'Low-speed clean frontal tackle must not force a fall');

  // (d) Advancement projection sAdv matters: parallel tackler ahead of carrier scores strictly higher than trailing tackler
  const aheadSide = resolveStandingTackleContact({
    tackler: { x: -0.7, z: 0.3, heading: 0, speed: 4.0, strength: 3, preferredFoot: 'left' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 4.0, strength: 3, technique: 3 },
    targetHasBall: true,
    ballWorldPos: { x: 0.0, z: 0.45 },
    tackleSide: 'left',
    fromPose: 'jogging'
  });
  const behindSide = resolveStandingTackleContact({
    tackler: { x: -0.7, z: -0.6, heading: 0, speed: 4.0, strength: 3, preferredFoot: 'left' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 4.0, strength: 3, technique: 3 },
    targetHasBall: true,
    ballWorldPos: { x: 0.0, z: 0.45 },
    tackleSide: 'left',
    fromPose: 'jogging'
  });
  assert.ok(aheadSide && behindSide && aheadSide.sAdv > behindSide.sAdv && aheadSide.score > behindSide.score,
    'Tackler further ahead along opponent run vector must have higher sAdv and tackle score Q');

  // (e) Foul decoupled from fall:
  //     (e1) Slow rear clip -> FOUL without fall!
  const lightRearFoul = resolveStandingTackleContact({
    tackler: { x: 0.0, z: -1.1, heading: 0, speed: 1.2, strength: 2, preferredFoot: 'right' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 1.2, strength: 4, technique: 3 },
    targetHasBall: true,
    ballWorldPos: { x: 0.0, z: 0.45 },
    tackleSide: 'right',
    fromPose: 'walking'
  });
  assert.equal(lightRearFoul?.isFoul, true, 'Tackle from behind into carrier heels must be a foul');
  assert.equal(lightRearFoul?.fallPose, null, 'Low-momentum rear foul against stronger player must NOT force a fall');

  //     (e2) Heavy frontal sprint steal by 5★ STR against 1★ STR -> CLEAN STEAL WITH FALL (no foul)!
  const heavyCleanSteal = resolveStandingTackleContact({
    tackler: { x: 0.3, z: 1.3, heading: Math.PI, speed: 7.5, strength: 5, preferredFoot: 'right' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 2.0, strength: 1, technique: 2 },
    targetHasBall: true,
    ballWorldPos: { x: 0.0, z: 0.45 },
    tackleSide: 'right',
    fromPose: 'running'
  });
  assert.equal(heavyCleanSteal?.outcome, 'steal');
  assert.equal(heavyCleanSteal?.isFoul, false);
  assert.equal(heavyCleanSteal?.fallPose, 'groundBack', 'Heavy clean frontal collision must cause physical fall without foul');

  //     (e3) Hard off-ball tackle into opponent -> FOUL, while light off-ball graze -> NOT a foul!
  const offBallFoul = resolveStandingTackleContact({
    tackler: { x: 0.2, z: 0.9, heading: Math.PI, speed: 2.0, strength: 3, preferredFoot: 'right' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 1.0, strength: 3, technique: 3 },
    targetHasBall: false,
    ballWorldPos: null,
    tackleSide: 'right',
    fromPose: 'walking'
  });
  assert.equal(offBallFoul?.isFoul, true, 'Direct closing tackle into an opponent without the ball must be a foul');
  const lightOffBallGraze = resolveStandingTackleContact({
    tackler: { x: 0.6, z: 0.6, heading: 0, speed: 1.2, strength: 3, preferredFoot: 'right' },
    target: { x: 0.0, z: 0.0, heading: 0, speed: 1.2, strength: 3, technique: 3 },
    targetHasBall: false,
    ballWorldPos: null,
    tackleSide: 'right',
    fromPose: 'walking'
  });
  assert.equal(lightOffBallGraze, null, 'Light/grazing off-ball tackle must NOT trigger a phantom foul');

  // (f) CpuGamer PRESS Tackle (Tk):
  //     (f1) 5★ CPU facing opposing carrier head-on within reach -> enters Tk and fires A tap!
  const cpuTkClean = new CpuGamer(5);
  cpuTkClean.reset(false);
  const tkCleanInp = cpuTkClean.step(0.02, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 0.0, y: 0.11, z: 0.45 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 0.0, z: 0.0 },
    activePlayer: { id: 'A1', x: 0.25, z: 1.25, heading: Math.PI, speed: 3.5, preferredFoot: 'right', isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 0.25, z: 1.25, isGk: false }],
    opponents: [{ id: 'B1', x: 0.0, z: 0.0, heading: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuTkClean.intentCode, 'P');
  assert.equal(cpuTkClean.actuatorCode, 'Tk', 'CPU defender facing carrier within reach must trigger Tackle (Tk)');
  assert.equal(tkCleanInp.pass, true, 'Tk must emit A (pass) tap identically to human-gamer');

  //     (f2) 5★ CPU directly behind carrier (approachDeg = 180 deg) -> refuses rear foul, stays in Ch!
  const cpuTkBehind5 = new CpuGamer(5);
  cpuTkBehind5.reset(false);
  const tkBehindInp = cpuTkBehind5.step(0.02, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 0.0, y: 0.11, z: 0.45 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: 0.0, z: 0.0 },
    activePlayer: { id: 'A1', x: 0.0, z: -1.0, heading: 0, speed: 4.5, preferredFoot: 'right', isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 0.0, z: -1.0, isGk: false }],
    opponents: [{ id: 'B1', x: 0.0, z: 0.0, heading: 0, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuTkBehind5.actuatorCode, 'Ch', '5★ CPU directly behind carrier must NOT trigger obvious rear foul');
  assert.equal(tkBehindInp.pass, false);
}

// 14. Tactical formations catalog integrity (4-4-2, 3-5-2, 3-4-3, 4-3-1-2, 2-5-3)
{
  const expectedIds = ['4-4-2', '3-5-2', '3-4-3', '4-3-1-2', '2-5-3'];
  const all = listFormations();
  assert.deepEqual(all.map((f) => f.id), expectedIds, 'All 5 expected formations must be registered');

  for (const form of all) {
    assert.equal(form.roles.length, 11, `${form.id} must have exactly 11 roles`);
    const codes = new Set();
    let gkCount = 0;
    for (const r of form.roles) {
      assert.ok(!codes.has(r.code), `${form.id} has duplicate role code ${r.code}`);
      codes.add(r.code);
      if (r.line === 'gk') gkCount++;
      assert.ok(r.corridor.uMin < r.corridor.uMax, `${form.id}:${r.code} invalid u corridor`);
      assert.ok(r.corridor.vMin < r.corridor.vMax, `${form.id}:${r.code} invalid v corridor`);
      assert.ok(r.attack.u >= r.corridor.uMin && r.attack.u <= r.corridor.uMax, `${form.id}:${r.code} attack.u outside corridor`);
      assert.ok(r.defense.u >= r.corridor.uMin && r.defense.u <= r.corridor.uMax, `${form.id}:${r.code} defense.u outside corridor`);
      const tAtt = evaluateRoleNormalizedTarget(r, true, { u: 0, v: 0 });
      const tDef = evaluateRoleNormalizedTarget(r, false, { u: 0, v: 0 });
      assert.ok(Number.isFinite(tAtt.u) && Number.isFinite(tAtt.v));
      assert.ok(Number.isFinite(tDef.u) && Number.isFinite(tDef.v));
    }
    assert.equal(gkCount, 1, `${form.id} must have exactly 1 GK`);
  }

  const countLines = (id) => FORMATIONS[id].roles.reduce((acc, r) => {
    acc[r.line] = (acc[r.line] || 0) + 1;
    return acc;
  }, {});

  assert.deepEqual(countLines('3-4-3'),   { gk: 1, def: 3, mid: 4, fwd: 3 });
  assert.deepEqual(countLines('4-3-1-2'), { gk: 1, def: 4, mid: 3, fwd: 3 }, '4-3-1-2 must classify both the 1 (AM) and 2 (LF/RF) as fwd');
  assert.deepEqual(countLines('2-5-3'),   { gk: 1, def: 2, mid: 5, fwd: 3 });

  // Verify W-shaped midfield geometry in 2-5-3 (both attack & defense)
  const roles253 = Object.fromEntries(FORMATIONS['2-5-3'].roles.map((r) => [r.code, r]));
  for (const phase of ['attack', 'defense']) {
    assert.ok(roles253.LM[phase].u > roles253.LCM[phase].u, `2-5-3 ${phase}: LM must be higher than LCM`);
    assert.ok(roles253.RM[phase].u > roles253.RCM[phase].u, `2-5-3 ${phase}: RM must be higher than RCM`);
    assert.ok(roles253.CM[phase].u > roles253.LCM[phase].u, `2-5-3 ${phase}: CM must be higher than LCM`);
    assert.ok(roles253.CM[phase].u > roles253.RCM[phase].u, `2-5-3 ${phase}: CM must be higher than RCM`);
  }
}

// 15. OffballAgentMover predictive linear CPA obstacle avoidance (within 5 m, players + goalposts)
{
  const toNorm = (x, z) => ({ u: x / halfL, v: z / halfW });

  // (a) Stationary obstacle directly ahead within 5 m -> steers laterally around it
  const moverA = new OffballAgentMover();
  const actBlock = moverA.observeAndMove({
    targetNorm: toNorm(10, 0),
    urgent: false,
    selfNorm: toNorm(0, 0),
    selfHeadingNorm: Math.PI * 0.5, // facing +u
    selfSpeed: 4.0,
    obstaclesNorm: [{ posNorm: toNorm(3.0, 0.0), velNorm: { u: 0, v: 0 }, isGoalpost: false }]
  }, fieldOpts);
  assert.ok(actBlock.dirNorm, 'Mover must keep moving around obstacle');
  assert.ok(Math.abs(actBlock.dirNorm.v) > 0.25, `Expected lateral avoidance deflection, got v=${actBlock.dirNorm.v}`);

  // (b) Obstacle beyond avoidRadius (6.0 m > 5.0 m) -> ignored, straight line toward target
  const moverFar = new OffballAgentMover();
  const actFar = moverFar.observeAndMove({
    targetNorm: toNorm(10, 0),
    urgent: false,
    selfNorm: toNorm(0, 0),
    selfHeadingNorm: Math.PI * 0.5,
    selfSpeed: 4.0,
    obstaclesNorm: [{ posNorm: toNorm(6.0, 0.0), velNorm: { u: 0, v: 0 }, isGoalpost: false }]
  }, fieldOpts);
  assert.ok(Math.abs(actFar.dirNorm.v) < 1e-6, 'Obstacle beyond 5 m radius must be ignored');

  // (c) Linear velocity prediction: crossing runner at (3, -2.4) moving +v at 3.2 m/s meets self at (3, 0) at t=0.75s
  //     -> mover must predict the CPA encounter and steer behind the runner (toward -v)!
  const moverCross = new OffballAgentMover();
  const actCross = moverCross.observeAndMove({
    targetNorm: toNorm(10, 0),
    urgent: false,
    selfNorm: toNorm(0, 0),
    selfHeadingNorm: Math.PI * 0.5,
    selfSpeed: 4.0,
    obstaclesNorm: [{ posNorm: toNorm(3.0, -2.4), velNorm: { u: 0, v: 3.2 }, isGoalpost: false }]
  }, fieldOpts);
  assert.ok(
    actCross.dirNorm.v < -0.20,
    `Expected predictive tuck behind +v crossing runner (dir.v < -0.20), got v=${actCross.dirNorm.v}`
  );

  // (d) Symmetric head-on encounter between opposing teams -> deterministic right-hand rule sends them to opposite world Z sides
  const moverHeadA = new OffballAgentMover();
  const moverHeadB = new OffballAgentMover();
  const actHeadA = moverHeadA.observeAndMove({
    targetNorm: toNorm(10, 0),
    urgent: false,
    selfNorm: toNorm(-2, 0),
    selfHeadingNorm: Math.PI * 0.5,
    selfSpeed: 4.0,
    obstaclesNorm: [{ posNorm: toNorm(2, 0), velNorm: { u: -4.0, v: 0 }, isGoalpost: false }]
  }, fieldOpts);
  const actHeadB = moverHeadB.observeAndMove({
    targetNorm: toNorm(10, 0), // teamSide = -1: +u is world -X
    urgent: false,
    selfNorm: toNorm(-2, 0),
    selfHeadingNorm: Math.PI * 0.5,
    selfSpeed: 4.0,
    obstaclesNorm: [{ posNorm: toNorm(2, 0), velNorm: { u: -4.0, v: 0 }, isGoalpost: false }]
  }, fieldOpts);
  const worldZA = (+1) * actHeadA.dirNorm.v;
  const worldZB = (-1) * actHeadB.dirNorm.v;
  assert.ok(worldZA * worldZB < -0.05, `Head-on opposing movers must diverge to opposite world Z sides (${worldZA} vs ${worldZB})`);

  // (e) buildMoverObstaclesNorm includes static goalposts and honors excludeObstacleId
  const obsList = buildMoverObstaclesNorm({
    selfId: 'A1',
    teammatesWorld: [{ id: 'A1', x: 0, z: 0, vx: 0, vz: 0 }, { id: 'A2', x: 2, z: 0, vx: 1, vz: 0 }],
    opponentsWorld: [{ id: 'B1', x: 3, z: 0, vx: -1, vz: 0 }],
    excludeObstacleId: 'B1',
    teamSide: 1,
    fieldLength: 105,
    fieldWidth: 68,
    goalSides: [-1, 1]
  });
  assert.equal(obsList.filter((o) => !o.isGoalpost).length, 1, 'Must exclude selfId and excludeObstacleId');
  assert.equal(obsList.filter((o) => o.isGoalpost).length, 4, 'Must include all 4 regulation goalposts');

  // (f) CpuGamer Ch targets the closer ±60° (1.10 m -> +0.55 m fwd, ±0.953 m lat) side-approach point
  //     of the chased opponent carrier (and flares to ±1.25 m lat when closely behind the carrier's spine)
  const cpuCh = new CpuGamer(3);
  cpuCh.reset(false);
  // Carrier B1 at (3, 0) running +X (vx=4, vz=0) -> pLeft=(3.55, -0.953), pRight=(3.55, +0.953).
  // Chaser A1 at (0, +1.0) behind-right -> must choose pRight (3.55, +0.953) cleanly clear of spine!
  const chObsBase = {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: 3.4, y: 0.11, z: 0.0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierId: 'B1',
    ballCarrierPos: { x: 3.0, z: 0.0 },
    activePlayer: { id: 'A1', x: 0.0, z: 1.0, heading: Math.PI * 0.5, speed: 4.0, preferredFoot: 'right', isGk: false, sprintSpeed: 6.8 },
    teammates: [{ id: 'A1', x: 0.0, z: 1.0, vx: 4.0, vz: 0, isGk: false }],
    opponents: [{ id: 'B1', x: 3.0, z: 0.0, vx: 4.0, vz: 0, heading: Math.PI * 0.5, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  };
  const chInpR = cpuCh.step(0.02, chObsBase);
  assert.equal(cpuCh.actuatorCode, 'Ch');
  assert.ok(
    Math.abs(cpuCh._activeMoveTarget.x - 3.55) < 1e-3 &&
    Math.abs(cpuCh._activeMoveTarget.z - 1.10 * Math.sqrt(3) * 0.5) < 1e-3,
    `Ch must target carrier's closer +60° right flank (3.55, +0.953), got (${cpuCh._activeMoveTarget.x}, ${cpuCh._activeMoveTarget.z})`
  );
  assert.ok(chInpR.moveX > 0.95, `Ch must drive strongly forward toward side target (${chInpR.moveX}, ${chInpR.moveZ})`);

  // Hysteresis check: if chaser shifts slightly to z = -0.05 (almost centered behind carrier),
  // it keeps the previously chosen right side instead of oscillating left/right!
  const chObsCenter = {
    ...chObsBase,
    activePlayer: { ...chObsBase.activePlayer, z: -0.05 }
  };
  cpuCh.step(0.20, chObsCenter);
  assert.ok(
    cpuCh._activeMoveTarget.z > 0.8,
    `Side hysteresis must keep chosen right side when nearly centered (z=${cpuCh._activeMoveTarget.z})`
  );

  // Fresh chaser clearly on carrier's left side (z = -1.5) -> picks pLeft (3.55, -0.953)
  const cpuChL = new CpuGamer(3);
  cpuChL.reset(false);
  cpuChL.step(0.02, {
    ...chObsBase,
    activePlayer: { ...chObsBase.activePlayer, z: -1.5 }
  });
  assert.ok(
    Math.abs(cpuChL._activeMoveTarget.x - 3.55) < 1e-3 &&
    Math.abs(cpuChL._activeMoveTarget.z + 1.10 * Math.sqrt(3) * 0.5) < 1e-3,
    `Ch must pick carrier's left flank (3.55, -0.953) when closer, got (${cpuChL._activeMoveTarget.x}, ${cpuChL._activeMoveTarget.z})`
  );

  // Closely behind spine (1.5 m directly behind carrier at x=1.5, z=0.1) -> flares out to ±1.25 m lat to avoid back bump
  const cpuChSpine = new CpuGamer(3);
  cpuChSpine.reset(false);
  cpuChSpine.step(0.02, {
    ...chObsBase,
    activePlayer: { ...chObsBase.activePlayer, x: 1.5, z: 0.1 }
  });
  assert.ok(
    Math.abs(cpuChSpine._activeMoveTarget.z) > 1.20,
    `Closely behind spine must flare laterally (>=1.25m) to avoid back collision, got z=${cpuChSpine._activeMoveTarget.z}`
  );
}

// 16. Violent non-tackle opponent-vs-opponent collision fouls (evaluateCollisionFoul)
{
  const mA = { rootPosition: { x: 10, z: 2 } };
  const mB = { rootPosition: { x: 11, z: 2 } };

  // (a) No falls -> no foul
  assert.equal(evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 6.5, speedB: 1.5, falls: []
  }, 'A', 'B'), null);

  // (b) Teammate collision with fall -> never a foul
  assert.equal(evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 6.5, speedB: 1.0, falls: [{ mannequin: mB }]
  }, 'A', 'A'), null);

  // (c) Single fall: standing opponent WITHOUT ball -> foul committed by standing opponent (awarded to fallen team)
  const fSingle = evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: true,
    speedA: 6.8, speedB: 2.0, falls: [{ mannequin: mB }]
  }, 'A', 'B');
  assert.equal(fSingle?.fouledTeam, 'B');
  assert.equal(fSingle?.offenderMannequin, mA);

  // (d) Single fall: standing opponent HAS the ball -> NOT a foul!
  const fCarrierHolds = evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: true, hadBallB: false,
    speedA: 5.5, speedB: 6.5, falls: [{ mannequin: mB }]
  }, 'A', 'B');
  assert.equal(fCarrierHolds, null, 'Standing ball carrier knocking over challenger must NOT be a foul');

  // (e) Both fall: faster player commits the foul -> awarded to slower player's team
  //     When neither has the ball, requires genuinely reckless closing speed (>=5.5) and clear speed gap (>=2.3)
  const fBoth = evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 7.4, speedB: 4.5, vRelN: 6.5, falls: [{ mannequin: mA }, { mannequin: mB }]
  }, 'A', 'B');
  assert.equal(fBoth?.fouledTeam, 'B');
  assert.equal(fBoth?.offenderMannequin, mA);
  assert.equal(fBoth?.spot.x, 10.5);

  // (e2) Off-ball moderate/50-50 mutual clashes -> NOT a foul (fewer accidental off-ball fouls!)
  assert.equal(evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 6.8, speedB: 5.8, vRelN: 6.0, falls: [{ mannequin: mA }, { mannequin: mB }]
  }, 'A', 'B'), null, 'Mutual off-ball 50/50 sprint clash (small speed gap) must NOT be a foul');
  assert.equal(evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 4.2, speedB: 1.5, vRelN: 4.0, falls: [{ mannequin: mB }]
  }, 'A', 'B'), null, 'Moderate-speed off-ball jog bump causing a fall must NOT be a foul');
  const fOffBallReckless = evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 6.8, speedB: 1.0, vRelN: 6.2, falls: [{ mannequin: mB }]
  }, 'A', 'B');
  assert.equal(fOffBallReckless?.fouledTeam, 'B', 'Reckless full-sprint off-ball plow into stationary opponent MUST still be a foul');

  // (f) Both fall at equal speed without ball -> no foul
  assert.equal(evaluateCollisionFoul({
    mannequinA: mA, mannequinB: mB, hadBallA: false, hadBallB: false,
    speedA: 6.8, speedB: 6.8, falls: [{ mannequin: mA }, { mannequin: mB }]
  }, 'A', 'B'), null);

  // (g) Dispossessed Jb/Rb slowdown path: J -> W and R -> W smooth deceleration transitions
  for (const fromNoBall of ['jogging', 'running']) {
    const dCtrl = new DynamicPoseController(fromNoBall);
    dCtrl.phase = 1.2;
    assert.equal(dCtrl.requestPose('walking'), true, `${fromNoBall} -> walking must trigger smooth deceleration`);
    assert.equal(dCtrl.transition?.toPose, 'walking');
    assert.notEqual(dCtrl.transition?.customCurve, 'standingTackle');
  }

  // (h) Regression: taker standing outside white lines in the +2m apron must NOT clamp onto line and stall!
  const throwTaker = new OffballAgent();
  const throwInp = throwTaker.stepWorld(0.02, {
    worldPos: { x: 10.0, z: 35.6 }, // 1.6 m outside touchline (halfW = 34.0)
    worldHeading: 0,
    selfSpeed: 0,
    ballWorldPos: { x: 10.0, y: 0.11, z: 33.93 },
    fixedTargetWorld: { x: 10.0, z: 33.93 },
    fixedTargetUrgent: false,
    ignoreObstacles: true,
    teamSide: 1,
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(throwInp.hasMove, true, 'Throw-in taker outside touchline in apron must move back to R1 (no clamp stall)');
  assert.ok(throwInp.moveZ < -0.95, `Throw-in taker must head inward toward touchline (-Z), got moveZ=${throwInp.moveZ}`);

  const cornerTaker = new OffballAgent();
  const cornerInp = cornerTaker.stepWorld(0.02, {
    worldPos: { x: 53.9, z: 35.4 }, // outside both goal line and touchline in apron
    worldHeading: 0,
    selfSpeed: 0,
    ballWorldPos: { x: 52.36, y: 0.11, z: 33.86 },
    fixedTargetWorld: { x: 52.36, z: 33.86 },
    fixedTargetUrgent: false,
    ignoreObstacles: true,
    teamSide: 1,
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cornerInp.hasMove, true, 'Corner taker in apron must move back to corner spot R1');
  assert.ok(cornerInp.moveX < -0.5 && cornerInp.moveZ < -0.5, `Corner taker must head inward (-X,-Z), got (${cornerInp.moveX}, ${cornerInp.moveZ})`);
}

// 17. OffballAgentPlanner defensive Close / Step-Up state (C): B ~ I > C > M > T
{
  const toNorm = (x, z) => ({ u: x / halfL, v: z / halfW });
  // Carrier at x = -10m (own half, u < 0), z = 0 running straight toward own goal (-52.5, 0) at 5 m/s
  const carrierPos = toNorm(-10, 0);
  const carrierVel = { u: -5.0, v: 0.0 };
  // CM trails 2m behind carrier (closest -> takes B), LCB is 8m ahead between carrier & goal (2m off-axis -> takes C!),
  // RCB is 20m ahead deeper near box (-> stays in T), plus an unmarked attacker near LCB to verify C > M!
  const teammates = [
    { id: 'GK',  posNorm: toNorm(-50, 0),  isGk: true,  sprintSpeed: 5.5 },
    { id: 'CM',  posNorm: toNorm(-8, 0),   isGk: false, sprintSpeed: 6.5 },
    { id: 'LCB', posNorm: toNorm(-18, 2),  isGk: false, sprintSpeed: 6.5 },
    { id: 'RCB', posNorm: toNorm(-30, -1), isGk: false, sprintSpeed: 6.5 }
  ];
  const opponents = [
    { id: 'O_CAR', posNorm: carrierPos, velNorm: carrierVel, speed: 5.0, isGk: false },
    { id: 'O_ATT', posNorm: toNorm(-26, 3), velNorm: { u: -1.0, v: 0 }, speed: 1.0, isGk: false }
  ];

  const pCM = new OffballAgentPlanner();
  const pLCB = new OffballAgentPlanner();
  const pRCB = new OffballAgentPlanner();

  const planCM = pCM.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'LCM', isGk: false, selfId: 'CM',
    teammates, opponents
  }, fieldOpts);
  assert.equal(pCM.stateCode, 'B', 'Closest teammate must still enter B');
  assert.equal(planCM.urgent, true);

  const planLCB = pLCB.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates, opponents
  }, fieldOpts);
  assert.equal(pLCB.stateCode, 'C', 'Closest front defender along carrier->goal line must enter C (preempting M)');
  assert.equal(planLCB.urgent, false, 'Close (C) must approach calmly in W/J (urgent=false)');
  const lcbTargetU = planLCB.targetNorm.u * halfL;
  assert.ok(
    lcbTargetU > -18.0 && lcbTargetU < -10.0,
    `C target must step up ahead of LCB (-18m) toward carrier (-10m) for <90° frontal approach, got ${lcbTargetU.toFixed(2)}m`
  );

  // Velocity-aware kinematic intercept: against a faster carrier (6 m/s) the closer must set a
  // deeper intercept point (further back toward own goal) than against a slow walking carrier (1.5 m/s)
  const pFast = new OffballAgentPlanner();
  const pSlow = new OffballAgentPlanner();
  const tmDeep = [
    { id: 'CM',  posNorm: toNorm(-8, 0),  isGk: false, sprintSpeed: 6.5 },
    { id: 'LCB', posNorm: toNorm(-24, 3), isGk: false, sprintSpeed: 6.5 }
  ];
  const planFast = pFast.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates: tmDeep,
    opponents: [{ id: 'O_CAR', posNorm: carrierPos, velNorm: { u: -6.0, v: 0 }, speed: 6.0, isGk: false }]
  }, fieldOpts);
  const planSlow = pSlow.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates: tmDeep,
    opponents: [{ id: 'O_CAR', posNorm: carrierPos, velNorm: { u: -1.5, v: 0 }, speed: 1.5, isGk: false }]
  }, fieldOpts);
  assert.equal(pFast.stateCode, 'C');
  assert.equal(pSlow.stateCode, 'C');
  assert.ok(
    planFast.targetNorm.u < planSlow.targetNorm.u - 0.04,
    `C target must sit further back toward own goal vs fast carrier (${(planFast.targetNorm.u * halfL).toFixed(1)}m) than slow carrier (${(planSlow.targetNorm.u * halfL).toFixed(1)}m)`
  );

  const planRCB = pRCB.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'RCB', isGk: false, selfId: 'RCB',
    teammates, opponents
  }, fieldOpts);
  assert.notEqual(pRCB.stateCode, 'C', 'Only the single best front defender may enter C');

  // Must NOT trigger C when carrier is running AWAY from our own goal (velNorm.u = +5)
  const pAway = new OffballAgentPlanner();
  pAway.observeAndPlan({
    ballNorm: carrierPos, hasTeamPossession: false, ballCarrierNorm: carrierPos,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates,
    opponents: [{ id: 'O_CAR', posNorm: carrierPos, velNorm: { u: +5.0, v: 0 }, speed: 5.0, isGk: false }]
  }, fieldOpts);
  assert.notEqual(pAway.stateCode, 'C', 'Carrier running away from own goal must NOT trigger C');

  // Must NOT trigger C when carrier is still in opponent half (u > 0)
  const oppHalfCarrier = toNorm(10, 0);
  const pOppHalf = new OffballAgentPlanner();
  pOppHalf.observeAndPlan({
    ballNorm: oppHalfCarrier, hasTeamPossession: false, ballCarrierNorm: oppHalfCarrier,
    formationId: '4-4-2', roleCode: 'LCB', isGk: false, selfId: 'LCB',
    teammates: [
      { id: 'CM', posNorm: toNorm(12, 0), isGk: false, sprintSpeed: 6.5 },
      { id: 'LCB', posNorm: toNorm(2, 1), isGk: false, sprintSpeed: 6.5 }
    ],
    opponents: [{ id: 'O_CAR', posNorm: oppHalfCarrier, velNorm: carrierVel, speed: 5.0, isGk: false }]
  }, fieldOpts);
  assert.notEqual(pOppHalf.stateCode, 'C', 'Carrier in opponent half (u > 0) must NOT trigger C');
}

// 18. Penalty Kick set-piece (MatchRulesEngine R1/R3/R4) & CPU direct shooting on PENALTY / close FREE_KICK
{
  const mrPen = new MatchRulesEngine(fieldOpts);
  // Foul on Team A inside Team B's penalty area (+X box: x >= 36.0, |z| <= 20.16) -> PENALTY at (+41.5, 0)
  const penEv = mrPen.triggerFoul({ x: 44.0, z: 5.0 }, 'A');
  assert.equal(mrPen.restartType, RESTART_TYPES.PENALTY, 'Foul inside defending penalty box must award PENALTY');
  assert.ok(Math.abs(mrPen.restartPos.x - 41.5) < 1e-6 && Math.abs(mrPen.restartPos.z) < 1e-6);
  assert.equal(penEv?.whistle?.kind, 'stoppage');

  // Foul outside box (x = 30.0) -> normal FREE_KICK
  const mrFk = new MatchRulesEngine(fieldOpts);
  mrFk.triggerFoul({ x: 30.0, z: 5.0 }, 'A');
  assert.equal(mrFk.restartType, RESTART_TYPES.FREE_KICK, 'Foul outside penalty box must remain FREE_KICK');

  // Advance PENALTY from STOPPAGE_DRIFT -> RESTART_SETUP
  const penPlayers = [
    { id: 'A_TK', teamId: 'A', teamSide: 1,  isGk: false, x: 41.1, z: 0.0,  hasBall: true,  currentPose: 'standingBall', isTransitioning: false },
    { id: 'A_TM', teamId: 'A', teamSide: 1,  isGk: false, x: 38.0, z: 2.0,  hasBall: false, currentPose: 'standing',     isTransitioning: false }, // inside box -> violates R3!
    { id: 'B_GK', teamId: 'B', teamSide: -1, isGk: true,  x: 52.0, z: 0.0,  hasBall: false, currentPose: 'standing',     isTransitioning: false }, // defending GK -> allowed!
    { id: 'B_DF', teamId: 'B', teamSide: -1, isGk: false, x: 34.0, z: 0.0,  hasBall: false, currentPose: 'standing',     isTransitioning: false }  // outside box, 7.5m < 9.15m arc -> violates R3!
  ];
  mrPen.step(3.0, { ballPos: { x: 44, y: 0.11, z: 5 }, ballMode: 'free', players: penPlayers });
  assert.equal(mrPen.phase, MATCH_PHASES.RESTART_SETUP);
  assert.equal(mrPen.isPlayerViolatingR3(penPlayers[1]), true, 'Teammate inside penalty box must violate R3');
  assert.equal(mrPen.isPlayerViolatingR3(penPlayers[2]), false, 'Defending GK on goal line must NOT violate R3');
  assert.equal(mrPen.isPlayerViolatingR3(penPlayers[3]), true, 'Defender inside 9.15m penalty arc must violate R3');
  assert.equal(mrPen.checkR3Satisfied(penPlayers), false);

  // R4 projection pushes both outfield players strictly outside box & >= 9.15m arc, and keeps defending GK on goal line
  const penCtx = mrPen.getRestartContext();
  const projTm = projectTargetForR4({ x: 40, z: 1 }, { id: 'A_TM', teamId: 'A', teamSide: 1, isGk: false, isTaker: false }, penCtx);
  const projDf = projectTargetForR4({ x: 35, z: 1 }, { id: 'B_DF', teamId: 'B', teamSide: -1, isGk: false, isTaker: false }, penCtx);
  const projGk = projectTargetForR4({ x: 48, z: 3 }, { id: 'B_GK', teamId: 'B', teamSide: -1, isGk: true, isTaker: false }, penCtx);
  assert.ok(projTm.x <= 36.0 && Math.hypot(projTm.x - 41.5, projTm.z) >= 9.15, `Projected teammate must clear box & 9.15m arc (${projTm.x}, ${projTm.z})`);
  assert.ok(projDf.x <= 36.0 && Math.hypot(projDf.x - 41.5, projDf.z) >= 9.15, `Projected defender must clear box & 9.15m arc (${projDf.x}, ${projDf.z})`);
  assert.ok(projGk.x > 51.0 && Math.abs(projGk.z) < 0.1, `Defending GK must stay centered on goal line (${projGk.x}, ${projGk.z})`);

  // Move both outfield players to their projected R4 positions -> R3 satisfied -> RESTART_READY!
  penPlayers[1].x = projTm.x; penPlayers[1].z = projTm.z;
  penPlayers[3].x = projDf.x; penPlayers[3].z = projDf.z;
  const readyEv = mrPen.step(0.02, { ballPos: { x: 41.5, y: 0.11, z: 0 }, ballMode: 'in-control', players: penPlayers });
  assert.equal(mrPen.phase, MATCH_PHASES.RESTART_READY);
  assert.equal(readyEv.whistle?.kind, 'ready');

  // CPU taker on PENALTY enters dedicated SET_PIECE (SP) intent, locks corner ONCE (no ping-pong even if GK
  // micro-oscillates around z=0), rotates smoothly if off-angle, and ALWAYS fires B (shoot) at goal!
  const cpuPen = new CpuGamer(3);
  cpuPen.reset(true);
  let penShotFired = false;
  let penHeading = Math.PI * 0.5 - 0.55; // start 31 deg off-angle to verify rotation without ping-pong
  for (let i = 0; i < 15; i++) {
    const gkOscZ = (i % 2 === 0) ? 0.25 : -0.25; // GK oscillating side-to-side around center!
    const inp = cpuPen.step(0.10, {
      teamSide: 1, hasTeamPossession: true, teamHasBallControl: true, activeHasBall: true,
      restartLocked: true, restartType: 'PENALTY',
      ballPos: { x: 41.5, y: 0.11, z: 0 }, ballVel: { x: 0, z: 0 },
      activePlayer: { id: 'A_TK', x: 41.1, z: 0, heading: penHeading, speed: 0, preferredFoot: 'right', isGk: false },
      teammates: [
        { id: 'A_TK', x: 41.1, z: 0, vx: 0, vz: 0, isGk: false },
        { id: 'A_TM', x: 31.0, z: 4.0, vx: 0, vz: 0, isGk: false }
      ],
      opponents: [{ id: 'B_GK', x: 52.0, z: gkOscZ, vx: 0, vz: 0, isGk: true }],
      fieldLength: 105, fieldWidth: 68
    });
    assert.equal(cpuPen.intentCode, 'SP', 'Penalty taker must stay in dedicated SET_PIECE (SP) intent');
    if (inp.hasMove) {
      const targetH = Math.atan2(inp.moveX, inp.moveZ);
      const diff = Math.atan2(Math.sin(targetH - penHeading), Math.cos(targetH - penHeading));
      penHeading += Math.sign(diff) * Math.min(Math.abs(diff), 0.35);
    }
    if (inp.shoot) {
      penShotFired = true;
      break;
    }
  }
  assert.equal(penShotFired, true, 'CPU taker on PENALTY must lock target and fire B (shoot) without oscillating');

  // CPU taker on close unblocked FREE_KICK (20 m from goal) must also attempt a direct shot (B)!
  const cpuFkShot = new CpuGamer(3);
  cpuFkShot.reset(true);
  const fkShotInp = cpuFkShot.step(0.02, {
    teamSide: 1, hasTeamPossession: true, teamHasBallControl: true, activeHasBall: true,
    restartLocked: true, restartType: 'FREE_KICK',
    ballPos: { x: 32.5, y: 0.11, z: 0 }, ballVel: { x: 0, z: 0 },
    activePlayer: { id: 'A_TK', x: 32.1, z: 0, heading: Math.PI * 0.5, speed: 0, preferredFoot: 'right', isGk: false },
    teammates: [
      { id: 'A_TK', x: 32.1, z: 0, vx: 0, vz: 0, isGk: false },
      { id: 'A_TM', x: 25.0, z: 10.0, vx: 0, vz: 0, isGk: false }
    ],
    opponents: [{ id: 'B_GK', x: 52.0, z: 0.0, vx: 0, vz: 0, isGk: true }],
    fieldLength: 105, fieldWidth: 68
  });
  assert.equal(fkShotInp.shoot, true, 'CPU taker on close unblocked FREE_KICK must shoot directly (B)');
}

// 19. Ball control swept-segment & post-midplane trap regression (Known Issue #2)
{
  const ce = new CollisionEngine();
  const makeTrapMannequin = (id, x, z, heading, pose = 'standing') => {
    const ctrl = new DynamicPoseController(pose);
    return {
      visible: true,
      spawnConfig: { id },
      rootPosition: { x, y: 0, z },
      heading,
      strength: 3,
      technique: 3,
      dimensions: { hipHeight: 0.88, totalHeight: 1.80 },
      poseController: ctrl,
      getCollisionProxy() {
        return { x: this.rootPosition.x, z: this.rootPosition.z, radius: 0.26, yMin: 0, yMax: 1.80 };
      },
      getHorizontalVelocity(out = { x: 0, y: 0, z: 0 }) {
        out.x = 0; out.y = 0; out.z = 0;
        return out;
      },
      applyCollisionImpulse() {}
    };
  };

  // (a) Fast pass grazing 0.55 m to the side that stepped slightly past the receiver's midplane in 1 frame
  //     (prev = (-0.30, 0.55), curr = (+0.30, 0.55), vel = (+20, 0)): swept closest point is (0, 0.55) -> MUST CONTROL!
  const mRecv = makeTrapMannequin('R1', 0, 0, -Math.PI * 0.5, 'standing'); // facing -X toward incoming ball
  let capturedBy = null;
  const fastBall = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    kickIgnoreTimer: 0,
    lastKickerId: 'P1',
    prevFreePosition: { x: -0.30, y: 0.11, z: 0.55 },
    hasPrevFreePos: true,
    freePosition: { x: 0.30, y: 0.11, z: 0.55 },
    freeVelocity: { x: 20.0, y: 0, z: 0 },
    captureByMannequin(m) {
      capturedBy = m;
      this.mode = 'in-control';
    }
  };
  const trapEvents = ce.resolveBallMannequinCollisions(fastBall, [mRecv], 0.016);
  assert.equal(trapEvents.length, 1, 'Fast swept pass passing within controlDist must be intercepted');
  assert.equal(trapEvents[0].controlled, true, 'Frontal receiver must control swept close-range pass');
  assert.equal(capturedBy, mRecv);

  // (b) Ball already 0.65 m BEHIND the receiver flying away (not crossing midstep) must NOT be vacuumed backward
  const mBack = makeTrapMannequin('R2', 0, 0, Math.PI * 0.5, 'standing'); // facing +X
  const awayBall = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    kickIgnoreTimer: 0,
    lastKickerId: 'P1',
    prevFreePosition: { x: -0.65, y: 0.11, z: 0.0 },
    hasPrevFreePos: true,
    freePosition: { x: -0.95, y: 0.11, z: 0.0 },
    freeVelocity: { x: -12.0, y: 0, z: 0 },
    captureByMannequin() {
      this.mode = 'in-control';
    }
  };
  const awayEvents = ce.resolveBallMannequinCollisions(awayBall, [mBack], 0.016);
  assert.equal(awayEvents.length, 0, 'Ball already behind back flying away must NOT be vacuumed');
}

// 20. CpuGamer GK back-pass risk penalty (opponent <= 10 m from GK OR closer to GK than passer)
{
  const makeGkObs = (passerX, oppX, oppZ) => ({
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: passerX, y: 0.11, z: 0 },
    ballVel: { x: 0, z: 0 },
    activePlayer: { id: 'DF1', x: passerX, z: 0, heading: -Math.PI * 0.5, speed: 0, preferredFoot: 'right', technique: 3, isGk: false },
    teammates: [
      { id: 'DF1', x: passerX, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false },
      { id: 'GK1', x: -50.0,   z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5,  isGk: true }
    ],
    opponents: [
      { id: 'O_PRESS', x: passerX + 4.0, z: 0,    vx: 0, vz: 0, isGk: false }, // applies pressure on DF1
      { id: 'O_FWD',   x: oppX,          z: oppZ, vx: 0, vz: 0, isGk: false },
      { id: 'O_MID1',  x: 10,            z: -10,  vx: 0, vz: 0, isGk: false },
      { id: 'O_MID2',  x: 10,            z: 10,   vx: 0, vz: 0, isGk: false },
      { id: 'O_DEF1',  x: 25,            z: -8,   vx: 0, vz: 0, isGk: false },
      { id: 'O_DEF2',  x: 25,            z: 8,    vx: 0, vz: 0, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  });

  const runAfterCooldown = (obs) => {
    const cpu = new CpuGamer(3);
    cpu.reset(true);
    cpu.step(0.02, obs);
    cpu.step(0.35, obs); // clear initial reception passCooldown (~0.29 s)
    return cpu;
  };

  // (a) Opponent within 10 m of GK (8.5 m away, off-line so s_lane is clear) -> heavily penalized, refuses GK pass!
  const cpuGkNear = runAfterCooldown(makeGkObs(-36.0, -49.0, 8.5));
  assert.notEqual(cpuGkNear.actuatorCode, 'Pa', 'CPU must refuse back-pass to GK when an opponent is within 10 m of GK');

  // (b) Opponent > 10 m from GK (13.6 m away) but STILL closer to GK than passer (20 m) -> refuses GK pass!
  const cpuGkCloser = runAfterCooldown(makeGkObs(-30.0, -48.0, 13.5));
  assert.notEqual(cpuGkCloser.actuatorCode, 'Pa', 'CPU must refuse back-pass to GK when an opponent is closer to GK than passer');

  // (c) Safe back-pass: passer 12 m from GK, nearest opponent 16 m from GK -> allowed!
  const cpuGkSafe = runAfterCooldown(makeGkObs(-38.0, -34.0, 16.0));
  assert.equal(cpuGkSafe.actuatorCode, 'Pa', 'CPU may still pass back to GK when GK is clearly open (>10 m and passer is closer)');
}

// 21. TV-Auto camera depth-adaptive FOV ramp (1st quarter W, 2nd quarter linear, 3rd/4th quarters N)
{
  const W = 68.0; // halfW = 34.0 (+34 near camera, -34 far touchline)
  assert.equal(computeTvAutoFov(34.0, W, 34, 22), 34, 'Near touchline (d=0.00) must use tvWideFov');
  assert.equal(computeTvAutoFov(17.0, W, 34, 22), 34, 'End of 1st depth quarter (d=0.25) must use tvWideFov');
  assert.equal(computeTvAutoFov(8.5,  W, 34, 22), 28, 'Midpoint of 2nd depth quarter (d=0.375) must linearly interpolate midpoint FOV');
  assert.equal(computeTvAutoFov(0.0,  W, 34, 22), 22, 'Centerline / start of 3rd quarter (d=0.50) must reach tvNarrowFov');
  assert.equal(computeTvAutoFov(-34.0, W, 34, 22), 22, 'Far touchline (d=1.00) must hold tvNarrowFov');
}

// 22. Theatrical 3-step stumble transition (ST: S/W/J/R/RC/Sb/Wb/Jb/Rb -> S)
{
  for (const fromPose of ['standing', 'walking', 'jogging', 'running', 'runningCall', 'standingBall', 'walkingBall', 'joggingBall', 'runningBall']) {
    const stCtrl = new DynamicPoseController(fromPose);
    const ok = stCtrl.requestPose('standing', { variant: 'stumble', stumbleSide: 'right' });
    assert.equal(ok, true, `${fromPose} -> standing (stumble) must start cleanly`);
    assert.equal(stCtrl.transition?.customCurve, 'stumbleToStand');
    assert.equal(stCtrl.transition?.maxTurnRate, 0.0);
    // Mid-stumble sample (~35% progress): strong forward + sideways torso lean and floppy downward head
    const mid = stCtrl.update(stCtrl.transition.duration * 0.35);
    assert.ok(mid.pelvisPitch + mid.chestPitch > 0.65, `Expected strong forward torso pitch in ST from ${fromPose}`);
    assert.ok(Math.abs(mid.pelvisRoll) > 0.35, `Expected strong lateral torso roll in ST from ${fromPose}`);
    assert.ok(mid.headPitch > 0.35, `Expected floppy forward head pitch in ST from ${fromPose}`);
    assert.ok(Math.abs(mid.lateralSpeed) > 0.5, `Expected semi-lateral lurch in ST from ${fromPose}`);
    // Complete transition -> lands in standing
    stCtrl.update(stCtrl.transition.duration);
    assert.equal(stCtrl.currentPose, 'standing');
    assert.equal(stCtrl.isTransitioning(), false);
  }
}

// 23. Running Calling pose (RC: runningCall) & R <-> RC / RC -> Rb/S/W/J/GB/GF transitions
{
  const rcCtrl = new DynamicPoseController('runningCall');
  rcCtrl.setPreferredFoot('right');
  const rcPose = rcCtrl.update(0.05);
  const rCtrl = new DynamicPoseController('running');
  const rPose = rCtrl.update(0.05);

  assert.ok(
    (rcPose.pelvisPitch + rcPose.chestPitch) < (rPose.pelvisPitch + rPose.chestPitch) - 0.20,
    'RC torso must be noticeably more upright than R'
  );
  assert.ok(rcPose.rightShoulderPitch < -2.2, `Strong-side arm must be raised upward (~45°), got ${rcPose.rightShoulderPitch}`);
  assert.ok(rcPose.rightElbowPitch > 0.25 && rcPose.rightElbowPitch < 0.70, 'Raised arm elbow must be gently bent');
  assert.ok(rcPose.headYaw > 0.90 && rcPose.headYaw < 1.20, `Head must turn ~60° toward weak-foot (left) side, got ${rcPose.headYaw}`);

  // Left-footed mirror check
  rcCtrl.setPreferredFoot('left');
  const rcLeft = rcCtrl.update(0.05);
  assert.ok(rcLeft.leftShoulderPitch < -2.2, 'Left-footed RC must raise left arm');
  assert.ok(rcLeft.headYaw < -0.90, 'Left-footed RC must turn head ~60° toward right (weak) side');

  // R <-> RC transitions (RC vocalization intentionally disabled so deep runs remain quiet)
  assert.equal(rCtrl.requestPose('runningCall'), true, 'R -> RC must transition smoothly');
  rCtrl.update(0.35);
  assert.equal(rCtrl.currentPose, 'runningCall');
  const rcCues = rCtrl.consumeSoundCues();
  assert.equal(rcCues.length, 0, 'Entering RC must remain silent (no repetitive call vocalization)');
  assert.equal(rCtrl.requestPose('running'), true, 'RC -> R must transition smoothly');
}

// 24. OffballAgentPlanner state D (Deep Run, D > L, max-1 consensus, target lock, 2.0 s RC poseHint -> R)
{
  const halfL = 52.5;
  const halfW = 34.0;
  const mkDeepObs = ({ selfId, teammates, opponents, carrierNorm = { u: 0.05, v: 0.0 }, hasPoss = true }) => ({
    ballNorm: carrierNorm || { u: 0.05, v: 0.0 },
    ballVelNorm: { u: 0, v: 0, y: 0 },
    hasTeamPossession: hasPoss,
    ballCarrierNorm: carrierNorm,
    formationId: '4-4-2',
    roleCode: 'RF',
    isGk: false,
    selfId,
    selfNorm: teammates.find((t) => t.id === selfId)?.posNorm || { u: 0.2, v: 0.0 },
    teammates,
    opponents
  });

  // (a) No nearby opponents -> picks straight perpendicular (0 deg, same v) at +20 m, urgent=true, poseHint='call', D > L!
  const planner1 = new OffballAgentPlanner();
  const tmOpen = [
    { id: 'CAR', posNorm: { u: 0.05, v: 0.0 }, isGk: false },
    { id: 'FW1', posNorm: { u: 0.20, v: 0.10 }, isGk: false }, // closest to carrier -> would be L if not D > L!
    { id: 'FW2', posNorm: { u: 0.10, v: -0.20 }, isGk: false }
  ];
  const oppDeepBack = [
    { id: 'OGK', posNorm: { u: 0.95, v: 0.0 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: true },
    { id: 'OD1', posNorm: { u: 0.85, v: -0.60 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }
  ];
  const p1 = planner1.observeAndPlan(mkDeepObs({ selfId: 'FW1', teammates: tmOpen, opponents: oppDeepBack }));
  assert.equal(planner1.stateCode, 'D', 'Eligible runner in opponent half with open 15 m corridor must enter D (overriding L)');
  assert.equal(p1.urgent, true, 'Deep Run D must set urgent = true');
  assert.equal(p1.poseHint, 'call', 'Deep Run D must emit poseHint="call" on entry');
  const dist20 = Math.hypot((p1.targetNorm.u - 0.20) * halfL, (p1.targetNorm.v - 0.10) * halfW);
  assert.ok(Math.abs(dist20 - 20.0) < 0.25, `Locked D target must be ~20 m ahead, got ${dist20.toFixed(2)} m`);
  assert.ok(Math.abs(p1.targetNorm.v - 0.10) < 0.01, 'With no nearby opponents, D must choose exact 0° perpendicular direction');

  // Decentralized max-1 consensus: FW2 sees same field -> must NOT enter D (takes L instead!)
  const planner2 = new OffballAgentPlanner();
  const p2 = planner2.observeAndPlan(mkDeepObs({ selfId: 'FW2', teammates: tmOpen, opponents: oppDeepBack }));
  assert.equal(planner2.stateCode, 'L', 'Second teammate must defer to max-1 consensus winner and fall back to L');
  assert.equal(p2.poseHint, null);

  // Target lock + 2.0 s RC poseHint window -> drops to null after 2.0 s while staying in D
  const lockedU = p1.targetNorm.u;
  const lockedV = p1.targetNorm.v;
  planner1.tickTimers(1.2);
  const tmMoved = [
    { id: 'CAR', posNorm: { u: 0.05, v: 0.0 }, isGk: false },
    { id: 'FW1', posNorm: { u: 0.34, v: 0.10 }, isGk: false }, // moved ~7.3 m forward
    { id: 'FW2', posNorm: { u: 0.10, v: -0.20 }, isGk: false }
  ];
  const p1Mid = planner1.observeAndPlan(mkDeepObs({ selfId: 'FW1', teammates: tmMoved, opponents: oppDeepBack }));
  assert.equal(planner1.stateCode, 'D');
  assert.equal(p1Mid.poseHint, 'call', 'poseHint must stay "call" at t = 1.2 s (< 2.0 s)');
  assert.ok(Math.abs(p1Mid.targetNorm.u - lockedU) < 1e-6 && Math.abs(p1Mid.targetNorm.v - lockedV) < 1e-6,
    'D target must remain locked rather than sliding forward');

  planner1.tickTimers(0.9); // t = 2.1 s >= 2.0 s
  const p1Late = planner1.observeAndPlan(mkDeepObs({ selfId: 'FW1', teammates: tmMoved, opponents: oppDeepBack }));
  assert.equal(planner1.stateCode, 'D', 'Runner must stay in D after 2.0 s until reaching target');
  assert.equal(p1Late.poseHint, null, 'poseHint must clear to null after 2.0 s (RC -> R)');

  // Arrival exit (< 1.5 m from locked target) + cooldown prevents immediate re-entry
  const tmArrived = [
    { id: 'CAR', posNorm: { u: 0.05, v: 0.0 }, isGk: false },
    { id: 'FW1', posNorm: { u: lockedU - 0.01, v: lockedV }, isGk: false },
    { id: 'FW2', posNorm: { u: 0.10, v: -0.20 }, isGk: false }
  ];
  const p1Done = planner1.observeAndPlan(mkDeepObs({ selfId: 'FW1', teammates: tmArrived, opponents: oppDeepBack }));
  assert.notEqual(planner1.stateCode, 'D', 'D must exit upon arriving within 1.5 m of locked target');
  assert.equal(p1Done.poseHint, null);

  // (b) Opponent directly ahead at 10 m -> avoids blocked 0° cone and picks clearer angled corridor
  const plannerAng = new OffballAgentPlanner();
  const oppCenterBlock = [
    { id: 'OGK', posNorm: { u: 0.95, v: 0.0 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: true },
    { id: 'OD_BLK', posNorm: { u: 0.20 + 10 / halfL, v: 0.10 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false },
    { id: 'OD_R',   posNorm: { u: 0.20 + 12 / halfL, v: 0.10 + 7 / halfW }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }
  ];
  const pAng = plannerAng.observeAndPlan(mkDeepObs({
    selfId: 'FW1',
    teammates: tmOpen.slice(0, 2),
    opponents: oppCenterBlock
  }));
  assert.equal(plannerAng.stateCode, 'D');
  assert.ok(pAng.targetNorm.v < 0.0, 'When opponents block straight and +v side, D must angle cleanly into open -v corridor');

  // (c) PlayerController poseHint='call' -> J->RC, fallback S->R->RC, and RC->R when hint clears
  const makeMockMannequin = (startPose) => {
    const pc = new DynamicPoseController(startPose);
    return {
      heading: 0,
      rootPosition: { x: 0, y: 0, z: 0 },
      poseController: pc,
      stamina: 3,
      agility: 3,
      strength: 3,
      technique: 3,
      preferredFoot: 'right',
      spawnConfig: { id: 'M_CALL' }
    };
  };

  // J -> RC directly
  const mJog = makeMockMannequin('jogging');
  const pCtrlJog = new PlayerController(mJog);
  pCtrlJog.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, sprint: true, pass: false, shoot: false, poseHint: 'call' }, false, null);
  assert.equal(mJog.poseController.transition?.toPose, 'runningCall', 'J + sprint + poseHint="call" must transition directly J -> RC');
  mJog.poseController.update(0.40);
  assert.equal(mJog.poseController.currentPose, 'runningCall');

  // Clearing poseHint -> RC -> R smoothly
  pCtrlJog.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, sprint: true, pass: false, shoot: false, poseHint: null }, false, null);
  assert.equal(mJog.poseController.transition?.toPose, 'running', 'Clearing poseHint must transition RC -> R');

  // S -> R fallback -> RC (since S->RC does not exist directly)
  const mStand = makeMockMannequin('standing');
  const pCtrlStand = new PlayerController(mStand);
  pCtrlStand.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, sprint: true, pass: false, shoot: false, poseHint: 'call' }, false, null);
  assert.equal(mStand.poseController.transition?.toPose, 'running', 'From S without direct S->RC, PlayerController must fall back to base R first');
  mStand.poseController.update(0.55);
  assert.equal(mStand.poseController.currentPose, 'running');
  pCtrlStand.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, sprint: true, pass: false, shoot: false, poseHint: 'call' }, false, null);
  assert.equal(mStand.poseController.transition?.toPose, 'runningCall', 'Once in R, poseHint="call" must promote R -> RC');

  // (d) Match-restart disabledStates gating in OffballAgentPlanner:
  //     - Post-goal KICKOFF (only T enabled) suppresses D/L/B/I/M/R/F -> stays T
  //     - Opponent restart (B, I, D disabled) suppresses B & I while allowing M/T
  const pGate = new OffballAgentPlanner();
  pGate.observeAndPlan(mkDeepObs({ selfId: 'FW1', teammates: tmOpen, opponents: oppDeepBack }), {
    disabledStates: new Set(['B', 'C', 'I', 'M', 'R', 'D', 'L', 'F'])
  });
  assert.equal(pGate.stateCode, 'T', 'Post-goal KICKOFF (all non-T disabled) must stay strictly in T');

  const pDefGate = new OffballAgentPlanner();
  const defRestartObs = {
    ballNorm: { u: -0.5, v: 0.0 },
    ballVelNorm: { u: 0, v: 0, y: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: { u: -0.5, v: 0.0 },
    formationId: '4-4-2',
    roleCode: 'LCB',
    isGk: false,
    selfId: 'D1',
    selfNorm: { u: -0.55, v: 0.05 },
    teammates: [{ id: 'D1', posNorm: { u: -0.55, v: 0.05 }, isGk: false }],
    opponents: [
      { id: 'O_TAKER', posNorm: { u: -0.5, v: 0.0 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false },
      { id: 'O_ATT',   posNorm: { u: -0.60, v: 0.10 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }
    ]
  };
  pDefGate.observeAndPlan(defRestartObs, { disabledStates: new Set(['B', 'I', 'D']) });
  assert.equal(pDefGate.stateCode, 'M', 'On opponent restart with B/I/D disabled, defender must skip B and mark attacker in M');
  pDefGate.observeAndPlan({
    ...defRestartObs,
    ballNorm: { u: -0.1, v: 0.0 },
    ballCarrierNorm: null,
    opponents: [{ id: 'O_TAKER', posNorm: { u: -0.1, v: 0.0 }, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }]
  }, {
    disabledStates: new Set(['B', 'I', 'D'])
  });
  assert.equal(pDefGate.stateCode, 'T', 'On opponent restart with B/I/D disabled and free ball, defender must skip I and fall back to T');
}

// 25. Dual feet/lead pass assist (PlayerController) & running-line through-balls (low-lead & high-lead in CpuGamer Pa)
{
  const kickerPos = { x: 0, z: 0 };
  const runner = { id: 'RW1', x: 10.0, z: 6.0, vx: 6.8, vz: 0.0, heading: Math.PI * 0.5, isBraking: false, isGk: false, height: 1.80 };

  // (a) computeAssistedKickHeading: stationary teammate (v = 0) naturally reduces to exact 'feet' (isLead = false)
  const staticMate = { ...runner, id: 'ST1', vx: 0.0, vz: 0.0 };
  const angFeet = Math.atan2(staticMate.x - kickerPos.x, staticMate.z - kickerPos.z);
  const assistFeet = computeAssistedKickHeading({
    action: 'pass',
    rawHeading: angFeet + 0.04,
    lockedHeading: angFeet,
    kickerPos,
    totalSpeed: 13.8,
    elevRad: 0.02,
    loftFactor: 0.0,
    technique: 5,
    teammates: [staticMate]
  });
  assert.equal(assistFeet.isLead, false, 'Stationary teammate (v = 0) must lock onto exact feet');
  assert.ok(Math.abs(assistFeet.targetDist - Math.hypot(10, 6)) < 0.25, `Stationary pass targetDist must match exact feet (~11.66m), got ${assistFeet.targetDist}`);

  // (b) computeAssistedKickHeading: aiming ahead on running line (x~17, z=6) with firm ground speed locks onto 'lead'
  //     instead of pulling aim & power back toward runner's current heels!
  const angLead = Math.atan2(17.0 - kickerPos.x, 6.0 - kickerPos.z);
  const assistLead = computeAssistedKickHeading({
    action: 'pass',
    rawHeading: angLead,
    lockedHeading: angLead,
    kickerPos,
    totalSpeed: 20.5,
    elevRad: 0.0,
    loftFactor: 0.0,
    technique: 5,
    teammates: [runner]
  });
  assert.equal(assistLead.isLead, true, 'Firm pass aimed ahead along running line must lock onto running-line lead candidate');
  assert.ok(assistLead.targetDist > 15.0, `Lead pass must target well ahead of runner (>15m vs 11.7m feet), got ${assistLead.targetDist.toFixed(2)}m`);
  assert.ok(
    Math.abs(assistLead.heading - angLead) < Math.abs(assistLead.heading - angFeet),
    'Lead pass assist must NOT yank heading back toward runner heels'
  );

  // (c) High lofted pass aimed ahead of a sprinting winger 24 m away -> locks onto aerial 'lead'
  const farRunner = { id: 'LW1', x: 24.0, z: 14.0, vx: 6.8, vz: 0.0, heading: Math.PI * 0.5, isBraking: false, isGk: false, height: 1.80 };
  const angHighLead = Math.atan2(39.0 - kickerPos.x, 14.0 - kickerPos.z);
  const assistHighLead = computeAssistedKickHeading({
    action: 'pass',
    rawHeading: angHighLead,
    lockedHeading: angHighLead,
    kickerPos,
    totalSpeed: 30.0,
    elevRad: (24 * Math.PI) / 180,
    loftFactor: 1.0,
    maxSpeed: 44.0,
    technique: 5,
    teammates: [farRunner]
  });
  assert.equal(assistHighLead.isLead, true, 'High lofted pass aimed ahead of sprinting winger must select aerial lead candidate');
  assert.ok(assistHighLead.targetDist > 34.0, `Aerial lead targetDist must be > 34m, got ${assistHighLead.targetDist.toFixed(2)}m`);

  // (d) CpuGamer Pa selects running-line low through-ball ahead of sprinting teammate when heels are marked
  //     and rejects it when a defender already covers the meeting point Q!
  const rwFeetAng = Math.atan2(7.0, 7.0);
  const mkThroughObs = (opponents) => ({
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 0, y: 0.11, z: 0 },
    ballVel: { x: 0, z: 0 },
    activePlayer: { id: 'CM1', x: 0, z: 0, heading: Math.atan2(16.0, 7.0), speed: 1.0, preferredFoot: 'right', technique: 4, isGk: false },
    teammates: [
      { id: 'CM1', x: 0, z: 0, vx: 1.0, vz: 0, heading: Math.atan2(16.0, 7.0), isGk: false, isBraking: false },
      { id: 'RW1', x: 7.0, z: 7.0, vx: 6.8, vz: 0, heading: Math.PI * 0.5, isGk: false, isBraking: false, height: 1.80 }
    ],
    opponents,
    fieldLength: 105,
    fieldWidth: 68
  });

  // Marker right on RW1's touchline flank blocks feet-pass (s_open ~ 0) while leaving inside through-ball corridor open.
  // O_PRESS at 1.9 m behind passer (< holdLoftMinOppDist 2.2 m) forces a LOW ground through-ball!
  const cpuThrough = new CpuGamer(4);
  cpuThrough.reset(true);
  const obsOpenThrough = mkThroughObs([
    { id: 'O_PRESS', x: -1.8, z: -0.6, vx: 0, vz: 0, isGk: false },
    { id: 'O_MARK',  x:  6.2, z:  8.2, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false }
  ]);
  cpuThrough.step(0.02, obsOpenThrough);
  const outOpen = cpuThrough.step(0.45, obsOpenThrough);
  assert.equal(cpuThrough.actuatorCode, 'Pa', 'CPU must choose Pa into open running corridor when runner heels are marked');
  // Low through-ball stick aims forward along corridor, well ahead of RW1's current (7, 7) angle (0.79 -> ~1.16 rad)
  const chosenAng = Math.atan2(outOpen.moveX, outOpen.moveZ);
  assert.ok(chosenAng > rwFeetAng + 0.18, `Low through-ball aim angle (${chosenAng.toFixed(2)}) must lead well ahead of feet (${rwFeetAng.toFixed(2)})`);

  // (e) With space to loft (O_PRESS >= 2.2 m away) and a midfielder blocking low passes, CPU selects HIGH-LEAD over the top!
  const cpuHighThrough = new CpuGamer(4);
  cpuHighThrough.reset(true);
  const obsHighThrough = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: 0, y: 0.11, z: 0 },
    ballVel: { x: 0, z: 0 },
    activePlayer: { id: 'CM1', x: 0, z: 0, heading: Math.atan2(29.0, 12.0), speed: 1.0, preferredFoot: 'right', technique: 4, isGk: false },
    teammates: [
      { id: 'CM1', x:  0.0, z:  0.0, vx: 1.0, vz: 0, heading: Math.atan2(29.0, 12.0), isGk: false, isBraking: false },
      { id: 'RW1', x: 14.0, z: 12.0, vx: 6.8, vz: 0, heading: Math.PI * 0.5, isGk: false, isBraking: false, height: 1.80 }
    ],
    opponents: [
      { id: 'O_PRESS', x: -3.0, z: -1.0, vx: 0, vz: 0, isGk: false },
      { id: 'O_MID',   x:  9.0, z:  4.0, vx: 0, vz: 0, isGk: false },
      { id: 'O_MARK',  x: 13.2, z: 13.2, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  let highLeadFired = false;
  let highLeadPulledBack = false;
  for (let i = 0; i < 14; i++) {
    const outH = cpuHighThrough.step(0.05, obsHighThrough);
    if (outH.pass) {
      highLeadFired = true;
      const h = obsHighThrough.activePlayer.heading;
      if (outH.moveX * Math.sin(h) + outH.moveZ * Math.cos(h) < -0.2) {
        highLeadPulledBack = true;
      }
      break;
    }
  }
  assert.equal(highLeadFired, true, 'CPU must fire high-lead Pa over the top when low lane is blocked and loft space is open');
  assert.equal(highLeadPulledBack, true, 'High-lead Pa must pull stick opposite to heading for aerial loft');

  // (f) Put opponent defenders covering the future meeting corridor (16..24, 7) -> arrival race rejects through-ball!
  const cpuBlockedThrough = new CpuGamer(4);
  cpuBlockedThrough.reset(true);
  const obsBlockedThrough = mkThroughObs([
    { id: 'O_PRESS',  x: -1.8, z: -0.6, vx: 0, vz: 0, isGk: false },
    { id: 'O_MARK',   x:  6.2, z:  8.2, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
    { id: 'O_COVER',  x: 16.0, z:  7.0, vx: 0, vz: 0, isGk: false },
    { id: 'O_COVER2', x: 22.0, z:  7.0, vx: 0, vz: 0, isGk: false }
  ]);
  cpuBlockedThrough.step(0.02, obsBlockedThrough);
  cpuBlockedThrough.step(0.45, obsBlockedThrough);
  assert.notEqual(cpuBlockedThrough.actuatorCode, 'Pa', 'CPU must reject running-line through-ball when defenders cover Q');
}

// 26. Steep high chest-trap variant SHH (S->Sb, W->Sb, W->Wb: >30 deg descent angle, deeper knees, ~20 deg back lean, raised arms & head)
{
  for (const [fromPose, toPose] of [['standing', 'standingBall'], ['walking', 'standingBall'], ['walking', 'walkingBall']]) {
    const shCtrl = new DynamicPoseController(fromPose);
    const shhCtrl = new DynamicPoseController(fromPose);
    assert.equal(shCtrl.requestPose(toPose, { variant: 'high' }), true, `${fromPose}->${toPose} SH must start`);
    assert.equal(shhCtrl.requestPose(toPose, { variant: 'highSteep' }), true, `${fromPose}->${toPose} SHH must start`);

    const shhPrep = shhCtrl.update(shhCtrl.transition.duration * (shhCtrl.transition.contactT - 0.16));
    const shMid = shCtrl.update(shCtrl.transition.duration * shCtrl.transition.contactT);
    const shhMid = shhCtrl.update(shhCtrl.transition.duration * 0.16);

    assert.ok(
      (shhMid.pelvisPitch + shhMid.chestPitch) < (shMid.pelvisPitch + shMid.chestPitch) - 0.14,
      `${fromPose}->${toPose} SHH must lean torso noticeably further back than SH`
    );
    assert.ok(
      shhMid.leftKneePitch > shMid.leftKneePitch + 0.15,
      `${fromPose}->${toPose} SHH must bend knees deeper than SH`
    );
    const shhPrepWorldUpDeg = -((shhPrep.pelvisPitch + shhPrep.chestPitch + shhPrep.headPitch) * 180) / Math.PI;
    const shhContactWorldUpDeg = -((shhMid.pelvisPitch + shhMid.chestPitch + shhMid.headPitch) * 180) / Math.PI;
    assert.ok(
      Math.abs(shhPrepWorldUpDeg - 15) < 2.5,
      `${fromPose}->${toPose} SHH gaze must rise rapidly to ~15° up on approach, got ${shhPrepWorldUpDeg.toFixed(1)}°`
    );
    assert.ok(
      Math.abs(shhContactWorldUpDeg - 5) < 2.0,
      `${fromPose}->${toPose} SHH gaze must drop cleanly to ~5° up at contact, got ${shhContactWorldUpDeg.toFixed(1)}°`
    );
    assert.ok(
      shhMid.leftShoulderPitch < -0.75 && shhMid.rightShoulderPitch < -0.75,
      `${fromPose}->${toPose} SHH must raise arms forward toward shoulder height, got ${shhMid.leftShoulderPitch.toFixed(2)}`
    );
  }

  // CollisionEngine automatic SH (shallow 15 deg drop) vs SHH (steep 45 deg drop) selection on S->Sb & W->Wb
  const ce = new CollisionEngine();
  const mkCatcher = (id, pose) => {
    const pc = new DynamicPoseController(pose);
    return {
      visible: true,
      spawnConfig: { id },
      heading: 0,
      rootPosition: { x: 0, y: 0, z: 0 },
      dimensions: pc.bodyDimensions,
      physique: Config.defaultPhysique,
      poseController: pc,
      strength: 3,
      technique: 4,
      lastTranslationalSpeed: pose === 'walking' ? 1.56 : 0,
      getCollisionProxy() {
        return { x: 0, z: 0, radius: 0.26, yMin: 0, yMax: this.dimensions.totalHeight };
      },
      getHorizontalVelocity(out = { x: 0, y: 0, z: 0 }) {
        out.x = 0; out.y = 0; out.z = this.lastTranslationalSpeed;
        return out;
      },
      applyCollisionImpulse() {}
    };
  };
  const mkDropBall = (vy, vz) => ({
    enabled: true,
    mode: 'free',
    radius: 0.11,
    kickIgnoreTimer: 0,
    lastKickerId: 'OTHER',
    prevFreePosition: { x: 0, y: 1.50, z: 0.75 },
    hasPrevFreePos: true,
    freePosition: { x: 0, y: 1.25, z: 0.40 },
    freeVelocity: { x: 0, y: vy, z: vz },
    captureByMannequin() { this.mode = 'in-control'; }
  });

  // Shallow 15 deg descending ball -> SH
  const mShallow = mkCatcher('CATCH_SH', 'standing');
  const evShallow = ce.resolveBallMannequinCollisions(mkDropBall(-2.1, -8.0), [mShallow], 0.016);
  assert.equal(evShallow.length, 1);
  assert.equal(evShallow[0].variantCode, 'SH', 'High ball descending at ~15 deg (<=30 deg) must trigger SH');

  // Steep 45 deg descending ball on S -> SHH
  const mSteepS = mkCatcher('CATCH_SHH_S', 'standing');
  const evSteepS = ce.resolveBallMannequinCollisions(mkDropBall(-7.0, -7.0), [mSteepS], 0.016);
  assert.equal(evSteepS.length, 1);
  assert.equal(evSteepS[0].variantCode, 'SHH', 'High ball descending at 45 deg (>30 deg) on S must trigger SHH');

  // Steep 45 deg descending ball on W -> SHH (W->Wb)
  const mSteepW = mkCatcher('CATCH_SHH_W', 'walking');
  const evSteepW = ce.resolveBallMannequinCollisions(mkDropBall(-7.0, -7.0), [mSteepW], 0.016);
  assert.equal(evSteepW.length, 1);
  assert.equal(evSteepW[0].variantCode, 'SHH', 'High ball descending at 45 deg (>30 deg) on W must trigger SHH');

  // Goalkeeper standing-tackle protection: a clean high-Q frontal tackle that knocks a GK down MUST be a foul
  const gkTackleRes = resolveStandingTackleContact({
    tackler: { x: 0, z: 0.55, heading: Math.PI, speed: 6.8, vx: 0, vz: -6.8, strength: 5, preferredFoot: 'right', hipHeight: 0.92 },
    target:  { x: 0, z: 0.0,  heading: 0,       speed: 0.0, vx: 0, vz:  0.0, strength: 1, technique: 1, isGk: true },
    targetHasBall: true,
    ballWorldPos: { x: 0, y: 0.11, z: 0.25 },
    tackleSide: 'right',
    fromPose: 'running'
  });
  assert.ok(gkTackleRes && gkTackleRes.fallPose !== null, 'Strong sprint tackle on weak GK must trigger a fall');
  assert.equal(gkTackleRes.isFoul, true, 'Any standing tackle that knocks the goalkeeper down must ALWAYS be a foul');
  assert.equal(gkTackleRes.outcome, 'miss', 'Foul tackle knocking down GK must not award a clean steal');
}

// 27. Phase 1 & 2 Omni-Walk (WL/WR/WB) + Omni-Jog (JL/JR/JB) poses, transitions & facing vs. heading
{
  assert.ok(Math.abs((Config.poses.walkingLeft?.headingOffset ?? 0) - Math.PI * 0.5) < 1e-6, 'WL headingOffset must be +90 deg');
  assert.ok(Math.abs((Config.poses.walkingRight?.headingOffset ?? 0) + Math.PI * 0.5) < 1e-6, 'WR headingOffset must be -90 deg');
  assert.ok(Math.abs((Config.poses.walkingBack?.headingOffset ?? 0) - Math.PI) < 1e-6, 'WB headingOffset must be 180 deg');
  assert.ok(Math.abs((Config.poses.joggingLeft?.headingOffset ?? 0) - Math.PI * 0.5) < 1e-6, 'JL headingOffset must be +90 deg');
  assert.ok(Math.abs((Config.poses.joggingRight?.headingOffset ?? 0) + Math.PI * 0.5) < 1e-6, 'JR headingOffset must be -90 deg');
  assert.ok(Math.abs((Config.poses.joggingBack?.headingOffset ?? 0) - Math.PI) < 1e-6, 'JB headingOffset must be 180 deg');

  for (const [poseName, expFwdSign, expLatSign] of [
    ['walkingLeft',  0,  1],
    ['walkingRight', 0, -1],
    ['walkingBack', -1,  0],
    ['joggingLeft',  0,  1],
    ['joggingRight', 0, -1],
    ['joggingBack', -1,  0]
  ]) {
    const dc = new DynamicPoseController(poseName);
    let maxY = -Infinity;
    for (let i = 0; i < 24; i++) {
      const st = dc.update(0.05);
      if (st.pelvisOffsetY > maxY) maxY = st.pelvisOffsetY;
      if (expFwdSign === 0) assert.ok(Math.abs(st.translationalSpeed || 0) < 1e-6, `${poseName} must have 0 forward speed`);
      else assert.ok(Math.sign(st.translationalSpeed) === expFwdSign, `${poseName} must move backward`);
      if (expLatSign === 0) assert.ok(Math.abs(st.lateralSpeed || 0) < 1e-6, `${poseName} must have 0 lateral speed`);
      else assert.ok(Math.sign(st.lateralSpeed) === expLatSign, `${poseName} must move in expected lateral sign`);
      if (poseName.endsWith('Left') || poseName.endsWith('Right')) {
        assert.ok(st.leftHipRoll > 0 && st.rightHipRoll < 0, `${poseName} sidestep must stay strictly non-crossing`);
      }
    }
  }

  // Verify S <-> omni, pairwise walk/jog, -> running, traps -> Sb/Wb/Jb, falls -> GB/GF
  const omniWalk = ['walkingLeft', 'walkingRight', 'walkingBack'];
  const omniJog = ['joggingLeft', 'joggingRight', 'joggingBack'];
  const allOmni = [...omniWalk, ...omniJog];
  for (const p of allOmni) {
    const dc = new DynamicPoseController('standing');
    assert.ok(dc.requestPose(p), `S -> ${p} must be available`);
    for (let i = 0; i < 40; i++) dc.update(0.02);
    assert.equal(dc.currentPose, p);

    for (const target of ['standing', 'running', 'standingBall', 'walkingBall', 'groundBack', 'groundFront']) {
      const dc2 = new DynamicPoseController(p);
      assert.ok(dc2.requestPose(target), `${p} -> ${target} must be available`);
      for (let i = 0; i < 90; i++) dc2.update(0.02);
      assert.equal(dc2.currentPose, target, `${p} -> ${target} must complete cleanly`);
    }
  }
  for (const j of omniJog) {
    const dcJb = new DynamicPoseController(j);
    assert.ok(dcJb.requestPose('joggingBall'), `${j} -> Jb must be available`);
    for (let i = 0; i < 90; i++) dcJb.update(0.02);
    assert.equal(dcJb.currentPose, 'joggingBall');

    const dcFromR = new DynamicPoseController('running');
    assert.ok(dcFromR.requestPose(j), `R -> ${j} must be available`);
    for (let i = 0; i < 40; i++) dcFromR.update(0.02);
    assert.equal(dcFromR.currentPose, j);
  }

  // Verify CollisionEngine traps a frontal ball cleanly into Sb while player is sidestepping in JL (facing = 0, heading = +90 deg)
  const ceOmni = new CollisionEngine();
  const mSide = {
    spawnConfig: { id: 'SIDE_CATCH' },
    visible: true,
    poseController: new DynamicPoseController('joggingLeft'),
    rootPosition: { x: 0, y: 0, z: 0 },
    facing: 0,
    heading: Math.PI * 0.5,
    preferredFoot: 'right',
    strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3, intelligence: 3,
    dimensions: { totalHeight: 1.80, hipHeight: 0.828 },
    getCollisionProxy() { return { x: 0, z: 0, radius: 0.26, yMin: 0, yMax: this.dimensions.totalHeight }; },
    getHorizontalVelocity(out = { x: 0, y: 0, z: 0 }) { out.x = 3.3; out.y = 0; out.z = 0; return out; },
    applyCollisionImpulse() {}
  };
  const bFront = {
    enabled: true, mode: 'free', radius: 0.11, kickIgnoreTimer: 0, lastKickerId: 'OTHER',
    prevFreePosition: { x: 0, y: 0.20, z: 0.75 }, hasPrevFreePos: true,
    freePosition: { x: 0, y: 0.15, z: 0.35 }, freeVelocity: { x: 0, y: 0, z: -8.0 },
    captureByMannequin() { this.mode = 'in-control'; }
  };
  const evSide = ceOmni.resolveBallMannequinCollisions(bFront, [mSide], 0.016);
  assert.equal(evSide.length, 1, 'Sidestepping player in JL facing the incoming ball must trap it');
  assert.equal(evSide[0].controlled, true, 'Frontal ball wrt facing=0 while moving sideways (heading=+90 deg) must be controlled');
  assert.equal(mSide.poseController.transition?.toPose, 'standingBall', 'Trapping from JL must transition into Sb');
}

// 28. Phase 3 Planner -> Mover -> PlayerController facingDirNorm & Model A omni-gait selection
{
  // (a) Configurable param offballAgent.targetFacingMaxDistance
  const regFace = new ParamRegistry();
  assert.equal(regFace.get('offballAgent.targetFacingMaxDistance'), 12.0, 'targetFacingMaxDistance default must be 12 m');

  // (b) Planner emits facingDirNorm for GK (always), outfield T (only within targetFacingMaxDistance), L (toward carrier), and null for urgent B
  const pFace = new OffballAgentPlanner();
  const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
  const halfL = 52.5, halfW = 34.0;
  const ballNorm = { u: 0.2, v: 0.0 };

  const gkPlan = pFace.observeAndPlan({
    ballNorm, ballVelNorm: { u: 0, v: 0 }, hasTeamPossession: false, ballCarrierNorm: ballNorm,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'GK',
    selfNorm: { u: -0.92, v: 0.4 }, teammates: [{ id: 'GK', posNorm: { u: -0.92, v: 0.4 }, isGk: true }], opponents: []
  }, fieldOpts);
  assert.ok(gkPlan.facingDirNorm && gkPlan.facingDirNorm.u > 0.7, 'GK in T must always emit facingDirNorm toward ball');

  const oppCarrier = { u: 0.55, v: 0.0 };
  const closeBlocker = { id: 'CF', posNorm: { u: 0.50, v: 0.0 }, isGk: false };
  const nearTargetPlan = pFace.observeAndPlan({
    ballNorm: oppCarrier, ballVelNorm: { u: 0, v: 0 }, hasTeamPossession: false, ballCarrierNorm: oppCarrier,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'RCM',
    selfNorm: { u: 0.0, v: 0.15 },
    teammates: [closeBlocker, { id: 'RCM', posNorm: { u: 0.0, v: 0.15 }, isGk: false }],
    opponents: [{ id: 'O1', posNorm: oppCarrier, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }]
  }, fieldOpts);
  assert.equal(pFace.stateCode, 'T');
  assert.ok(nearTargetPlan.facingDirNorm !== null, 'Outfield T within targetFacingMaxDistance must emit facingDirNorm toward ball');

  const farTargetPlan = pFace.observeAndPlan({
    ballNorm: oppCarrier, ballVelNorm: { u: 0, v: 0 }, hasTeamPossession: false, ballCarrierNorm: oppCarrier,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'RCM',
    selfNorm: { u: -0.85, v: -0.80 },
    teammates: [closeBlocker, { id: 'RCM', posNorm: { u: -0.85, v: -0.80 }, isGk: false }],
    opponents: [{ id: 'O1', posNorm: oppCarrier, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }]
  }, fieldOpts);
  assert.equal(pFace.stateCode, 'T');
  assert.equal(farTargetPlan.facingDirNorm, null, 'Outfield T beyond targetFacingMaxDistance must drop facingDirNorm and jog forward');

  // (c) Mover with supportsFacing: true settles in S (dirNorm = null) while forwarding facingDirNorm
  const mOmni = new OffballAgentMover();
  const settledAct = mOmni.observeAndMove({
    targetNorm: { u: 0, v: 0 }, urgent: false,
    facingDirNorm: { u: 1, v: 0 }, supportsFacing: true,
    selfNorm: { u: 0, v: 0 }, selfHeadingNorm: -Math.PI * 0.5, ballNorm: { u: 0.3, v: 0 }
  }, fieldOpts);
  assert.equal(settledAct.dirNorm, null, 'Settled mover with supportsFacing must not walk in W');
  assert.ok(settledAct.facingDirNorm && settledAct.facingDirNorm.u > 0.99, 'Settled mover must supply facingDirNorm for in-place S turn');

  // (d) PlayerController Model A omni-gait selection + heading priority over facing
  const mkPc = (pose = 'standing', facing = 0) => {
    const m = {
      spawnConfig: { id: 'OMNI' },
      poseController: new DynamicPoseController(pose),
      rootPosition: { x: 0, y: 0, z: 0 },
      facing,
      preferredFoot: 'right',
      strength: 3, technique: 3, speed: 3, stamina: 3, agility: 5, intelligence: 3
    };
    return { m, pc: new PlayerController(m) };
  };

  // Move East (+X, heading = +90 deg) while facing North (+Z, facing = 0 deg) -> WL (walk) / JL (jog)
  const { m: mWL, pc: pcWL } = mkPc('standing', 0);
  pcWL.update(0.016, { moveX: 1, moveZ: 0, moveMag: 0.40, hasMove: true, hasFacing: true, facingX: 0, facingZ: 1, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(mWL.poseController.transition?.toPose, 'walkingLeft', 'Moving +90 deg left of facing at walk mag must select WL');

  const { m: mJL, pc: pcJL } = mkPc('standing', 0);
  pcJL.update(0.016, { moveX: 1, moveZ: 0, moveMag: 1.0, hasMove: true, hasFacing: true, facingX: 0, facingZ: 1, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(mJL.poseController.transition?.toPose, 'joggingLeft', 'Moving +90 deg left of facing at jog mag must select JL');

  // Move South (-Z, heading = 180 deg) while facing North (+Z, facing = 0 deg) -> JB
  const { m: mJB, pc: pcJB } = mkPc('standing', 0);
  pcJB.update(0.016, { moveX: 0, moveZ: -1, moveMag: 1.0, hasMove: true, hasFacing: true, facingX: 0, facingZ: 1, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(mJB.poseController.transition?.toPose, 'joggingBack', 'Moving 180 deg opposite facing at jog mag must select JB');

  // Oblique heading priority: moveHeading = +70 deg, desiredFacing = 0 deg -> WL (offset +90 deg),
  // so facing must converge to 70 - 90 = -20 deg (exact heading = +70 deg, 100% error on facing!)
  const { m: mObl, pc: pcObl } = mkPc('walkingLeft', 0);
  const h70 = (70 * Math.PI) / 180;
  for (let i = 0; i < 30; i++) {
    pcObl.update(0.02, {
      moveX: Math.sin(h70), moveZ: Math.cos(h70), moveMag: 0.40, hasMove: true,
      hasFacing: true, facingX: 0, facingZ: 1, pass: false, shoot: false, sprint: false
    }, false, null);
  }
  const expFacing = (-20 * Math.PI) / 180;
  assert.ok(Math.abs(mObl.facing - expFacing) < 0.02, `Oblique WL must converge facing to -20 deg so heading = +70 deg exact (got ${(mObl.facing * 180 / Math.PI).toFixed(1)} deg)`);

  // Stationary in-place S rotation when hasMove=false & hasFacing=true
  const { m: mStat, pc: pcStat } = mkPc('standing', 0);
  for (let i = 0; i < 20; i++) {
    pcStat.update(0.02, {
      moveX: 0, moveZ: 0, moveMag: 0, hasMove: false,
      hasFacing: true, facingX: 1, facingZ: 0, pass: false, shoot: false, sprint: false
    }, false, null);
  }
  assert.equal(mStat.poseController.currentPose, 'standing', 'Stationary facing rotation must stay in S');
  assert.ok(Math.abs(mStat.facing - Math.PI * 0.5) < 0.02, 'Stationary facing rotation must align facing to +90 deg');
}

// 29. Slide Tackle (TS) transitions (S/W/J/R -> GB, variant 'slide')
{
  const slides = [];
  for (const fromPose of ['standing', 'walking', 'jogging', 'running']) {
    const dc = new DynamicPoseController(fromPose);
    dc.setPreferredFoot('right');
    assert.ok(dc.requestPose('groundBack', { variant: 'slide' }), `${fromPose}->GB (TS) must trigger`);
    assert.equal(dc.transition?.variant, 'slide');
    assert.equal(getActiveMaxTurnRate(dc), 0, `${fromPose}->GB (TS) must lock heading (maxTurnRate = 0)`);

    let travel = 0;
    let peakArmPitch = 0;
    let peakHeadPitch = -Infinity;
    const slideCues = [];
    const dt = 0.02;
    for (let i = 0; i < 80; i++) {
      const st = dc.update(dt);
      slideCues.push(...dc.consumeSoundCues());
      travel += (st.translationalSpeed || 0) * dt;
      if (st.rightShoulderPitch < peakArmPitch) peakArmPitch = st.rightShoulderPitch;
      if (st.headPitch > peakHeadPitch) peakHeadPitch = st.headPitch;
      if (!dc.isTransitioning()) break;
    }
    assert.equal(dc.currentPose, 'groundBack', `${fromPose}->GB (TS) must finish cleanly in GB`);
    assert.equal(slideCues.length, 1, `${fromPose}->GB (TS) must emit exactly one turf.slide sound cue`);
    assert.equal(slideCues[0].type, 'turf.slide');
    assert.ok(slideCues[0].duration >= 0.45 && slideCues[0].duration <= 0.90, `turf.slide duration must match central glide (${slideCues[0].duration.toFixed(2)}s)`);
    assert.ok(peakArmPitch < -1.9, `Strong-side arm must be raised high upward during TS (got ${peakArmPitch.toFixed(2)})`);
    assert.ok(peakHeadPitch > 0.75, `Head must look down toward strong foot contact point during TS (got ${peakHeadPitch.toFixed(2)})`);
    slides.push(travel);
  }
  assert.ok(
    slides[0] < slides[1] && slides[1] < slides[2] && slides[2] < slides[3],
    `Slide tackle travel distance must increase strictly S < W < J < R (got ${slides.map((s) => s.toFixed(2)).join(', ')})`
  );
}

// 30. Sideways swept-off-feet falls (FSL / FSR on S/W/J/R/Sb/Wb/Jb/Rb -> GF)
{
  for (const [variant, expFacingDelta] of [['sideRight', -Math.PI * 0.5], ['sideLeft', Math.PI * 0.5]]) {
    for (const fromPose of ['standing', 'walking', 'jogging', 'running', 'standingBall', 'runningBall']) {
      const dc = new DynamicPoseController(fromPose);
      assert.ok(dc.requestPose('groundFront', { variant }), `${fromPose}->GF (${variant}) must trigger`);
      assert.equal(getActiveMaxTurnRate(dc), 0, `${fromPose}->GF (${variant}) must lock turn rate`);
      const cues = [];
      let peakPelvisY = -Infinity;
      for (let i = 0; i < 90; i++) {
        const st = dc.update(0.02);
        cues.push(...dc.consumeSoundCues());
        if (st.pelvisOffsetY > peakPelvisY) peakPelvisY = st.pelvisOffsetY;
        if (!dc.isTransitioning()) break;
      }
      assert.equal(dc.currentPose, 'groundFront', `${fromPose}->GF (${variant}) must finish cleanly in GF`);
      const tfs = dc.consumeRootTransforms();
      assert.equal(tfs.length, 1, `${fromPose}->GF (${variant}) must emit exact zero-pop root transform on completion`);
      assert.ok(Math.abs(tfs[0].facingDelta - expFacingDelta) < 1e-6, `facingDelta must be ${expFacingDelta.toFixed(2)}`);
      assert.equal(cues.length, 1, `${fromPose}->GF (${variant}) must emit one sideFall scream cue`);
      assert.equal(cues[0].kind, 'sideFall');
      assert.ok(peakPelvisY > 0.01, `${fromPose}->GF (${variant}) must show initial reflex mini-hop lift`);
    }
  }
}

// 31. Hurdle-Hop (HP on S/W/J/R & Sb/Wb/Jb/Rb) + omni-pose sideways falls (WL/WR/WB/JL/JR/JB -> GF)
{
  const d = computeBodyDimensions(Config.defaultPhysique);
  const standPelvisY = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
  const footMinY = (pose, side) => {
    const py = standPelvisY + (pose.pelvisOffsetY || 0);
    const pp = pose.pelvisPitch || 0;
    const hp = pose[`${side}HipPitch`] || 0;
    const hr = pose[`${side}HipRoll`] || 0;
    const kp = pose[`${side}KneePitch`] || 0;
    const thighP = pp - hp;
    const shinP = thighP + kp;
    const drop = (d.pelvisHeight * 0.5) * Math.cos(pp)
      + d.thighLength * Math.cos(thighP) * Math.cos(hr)
      + d.shinLength * Math.cos(shinP) * Math.cos(hr);
    return py - drop - d.footHeight;
  };

  for (const pose of ['standing', 'walking', 'jogging', 'running', 'standingBall', 'walkingBall', 'joggingBall', 'runningBall']) {
    const dc = new DynamicPoseController(pose);
    dc.setBodyDimensions(d);
    dc.setPreferredFoot('right');
    dc.update(0);
    assert.ok(dc.requestPose(pose, { variant: 'hop' }), `${pose}->${pose} (HP) must trigger`);
    assert.equal(dc.transition?.customCurve, 'hurdleHop');
    let dist = 0;
    let maxBothFeetY = -1;
    const dt = 0.005;
    while (dc.isTransitioning()) {
      const s = dc.update(dt);
      dist += (s.translationalSpeed || 0) * dt;
      maxBothFeetY = Math.max(maxBothFeetY, Math.min(footMinY(s, 'right'), footMinY(s, 'left')));
    }
    assert.equal(dc.currentPose, pose, `${pose} HP must finish cleanly in ${pose}`);
    if (pose === 'standing' || pose === 'standingBall') {
      assert.ok(dist >= 0.45 && dist <= 0.55, `${pose} HP must hop ~50 cm forward (got ${(dist * 100).toFixed(1)} cm)`);
    }
    if (pose === 'jogging' || pose === 'running' || pose === 'joggingBall' || pose === 'runningBall') {
      assert.ok(maxBothFeetY >= 0.48, `${pose} HP must clear ~50 cm obstacle (got ${(maxBothFeetY * 100).toFixed(1)} cm)`);
    } else {
      assert.ok(maxBothFeetY >= 0.38, `${pose} HP must clear >= 38 cm (got ${(maxBothFeetY * 100).toFixed(1)} cm)`);
    }
  }

  // Omni-pose sideways falls (WL/WR/WB/JL/JR/JB -> GF) must exist and preserve initial planar drift direction
  for (const [pose, expFwdSign, expLatSign] of [
    ['walkingLeft', 0, 1], ['walkingRight', 0, -1], ['walkingBack', -1, 0],
    ['joggingLeft', 0, 1], ['joggingRight', 0, -1], ['joggingBack', -1, 0]
  ]) {
    const dc = new DynamicPoseController(pose);
    dc.setBodyDimensions(d);
    dc.update(0);
    assert.ok(dc.requestPose('groundFront', { variant: 'sideLeft' }), `${pose}->GF (FSL) must trigger`);
    let dFwd = 0;
    let dLat = 0;
    while (dc.isTransitioning()) {
      const s = dc.update(0.01);
      dFwd += (s.translationalSpeed || 0) * 0.01;
      dLat += (s.lateralSpeed || 0) * 0.01;
    }
    assert.equal(dc.currentPose, 'groundFront');
    assert.equal(Math.sign(Math.abs(dFwd) > 0.1 ? dFwd : 0), expFwdSign, `${pose}->GF(FSL) forward drift sign mismatch`);
    assert.equal(Math.sign(Math.abs(dLat) > 0.1 ? dLat : 0), expLatSign, `${pose}->GF(FSL) lateral drift sign mismatch`);
  }
}

// 32. Slide Tackle gameplay mechanics (B out of possession), resolveSlideTackleContact & CpuGamer emergency Slide (Sl)
{
  // (a) PlayerController: B out of possession triggers TS (S/W/J/R -> GB, variant 'slide') and sets shootLatchUntilRelease
  for (const startPose of ['standing', 'walking', 'jogging', 'running']) {
    const m = {
      spawnConfig: { id: 'SL_P' },
      poseController: new DynamicPoseController(startPose),
      rootPosition: { x: 0, y: 0, z: 0 },
      facing: 0,
      preferredFoot: 'right',
      strength: 3, technique: 3, speed: 3, stamina: 3, agility: 4, intelligence: 3
    };
    const pc = new PlayerController(m);
    pc.update(0.016, { moveX: 0, moveZ: 1, moveMag: 1, hasMove: true, pass: false, shoot: true, sprint: false }, false, null);
    assert.equal(m.poseController.transition?.toPose, 'groundBack', `B out of possession from ${startPose} must trigger TS -> GB`);
    assert.equal(m.poseController.transition?.variant, 'slide');
    assert.equal(pc.shootLatchUntilRelease, true, 'Slide tackle must latch B until release');
  }

  // (b) resolveSlideTackleContact: clean frontal -> dislodge (NEVER steal) + inverted forward fall (GF / pushBack)
  const frontSlide = resolveSlideTackleContact({
    tackler: { x: 0, z: 1.5, facing: Math.PI, speed: 6.5, agility: 4, strength: 3, preferredFoot: 'right' },
    target:  { x: 0, z: 0.0, facing: 0,       speed: 4.5, technique: 3, strength: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.45 },
    fromPose: 'running'
  });
  assert.ok(frontSlide !== null, 'Frontal slide within extended reach must contact');
  assert.equal(frontSlide.outcome, 'dislodge', 'Best clean slide outcome must be dislodge (never direct steal)');
  assert.equal(frontSlide.isFoul, false, 'Clean frontal slide must not be a foul');
  assert.equal(frontSlide.fallPose, 'groundFront', 'Slide from front must pitch victim FORWARD into GF (inverted from TK)');
  assert.equal(frontSlide.fallVariant, 'pushBack');

  // (c) Slide from behind -> foul + inverted backward fall (GB / backward)
  const rearSlide = resolveSlideTackleContact({
    tackler: { x: 0, z: -1.35, facing: 0, speed: 6.5, agility: 3, strength: 3, preferredFoot: 'right' },
    target:  { x: 0, z:  0.0,  facing: 0, speed: 3.0, technique: 3, strength: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.45 },
    fromPose: 'running'
  });
  assert.ok(rearSlide !== null);
  assert.equal(rearSlide.isFoul, true, 'Rear slide into carrier heels must be a foul');
  assert.equal(rearSlide.fallPose, 'groundBack', 'Slide from behind must drop victim BACKWARD into GB (inverted from TK)');
  assert.equal(rearSlide.fallVariant, 'backward');

  // (d) Slide from victim's left -> FSL; slide from victim's right -> FSR
  const leftSlide = resolveSlideTackleContact({
    tackler: { x: 1.35, z: 0.10, facing: -Math.PI * 0.5, speed: 5.5, agility: 4, strength: 3, preferredFoot: 'right' },
    target:  { x: 0.0,  z: 0.0,  facing: 0,              speed: 4.0, technique: 3, strength: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.45 },
    fromPose: 'jogging'
  });
  assert.equal(leftSlide?.fallPose, 'groundFront');
  assert.equal(leftSlide?.fallVariant, 'sideLeft', 'Slide from victim left must trigger FSL (sideLeft)');

  const rightSlide = resolveSlideTackleContact({
    tackler: { x: -1.35, z: 0.10, facing: Math.PI * 0.5, speed: 5.5, agility: 4, strength: 3, preferredFoot: 'right' },
    target:  { x:  0.0,  z: 0.0,  facing: 0,             speed: 4.0, technique: 3, strength: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.45 },
    fromPose: 'jogging'
  });
  assert.equal(rightSlide?.fallPose, 'groundFront');
  assert.equal(rightSlide?.fallVariant, 'sideRight', 'Slide from victim right must trigger FSR (sideRight)');

  // (e) Agility vs Technique matchup: low-Agility tackler vs 5★ Technique carrier on marginal legal side slide -> evade (HP)
  const evadeSlide = resolveSlideTackleContact({
    tackler: { x: 1.20, z: 0.15, facing: -Math.PI * 0.5, speed: 2.0, agility: 1, strength: 3, preferredFoot: 'right' },
    target:  { x: 0.0,  z: 0.0,  facing: 0,              speed: 1.6, technique: 5, strength: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.40 },
    fromPose: 'walking'
  });
  assert.equal(evadeSlide?.outcome, 'evade', 'High-Technique carrier vs low-Agility marginal slide must evade via HP');
  assert.equal(evadeSlide?.evadeHop, true);
  assert.equal(evadeSlide?.fallPose, null);
  assert.equal(evadeSlide?.isFoul, false);

  // (f) GK protection: knocking down GK with a slide tackle is always a foul
  const gkSlide = resolveSlideTackleContact({
    tackler: { x: 0, z: 1.4, facing: Math.PI, speed: 6.5, agility: 5, strength: 4, preferredFoot: 'right' },
    target:  { x: 0, z: 0.0, facing: 0,       speed: 2.0, technique: 2, strength: 3, isGk: true },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.40 },
    fromPose: 'running'
  });
  assert.equal(gkSlide?.isFoul, true, 'Slide tackle knocking down opposing GK must always be a foul');
  assert.equal(gkSlide?.outcome, 'miss');

  // (g) Too far -> clean miss (null, no special victim transition)
  const farSlide = resolveSlideTackleContact({
    tackler: { x: 0, z: 3.5, facing: Math.PI, speed: 6.0, agility: 4, preferredFoot: 'right' },
    target:  { x: 0, z: 0.0, facing: 0,       speed: 4.0, technique: 3, isGk: false },
    targetHasBall: true,
    ballWorldPos: { x: 0, z: 0.40 },
    fromPose: 'running'
  });
  assert.equal(farSlide, null, 'Out-of-reach slide must return null (no victim HP/fall)');

  // (h) CpuGamer emergency slide scoring: higher near own goal & fewer covering teammates; sharp step penalty in own box
  const makeCarrier = (cx, cz) => ({ id: 'O1', x: cx, z: cz, vx: -4.0, vz: 0, heading: -Math.PI * 0.5, isGk: false });
  const makeDef = (ax, az) => ({ id: 'A1', x: ax, z: az, heading: Math.atan2(0, -1), speed: 4.2, agility: 4, preferredFoot: 'right', isGk: false });

  // Emergency outside own box (teamSide=1 defends x=-52.5): carrier at x=-31 (21.5m from own goal), 0 covering defenders
  const emergOutBox = evaluateCpuSlideTackleScore({
    active: makeDef(-32.2, 2.3),
    carrier: makeCarrier(-31.0, 0.0),
    ballPos: { x: -31.4, z: 0.0 },
    teammates: [
      { id: 'A_GK', x: -51.0, z: 0, isGk: true },
      { id: 'A1', x: -32.2, z: 2.3, isGk: false },
      { id: 'A2', x: -20.0, z: 5.0, isGk: false } // behind play (not between carrier & own goal)
    ],
    teamSide: 1, fieldLength: 105, fieldWidth: 68, skillRating: 3
  });
  // Same geometry with 3 covering defenders between carrier & own goal
  const wellCovered = evaluateCpuSlideTackleScore({
    active: makeDef(-32.2, 2.3),
    carrier: makeCarrier(-31.0, 0.0),
    ballPos: { x: -31.4, z: 0.0 },
    teammates: [
      { id: 'A_GK', x: -51.0, z: 0, isGk: true },
      { id: 'A1', x: -32.2, z: 2.3, isGk: false },
      { id: 'A2', x: -38.0, z: -2.0, isGk: false },
      { id: 'A3', x: -40.0, z: 3.0, isGk: false },
      { id: 'A4', x: -42.0, z: 0.0, isGk: false }
    ],
    teamSide: 1, fieldLength: 105, fieldWidth: 68, skillRating: 3
  });
  // Same 0-cover emergency, but far upfield (x=+10)
  const farUpfield = evaluateCpuSlideTackleScore({
    active: makeDef(8.8, 2.3),
    carrier: makeCarrier(10.0, 0.0),
    ballPos: { x: 9.6, z: 0.0 },
    teammates: [{ id: 'A_GK', x: -51.0, z: 0, isGk: true }, { id: 'A1', x: 8.8, z: 2.3, isGk: false }],
    teamSide: 1, fieldLength: 105, fieldWidth: 68, skillRating: 3
  });
  // Same 0-cover emergency, but INSIDE own penalty box (x=-42, within 16.5m of x=-52.5)
  const inOwnBox = evaluateCpuSlideTackleScore({
    active: makeDef(-43.2, 2.3),
    carrier: makeCarrier(-42.0, 0.0),
    ballPos: { x: -42.4, z: 0.0 },
    teammates: [{ id: 'A_GK', x: -51.0, z: 0, isGk: true }, { id: 'A1', x: -43.2, z: 2.3, isGk: false }],
    teamSide: 1, fieldLength: 105, fieldWidth: 68, skillRating: 3
  });

  assert.equal(emergOutBox.feasible, true, 'Emergency outside-box slide must be geometrically feasible');
  assert.equal(emergOutBox.shouldSlide, true, 'Last-defender emergency outside box must trigger CPU slide');
  assert.ok(emergOutBox.score > wellCovered.score + 0.25, 'Fewer covering teammates must strictly increase slide score');
  assert.ok(emergOutBox.score > farUpfield.score + 0.20, 'Proximity to own goal must strictly increase slide score');
  assert.equal(inOwnBox.inOwnPenaltyBox, true);
  assert.ok(inOwnBox.boxPenalty >= 0.45, 'Own penalty box must apply strong step penalty');
  assert.equal(inOwnBox.shouldSlide, false, 'Penalty-box step penalty must suppress reckless in-box slides');

  // (i) End-to-end CpuGamer.step emits B (shoot=true) and enters SLIDE (Sl) in emergency PRESS
  const cpuSlide = new CpuGamer(3);
  cpuSlide.reset(false);
  const slideInp = cpuSlide.step(0.05, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    ballPos: { x: -31.4, y: 0.11, z: 0.0 },
    ballVel: { x: -4.0, z: 0.0 },
    ballCarrierPos: { x: -31.0, z: 0.0 },
    activePlayer: makeDef(-32.2, 2.3),
    teammates: [
      { id: 'A_GK', x: -51.0, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: true },
      { id: 'A1', x: -32.2, z: 2.3, vx: 0, vz: -4.2, heading: Math.PI, isGk: false }
    ],
    opponents: [makeCarrier(-31.0, 0.0)],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuSlide.actuatorCode, 'Sl', 'CpuGamer must enter SLIDE (Sl) state in emergency outside-box press');
  assert.equal(slideInp.shoot, true, 'CpuGamer SLIDE must press B (shoot=true) with human-gamer parity');
}

// 33. Ball-control vertical head-height cap (horizontal-only extra reach) & frontal speed ceilings (25 low / 30 high)
{
  const ce = new CollisionEngine();
  const mkDefender = (id) => {
    const pc = new DynamicPoseController('standing');
    return {
      visible: true,
      spawnConfig: { id },
      rootPosition: { x: 0, y: 0, z: 0 },
      facing: 0,
      heading: 0,
      technique: 5,
      strength: 3,
      dimensions: { totalHeight: 1.80, hipHeight: 0.92 },
      poseController: pc,
      getCollisionProxy: () => ({ x: 0, z: 0, radius: 0.24, yMin: 0, yMax: 1.80 }),
      getHorizontalVelocity: () => ({ x: 0, z: 0 }),
      applyCollisionImpulse() {}
    };
  };
  const mkShot = (y, vz, zStart = 0.80, zEnd = -0.10) => ({
    enabled: true, mode: 'free', radius: 0.11, kickIgnoreTimer: 0, lastKickerId: 'SHOOTER',
    prevFreePosition: { x: 0, y, z: zStart }, hasPrevFreePos: true,
    freePosition: { x: 0, y, z: zEnd }, freeVelocity: { x: 0, y: 0, z: vz },
    captureByMannequin() { this.mode = 'in-control'; }
  });

  // (a) Ball flying 30 cm ABOVE head (y = 2.10 m > totalHeight 1.80 m) passes cleanly untouched
  const evOver = ce.resolveBallMannequinCollisions(mkShot(2.10, -14.0), [mkDefender('D_OVER')], 0.016);
  assert.equal(evOver.length, 0, 'Ball passing above head height must NOT be magnetically controlled');

  // (b) Ball grazing top of scalp (y = 1.85 m, within ball.radius above 1.80 m) rebounds without control
  const evGraze = ce.resolveBallMannequinCollisions(mkShot(1.85, -14.0), [mkDefender('D_GRAZE')], 0.016);
  assert.equal(evGraze.length, 1, 'Ball grazing scalp within capsule radius must rebound');
  assert.equal(evGraze[0].controlled, false, 'Ball above mannequin height must NOT be controlled');

  // (c) Frontal low shot at 27 m/s (> 25 m/s low ceiling) rebounds; 22 m/s low pass is controlled
  const evLowFast = ce.resolveBallMannequinCollisions(mkShot(0.35, -27.0), [mkDefender('D_LF')], 0.016);
  assert.equal(evLowFast.length, 1, 'Fast low frontal shot hitting defender must trigger rebound event');
  assert.equal(evLowFast[0].controlled, false, 'Low frontal shot > 25 m/s must rebound instead of being controlled');

  const evLowOk = ce.resolveBallMannequinCollisions(mkShot(0.35, -22.0), [mkDefender('D_LO')], 0.016);
  assert.equal(evLowOk.length, 1);
  assert.equal(evLowOk[0].controlled, true, 'Low frontal pass <= 25 m/s must still be controlled');

  // (d) Frontal high shot at 33 m/s (> 30 m/s high ceiling) rebounds; 27 m/s high ball is controlled
  const evHighFast = ce.resolveBallMannequinCollisions(mkShot(1.30, -33.0), [mkDefender('D_HF')], 0.016);
  assert.equal(evHighFast.length, 1, 'Fast high frontal shot hitting defender must trigger rebound event');
  assert.equal(evHighFast[0].controlled, false, 'High frontal shot > 30 m/s must rebound instead of being controlled');

  const evHighOk = ce.resolveBallMannequinCollisions(mkShot(1.30, -27.0), [mkDefender('D_HO')], 0.016);
  assert.equal(evHighOk.length, 1);
  assert.equal(evHighOk[0].controlled, true, 'High frontal ball <= 30 m/s must be controlled');
}

// 34. Unified running-line passing, ground-landing high passes & HOLD-only anti-ping-pong + openness boost
{
  // (a) Escalating HOLD repeat-pass penalty: 0 on 1st return (one-two), -0.18 on 2nd, -0.36 on 3rd
  assert.equal(computeHoldRepeatPassPenalty(['A'], 'A', 'B'), 0);
  assert.equal(computeHoldRepeatPassPenalty(['A', 'B'], 'B', 'A'), 0, 'First return (one-two) must incur 0 penalty');
  assert.ok(Math.abs(computeHoldRepeatPassPenalty(['A', 'B', 'A'], 'A', 'B') - (-0.18)) < 1e-6, '2nd consecutive bounce must incur -0.18');
  assert.ok(Math.abs(computeHoldRepeatPassPenalty(['A', 'B', 'A', 'B'], 'B', 'A') - (-0.36)) < 1e-6, '3rd consecutive bounce must incur -0.36');
  assert.equal(computeHoldRepeatPassPenalty(['A', 'B', 'A', 'B', 'C'], 'C', 'B'), 0, 'Switching to C must reset pair streak');

  // (b) HOLD breaks 2-player ping-pong (A1 <-> A2) in favor of an open third teammate A3
  const cpuHold = new CpuGamer(5);
  cpuHold.reset(true);
  cpuHold.intent.state = 'HOLD';
  cpuHold.intent.stateElapsed = 0.0;
  cpuHold.actuator._wasCarrier = true;
  cpuHold.actuator.passCooldownRemaining = 0;
  cpuHold.actuator.recentPassChain = ['A1', 'A2', 'A1', 'A2', 'A1']; // heavy ping-pong between A1 and A2
  const holdObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    ballPos: { x: -20, z: 0 },
    ballVel: { x: 0, z: 0 },
    ballCarrierPos: { x: -20, z: 0 },
    activePlayer: { id: 'A1', x: -20, z: 0, heading: Math.PI * 0.5, speed: 0, technique: 4, isGk: false, sprintSpeed: 6.8 },
    teammates: [
      { id: 'A1', x: -20, z: 0, vx: 0, vz: 0, heading: Math.PI * 0.5, isGk: false },
      { id: 'A2', x: -12, z: 0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: false },  // close frontal ping-pong partner (opp 5m away)
      { id: 'A3', x: -12, z: 12, vx: 0, vz: 0, heading: -Math.PI * 0.75, isGk: false } // wide open (opp > 14m away)
    ],
    opponents: [
      { id: 'B1', x: -15, z: -4, vx: 0, vz: 0, heading: 0, sprintSpeed: 5.5, isGk: false },
      { id: 'B2', x: -7, z: -4, vx: 0, vz: 0, heading: 0, sprintSpeed: 5.5, isGk: false },
      { id: 'B3', x: 5, z: -5, vx: 0, vz: 0, heading: 0, sprintSpeed: 5.5, isGk: false },
      { id: 'B4', x: 10, z: 5, vx: 0, vz: 0, heading: 0, sprintSpeed: 5.5, isGk: false },
      { id: 'B5', x: 15, z: 0, vx: 0, vz: 0, heading: 0, sprintSpeed: 5.5, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  cpuHold.step(0.05, holdObs);
  assert.equal(cpuHold.actuator.passTargetId, 'A3', 'HOLD must break A1<->A2 ping-pong and pass to wide-open A3');

  // (c) computeAssistedKickHeading unified running-line: stationary -> exact feet; moving -> ahead along velocity
  const staticAssist = computeAssistedKickHeading({
    action: 'pass',
    rawHeading: Math.PI * 0.5,
    lockedHeading: Math.PI * 0.5,
    kickerPos: { x: 0, z: 0 },
    totalSpeed: 18.0,
    elevRad: 0,
    loftFactor: 0,
    technique: 5,
    teammates: [{ id: 'S1', x: 15, z: 0, vx: 0, vz: 0, isGk: false }]
  });
  assert.ok(Math.abs(staticAssist.heading - Math.PI * 0.5) < 0.02, 'Stationary receiver must target exact feet');

  const runnerAssist = computeAssistedKickHeading({
    action: 'pass',
    rawHeading: Math.atan2(15, 5),
    lockedHeading: Math.atan2(15, 5),
    kickerPos: { x: 0, z: 0 },
    totalSpeed: 20.0,
    elevRad: 0,
    loftFactor: 0,
    technique: 5,
    teammates: [{ id: 'R1', x: 15, z: 0, vx: 0, vz: 5.5, isGk: false }]
  });
  assert.equal(runnerAssist.isLead, true, 'Moving runner must lock onto running-line lead target');
  assert.ok(runnerAssist.heading < Math.PI * 0.5 - 0.15, 'Moving runner along +Z must be aimed clearly ahead into +Z');
}

// 35. Goalkeeper Phase 1a poses, transitions & cross-group playground jumps
{
  const gkPoses = [
    ['gkStanding', 'GKS', false, 0],
    ['gkLeft', 'GKL', false, Math.PI * 0.5],
    ['gkRight', 'GKR', false, -Math.PI * 0.5],
    ['gkForward', 'GKF', false, 0],
    ['gkBack', 'GKB', false, Math.PI],
    ['gkCurledLeftBall', 'GCLb', true, 0],
    ['gkCurledRightBall', 'GCRb', true, 0],
    ['gkStandBall', 'GSb', true, 0],
    ['gkWalkBall', 'GWb', true, 0]
  ];
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
  for (const [poseName, code, hasBall, expectedOffset] of gkPoses) {
    const cfg = Config.poses[poseName];
    assert.ok(cfg, `Missing GK pose config: ${poseName}`);
    assert.equal(cfg.label, code);
    assert.equal(cfg.group, 'goalkeeper');
    assert.equal(!!cfg.hasBall, hasBall);
    assert.ok(Math.abs((cfg.headingOffset || 0) - expectedOffset) < 1e-6, `${poseName} headingOffset mismatch`);
    const ctrl = new DynamicPoseController(poseName);
    ctrl.setBodyDimensions(dM);
    const st = ctrl.update(0.1);
    assert.ok(Number.isFinite(st.pelvisOffsetY) && Number.isFinite(st.leftElbowPitch), `${poseName} must evaluate finite state`);
  }

  // Verify key Phase 1a transitions execute and complete cleanly
  const pairs = [
    ['standing', 'gkStanding'],
    ['gkStanding', 'gkLeft'],
    ['gkLeft', 'gkRight'],
    ['gkRight', 'gkBack'],
    ['gkBack', 'gkForward'],
    ['gkCurledLeftBall', 'gkStandBall'],
    ['gkCurledRightBall', 'gkStandBall'],
    ['gkStandBall', 'gkWalkBall'],
    ['gkWalkBall', 'gkStandBall'],
    ['gkStandBall', 'standingBall'],
    ['gkStandBall', 'standing'],
    ['gkWalkBall', 'walking']
  ];
  for (const [from, to] of pairs) {
    const ctrl = new DynamicPoseController(from);
    ctrl.setBodyDimensions(dM);
    assert.equal(ctrl.canTransitionTo(to), true, `Missing GK transition ${from}->${to}`);
    assert.equal(ctrl.requestPose(to), true, `Failed to start GK transition ${from}->${to}`);
    for (let i = 0; i < 160 && ctrl.isTransitioning(); i++) {
      const st = ctrl.update(0.02);
      assert.ok(Number.isFinite(st.pelvisOffsetY), `Non-finite state during ${from}->${to}`);
    }
    assert.equal(ctrl.isTransitioning(), false, `GK transition ${from}->${to} did not finish`);
    assert.equal(ctrl.currentPose, to, `GK transition ${from}->${to} landed on ${ctrl.currentPose}`);
  }
}

// 36. Goalkeeper Phase 1b: 27 parametric dives (catch & parry), strength/agility/quality scaling & GK turn rate
{
  const allCodes = Object.keys(GK_DIVE_SPECS);
  assert.equal(allCodes.length, 27, 'Must define all 27 (3x3x3) GK dive codes');
  assert.equal(GK_DIVE_SOURCES.length, 14, 'Must support all 14 GK dive source poses');

  // GK ready turn rate (modeIndex 4) sits midway between W (8.5) and S (18.0) -> 13.25 rad/s at 5★
  const gkTurn5 = computePlayerTurnRate(4, false, 5);
  const gkTurn1 = computePlayerTurnRate(4, false, 1);
  assert.ok(Math.abs(gkTurn5 - 13.25) < 1e-6, `GK 5★ turn rate must be 13.25, got ${gkTurn5}`);
  assert.ok(gkTurn1 < gkTurn5 && gkTurn1 > 7.5, `GK 1★ turn rate must scale with agility, got ${gkTurn1}`);

  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });

  // Quantized strength reach & agility speed + global goalkeeper.quality scaling
  const pStr1 = computeGkDiveProfile('LHL', 1, 3, dM, 'catch', 'right');
  const pStr5 = computeGkDiveProfile('LHL', 5, 3, dM, 'catch', 'right');
  assert.ok(pStr5.travelDist > pStr1.travelDist * 1.30, '5★ Strength must yield significantly longer dive reach than 1★');

  const pAgi1 = computeGkDiveProfile('LHL', 3, 1, dM, 'catch', 'right');
  const pAgi5 = computeGkDiveProfile('LHL', 3, 5, dM, 'catch', 'right');
  assert.ok(pAgi5.contactTime < pAgi1.contactTime * 0.80, '5★ Agility must reach dive peak noticeably faster than 1★');

  const prevQuality = Config.goalkeeper.quality;
  Config.goalkeeper.quality = 1.25;
  const pHiQ = computeGkDiveProfile('RMM', 3, 3, dM, 'catch', 'right');
  Config.goalkeeper.quality = 0.75;
  const pLoQ = computeGkDiveProfile('RMM', 3, 3, dM, 'catch', 'right');
  Config.goalkeeper.quality = prevQuality;
  assert.ok(pHiQ.travelDist > pLoQ.travelDist * 1.50, 'Higher goalkeeper.quality must boost reach');
  assert.ok(pHiQ.contactTime < pLoQ.contactTime * 0.70, 'Higher goalkeeper.quality must speed up dive peak time');

  // Center ground dive lands on preferredFoot side (left -> GCLb, right -> GCRb)
  assert.equal(computeGkDiveProfile('CLL', 3, 3, dM, 'catch', 'left').targetPose, 'gkCurledLeftBall');
  assert.equal(computeGkDiveProfile('CLL', 3, 3, dM, 'catch', 'right').targetPose, 'gkCurledRightBall');
  assert.equal(computeGkDiveProfile('CLS', 3, 3, dM, 'catch', 'right').targetPose, 'gkStandBall');

  // Every single one of the 27 dives x 2 outcomes (catch & parry) runs to completion with finite states
  for (const code of allCodes) {
    for (const outcome of ['catch', 'parry']) {
      const ctrl = new DynamicPoseController('gkStanding');
      ctrl.setBodyDimensions(dM);
      ctrl.setPreferredFoot('right');
      ctrl.setSportRatings(4, 4);
      assert.equal(ctrl.requestGkDive(code, outcome), true, `requestGkDive(${code}, ${outcome}) failed`);
      const expectedTarget = computeGkDiveProfile(code, 4, 4, dM, outcome, 'right').targetPose;
      for (let i = 0; i < 200 && ctrl.isTransitioning(); i++) {
        const st = ctrl.update(0.02);
        assert.ok(Number.isFinite(st.pelvisOffsetY) && Number.isFinite(st.leftShoulderPitch), `Non-finite state in ${code}/${outcome}`);
      }
      assert.equal(ctrl.isTransitioning(), false, `Dive ${code}/${outcome} did not complete`);
      assert.equal(ctrl.currentPose, expectedTarget, `Dive ${code}/${outcome} landed in ${ctrl.currentPose}, expected ${expectedTarget}`);
    }
  }

  // In-place parry -> catch promotion preserves elapsed time & lands cleanly in GCLb
  const promoCtrl = new DynamicPoseController('gkLeft');
  promoCtrl.setBodyDimensions(dM);
  promoCtrl.setSportRatings(3, 3);
  assert.equal(promoCtrl.requestGkDive('LML', 'parry'), true);
  assert.equal(promoCtrl.transition.toPose, 'gkStanding');
  promoCtrl.update(0.20);
  const elapsedBefore = promoCtrl.transition.elapsed;
  assert.equal(promoCtrl.promoteGkDiveToCatch(), true);
  assert.equal(promoCtrl.transition.toPose, 'gkCurledLeftBall');
  assert.equal(promoCtrl.transition.elapsed, elapsedBefore);
  for (let i = 0; i < 160 && promoCtrl.isTransitioning(); i++) {
    promoCtrl.update(0.02);
  }
  assert.equal(promoCtrl.currentPose, 'gkCurledLeftBall');
}

// 37. Goalkeeper Phase 2: 5-cylinder live-FK collisions, GK catch vs parry, in-place dive promotion & dive selector
{
  // (a) 3D segment-segment distance
  const seg = closestPointsSegmentSegment3D(
    { x: 0, y: 1, z: -2 }, { x: 0, y: 1, z: 2 },
    { x: 0.5, y: 0, z: 0 }, { x: 0.5, y: 2, z: 0 }
  );
  assert.ok(Math.abs(seg.dist - 0.5) < 1e-6, `Expected exact 0.5m separation, got ${seg.dist}`);

  // (b) GK control evaluation factors
  const legHit = computeGkBallControlEvaluation({ technique: 5, agility: 5, relSpeed: 14, arrivalDeg: 0, distToHands: 0.9, hitPart: 'leftLeg' });
  assert.equal(legHit.controlled, false, 'Leg hit must deflect, never be caught in hands');

  const tooFast = computeGkBallControlEvaluation({ technique: 5, agility: 5, relSpeed: 36, arrivalDeg: 0, distToHands: 0.05, hitPart: 'leftArm' });
  assert.equal(tooFast.controlled, false, 'Shot above catchMaxSpeed (32 m/s) must parry');

  const cleanHand = computeGkBallControlEvaluation({ technique: 4, agility: 4, relSpeed: 18, arrivalDeg: 10, distToHands: 0.08, hitPart: 'leftArm', isDiving: true });
  assert.equal(cleanHand.controlled, true, 'Moderate frontal shot directly onto diving hands must be caught');

  const farFromHands = computeGkBallControlEvaluation({ technique: 2, agility: 2, relSpeed: 24, arrivalDeg: 50, distToHands: 0.65, hitPart: 'torso', isDiving: true });
  assert.equal(farFromHands.controlled, false, 'Fast oblique torso hit far from hands on 2★ GK must parry');

  // (c) CollisionEngine 5-cylinder GK resolution + mid-dive in-place promotion (parry -> catch)
  const ce = new CollisionEngine();
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
  const gkCtrl = new DynamicPoseController('gkStanding');
  gkCtrl.setBodyDimensions(dM);
  gkCtrl.setSportRatings(4, 4);
  gkCtrl.requestGkDive('LMM', 'parry');
  gkCtrl.update(0.25);

  let captured = false;
  const gkMock = {
    visible: true,
    isGk: true,
    spawnConfig: { id: 'GK_P2' },
    dimensions: dM,
    technique: 4,
    agility: 4,
    strength: 4,
    facing: -Math.PI * 0.5,
    heading: -Math.PI * 0.5,
    rootPosition: { x: 25.0, y: 0, z: 0 },
    poseController: gkCtrl,
    getHorizontalVelocity: () => ({ x: 0, z: 0 }),
    getGoalkeeperCollisionCapsules: () => ({
      capsules: [
        { part: 'torso',    a: { x: 25, y: 0.8, z: 1.0 }, b: { x: 25, y: 1.1, z: 1.8 }, radius: 0.20, isArm: false, isLeg: false },
        { part: 'leftArm',  a: { x: 25, y: 1.0, z: 1.7 }, b: { x: 25, y: 1.1, z: 2.3 }, radius: 0.09, isArm: true,  isLeg: false },
        { part: 'rightArm', a: { x: 25, y: 1.1, z: 1.7 }, b: { x: 25, y: 1.2, z: 2.3 }, radius: 0.09, isArm: true,  isLeg: false },
        { part: 'leftLeg',  a: { x: 25, y: 0.8, z: 1.0 }, b: { x: 25, y: 0.5, z: 0.2 }, radius: 0.09, isArm: false, isLeg: true },
        { part: 'rightLeg', a: { x: 25, y: 0.9, z: 1.0 }, b: { x: 25, y: 0.6, z: 0.2 }, radius: 0.09, isArm: false, isLeg: true }
      ],
      leftHand: { x: 25, y: 1.1, z: 2.3 },
      rightHand: { x: 25, y: 1.2, z: 2.3 },
      handsMid: { x: 25, y: 1.15, z: 2.3 }
    })
  };
  const catchBall = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    hasPrevFreePos: true,
    prevFreePosition: { x: 24.4, y: 1.15, z: 2.25 },
    freePosition: { x: 25.1, y: 1.15, z: 2.25 },
    freeVelocity: { x: 18.0, y: 0, z: 0 },
    kickIgnoreTimer: 0,
    lastKickerId: null,
    captureByMannequin() { captured = true; this.mode = 'in-control'; }
  };
  const evCatch = ce.resolveBallMannequinCollisions(catchBall, [gkMock], 0.016);
  assert.equal(evCatch.length, 1);
  assert.equal(evCatch[0].isGoalkeeper, true);
  assert.equal(evCatch[0].controlled, true, 'Catchable shot onto diving gloves must be caught');
  assert.equal(evCatch[0].promotedDive, true, 'Parry dive must promote in-place to catch twin');
  assert.equal(gkCtrl.transition.toPose, 'gkCurledLeftBall', 'LMM parry dive must promote to GCLb');
  assert.equal(captured, true);

  // Fast rocket shot hitting leg cylinder must deflect physically (not caught)
  const ce2 = new CollisionEngine();
  const legBall = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    hasPrevFreePos: true,
    prevFreePosition: { x: 24.3, y: 0.65, z: 0.6 },
    freePosition: { x: 25.2, y: 0.65, z: 0.6 },
    freeVelocity: { x: 34.0, y: 0, z: 0 },
    kickIgnoreTimer: 0,
    lastKickerId: null,
    captureByMannequin() { throw new Error('Should not catch leg deflection'); }
  };
  const evLeg = ce2.resolveBallMannequinCollisions(legBall, [gkMock], 0.016);
  assert.equal(evLeg.length, 1);
  assert.equal(evLeg[0].controlled, false, 'Shot hitting leg cylinder must deflect');
  assert.equal(evLeg[0].hitPart, 'leftLeg');
  assert.ok(legBall.freeVelocity.x < 10, `Deflected ball must bounce backward/slow sharply, got vx=${legBall.freeVelocity.x}`);

  // Regression: 34 m/s shot straight at GK chest (2cm off-center) grazing arm catch halo in front
  // must NEVER tunnel through the torso — must rebound cleanly back toward shooter (vx < -5 m/s)!
  const ceChest = new CollisionEngine();
  const standingGkMock = {
    visible: true,
    isGk: true,
    spawnConfig: { id: 'GK_CHEST' },
    dimensions: dM,
    technique: 3,
    agility: 3,
    strength: 3,
    facing: -Math.PI * 0.5,
    heading: -Math.PI * 0.5,
    rootPosition: { x: 25.4, y: 0, z: 0 },
    poseController: new DynamicPoseController('gkStanding'),
    getHorizontalVelocity: () => ({ x: 0, z: 0 }),
    getGoalkeeperCollisionCapsules: () => ({
      capsules: [
        { part: 'torso',    a: { x: 25.4, y: 0.75, z: 0 },    b: { x: 25.4, y: 1.60, z: 0 },    radius: 0.21, isArm: false, isLeg: false },
        { part: 'leftArm',  a: { x: 25.3, y: 1.35, z: 0.26 }, b: { x: 25.0, y: 1.15, z: 0.30 }, radius: 0.08, isArm: true,  isLeg: false },
        { part: 'rightArm', a: { x: 25.3, y: 1.35, z: -0.26 }, b: { x: 25.0, y: 1.15, z: -0.30 }, radius: 0.08, isArm: true, isLeg: false },
        { part: 'leftLeg',  a: { x: 25.4, y: 0.75, z: 0.12 }, b: { x: 25.4, y: 0.04, z: 0.16 }, radius: 0.09, isArm: false, isLeg: true },
        { part: 'rightLeg', a: { x: 25.4, y: 0.75, z: -0.12 }, b: { x: 25.4, y: 0.04, z: -0.16 }, radius: 0.09, isArm: false, isLeg: true }
      ],
      leftHand: { x: 25.0, y: 1.15, z: 0.30 },
      rightHand: { x: 25.0, y: 1.15, z: -0.30 },
      handsMid: { x: 25.0, y: 1.15, z: 0.0 }
    })
  };
  const chestShot = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    hasPrevFreePos: true,
    prevFreePosition: { x: 24.85, y: 1.15, z: 0.02 },
    freePosition: { x: 25.55, y: 1.15, z: 0.02 },
    freeVelocity: { x: 34.0, y: 0, z: 0 },
    kickIgnoreTimer: 0,
    lastKickerId: null,
    captureByMannequin() { throw new Error('34 m/s shot > 32 m/s must parry, not catch'); }
  };
  const evChest = ceChest.resolveBallMannequinCollisions(chestShot, [standingGkMock], 0.016);
  assert.equal(evChest.length, 1, '34 m/s shot straight at GK chest must collide');
  assert.equal(evChest[0].controlled, false, '34 m/s shot must parry off chest');
  assert.equal(evChest[0].hitPart, 'torso', 'Must hit torso physically even after grazing arm catch halo');
  assert.ok(chestShot.freeVelocity.x < -5.0, `Chest rebound must bounce backward (vx < -5), got vx=${chestShot.freeVelocity.x}`);
  assert.ok(chestShot.freePosition.x < 25.15, `Ball must be pushed cleanly in front of chest, got x=${chestShot.freePosition.x}`);

  // (d) selectBestGkDiveForShot selects correct side & height across corners
  const topLeft = selectBestGkDiveForShot({
    gkPos: { x: 25.4, z: 0 }, gkFacing: -Math.PI * 0.5,
    interceptPoint: { x: 25.4, y: 2.15, z: 3.1 }, flightTime: 0.45,
    strength: 3, agility: 3, bodyDimensions: dM, preferredFoot: 'right'
  });
  // Facing -X (+left is +Z!): z = +3.1 is GK's LEFT side!
  assert.equal(topLeft.code[0], 'L', `z=+3.1 facing -X is GK LEFT, got ${topLeft.code}`);
  assert.equal(topLeft.code[1], 'H', `y=2.15 must pick High dive, got ${topLeft.code}`);

  const lowRight = selectBestGkDiveForShot({
    gkPos: { x: 25.4, z: 0 }, gkFacing: -Math.PI * 0.5,
    interceptPoint: { x: 25.4, y: 0.25, z: -2.8 }, flightTime: 0.45,
    strength: 3, agility: 3, bodyDimensions: dM, preferredFoot: 'right'
  });
  assert.equal(lowRight.code[0], 'R', `z=-2.8 facing -X is GK RIGHT, got ${lowRight.code}`);
  // (e) Elliptical torso capsule: wider laterally (radiusX=0.22) than front-to-back (radiusZ=0.11)
  const ellTorso = {
    mid: { x: 25.4, y: 1.2, z: 0 },
    halfLen: 0.42,
    elliptical: true,
    radius: 0.22,
    radiusX: 0.22,
    radiusZ: 0.11,
    rightAxis: { x: 0, y: 0, z: 1 },
    upAxis: { x: 0, y: 1, z: 0 },
    fwdAxis: { x: -1, y: 0, z: 0 }
  };
  // Shot grazing z=0.25 (within radiusX + 0.11 = 0.33) hits; shot grazing x=25.12 (0.28m in front > radiusZ+0.11=0.22) misses!
  const sideHit = testSweptBallEllipticalCapsule(
    { x: 24.8, y: 1.2, z: 0.25 }, { x: 25.8, y: 1.2, z: 0.25 }, ellTorso, 0.11
  );
  assert.ok(sideHit !== null && sideHit.normal.x < -0.2, 'Elliptical torso must catch lateral hit at z=0.25');
  const frontMiss = testSweptBallEllipticalCapsule(
    { x: 25.12, y: 1.2, z: -1.0 }, { x: 25.12, y: 1.2, z: 1.0 }, ellTorso, 0.11
  );
  assert.equal(frontMiss, null, 'Slim front depth (radiusZ=0.11) must not trigger false contact 0.28m in front of chest');

  // Fallback GK proxy has all 9 capsules (1 elliptical torso + 4 arm + 4 leg)
  const fb9 = buildFallbackGkCapsules(standingGkMock);
  assert.equal(fb9.capsules.length, 9, 'Fallback GK proxy must expose 9 capsules');
  assert.equal(fb9.capsules[0].elliptical, true, 'Torso capsule must be elliptical');
}

// 38. Goalkeeper Phase 3: OffballAgent GK mode (GKG bisector, GKW sweep, 3D shot intercept & timed GKD dive, GSb rise & distribution)
{
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });

  // (a) predictBallAtGoalPlane predicts exact 3D crossing for shots toward own goal & ignores shots away/wide
  const shotOn = predictBallAtGoalPlane({
    ballWorldPos: { x: -34.0, y: 0.2, z: 0.0 },
    ballVelWorld: { x: -28.0, y: 5.5, z: 3.2 },
    teamSide: 1, fieldLength: 105, fieldWidth: 68, gkPlaneX: -51.6
  });
  assert.ok(shotOn !== null && shotOn.onTarget, 'Shot heading toward Team A (-X) goal must be detected');
  assert.ok(shotOn.flightTime > 0.45 && shotOn.flightTime < 0.95, `Unexpected flightTime=${shotOn.flightTime}`);
  assert.ok(shotOn.interceptPoint.z > 1.5, 'Angled shot must predict positive Z intercept');

  const shotAway = predictBallAtGoalPlane({
    ballWorldPos: { x: -34.0, y: 0.2, z: 0.0 },
    ballVelWorld: { x: 28.0, y: 5.5, z: 0.0 },
    teamSide: 1, fieldLength: 105, fieldWidth: 68, gkPlaneX: -51.6
  });
  assert.equal(shotAway, null, 'Shot traveling away from own goal must return null');

  // (b) OffballAgentPlanner GK modes: GKG (bisector guard + gkReady=true) and GKW (penalty-box loose-ball sweep)
  const gkPlanner = new OffballAgentPlanner();
  const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
  const guardPlan = gkPlanner.observeAndPlan({
    ballNorm: { u: -0.60, v: 0.25 },
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: { u: -0.60, v: 0.25 },
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    selfNorm: { u: -0.96, v: 0.0 },
    teammates: [{ id: 'A_GK', posNorm: { u: -0.96, v: 0.0 }, isGk: true }],
    opponents: []
  }, fieldOpts);
  assert.equal(gkPlanner.stateCode, 'GKG', 'Defending GK near own goal must enter GKG');
  assert.equal(guardPlan.gkReady, true, 'GKG must request crouched GK ready stance');
  assert.ok(guardPlan.targetNorm.v > 0, 'Bisector guard must shift toward positive-v ball side');

  const sweepPlan = gkPlanner.observeAndPlan({
    ballNorm: { u: -0.82, v: 0.05 },
    ballVelNorm: { u: -1.0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    selfNorm: { u: -0.96, v: 0.0 },
    teammates: [
      { id: 'A_GK', posNorm: { u: -0.96, v: 0.0 }, isGk: true },
      { id: 'A_CB', posNorm: { u: -0.55, v: 0.1 }, isGk: false }
    ],
    opponents: []
  }, fieldOpts);
  assert.equal(gkPlanner.stateCode, 'GKW', 'Slow uncontested ball in own box with GK closest must trigger GKW sweep');
  assert.equal(sweepPlan.urgent, true);

  // (c) Exact dive timing in OffballAgent: slow high lob does NOT dive early, fast close shot DOES dive!
  const gkAgent = new OffballAgent();
  gkAgent.reset({ x: -51.6, z: 0 }, { teamSide: 1, intelligence: 5, fieldLength: 105, fieldWidth: 68 });
  const slowLobInput = gkAgent.stepWorld(0.10, {
    worldPos: { x: -51.6, y: 0, z: 0 },
    worldHeading: Math.PI * 0.5,
    worldFacing: Math.PI * 0.5,
    selfSpeed: 0,
    ballWorldPos: { x: -34.0, y: 0.2, z: 0 },
    ballVelWorld: { x: -19.0, y: 6.5, z: 1.5 }, // ~1.1s high lob -> way too early to jump!
    ballCarrierWorldPos: null,
    teamSide: 1, hasTeamPossession: false,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    intelligence: 5, strength: 4, agility: 4, bodyDimensions: dM, preferredFoot: 'right',
    fieldLength: 105, fieldWidth: 68
  });
  assert.equal(slowLobInput.diveCode, null, 'GK must NOT jump prematurely on a slow distant lob');
  assert.equal(slowLobInput.gkReady, true, 'GK stays poised in ready stance tracking slow lob');

  const fastCloseInput = gkAgent.stepWorld(0.10, {
    worldPos: { x: -51.6, y: 0, z: 0 },
    worldHeading: Math.PI * 0.5,
    worldFacing: Math.PI * 0.5,
    selfSpeed: 0,
    ballWorldPos: { x: -41.0, y: 0.5, z: 0 },
    ballVelWorld: { x: -30.0, y: 3.5, z: 5.0 }, // ~0.35s to goal -> right inside dive timing window!
    ballCarrierWorldPos: null,
    teamSide: 1, hasTeamPossession: false,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    intelligence: 5, strength: 4, agility: 4, bodyDimensions: dM, preferredFoot: 'right',
    fieldLength: 105, fieldWidth: 68
  });
  assert.ok(typeof fastCloseInput.diveCode === 'string' && fastCloseInput.diveCode.length === 3,
    `GK must trigger timed dive on fast close shot, got ${fastCloseInput.diveCode}`);
  assert.equal(gkAgent.stateCode, 'GKD');

  // (d) PlayerController GK handling: GCLb waits 2.0s before auto-rising to GSb, GSb kicks cleanly via GSb->S, gkReady -> GKS
  const gkCtrlMock = new DynamicPoseController('gkCurledLeftBall');
  gkCtrlMock.setBodyDimensions(dM);
  const gkActorMock = {
    poseController: gkCtrlMock,
    facing: Math.PI * 0.5,
    heading: Math.PI * 0.5,
    agility: 4, stamina: 3, strength: 4, technique: 4,
    spawnConfig: { id: 'GK_PC' },
    rootPosition: { x: -50, y: 0, z: 0 }
  };
  const gkPc = new PlayerController(gkActorMock);
  gkPc.update(1.50, { moveX: 0, moveZ: 0, hasMove: false, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(gkCtrlMock.isTransitioning(), false, 'GCLb must stay protecting ball on turf before 2.0s');
  gkPc.update(0.60, { moveX: 0, moveZ: 0, hasMove: false, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(gkCtrlMock.transition?.customCurve, 'gkRiseFromCurled', 'GCLb must auto-rise into GSb at 2.0s');

  // Finish rise to GSb, then press & release Pass (A) -> GSb -> S releaseBall!
  for (let i = 0; i < 120 && gkCtrlMock.isTransitioning(); i++) gkCtrlMock.update(0.02);
  assert.equal(gkCtrlMock.currentPose, 'gkStandBall');
  gkPc.update(0.15, { moveX: 1, moveZ: 0, hasMove: true, pass: true, shoot: false, sprint: false }, true, null);
  gkPc.update(0.02, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false }, true, null);
  assert.equal(gkCtrlMock.transition?.customCurve, 'releaseBall', 'GSb must release ball cleanly via GSb->S');
  assert.equal(gkCtrlMock.transition?.toPose, 'standing');

  // Out-of-possession gkReady input transitions S -> GKS -> GKL
  const readyCtrl = new DynamicPoseController('standing');
  readyCtrl.setBodyDimensions(dM);
  const readyActor = {
    poseController: readyCtrl,
    facing: Math.PI * 0.5, heading: Math.PI * 0.5,
    agility: 4, stamina: 3, strength: 4, technique: 4,
    spawnConfig: { id: 'GK_RDY' },
    rootPosition: { x: -51, y: 0, z: 0 }
  };
  const readyPc = new PlayerController(readyActor);
  readyPc.update(0.05, { moveX: 0, moveZ: 0, hasMove: false, hasFacing: true, facingX: 1, facingZ: 0, gkReady: true, pass: false, shoot: false, sprint: false }, false, null);
  assert.equal(readyCtrl.transition?.toPose, 'gkStanding', 'Idle gkReady input must transition into GKS');

  // (e) GK 6-Yard Claim (GKC): activates on ANY ball inside own 6-yard box, triggers frontal low rush dive (CLM/CLL),
  //     and resolveGkSmotherContact supports steal / dislodge / miss + foul ONLY on opponent (never on teammate!)
  const claimPlanner = new OffballAgentPlanner();
  const claimPlan = claimPlanner.observeAndPlan({
    ballNorm: { u: -0.92, v: 0.08 }, // ~4.2m from own goal line, inside 6-yard box!
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: { u: -0.92, v: 0.08 },
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    selfNorm: { u: -0.97, v: 0.0 },
    teammates: [{ id: 'A_GK', posNorm: { u: -0.97, v: 0.0 }, isGk: true }],
    opponents: [{ id: 'B_FW', posNorm: { u: -0.92, v: 0.08 }, isGk: false }]
  }, fieldOpts);
  assert.equal(claimPlanner.stateCode, 'GKC', 'Ball inside 6-yard box must trigger GKC');
  assert.equal(claimPlan.urgent, true, 'GKC must rush urgently onto the ball');

  const claimAgent = new OffballAgent();
  claimAgent.reset({ x: -51.2, z: 0 }, { teamSide: 1, intelligence: 4, fieldLength: 105, fieldWidth: 68 });
  const rushInput = claimAgent.stepWorld(0.05, {
    worldPos: { x: -51.2, y: 0, z: 0 },
    worldHeading: Math.PI * 0.5,
    worldFacing: Math.PI * 0.5,
    selfSpeed: 4.0,
    ballWorldPos: { x: -49.5, y: 0.11, z: 0.3 }, // 1.73m ahead inside 6-yard box
    ballVelWorld: { x: 0, y: 0, z: 0 },
    ballCarrierWorldPos: { x: -49.5, z: 0.3 },
    teamSide: 1, hasTeamPossession: false,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    intelligence: 4, strength: 4, agility: 4, bodyDimensions: dM, preferredFoot: 'right',
    fieldLength: 105, fieldWidth: 68
  });
  assert.equal(rushInput.diveCode, 'CLM', `1.73m ahead in 6-yard box must trigger CLM rush dive, got ${rushInput.diveCode}`);
  assert.equal(rushInput.diveIsRushClaim, true);

  // resolveGkSmotherContact: clean frontal steal
  const smSteal = resolveGkSmotherContact({
    gk: { x: -50.2, z: 0, facing: Math.PI * 0.5, speed: 4.5, agility: 5, technique: 5, strength: 4 },
    target: { x: -49.1, z: 0, facing: -Math.PI * 0.5, speed: 1.5, technique: 2, strength: 3 },
    targetHasBall: true, isOpponent: true, ballWorldPos: { x: -49.35, z: 0 }
  });
  assert.equal(smSteal.outcome, 'steal', `Clean frontal 5★ GK smother must steal, got ${smSteal.outcome}`);
  assert.equal(smSteal.isFoul, false, 'Clean frontal steal must not be a foul');

  // resolveGkSmotherContact: late miss crashing into opponent body -> FOUL, same crash into teammate -> NEVER foul!
  const smOppFoul = resolveGkSmotherContact({
    gk: { x: -50.0, z: 0, facing: Math.PI * 0.5, speed: 5.5, agility: 1, technique: 1, strength: 5 },
    target: { x: -49.2, z: 0, facing: Math.PI * 0.5, speed: 0.5, technique: 5, strength: 1 },
    targetHasBall: true, isOpponent: true, ballWorldPos: { x: -47.7, z: 0.6 } // ball out of reach, body hit!
  });
  assert.equal(smOppFoul.outcome, 'miss');
  assert.equal(smOppFoul.isFoul, true, 'Missing ball and crashing into opponent in 6-yard box must be a foul (penalty)');

  const smTmNoFoul = resolveGkSmotherContact({
    gk: { x: -50.0, z: 0, facing: Math.PI * 0.5, speed: 5.5, agility: 1, technique: 1, strength: 5 },
    target: { x: -49.2, z: 0, facing: Math.PI * 0.5, speed: 0.5, technique: 5, strength: 1 },
    targetHasBall: true, isOpponent: false, ballWorldPos: { x: -47.7, z: 0.6 }
  });
  assert.equal(smTmNoFoul.isFoul, false, 'Colliding with a teammate during GKC must NEVER be a foul');

  // (f) Regressions:
  //   1. Teammate holding ball in 6-yard box must NOT trigger GKC
  const tmHoldPlan = claimPlanner.observeAndPlan({
    ballNorm: { u: -0.92, v: 0.05 },
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true,
    ballCarrierNorm: { u: -0.92, v: 0.05 },
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    selfNorm: { u: -0.97, v: 0.0 },
    teammates: [
      { id: 'A_GK', posNorm: { u: -0.97, v: 0.0 }, isGk: true },
      { id: 'A_CB', posNorm: { u: -0.92, v: 0.05 }, isGk: false }
    ],
    opponents: []
  }, fieldOpts);
  assert.equal(claimPlanner.stateCode, 'T', 'GK must NOT enter GKC when own teammate holds the ball');
  assert.equal(tmHoldPlan.gkReady, false);

  //   2. Free ball from a teammate back-pass enters clean Receive (R), NOT GKC rush dive
  const backPassPlan = claimPlanner.observeAndPlan({
    ballNorm: { u: -0.88, v: 0.04 },
    ballVelNorm: { u: -8.0, v: 0 },
    hasTeamPossession: true,
    ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    selfNorm: { u: -0.97, v: 0.0 },
    teammates: [
      { id: 'A_GK', posNorm: { u: -0.97, v: 0.0 }, isGk: true },
      { id: 'A_CB', posNorm: { u: -0.65, v: 0.1 }, isGk: false }
    ],
    opponents: []
  }, fieldOpts);
  assert.equal(claimPlanner.stateCode, 'R', 'Free teammate back-pass must put GK into Receive (R), not GKC');
  assert.equal(backPassPlan.gkReady, false);

  //   3. Goal-kick fixedTargetWorld after GKG clears gkReady=false and transitions cleanly out of GKS -> R (no stall!)
  const gkKickAgent = new OffballAgent();
  gkKickAgent.reset({ x: -51.6, z: 0 }, { teamSide: 1, intelligence: 5, fieldLength: 105, fieldWidth: 68 });
  gkKickAgent.targetGkReady = true;
  const gkKickInput = gkKickAgent.stepWorld(0.05, {
    worldPos: { x: -51.6, y: 0, z: 0 },
    worldHeading: Math.PI * 0.5,
    worldFacing: Math.PI * 0.5,
    selfSpeed: 0,
    ballWorldPos: { x: -47.0, y: 0.11, z: 4.0 },
    ballVelWorld: { x: 0, y: 0, z: 0 },
    ballCarrierWorldPos: { x: -47.0, z: 4.0 },
    fixedTargetWorld: { x: -47.0, z: 4.0 },
    fixedTargetUrgent: true,
    teamSide: 1, hasTeamPossession: true,
    formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
    fieldLength: 105, fieldWidth: 68
  });
  assert.equal(gkKickInput.gkReady, false, 'fixedTargetWorld (goal kick) must clear gkReady=false');
  const gkStallCtrl = new DynamicPoseController('gkStanding');
  gkStallCtrl.setBodyDimensions(dM);
  const gkStallActor = {
    poseController: gkStallCtrl,
    facing: Math.PI * 0.5, heading: Math.PI * 0.5,
    agility: 4, stamina: 3, strength: 4, technique: 4,
    spawnConfig: { id: 'GK_KICK' },
    rootPosition: { x: -51.6, y: 0, z: 0 }
  };
  const gkStallPc = new PlayerController(gkStallActor);
  gkStallPc.update(0.05, { moveX: 0.8, moveZ: 0.6, moveMag: 1.0, hasMove: true, sprint: true, gkReady: false, pass: false, shoot: false }, false, null);
  assert.equal(gkStallCtrl.isTransitioning(), true, 'GK in GKS must immediately transition out toward goal-kick spot (never stall!)');
  assert.equal(gkStallCtrl.transition?.toPose, 'running', 'GKS must launch directly into running when sprinting to goal kick');
}

// 39. GK-in-hands protection: OffballAgentPlanner & CpuGamer must NEVER press/tackle GK holding ball in hands
{
  const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
  const halfL = 52.5;
  const halfW = 34.0;

  // (a) OffballAgentPlanner skips B & C when opposing GK holds ball in hands, keeping >= 6m clearance
  const strikerPlanner = new OffballAgentPlanner();
  const oppGkNorm = { u: 0.86, v: 0.0 };
  const obsHands = {
    ballNorm: oppGkNorm,
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: oppGkNorm,
    carrierGkInHands: true,
    formationId: '4-4-2',
    roleCode: 'ST_L',
    isGk: false,
    selfId: 'A_ST',
    selfNorm: { u: 0.80, v: 0.02 },
    teammates: [
      { id: 'A_ST', posNorm: { u: 0.80, v: 0.02 }, isGk: false },
      { id: 'A_CM', posNorm: { u: 0.20, v: 0.0 }, isGk: false }
    ],
    opponents: [
      { id: 'B_GK', posNorm: oppGkNorm, velNorm: { u: -2.0, v: 0 }, speed: 2.0, isGk: true }
    ]
  };
  const planHands = strikerPlanner.observeAndPlan(obsHands, fieldOpts);
  assert.notEqual(strikerPlanner.stateCode, 'B', 'OffballAgentPlanner must NEVER enter B against GK holding ball in hands');
  assert.notEqual(strikerPlanner.stateCode, 'C', 'OffballAgentPlanner must NEVER enter C against GK holding ball in hands');
  assert.equal(strikerPlanner.stateCode, 'T', 'Outfield attacker must fall back to T when opposing GK holds ball in hands');
  assert.equal(planHands.urgent, false);
  const tgtDistToGk = Math.hypot(
    (planHands.targetNorm.u - oppGkNorm.u) * halfL,
    (planHands.targetNorm.v - oppGkNorm.v) * halfW
  );
  assert.ok(tgtDistToGk >= 6.0, `Fallback T target must stay >= 6m from GK holding ball in hands, got ${tgtDistToGk.toFixed(2)}m`);

  // (b) Same GK with ball at FEET (carrierGkInHands: false) -> normal B press is allowed!
  const planFeet = strikerPlanner.observeAndPlan({ ...obsHands, carrierGkInHands: false }, fieldOpts);
  assert.equal(strikerPlanner.stateCode, 'B', 'OffballAgentPlanner must still allow B when GK has ball at feet');
  assert.equal(planFeet.urgent, true);

  // (c) CpuGamer in PRESS never enters Ch/Tk/Sl against GK holding ball in hands: backs off if close, holds still once clear
  const cpuGkGuard = new CpuGamer(5);
  cpuGkGuard.reset(false);
  const baseCpuObs = {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    restartLocked: false,
    ballPos: { x: 47.0, y: 0.9, z: 0.0 },
    ballVel: { x: 0, y: 0, z: 0 },
    ballCarrierId: 'B_GK',
    ballCarrierPos: { x: 47.0, z: 0.0 },
    carrierGkInHands: true,
    activePlayer: {
      id: 'A_ST', x: 45.8, z: 0.2, heading: Math.PI * 0.5, facing: Math.PI * 0.5,
      speed: 2.0, height: 1.80, preferredFoot: 'right', technique: 4, agility: 4, isGk: false, sprintSpeed: 6.0
    },
    teammates: [
      { id: 'A_ST', x: 45.8, z: 0.2, vx: 0, vz: 0, isGk: false },
      { id: 'A_ST2', x: 46.2, z: -0.4, vx: 0, vz: 0, isGk: false }
    ],
    opponents: [
      { id: 'B_GK', x: 47.0, z: 0.0, vx: 0, vz: 0, heading: -Math.PI * 0.5, isGk: true }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };

  // Close to GK (1.2 m): enters Wt (NEVER Tk/Sl/Ch/Sw), zero pass/shoot/sprint, retreats toward own half (moveX < 0)
  const outClose = cpuGkGuard.step(0.016, baseCpuObs);
  assert.equal(cpuGkGuard.actuatorCode, 'Wt', 'CpuGamer must enter Wt when opposing GK holds ball in hands');
  assert.equal(outClose.pass, false, 'CpuGamer must NEVER press pass/tackle against GK in hands');
  assert.equal(outClose.shoot, false, 'CpuGamer must NEVER press shoot/slide against GK in hands');
  assert.equal(outClose.sprint, false);
  assert.equal(outClose.switchPlayer, false);
  assert.equal(outClose.hasMove, true, 'Attacker right next to GK must back off cleanly');
  assert.ok(outClose.moveX < -0.2, `Retreat vector must pull away from GK toward midfield, got moveX=${outClose.moveX}`);

  // Already >= 9 m clear from GK: stays in Wt and holds completely still
  const outFar = cpuGkGuard.step(0.5, {
    ...baseCpuObs,
    activePlayer: { ...baseCpuObs.activePlayer, x: 37.5, z: 0.0, speed: 0 }
  });
  assert.equal(cpuGkGuard.actuatorCode, 'Wt');
  assert.equal(outFar.hasMove, false, 'Once >= 8.5 m clear of GK holding ball in hands, CpuGamer must stand still');
  assert.equal(outFar.pass, false);
  assert.equal(outFar.shoot, false);

  // Edge transition: chasing Ch while GK has ball at feet -> immediate abort to Wt on the exact frame GK catches ball in hands!
  const cpuEdge = new CpuGamer(2); // low-frequency 2★ CPU to prove immediate edge override
  cpuEdge.reset(false);
  const edgeObsBase = {
    ...baseCpuObs,
    activePlayer: { ...baseCpuObs.activePlayer, x: 40.0, z: 1.0 },
    teammates: [
      { id: 'A_ST', x: 40.0, z: 1.0, vx: 0, vz: 0, isGk: false },
      { id: 'A_ST2', x: 32.0, z: -2.0, vx: 0, vz: 0, isGk: false }
    ]
  };
  cpuEdge.step(0.016, { ...edgeObsBase, carrierGkInHands: false });
  assert.equal(cpuEdge.actuatorCode, 'Ch', 'CpuGamer must still chase GK when ball is at GK feet');
  const outAbort = cpuEdge.step(0.016, { ...edgeObsBase, carrierGkInHands: true });
  assert.equal(cpuEdge.actuatorCode, 'Wt', 'CpuGamer must immediately abort Ch -> Wt on the exact frame GK secures ball in hands');
  assert.equal(outAbort.sprint, false);

  // (d) Regression: OffballAgent._plannerAccum must NEVER become NaN after carrierGkInHands toggles (Infinity % period bug!)
  const offAgent = new OffballAgent();
  offAgent.reset({ x: 25, z: 0 }, { teamSide: 1, intelligence: 4, fieldLength: 105, fieldWidth: 68 });
  const stepBase = {
    worldPos: { x: 40, y: 0, z: 0 },
    worldHeading: Math.PI * 0.5,
    worldFacing: Math.PI * 0.5,
    selfSpeed: 2.0,
    ballWorldPos: { x: 47, y: 0.5, z: 0 },
    ballVelWorld: { x: 0, y: 0, z: 0 },
    ballCarrierWorldPos: { x: 47, z: 0 },
    teamSide: 1,
    hasTeamPossession: false,
    formationId: '4-4-2',
    roleCode: 'ST_L',
    isGk: false,
    selfId: 'A_ST',
    teammatesWorld: [{ id: 'A_ST', worldPos: { x: 40, z: 0 }, isGk: false }],
    opponentsWorld: [{ id: 'B_GK', worldPos: { x: 47, z: 0 }, vx: 0, vz: 0, speed: 0, isGk: true }],
    fieldLength: 105,
    fieldWidth: 68
  };
  offAgent.stepWorld(0.05, { ...stepBase, carrierGkInHands: false });
  offAgent.stepWorld(0.05, { ...stepBase, carrierGkInHands: true });
  assert.ok(Number.isFinite(offAgent._plannerAccum), 'OffballAgent._plannerAccum must remain finite after carrierGkInHands flips to true');
  assert.equal(offAgent.stateCode, 'T', 'OffballAgent must immediately switch to T when opposing GK catches ball in hands');
  // Now GK releases ball and opponent outfielder controls at midfield -> planner must resume ticking cleanly (never frozen!)
  for (let i = 0; i < 10; i++) {
    offAgent.stepWorld(0.05, {
      ...stepBase,
      carrierGkInHands: false,
      ballWorldPos: { x: 35, y: 0.11, z: 0 },
      ballCarrierWorldPos: { x: 35, z: 0 },
      opponentsWorld: [{ id: 'B_CB', worldPos: { x: 35, z: 0 }, vx: 0, vz: 0, speed: 0, isGk: false }]
    });
  }
  assert.ok(Number.isFinite(offAgent._plannerAccum), 'OffballAgent._plannerAccum must stay finite on subsequent ticks');
  assert.equal(offAgent.stateCode, 'B', 'OffballAgent must resume normal B pressing after GK releases ball');

  // (e) Regression: GK in upright Rc receiving a ground back-pass (0.40 m away) must trap cleanly into Sb
  //     (instead of being stuck in Rc forever due to missing foot-reach pickup in #resolveBallWithGoalkeeper)
  const ceBackPass = new CollisionEngine();
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
  const gkRecvCtrl = new DynamicPoseController('standing');
  gkRecvCtrl.setBodyDimensions(dM);
  let gkTrapped = false;
  const gkRecvMock = {
    visible: true,
    isGk: true,
    spawnConfig: { id: 'GK_RECV' },
    dimensions: dM,
    technique: 3,
    agility: 3,
    strength: 3,
    facing: Math.PI * 0.5,
    heading: Math.PI * 0.5,
    rootPosition: { x: -48.0, y: 0, z: 0 },
    poseController: gkRecvCtrl,
    getHorizontalVelocity: () => ({ x: 0, z: 0 }),
    getCollisionProxy: () => ({ x: -48.0, z: 0, radius: 0.25, yMax: dM.totalHeight })
  };
  const backPassBall = {
    enabled: true,
    mode: 'free',
    radius: 0.11,
    hasPrevFreePos: true,
    prevFreePosition: { x: -47.55, y: 0.11, z: 0 },
    freePosition: { x: -47.60, y: 0.11, z: 0 }, // 0.40 m in front of GK feet (inside arriveStopRadius = 0.45 m!)
    freeVelocity: { x: -0.5, y: 0, z: 0 },
    kickIgnoreTimer: 0,
    lastKickerId: 'A_CB',
    captureByMannequin() { gkTrapped = true; this.mode = 'in-control'; }
  };
  const evBp = ceBackPass.resolveBallMannequinCollisions(backPassBall, [gkRecvMock], 0.016);
  assert.equal(evBp.length, 1, 'GK in upright standing (Rc) must collect slow ground ball 0.40 m in front of feet');
  assert.equal(evBp[0].controlled, true, 'GK in upright Rc must cleanly trap back-pass with feet');
  assert.equal(gkTrapped, true);
  assert.equal(gkRecvCtrl.transition?.toPose, 'standingBall', 'Upright GK back-pass trap must transition S->Sb');

  // Once GK has possession (after the brief 0.42 s settle cooldown), CpuGamer must immediately distribute (Pa) rather than stalling
  const cpuGkDist = new CpuGamer(3);
  cpuGkDist.reset(true);
  const gkDistObs = {
    teamSide: 1,
    hasTeamPossession: true,
    teamHasBallControl: true,
    activeHasBall: true,
    restartLocked: false,
    ballPos: { x: -48.0, y: 0.11, z: 0 },
    ballVel: { x: 0, y: 0, z: 0 },
    ballCarrierId: 'A_GK',
    ballCarrierPos: { x: -48.0, z: 0 },
    activePlayer: {
      id: 'A_GK', x: -48.0, z: 0, heading: Math.PI * 0.5, facing: Math.PI * 0.5,
      speed: 0, height: 1.85, preferredFoot: 'right', technique: 3, agility: 3, isGk: true, sprintSpeed: 5.5
    },
    teammates: [
      { id: 'A_GK', x: -48.0, z: 0, vx: 0, vz: 0, isGk: true },
      { id: 'A_CB', x: -32.0, z: 6.0, vx: 0, vz: 0, heading: -Math.PI * 0.5, facing: -Math.PI * 0.5, isGk: false }
    ],
    opponents: [
      { id: 'B_ST', x: -24.0, z: -8.0, vx: 0, vz: 0, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  for (let i = 0; i < 6; i++) cpuGkDist.step(0.12, gkDistObs);
  assert.equal(cpuGkDist.actuatorCode, 'Pa', 'CpuGamer controlling GK with ball must immediately initiate Pa distribution');

  // (f) Penalty dive preemption & no premature pre-reaction shuffle:
  //     1) requestGkDive must cleanly preempt an in-progress upright locomotion transition (e.g. GKS->GKR)
  const preCtrl = new DynamicPoseController('gkStanding');
  preCtrl.setBodyDimensions(dM);
  preCtrl.setSportRatings(3, 3);
  assert.equal(preCtrl.requestPose('gkRight'), true);
  preCtrl.update(0.05);
  assert.equal(preCtrl.isTransitioning(), true);
  assert.equal(preCtrl.requestGkDive('RML', 'parry'), true, 'requestGkDive must preempt in-progress GKS->GKR shuffle immediately');
  assert.equal(preCtrl.transition?.customCurve, 'gkDive');
  for (let i = 0; i < 120 && preCtrl.isTransitioning(); i++) {
    const st = preCtrl.update(0.02);
    assert.ok(Number.isFinite(st.pelvisOffsetY) && Number.isFinite(st.rightShoulderPitch), 'Preempted GK dive must remain finite');
  }
  assert.equal(preCtrl.currentPose, 'gkStanding');

  //     2) On a penalty kick (11 m, 38 m/s), GK OffballAgent must NOT emit a premature slide movement before reactionDelay
  //        and must trigger a corner dive immediately once reacted
  const penAgent = new OffballAgent();
  penAgent.reset({ x: -51.95, z: 0 }, { teamSide: 1, intelligence: 3, fieldLength: 105, fieldWidth: 68 });
  let penBx = -41.5, penBy = 0.11, penBz = 0;
  const pDx = -52.5 - penBx, pDz = 3.01 - penBz, pLen = Math.hypot(pDx, pDz);
  const pVx = (pDx / pLen) * 38, pVz = (pDz / pLen) * 38;
  let pVy = 5.0;
  let firstDiveFrame = -1;
  for (let f = 0; f < 12; f++) {
    const out = penAgent.stepWorld(1 / 60, {
      worldPos: { x: -51.95, y: 0, z: 0 }, worldHeading: Math.PI * 0.5, worldFacing: Math.PI * 0.5,
      selfSpeed: 0, ballWorldPos: { x: penBx, y: penBy, z: penBz }, ballVelWorld: { x: pVx, y: pVy, z: pVz },
      ballCarrierWorldPos: null, teamSide: 1, hasTeamPossession: false,
      formationId: '4-4-2', roleCode: 'GK', isGk: true, selfId: 'A_GK',
      bodyDimensions: dM, intelligence: 3, strength: 3, agility: 3,
      fieldLength: 105, fieldWidth: 68
    });
    if (out.diveCode && firstDiveFrame === -1) firstDiveFrame = f;
    if (firstDiveFrame === -1) {
      assert.equal(out.hasMove, false, 'GK must not start a premature shuffle before reactionDelay on a penalty kick');
    }
    penBx += pVx / 60; penBy = Math.max(0.11, penBy + pVy / 60); penBz += pVz / 60; pVy -= 9.81 / 60;
  }
  assert.ok(firstDiveFrame >= 0 && firstDiveFrame <= 6, `GK must launch penalty dive within ~0.10 s, got frame ${firstDiveFrame}`);

  // (g) Airborne first-bounce landing reticle estimator & visual.ballLandingMarker param
  const groundBounce = estimateAirborneFirstBounce({ x: 0, y: 0.11, z: 0 }, { x: 10, y: 0, z: 0 });
  assert.equal(groundBounce, null, 'Grounded rolling ball must return null for first-bounce reticle');
  const loftBounce = estimateAirborneFirstBounce({ x: 0, y: 0.11, z: 0 }, { x: 24, y: 12, z: 6 });
  assert.ok(loftBounce && loftBounce.flightTime > 1.5 && loftBounce.flightTime < 3.0, `Expected >1.5s loft flight, got ${loftBounce?.flightTime}`);
  assert.ok(loftBounce.x > 25 && loftBounce.z > 6, 'Predicted first-bounce point must lie forward along launch trajectory');
  const expectedHeading = Math.atan2(24, 6);
  assert.ok(Math.abs(loftBounce.arrivalHeading - expectedHeading) < 0.05, 'Arrival heading must match launch horizontal direction');
  const landingParam = CONFIGURABLE_PARAMS.find((p) => p.id === 'visual.ballLandingMarker');
  assert.ok(landingParam && landingParam.default === 'on', 'visual.ballLandingMarker must be registered with default on');

  // (h) Lofted-pass receive target (R/Rc): stationary receiver at bounce holds spot (never lunges forward
  //     to skull-top height), long pass steps back to comfortable chest height, short pass steps forward!
  const loftStart = { x: -20, y: 0.11, z: 0 };
  const loftVel = { x: 24, y: 12, z: 0 };
  const exactLand = estimateAirborneFirstBounce(loftStart, loftVel);
  assert.ok(exactLand && exactLand.x > 10);

  // 1) Stationary receiver already right at exact first-bounce point -> stays put (<= 0.45 m shift, zero forward lunge!)
  const meetOnSpot = computeBallReceiveTarget({
    playerPos: { x: exactLand.x, z: 0 },
    playerHeight: 1.80,
    ballPos: loftStart,
    ballVel: loftVel
  });
  assert.ok(
    Math.abs(meetOnSpot.x - exactLand.x) <= 0.45,
    `Stationary receiver at landing spot (${exactLand.x.toFixed(2)}) must hold spot instead of lunging forward, got ${meetOnSpot.x.toFixed(2)}`
  );

  // 2) Long pass landing 3.5 m behind receiver -> steps backward toward landing window instead of getting lobbed!
  const recvAheadX = exactLand.x - 3.5;
  const meetLong = computeBallReceiveTarget({
    playerPos: { x: recvAheadX, z: 0 },
    playerHeight: 1.80,
    ballPos: loftStart,
    ballVel: loftVel
  });
  assert.ok(
    meetLong.x >= recvAheadX + 1.5 && meetLong.x <= exactLand.x + 0.2,
    `Long lofted pass behind receiver (${recvAheadX.toFixed(2)} -> land ${exactLand.x.toFixed(2)}) must step back to chest/bounce window, got ${meetLong.x.toFixed(2)}`
  );

  // 3) Short pass landing 3.5 m in front of receiver -> steps forward onto bounce point!
  const recvBehindX = exactLand.x + 3.5;
  const meetShort = computeBallReceiveTarget({
    playerPos: { x: recvBehindX, z: 0 },
    playerHeight: 1.80,
    ballPos: loftStart,
    ballVel: loftVel
  });
  assert.ok(
    Math.abs(meetShort.x - exactLand.x) <= 0.6,
    `Short lofted pass in front of receiver must step forward onto bounce spot (${exactLand.x.toFixed(2)}), got ${meetShort.x.toFixed(2)}`
  );
}

// 40. Curved Pass Trajectories (Magnus spin, inside/outside foot, Technique & speed scaling, exact target preservation)
{
  const deg = Math.PI / 180;

  // (a) Below passCurveMinSpeed (14 m/s) -> strictly zero curve & spin
  const slow = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 15 * deg,
    totalSpeed: 13.5, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.equal(slow.curveAngleRad, 0, 'Pass below 14 m/s must have zero curve');
  assert.equal(slow.freeLaunchSpin, 0, 'Pass below 14 m/s must have zero spin');

  // (b) Right-footer at 5★ Technique, full speed low pass (25 m/s):
  //     - Aiming left (+20°) -> inside-foot full +30° curve (exits right at targetHeading - 30°, spin > 0 curves left)
  const rInside = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 20 * deg,
    totalSpeed: 25.0, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.ok(Math.abs(rInside.curveAngleRad / deg - 30) < 0.2, `Expected +30° inside curl, got ${(rInside.curveAngleRad / deg).toFixed(2)}°`);
  assert.ok(rInside.freeLaunchSpin > 0.3, `Right-footer inside curl must have positive CCW spin, got ${rInside.freeLaunchSpin}`);
  assert.ok(rInside.launchSpeed > 25.0, 'Curved pass must slightly boost speed to compensate arc length');

  //     - Aiming straight ahead (0°) -> Option B: still natural inside-foot curl (+30°)!
  const rStraight = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 0,
    totalSpeed: 25.0, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.ok(Math.abs(rStraight.curveAngleRad / deg - 30) < 0.2, `Straight pass (0°) must use natural inside curl (+30°), got ${(rStraight.curveAngleRad / deg).toFixed(2)}°`);

  //     - Aiming clearly right (-15°, beyond -5° soft threshold) -> outside-foot half max (-15°, exits left, spin < 0 curves right)
  const rOutside = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: -15 * deg,
    totalSpeed: 25.0, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.ok(Math.abs(rOutside.curveAngleRad / deg - (-15)) < 0.2, `Expected -15° outside curl, got ${(rOutside.curveAngleRad / deg).toFixed(2)}°`);
  assert.ok(rOutside.freeLaunchSpin < -0.2, `Right-footer outside curl must have negative CW spin, got ${rOutside.freeLaunchSpin}`);

  // (c) Left-footer exact mirror symmetry
  const lInside = computePassCurve({
    preferredFoot: 'left', technique: 5, lockedHeading: 0, targetHeading: -20 * deg,
    totalSpeed: 25.0, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.ok(Math.abs(lInside.curveAngleRad + rInside.curveAngleRad) < 1e-4, 'Left-footer inside must mirror right-footer inside');
  assert.ok(Math.abs(lInside.freeLaunchSpin + rInside.freeLaunchSpin) < 1e-3, 'Left-footer spin must mirror right-footer spin');

  // (d) 1★ Technique scales down to passCurveMinTechFactor (0.30 -> 9° inside)
  const rTech1 = computePassCurve({
    preferredFoot: 'right', technique: 1, lockedHeading: 0, targetHeading: 10 * deg,
    totalSpeed: 25.0, elevRad: 0, maxPassSpeed: 25.0
  });
  assert.ok(Math.abs(rTech1.curveAngleRad / deg - 9.0) < 0.2, `1★ Technique inside curl must be 9°, got ${(rTech1.curveAngleRad / deg).toFixed(2)}°`);

  // (e) End-to-end exact landing preservation for BOTH high lofted 30° banana pass AND low ground pass!
  //     1) High lofted pass (targetHeading = 0 -> straight along +Z): compare uncurved vs 30° curved first bounce!
  const loftSpeed = 40.0;
  const loftElev = 28 * deg;
  const straightLoftVel = { x: 0, y: loftSpeed * Math.sin(loftElev), z: loftSpeed * Math.cos(loftElev) };
  const straightBounce = estimateAirborneFirstBounce({ x: 0, y: 0.11, z: 0 }, straightLoftVel);
  const curvedLoft = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 0,
    totalSpeed: loftSpeed, elevRad: loftElev, maxPassSpeed: 44.0
  });
  const curvedBounce = estimateAirborneFirstBounce(
    { x: 0, y: 0.11, z: 0 },
    curvedLoft.freeLaunchVelocity,
    { ballSpin: curvedLoft.freeLaunchSpin }
  );
  const loftLandErr = Math.hypot(curvedBounce.x - straightBounce.x, curvedBounce.z - straightBounce.z);
  assert.ok(
    loftLandErr < 0.45,
    `Curved high lofted pass must land within 0.45 m of uncurved target (${straightBounce.x.toFixed(2)}, ${straightBounce.z.toFixed(2)}), got (${curvedBounce.x.toFixed(2)}, ${curvedBounce.z.toFixed(2)}), err=${loftLandErr.toFixed(2)} m`
  );
  assert.ok(Math.abs(curvedLoft.freeLaunchVelocity.x) > 5.0, 'Curved lofted pass must actually launch laterally off the chord');

  //     2) Low ground pass (24 m/s, 0° elev, targetHeading = 0): curved chord endpoint matches uncurved stop distance!
  const straightGroundDist = (24 * 24) / (2 * (Config.ball?.freePhysics?.rollingFriction ?? 8.0));
  const curvedGround = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 10 * deg,
    totalSpeed: 24.0, elevRad: 0, maxPassSpeed: 25.0
  });
  const chordGround = estimateCurvedPassChordDir({ x: 0, y: 0.11, z: 0 }, curvedGround.freeLaunchVelocity, curvedGround.freeLaunchSpin);
  const expectedGx = Math.sin(10 * deg) * straightGroundDist;
  const expectedGz = Math.cos(10 * deg) * straightGroundDist;
  const groundErr = Math.hypot(chordGround.endX - expectedGx, chordGround.endZ - expectedGz);
  assert.ok(
    groundErr < 0.55,
    `Curved ground pass must stop within 0.55 m of uncurved target (${expectedGx.toFixed(2)}, ${expectedGz.toFixed(2)}), got (${chordGround.endX.toFixed(2)}, ${chordGround.endZ.toFixed(2)}), err=${groundErr.toFixed(2)} m`
  );

  //     3) Regression: full-power low-lifted pass (25 m/s, 10° elev) must NEVER produce boomerang spin (> 2.2 rad/s)!
  const fullLowElev = computePassElevationRad(1.0, 0.0);
  const fullLowCurved = computePassCurve({
    preferredFoot: 'right', technique: 5, lockedHeading: 0, targetHeading: 0,
    totalSpeed: 25.0, elevRad: fullLowElev, maxPassSpeed: 25.0
  });
  assert.ok(
    fullLowCurved.freeLaunchSpin > 0.2 && fullLowCurved.freeLaunchSpin <= 1.8,
    `Full-power 10° low pass spin must stay physically bounded (0.2..1.8 rad/s, no boomerang!), got ${fullLowCurved.freeLaunchSpin.toFixed(2)}`
  );
  assert.ok(
    fullLowCurved.launchSpeed <= 27.5,
    `Full-power 10° low pass speed boost must be modest (<= 27.5 m/s), got ${fullLowCurved.launchSpeed.toFixed(2)}`
  );
  const chordFullLow = estimateCurvedPassChordDir({ x: 0, y: 0.11, z: 0 }, fullLowCurved.freeLaunchVelocity, fullLowCurved.freeLaunchSpin);
  assert.ok(Math.abs(chordFullLow.endX) < 0.65 && chordFullLow.endZ > 25.0, `Full-power 10° curved pass must arrive straight ahead at target, got (${chordFullLow.endX.toFixed(2)}, ${chordFullLow.endZ.toFixed(2)})`);

  // (f) All 3 pass-curve parameters registered in ParamRegistry
  for (const pid of ['player.passCurveMaxAngleDeg', 'player.passCurveMinTechFactor', 'player.passCurveMinSpeed']) {
    assert.ok(CONFIGURABLE_PARAMS.some((p) => p.id === pid), `Missing registered param ${pid}`);
  }
}

// 41. Shot Aftertouch Magnus Curl (lateral stick accumulation, inside/outside foot, Technique/speed, lifecycle)
{
  // (a) Straight stick along shot (uLat = 0) or speed <= 14 m/s -> strictly zero spin
  const straightSpin = computeShotAftertouchSpinStep({
    currentSpin: 0, moveX: 0, moveZ: 1, hasMove: true,
    launchHeading: 0, launchSpeed: 40.0, maxShootSpeed: 40.0,
    preferredFoot: 'right', technique: 5, dt: 0.35
  });
  assert.equal(straightSpin, 0, 'Holding stick straight along shot must add zero spin');

  const slowSpin = computeShotAftertouchSpinStep({
    currentSpin: 0, moveX: 1, moveZ: 0, hasMove: true,
    launchHeading: 0, launchSpeed: 13.5, maxShootSpeed: 40.0,
    preferredFoot: 'right', technique: 5, dt: 0.35
  });
  assert.equal(slowSpin, 0, 'Shot below 14 m/s must add zero aftertouch spin');

  // (b) Right-footer, 5★ Technique, full-speed shot along +Z (heading = 0 -> left = +X, right = -X):
  //     - Holding left (+X) for full 0.35 s window -> inside-foot full +0.85 rad/s
  let spIn = 0;
  for (let i = 0; i < 35; i++) {
    spIn = computeShotAftertouchSpinStep({
      currentSpin: spIn, moveX: 1, moveZ: 0, hasMove: true,
      launchHeading: 0, launchSpeed: 40.0, maxShootSpeed: 40.0,
      preferredFoot: 'right', technique: 5, dt: 0.01
    });
  }
  assert.ok(Math.abs(spIn - 0.85) < 0.02, `Full inside-foot aftertouch must reach +0.85 rad/s, got ${spIn.toFixed(3)}`);

  //     - Holding right (-X) for full 0.35 s window -> outside-foot half max -0.425 rad/s
  let spOut = 0;
  for (let i = 0; i < 35; i++) {
    spOut = computeShotAftertouchSpinStep({
      currentSpin: spOut, moveX: -1, moveZ: 0, hasMove: true,
      launchHeading: 0, launchSpeed: 40.0, maxShootSpeed: 40.0,
      preferredFoot: 'right', technique: 5, dt: 0.01
    });
  }
  assert.ok(Math.abs(spOut - (-0.425)) < 0.02, `Full outside-foot aftertouch must reach -0.425 rad/s, got ${spOut.toFixed(3)}`);

  // (c) Left-footer exact mirror & 1★ Technique scaling (0.30x -> -0.255 rad/s inside right)
  let spLeft1 = 0;
  for (let i = 0; i < 35; i++) {
    spLeft1 = computeShotAftertouchSpinStep({
      currentSpin: spLeft1, moveX: -1, moveZ: 0, hasMove: true,
      launchHeading: 0, launchSpeed: 40.0, maxShootSpeed: 40.0,
      preferredFoot: 'left', technique: 1, dt: 0.01
    });
  }
  assert.ok(Math.abs(spLeft1 - (-0.85 * 0.30)) < 0.02, `1★ left-footer inside aftertouch must reach -0.255 rad/s, got ${spLeft1.toFixed(3)}`);

  // (d) End-to-end PlayerController aftertouch lifecycle (pending -> active -> bends ball.freeSpin -> stops on bounce!)
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
  const shCtrl = new DynamicPoseController('standingBall');
  shCtrl.setBodyDimensions(dM);
  const shActor = {
    poseController: shCtrl,
    facing: 0, heading: 0,
    preferredFoot: 'right',
    strength: 3, technique: 5, speed: 3, stamina: 3, agility: 3,
    dimensions: dM,
    spawnConfig: { id: 'SH_AT' },
    rootPosition: { x: 0, y: 0, z: 0 }
  };
  const shPc = new PlayerController(shActor);
  const mockBall = {
    enabled: true, mode: 'in-control', radius: 0.11,
    freePosition: { x: 0, y: 0.11, z: 0 },
    freeVelocity: { x: 0, y: 0, z: 0 },
    freeSpin: 0,
    freeBounceOrHitCount: 0
  };
  // Hold B for full 0.25 s charge pointing +Z, then release B -> arms pending aftertouch (with launch spin = 0)
  shPc.update(0.26, { moveX: 0, moveZ: 1, hasMove: true, pass: false, shoot: true, sprint: false }, true, mockBall);
  shPc.update(0.016, { moveX: 0, moveZ: 1, hasMove: true, pass: false, shoot: false, sprint: false }, true, mockBall);
  assert.equal(shPc.isShotAftertouchActive, true, 'Releasing B shoot must arm pending aftertouch window');
  assert.equal(shCtrl.transition?.freeLaunchSpin, 0, 'Shot must launch straight with zero initial spin before aftertouch');

  // Ball strikes and switches to free -> holding stick LEFT (+X) bends ball.freeSpin positively
  mockBall.mode = 'free';
  for (let i = 0; i < 12; i++) {
    shPc.update(0.016, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false }, false, mockBall);
  }
  assert.ok(mockBall.freeSpin > 0.30, `Holding stick left during shot aftertouch must add positive spin, got ${mockBall.freeSpin.toFixed(3)}`);

  // Simulate turf bounce / post hit -> aftertouch must immediately terminate!
  const spinBeforeBounce = mockBall.freeSpin;
  mockBall.freeBounceOrHitCount++;
  shPc.update(0.016, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: false, sprint: false }, false, mockBall);
  assert.equal(shPc.isShotAftertouchActive, false, 'Aftertouch must terminate immediately once ball bounces or hits post/net');
  assert.equal(mockBall.freeSpin, spinBeforeBounce, 'No extra aftertouch spin may be added after bounce/hit');

  // (e) All 4 shot-curve parameters registered in ParamRegistry
  for (const pid of ['player.shotCurveMaxSpin', 'player.shotCurveMinTechFactor', 'player.shotCurveMinSpeed', 'player.shotAftertouchWindowSec']) {
    assert.ok(CONFIGURABLE_PARAMS.some((p) => p.id === pid), `Missing registered param ${pid}`);
  }
}

// 42. Defensive pressing improvements: B velocity-lead, tighter carrier CPA clearance, instant post-switch actuator tick & lead-aware Sw/D
{
  const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
  const halfL = 52.5;
  const halfW = 34.0;

  // (a) OffballAgentPlanner state B leads ~2.0 m ahead of a fast-running opposing carrier (5.5 m/s)
  const bLeadPlanner = new OffballAgentPlanner();
  const carrierNorm = { u: 0.0, v: 0.0 };
  const planFast = bLeadPlanner.observeAndPlan({
    ballNorm: carrierNorm,
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: carrierNorm,
    formationId: '4-4-2',
    roleCode: 'CM_L',
    isGk: false,
    selfId: 'A_CM',
    selfNorm: { u: -0.10, v: 0.04 }, // ~5.3 m in front of carrier moving toward own goal (-u)
    teammates: [{ id: 'A_CM', posNorm: { u: -0.10, v: 0.04 }, isGk: false }],
    opponents: [{ id: 'B_ST', posNorm: carrierNorm, velNorm: { u: -5.5, v: 0 }, speed: 5.5, isGk: false }]
  }, fieldOpts);
  assert.equal(bLeadPlanner.stateCode, 'B');
  const leadU = planFast.targetNorm.u * halfL;
  assert.ok(leadU <= -1.6 && leadU >= -2.2, `State B must target ~2.0 m ahead of 5.5 m/s carrier (-u), got ${leadU.toFixed(2)} m`);

  // Stationary carrier -> B targets exact carrier position (zero lead)
  const planStill = bLeadPlanner.observeAndPlan({
    ballNorm: carrierNorm,
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: carrierNorm,
    formationId: '4-4-2',
    roleCode: 'CM_L',
    isGk: false,
    selfId: 'A_CM',
    selfNorm: { u: -0.10, v: 0.04 },
    teammates: [{ id: 'A_CM', posNorm: { u: -0.10, v: 0.04 }, isGk: false }],
    opponents: [{ id: 'B_ST', posNorm: carrierNorm, velNorm: { u: 0, v: 0 }, speed: 0, isGk: false }]
  }, fieldOpts);
  assert.ok(Math.abs(planStill.targetNorm.u * halfL) < 0.05, 'Stationary carrier must have zero B velocity lead');

  // (b) buildMoverObstaclesNorm applies tighter 0.65 m clearance specifically to carrierObstacleId
  const obsTight = buildMoverObstaclesNorm({
    selfId: 'A_CM',
    teammatesWorld: [],
    opponentsWorld: [
      { id: 'B_ST', x: 0, z: 0, vx: -5.0, vz: 0 },
      { id: 'B_W',  x: 2, z: 3, vx: 0, vz: 0 }
    ],
    carrierObstacleId: 'B_ST',
    carrierClearance: 0.65,
    teamSide: 1,
    fieldLength: 105,
    fieldWidth: 68,
    goalSides: []
  });
  assert.equal(obsTight[0].radius, 0.65, 'Carrier obstacle must carry tightened 0.65 m clearance in B/C');
  assert.equal(obsTight[1].radius, undefined, 'Non-carrier obstacle must retain default player clearance');

  // (c) CpuGamer switches immediately to a defender IN FRONT of a running carrier when active defender is beaten behind,
  //     AND immediately evaluates Tk/Ch on the exact switch frame (zero post-switch stall even at 1★!)
  const cpuSw = new CpuGamer(1); // slowest 1★ actuator (0.50 s period!) to prove zero post-switch freeze
  cpuSw.reset(false);
  const swObs1 = {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    restartLocked: false,
    ballPos: { x: 0, y: 0.11, z: 0 },
    ballVel: { x: 0, y: 0, z: 0 },
    ballCarrierId: 'B_ST',
    ballCarrierPos: { x: 0, z: 0 },
    activePlayer: {
      id: 'A_BEATEN', x: 2.2, z: 0, heading: -Math.PI * 0.5, facing: -Math.PI * 0.5,
      speed: 5.0, height: 1.80, preferredFoot: 'right', technique: 3, agility: 3, isGk: false, sprintSpeed: 6.0
    },
    teammates: [
      { id: 'A_BEATEN', x: 2.2, z: 0, vx: -5.0, vz: 0, isGk: false },
      { id: 'A_FRONT',  x: -2.0, z: 0.3, vx: 1.0, vz: 0, isGk: false }
    ],
    opponents: [
      { id: 'B_ST', x: 0, z: 0, vx: -5.5, vz: 0, heading: -Math.PI * 0.5, isGk: false }
    ],
    fieldLength: 105,
    fieldWidth: 68
  };
  const outSw = cpuSw.step(0.016, swObs1);
  assert.equal(cpuSw.actuatorCode, 'Sw', 'CpuGamer must promptly switch from beaten trailing defender to teammate in front of running carrier');
  assert.equal(outSw.switchPlayer, true);

  // Next frame (dt = 0.016 << 0.50 s 1★ actPeriod!): activePlayer is now A_FRONT right in front of B_ST -> must act IMMEDIATELY (Tk or Ch, NOT frozen!)
  const swObs2 = {
    ...swObs1,
    activePlayer: {
      id: 'A_FRONT', x: -1.35, z: 0.25, heading: Math.PI * 0.5, facing: Math.PI * 0.5,
      speed: 2.0, height: 1.80, preferredFoot: 'right', technique: 3, agility: 3, isGk: false, sprintSpeed: 6.0
    }
  };
  const outAfterSw = cpuSw.step(0.016, swObs2);
  assert.ok(
    cpuSw.actuatorCode === 'Tk' || cpuSw.actuatorCode === 'Ch',
    `Newly switched defender must evaluate Tk/Ch on the EXACT switch frame (no freeze!), got ${cpuSw.actuatorCode}`
  );
  assert.ok(outAfterSw.hasMove || outAfterSw.pass, 'Newly switched defender must immediately move or tackle (zero post-switch stall)');

  // (d) selectManualSwitchPlayer prefers defender in front of a fast running carrier over a beaten chaser slightly closer behind
  const crowdSquad = [
    { id: 'BEATEN', x: 2.0, z: 0, vx: -4.0, vz: 0 },
    { id: 'IN_FRONT', x: -2.5, z: 0, vx: 0, vz: 0 }
  ];
  const picked = selectManualSwitchPlayer({ x: 0, z: 0 }, crowdSquad, {
    activePlayerId: null,
    teamHasBallControl: false,
    ballVel: { x: -5.5, z: 0 }
  });
  assert.equal(picked?.id, 'IN_FRONT', 'Manual switch D must pick defender in front of fast carrier over beaten trailing defender');

  // (e) Standing Tackle (A) & Slide Tackle (B) must fire IMMEDIATELY from lateral/backward omni-gaits
  //     (JL/JR/JB/WL/WR/WB) and preempt in-progress locomotion transitions with zero pop!
  const dM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });
  const omniCtrl = new DynamicPoseController('joggingLeft');
  omniCtrl.setBodyDimensions(dM);
  const omniActor = {
    poseController: omniCtrl, facing: Math.PI * 0.5, heading: Math.PI,
    preferredFoot: 'right', strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3,
    dimensions: dM, spawnConfig: { id: 'OMNI_TK' }, rootPosition: { x: 0, y: 0, z: 0 }
  };
  const omniPc = new PlayerController(omniActor);
  omniPc.update(0.016, { moveX: 1, moveZ: 0, hasMove: true, pass: true, shoot: false, sprint: false }, false, null);
  assert.equal(omniCtrl.transition?.customCurve, 'standingTackle', 'Pressing A in joggingLeft (from state C) must immediately launch standing tackle TK');
  const stTk = omniCtrl.update(0.05);
  assert.ok(Number.isFinite(stTk.pelvisOffsetY) && Number.isFinite(stTk.rightHipPitch), 'Omni-launched TK must remain finite');

  const omniSlideCtrl = new DynamicPoseController('joggingBack');
  omniSlideCtrl.setBodyDimensions(dM);
  omniSlideCtrl.requestPose('jogging'); // in-progress JB -> J transition!
  omniSlideCtrl.update(0.05);
  const omniSlideActor = {
    poseController: omniSlideCtrl, facing: Math.PI * 0.5, heading: -Math.PI * 0.5,
    preferredFoot: 'right', strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3,
    dimensions: dM, spawnConfig: { id: 'OMNI_SL' }, rootPosition: { x: 0, y: 0, z: 0 }
  };
  const omniSlidePc = new PlayerController(omniSlideActor);
  omniSlidePc.update(0.016, { moveX: 1, moveZ: 0, hasMove: true, pass: false, shoot: true, sprint: false }, false, null);
  assert.equal(omniSlideCtrl.transition?.variant, 'slide', 'Pressing B mid-transition JB->J must immediately preempt into slide tackle TS');

  // (f) CpuGamer Tk uses body FACING (not sideways heading in JL/JR/JB) & 0.22 s head-on lookahead!
  const cpuOmniTk = new CpuGamer(4);
  cpuOmniTk.reset(false);
  const outOmniTk = cpuOmniTk.step(0.016, {
    teamSide: 1,
    hasTeamPossession: false,
    teamHasBallControl: false,
    activeHasBall: false,
    restartLocked: false,
    ballPos: { x: 1.9, y: 0.11, z: 0 },
    ballVel: { x: 0, y: 0, z: 0 },
    ballCarrierId: 'B_ST',
    ballCarrierPos: { x: 1.9, z: 0 },
    activePlayer: {
      id: 'A_CB', x: 0, z: 0,
      facing: Math.PI * 0.5,   // body faces +X directly toward carrier!
      heading: Math.PI,        // moving sideways in JL/JR -> heading rotated 90 deg!
      vx: 0, vz: -3.0, speed: 3.0,
      height: 1.80, preferredFoot: 'right', technique: 3, agility: 4, isGk: false, sprintSpeed: 6.0
    },
    teammates: [{ id: 'A_CB', x: 0, z: 0, vx: 0, vz: -3.0, isGk: false }],
    opponents: [{ id: 'B_ST', x: 1.9, z: 0, vx: -5.5, vz: 0, heading: -Math.PI * 0.5, isGk: false }],
    fieldLength: 105,
    fieldWidth: 68
  });
  assert.equal(cpuOmniTk.actuatorCode, 'Tk', 'CpuGamer must fire Tk using body facing & 0.22s head-on lookahead even when defender was shuffling sideways in JL/JR');
  assert.equal(outOmniTk.pass, true);

  // (g) State C stay-hysteresis holds coverage down to s = 0.4 m instead of dropping out at s < 1.5 m
  const cHystPlanner = new OffballAgentPlanner();
  const cBaseObs = {
    ballNorm: { u: -0.20, v: 0.0 },
    ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: false,
    ballCarrierNorm: { u: -0.20, v: 0.0 },
    formationId: '4-4-2', roleCode: 'CB_L', isGk: false, selfId: 'A_CB',
    opponents: [{ id: 'B_ST', posNorm: { u: -0.20, v: 0.0 }, velNorm: { u: -4.5, v: 0 }, speed: 4.5, isGk: false }]
  };
  // Enter C at s = 4.0 m ahead of carrier (another teammate A_CM is closer in B)
  cHystPlanner.observeAndPlan({
    ...cBaseObs,
    selfNorm: { u: (-0.20 * halfL - 4.0) / halfL, v: 0.0 },
    teammates: [
      { id: 'A_CM', posNorm: { u: (-0.20 * halfL + 1.2) / halfL, v: 0.0 }, isGk: false },
      { id: 'A_CB', posNorm: { u: (-0.20 * halfL - 4.0) / halfL, v: 0.0 }, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(cHystPlanner.stateCode, 'C');
  // Carrier closes to s = 0.6 m (< 1.5 m) -> A_CB must STAY in C (not drop coverage!)
  cHystPlanner.observeAndPlan({
    ...cBaseObs,
    selfNorm: { u: (-0.20 * halfL - 0.6) / halfL, v: 0.0 },
    teammates: [
      { id: 'A_CM', posNorm: { u: (-0.20 * halfL + 0.3) / halfL, v: 0.0 }, isGk: false },
      { id: 'A_CB', posNorm: { u: (-0.20 * halfL - 0.6) / halfL, v: 0.0 }, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(cHystPlanner.stateCode, 'C', 'State C stay-hysteresis must retain coverage down to s = 0.2 m instead of dropping at 1.5 m');
}

// 43. Match Official Poses (RS, RP) & Gesture Self-Transitions (PT on W/WB/J/JB, NO on RS/S/W/J)
{
  const dimM = computeBodyDimensions({ totalHeight: 'M', hipRatio: 'M', shoulderWidth: 'M', pelvisWidth: 'M' });

  // (a) RS (refereeStanding): erect calm stance with nearly straight legs vs S
  const rsCtrl = new DynamicPoseController('refereeStanding');
  rsCtrl.setBodyDimensions(dimM);
  const rsState = rsCtrl.update(0);
  const sCtrl = new DynamicPoseController('standing');
  sCtrl.setBodyDimensions(dimM);
  const sState = sCtrl.update(0);
  assert.ok(rsState.leftKneePitch < 0.14 && rsState.rightKneePitch < 0.14, `RS knees must be nearly straight (got ${rsState.leftKneePitch.toFixed(3)})`);
  assert.ok(rsState.pelvisPitch + rsState.chestPitch < (sState.pelvisPitch + sState.chestPitch) * 0.3, 'RS torso must be noticeably more erect than S');

  // (b) RP (refereePointing): strong-foot arm strictly horizontal parallel to ground for right & left preferred foot
  for (const foot of ['right', 'left']) {
    const rpCtrl = new DynamicPoseController('refereePointing');
    rpCtrl.setBodyDimensions(dimM);
    rpCtrl.setPreferredFoot(foot);
    const rpState = rpCtrl.update(0.12);
    const strong = foot;
    const weak = foot === 'right' ? 'left' : 'right';
    const worldArmPitch = rpState.pelvisPitch + rpState.chestPitch + rpState[`${strong}ShoulderPitch`];
    assert.ok(Math.abs(worldArmPitch - (-Math.PI * 0.5)) < 0.06, `RP (${foot}) strong arm world pitch must be horizontal (-pi/2), got ${worldArmPitch.toFixed(3)}`);
    assert.ok(rpState[`${strong}ElbowPitch`] < 0.10, `RP (${foot}) strong elbow must be straight`);
    assert.ok(rpState[`${weak}ShoulderPitch`] > -0.25, `RP (${foot}) weak arm must remain relaxed at side`);
  }

  // (c) PT (officialPoint): 3.50 s self-transition on W, WB, J, JB keeping live locomotion advancing while holding strong arm horizontal
  for (const movePose of ['walking', 'walkingBack', 'jogging', 'joggingBack']) {
    const ptCtrl = new DynamicPoseController(movePose);
    ptCtrl.setBodyDimensions(dimM);
    ptCtrl.setPreferredFoot('right');
    ptCtrl.update(0);
    const ok = ptCtrl.requestPose(movePose, { variant: 'point' });
    assert.equal(ok, true, `PT self-transition must start on ${movePose}`);
    assert.equal(ptCtrl.transition?.customCurve, 'officialPoint');
    assert.ok(Math.abs(ptCtrl.transition.duration - 3.50) < 0.05, `PT duration should hold arm ~3s (total 3.50s), got ${ptCtrl.transition.duration}`);

    // Mid-hold at t = 1.75 s: strong arm horizontal & gait still moving!
    const mid = ptCtrl.update(1.75);
    const midWorldArmPitch = mid.pelvisPitch + mid.chestPitch + mid.rightShoulderPitch;
    assert.ok(Math.abs(midWorldArmPitch - (-Math.PI * 0.5)) < 0.08, `PT mid-hold on ${movePose} must hold strong arm horizontal (${midWorldArmPitch.toFixed(3)})`);
    assert.ok(Math.abs(mid.translationalSpeed) > 0.8, `PT on ${movePose} must preserve active locomotion speed (${mid.translationalSpeed.toFixed(2)})`);

    // Finish cleanly back in movePose
    ptCtrl.update(2.0);
    assert.equal(ptCtrl.isTransitioning(), false);
    assert.equal(ptCtrl.currentPose, movePose);
  }

  // (d) NO (officialWaveNo): self-transition on RS, S, W, J raising strong arm in front of face & oscillating left-right
  for (const srcPose of ['refereeStanding', 'standing', 'walking', 'jogging']) {
    const noCtrl = new DynamicPoseController(srcPose);
    noCtrl.setBodyDimensions(dimM);
    noCtrl.setPreferredFoot('right');
    noCtrl.update(0);
    const ok = noCtrl.requestPose(srcPose, { variant: 'waveNo' });
    assert.equal(ok, true, `NO self-transition must start on ${srcPose}`);
    assert.equal(noCtrl.transition?.customCurve, 'officialWaveNo');

    let minYaw = Infinity;
    let maxYaw = -Infinity;
    let minHeadYaw = Infinity;
    let maxHeadYaw = -Infinity;
    let raisedCount = 0;
    for (let i = 0; i < 40; i++) {
      const st = noCtrl.update(0.04);
      if (noCtrl.isTransitioning()) {
        if (st.rightShoulderPitch < -0.5 && st.rightElbowPitch > 0.7) raisedCount++;
        if (st.rightShoulderYaw < minYaw) minYaw = st.rightShoulderYaw;
        if (st.rightShoulderYaw > maxYaw) maxYaw = st.rightShoulderYaw;
        if (st.headYaw < minHeadYaw) minHeadYaw = st.headYaw;
        if (st.headYaw > maxHeadYaw) maxHeadYaw = st.headYaw;
      }
    }
    assert.ok(raisedCount >= 12, `NO on ${srcPose} must hold bent forearm raised in front of face (${raisedCount} samples)`);
    assert.ok(maxYaw - minYaw > 0.35, `NO on ${srcPose} must sweep forearm noticeably left-right (yaw span ${(maxYaw - minYaw).toFixed(3)})`);
    assert.ok(maxHeadYaw - minHeadYaw > 0.12, `NO on ${srcPose} must include subtle head-no shake (${(maxHeadYaw - minHeadYaw).toFixed(3)})`);
    assert.equal(noCtrl.isTransitioning(), false);
    assert.equal(noCtrl.currentPose, srcPose);
  }

  // (e) RPL / RPR (refereePointLeft / refereePointRight): horizontal lateral ±90° straight arm for throw-in direction
  for (const [poseName, side, expectedRoll] of [
    ['refereePointLeft',  'left',  Math.PI * 0.5],
    ['refereePointRight', 'right', -Math.PI * 0.5]
  ]) {
    const latCtrl = new DynamicPoseController(poseName);
    latCtrl.setBodyDimensions(dimM);
    const st = latCtrl.update(0.1);
    assert.ok(Math.abs(st[`${side}ShoulderRoll`] - expectedRoll) < 0.05, `${poseName} ${side} shoulderRoll must be ±pi/2 (got ${st[`${side}ShoulderRoll`].toFixed(3)})`);
    assert.ok(Math.abs(st[`${side}ShoulderPitch`]) < 0.05, `${poseName} ${side} shoulderPitch must be ~0`);
    assert.ok(st[`${side}ElbowPitch`] < 0.08, `${poseName} ${side} elbow must be straight`);
  }

  // (f) FU (officialFlagUp) & FC (officialFlagCorner) on RS -> RS: 3.50 s right-arm flag signals
  const fuCtrl = new DynamicPoseController('refereeStanding');
  fuCtrl.setBodyDimensions(dimM);
  fuCtrl.update(0);
  assert.equal(fuCtrl.requestPose('refereeStanding', { variant: 'flagUp' }), true);
  assert.equal(fuCtrl.transition?.customCurve, 'officialFlagUp');
  const fuMid = fuCtrl.update(1.75);
  const fuWorldPitch = fuMid.pelvisPitch + fuMid.chestPitch + fuMid.rightShoulderPitch;
  assert.ok(Math.abs(fuWorldPitch - (-Math.PI)) < 0.08, `FU right arm must point straight vertically overhead (-pi), got ${fuWorldPitch.toFixed(3)}`);
  assert.ok(fuMid.rightElbowPitch < 0.08, 'FU right elbow must be straight');
  fuCtrl.update(2.0);
  assert.equal(fuCtrl.isTransitioning(), false);

  const fcCtrl = new DynamicPoseController('refereeStanding');
  fcCtrl.setBodyDimensions(dimM);
  fcCtrl.update(0);
  assert.equal(fcCtrl.requestPose('refereeStanding', { variant: 'flagCorner' }), true);
  assert.equal(fcCtrl.transition?.customCurve, 'officialFlagCorner');
  const fcMid = fcCtrl.update(1.75);
  assert.ok(Math.abs(fcMid.rightShoulderRoll - (-Math.PI * 0.25)) < 0.06, `FC right arm must extend 45° laterally downward (-pi/4), got ${fcMid.rightShoulderRoll.toFixed(3)}`);
  assert.ok(fcMid.rightElbowPitch < 0.08, 'FC right elbow must be straight');
  fcCtrl.update(2.0);
  assert.equal(fcCtrl.isTransitioning(), false);
}

// 44. Match Officials AI (Referee & Linesman FSMs, Curved Diagonals, R3 Gate, Delayed Whistle,
//     Team-to-Formation Roster Assignment & Official Kit Derivation)
{
  // (a) Curved referee diagonals connect opposite penalty-box corners (+/-36, -/+20.16) & bow around center circle
  const farStart = evaluateRefereeArcPoint(0.0, 'far', 105, 68);
  const farEnd = evaluateRefereeArcPoint(1.0, 'far', 105, 68);
  assert.ok(Math.abs(farStart.x - (-36.0)) < 0.1 && Math.abs(farStart.z - 20.16) < 0.1, 'Referee diagonal must start at near-left penalty-box corner');
  assert.ok(Math.abs(farEnd.x - 36.0) < 0.1 && Math.abs(farEnd.z - (-20.16)) < 0.1, 'Referee diagonal must end at far-right penalty-box corner');
  const farMid = evaluateRefereeArcPoint(0.5, 'far', 105, 68);
  const nearMid = evaluateRefereeArcPoint(0.5, 'near', 105, 68);
  assert.ok(Math.hypot(farMid.x, farMid.z) > 10.5, `Far arc apex must clear 9.15 m center circle (${Math.hypot(farMid.x, farMid.z).toFixed(2)} m)`);
  assert.ok(farMid.z < -6.0, `Far arc must bow away from camera (-Z), got z=${farMid.z.toFixed(2)}`);
  assert.ok(nearMid.z > 6.0, `Near arc must bow toward camera (+Z), got z=${nearMid.z.toFixed(2)}`);

  // (a2) OfficialController brakes to RS (never wide U-turn arc) when reversing direction during sprint R
  const revMockCtrl = new DynamicPoseController('running');
  const revMockMannequin = {
    facing: Math.PI * 0.5, // sprinting +X along touchline
    agility: 4,
    poseController: revMockCtrl
  };
  const offCtrl = new OfficialController(revMockMannequin);
  // Suddenly command -X sprint (180° reversal) -> must immediately brake to refereeStanding (RS) instead of curving!
  offCtrl.update(0.02, { moveX: -1.0, moveZ: 0, hasMove: true, sprint: true, hasFacingDir: false, idlePose: 'refereeStanding' });
  assert.equal(revMockCtrl.transition?.toPose, 'refereeStanding', 'Sprinting official reversing 180° must brake to RS instead of curving into the pitch');

  // (a3) OfficialController must NOT fire PT pointing in the wrong direction when facing opposite to signal dir!
  const ptWrongCtrl = new DynamicPoseController('walking');
  const ptWrongMannequin = {
    facing: -Math.PI * 0.5, // facing -X (left)
    agility: 4,
    poseController: ptWrongCtrl
  };
  const ptCtrl = new OfficialController(ptWrongMannequin);
  // Signal direction is +X (+pi/2), opposite to current facing (-pi/2) -> PT must be withheld!
  const consumedWrong = ptCtrl.update(0.02, {
    moveX: -0.5, moveZ: 0, hasMove: true, sprint: false,
    facingDirX: 1, facingDirZ: 0, hasFacingDir: true, idlePose: 'refereePointing'
  }, { variant: 'point' });
  assert.equal(consumedWrong, false, 'PT must NOT fire while official is facing opposite to the intended restart direction');
  assert.notEqual(ptWrongCtrl.transition?.customCurve, 'officialPoint');

  // Once aligned with +X (+pi/2), PT fires cleanly!
  ptWrongCtrl.reset('walking');
  ptWrongMannequin.facing = Math.PI * 0.5;
  const consumedRight = ptCtrl.update(0.02, {
    moveX: 0.5, moveZ: 0, hasMove: true, sprint: false,
    facingDirX: 1, facingDirZ: 0, hasFacingDir: true, idlePose: 'refereePointing'
  }, { variant: 'point' });
  assert.equal(consumedRight, true, 'PT must fire once official facing aligns with the intended restart direction');
  assert.equal(ptWrongCtrl.transition?.customCurve, 'officialPoint');

  // (b) Restart targets stay within 10 m (FREE_KICK) and 20 m (THROW_IN) of restart spot
  const fkTarget = findRefereeRestartTarget(25, 18, 10.0, 'far', 105, 68);
  const fkDist = Math.hypot(fkTarget.x - 25, fkTarget.z - 18);
  assert.ok(fkDist <= 10.05 && fkDist >= 5.0, `FREE_KICK target must lie within 10 m of spot (got ${fkDist.toFixed(2)} m)`);
  const tiTarget = findRefereeRestartTarget(-30, -33.9, 20.0, 'near', 105, 68);
  const tiDist = Math.hypot(tiTarget.x - (-30), tiTarget.z - (-33.9));
  assert.ok(tiDist <= 20.05 && tiDist >= 5.0, `THROW_IN target must lie within 20 m of spot (got ${tiDist.toFixed(2)} m)`);

  // (c) RefereePlanner: arc switching, 25 m sprint threshold, facing ball, NO gesture, RPL/RPR on THROW_IN
  const refP = new RefereePlanner();
  refP.reset(105, 68);
  let dec = refP.observeAndPlan({
    selfPos: { x: -5, z: -11 },
    ballPos: { x: 10, z: -2 },
    matchPhase: MATCH_PHASES.LIVE
  }, { fieldLength: 105, fieldWidth: 68 });
  assert.equal(dec.state.code, 'F');
  assert.equal(dec.activeArc, 'far');
  assert.equal(dec.urgent, false, 'Referee must NOT sprint when ball is only ~17.5 m away (< 25 m)');
  assert.ok(dec.facingDirWorld && dec.facingDirWorld.x > 0.7, 'Referee FOLLOW must face toward the ball');

  dec = refP.observeAndPlan({
    selfPos: { x: -15, z: 10 },
    ballPos: { x: 15, z: -5 },
    matchPhase: MATCH_PHASES.LIVE
  }, { fieldLength: 105, fieldWidth: 68 });
  assert.equal(dec.urgent, true, 'Referee must sprint when ball is >= 25 m away');

  refP.requestWaveNo();
  assert.equal(refP.consumeGesture()?.variant, 'waveNo');

  const tiDec = refP.observeAndPlan({
    selfPos: { x: 0, z: 10 },
    ballPos: { x: 10, z: 33.9 },
    matchPhase: MATCH_PHASES.RESTART_SETUP,
    restartType: RESTART_TYPES.THROW_IN,
    restartTeam: 'A',
    restartPos: { x: 10, z: 33.9 }
  }, { fieldLength: 105, fieldWidth: 68 });
  assert.equal(tiDec.state.code, 'TI');
  assert.ok(tiDec.idlePose === 'refereePointLeft' || tiDec.idlePose === 'refereePointRight');
  assert.equal(chooseLateralPointPose(0, 'A'), 'refereePointLeft');
  assert.equal(chooseLateralPointPose(Math.PI, 'A'), 'refereePointRight');

  // (d) LinesmanPlanner: mirrored halves, 2nd-deepest defender, lateral vs frontal sprint hysteresis,
  //     GOAL/KICKOFF jog to midfield with PT then returning to 2nd defender, CORNER -> FC
  const ar1 = new LinesmanPlanner(+1);
  ar1.reset(105, 68);
  const samplePlayers = [
    { teamId: 'B', x: 51.0, z: 0 },
    { teamId: 'B', x: 28.5, z: 5 },
    { teamId: 'B', x: 12.0, z: -4 },
    { teamId: 'A', x: -51.0, z: 0 },
    { teamId: 'A', x: -31.0, z: 2 }
  ];
  const ar1Live = ar1.observeAndPlan({
    selfPos: { x: 26.0, z: 35.0 },
    matchPhase: MATCH_PHASES.LIVE,
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68 });
  assert.ok(Math.abs(ar1Live.targetWorld.x - 28.5) < 1e-6);
  assert.ok(Math.abs(ar1Live.targetWorld.z - 35.45) < 1e-6);
  assert.equal(ar1Live.urgent, false);
  assert.ok(ar1Live.facingDirWorld && ar1Live.facingDirWorld.z === -1);

  const ar1Far = ar1.observeAndPlan({
    selfPos: { x: 10.0, z: 35.0 },
    matchPhase: MATCH_PHASES.LIVE,
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68 });
  assert.equal(ar1Far.urgent, true);
  assert.equal(ar1Far.facingDirWorld, null);

  const ar1Goal = ar1.observeAndPlan({
    selfPos: { x: 35.0, z: 35.0 },
    matchPhase: MATCH_PHASES.STOPPAGE_DRIFT,
    stoppageReason: 'GOAL',
    restartType: RESTART_TYPES.KICKOFF,
    restartTeam: 'B',
    restartPos: { x: 0, z: 0 },
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68, dt: 0.1 });
  assert.equal(ar1Goal.state.code, 'KO');
  assert.equal(ar1Goal.targetWorld.x, 0);
  assert.equal(ar1Goal.preferJog, true);
  assert.equal(ar1.consumeGesture()?.variant, 'point');

  const ar1AfterPt = ar1.observeAndPlan({
    selfPos: { x: 20.0, z: 35.0 },
    matchPhase: MATCH_PHASES.RESTART_SETUP,
    stoppageReason: 'GOAL',
    restartType: RESTART_TYPES.KICKOFF,
    restartTeam: 'B',
    restartPos: { x: 0, z: 0 },
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68, dt: 3.6 });
  assert.equal(ar1AfterPt.state.code, 'F');

  const ar1Corner = ar1.observeAndPlan({
    selfPos: { x: 48.0, z: 35.45 },
    matchPhase: MATCH_PHASES.STOPPAGE_DRIFT,
    stoppageReason: 'CORNER',
    restartType: RESTART_TYPES.CORNER,
    restartTeam: 'A',
    restartPos: { x: 52.36, z: 33.86 },
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68, dt: 0.1 });
  assert.equal(ar1Corner.state.code, 'CK');
  assert.equal(ar1.consumeGesture()?.variant, 'flagCorner');
  assert.ok(Math.hypot(ar1Corner.targetWorld.x - 52.36, ar1Corner.targetWorld.z - 33.86) >= 2.0, 'AR1 must stay >= 2 m clear of near-side corner taker');

  const ar1Throw = ar1.observeAndPlan({
    selfPos: { x: 18.0, z: 35.45 },
    matchPhase: MATCH_PHASES.STOPPAGE_DRIFT,
    stoppageReason: 'THROW_IN',
    restartType: RESTART_TYPES.THROW_IN,
    restartTeam: 'A',
    restartPos: { x: 20.0, z: 33.93 },
    players: samplePlayers
  }, { fieldLength: 105, fieldWidth: 68, dt: 0.1 });
  assert.equal(ar1Throw.state.code, 'TI');
  assert.ok(Math.hypot(ar1Throw.targetWorld.x - 20.0, ar1Throw.targetWorld.z - 33.93) >= 2.0, 'AR1 must stay >= 2 m clear of throw-in taker');

  // (e) MatchRulesEngine delayed foul whistle + Referee R3 arrival gate
  const mrDelay = new MatchRulesEngine(fieldOpts);
  const delayedEv = mrDelay.triggerFoul({ x: 10, z: 5 }, 'A', { whistleDelaySec: 0.28 });
  assert.equal(delayedEv.whistle, null);
  const stepEarly = mrDelay.step(0.15, { ballPos: { x: 10, y: 0.11, z: 5 }, ballMode: 'free', players: [] });
  assert.equal(stepEarly.whistle, null);
  const stepLate = mrDelay.step(0.15, { ballPos: { x: 10, y: 0.11, z: 5 }, ballMode: 'free', players: [] });
  assert.equal(stepLate.whistle?.kind, 'stoppage');

  const r3Players = [
    { id: 'A1', teamId: 'A', teamSide: 1, isGk: false, x: 10, z: 5, hasBall: true, currentPose: 'standingBall', isTransitioning: false }
  ];
  mrDelay.step(3.0, { ballPos: { x: 10, y: 0.11, z: 5 }, ballMode: 'in-control', players: r3Players });
  assert.equal(mrDelay.phase, MATCH_PHASES.RESTART_SETUP);
  assert.equal(mrDelay.checkR3Satisfied(r3Players, { atTarget: false }), false);
  assert.equal(mrDelay.checkR3Satisfied(r3Players, { atTarget: true }), true);

  // (e2) Kickoff minimum 5 m same-team spacing (both R4 separateKickoffTeamTargets and R3 gate)
  const mrKoSep = new MatchRulesEngine(fieldOpts);
  const koSetupPlayers = [
    { id: 'A_TK', teamId: 'A', teamSide:  1, isGk: false, x:  0.0, z: 0.0, hasBall: true,  currentPose: 'standingBall', isTransitioning: false },
    { id: 'A_TM', teamId: 'A', teamSide:  1, isGk: false, x: -1.5, z: 1.0, hasBall: false, currentPose: 'standing',     isTransitioning: false }, // 1.8 m from A_TK (< 5 m)!
    { id: 'B_1',  teamId: 'B', teamSide: -1, isGk: false, x: 12.0, z: 0.0, hasBall: false, currentPose: 'standing',     isTransitioning: false }
  ];
  mrKoSep.startKickoff('A', koSetupPlayers);
  mrKoSep.takerId = 'A_TK';
  assert.equal(mrKoSep.checkR3Satisfied(koSetupPlayers), false, 'Kickoff R3 must reject teammates closer than 5 m');
  koSetupPlayers[1].x = -6.0; koSetupPlayers[1].z = 1.0;
  assert.equal(mrKoSep.checkR3Satisfied(koSetupPlayers), true, 'Kickoff R3 must pass once teammates are >= 5 m apart');

  const koCtx = mrKoSep.getRestartContext();
  const clusteredEntries = [
    { id: 'A_TK', rawTarget: { x: 0, z: 0 },   playerMeta: { id: 'A_TK', teamId: 'A', teamSide: 1, isGk: false, isTaker: true } },
    { id: 'A_F1', rawTarget: { x: 5, z: -1 },  playerMeta: { id: 'A_F1', teamId: 'A', teamSide: 1, isGk: false, isTaker: false } },
    { id: 'A_F2', rawTarget: { x: 5, z: 1 },   playerMeta: { id: 'A_F2', teamId: 'A', teamSide: 1, isGk: false, isTaker: false } },
    { id: 'A_M1', rawTarget: { x: 1, z: 0.5 }, playerMeta: { id: 'A_M1', teamId: 'A', teamSide: 1, isGk: false, isTaker: false } }
  ];
  const sepMap = separateKickoffTeamTargets(clusteredEntries, koCtx, 5.0);
  const sepList = clusteredEntries.map((e) => sepMap.get(e.id));
  for (let i = 0; i < sepList.length; i++) {
    for (let j = i + 1; j < sepList.length; j++) {
      const d = Math.hypot(sepList[i].x - sepList[j].x, sepList[i].z - sepList[j].z);
      assert.ok(d >= 5.0, `Separated kickoff targets must be >= 5.0 m apart (pair ${i},${j} got ${d.toFixed(2)} m)`);
    }
  }

  // (f) assignTeamPlayersToFormation: best skill sum per role, foot-side match, taller closer to center on tie
  const mockRoster = [
    { id: 'GK1', role: 'GK', sum: 24, preferredFoot: 'right', heightCm: 192 },
    { id: 'GK2', role: 'GK', sum: 16, preferredFoot: 'left',  heightCm: 185 },
    { id: 'B_L_SHORT', role: 'B', sum: 20, preferredFoot: 'left',  heightCm: 174 },
    { id: 'B_L_TALL',  role: 'B', sum: 20, preferredFoot: 'left',  heightCm: 194 },
    { id: 'B_R_SHORT', role: 'B', sum: 20, preferredFoot: 'right', heightCm: 175 },
    { id: 'B_R_TALL',  role: 'B', sum: 20, preferredFoot: 'right', heightCm: 196 },
    { id: 'B_WEAK',    role: 'B', sum: 14, preferredFoot: 'right', heightCm: 200 },
    { id: 'M1', role: 'M', sum: 22, preferredFoot: 'left',  heightCm: 176 },
    { id: 'M2', role: 'M', sum: 22, preferredFoot: 'left',  heightCm: 188 },
    { id: 'M3', role: 'M', sum: 22, preferredFoot: 'right', heightCm: 190 },
    { id: 'M4', role: 'M', sum: 22, preferredFoot: 'right', heightCm: 174 },
    { id: 'F1', role: 'F', sum: 25, preferredFoot: 'left',  heightCm: 182 },
    { id: 'F2', role: 'F', sum: 25, preferredFoot: 'right', heightCm: 184 },
    { id: 'F3', role: 'F', sum: 17, preferredFoot: 'right', heightCm: 195 }
  ];
  const assigned442 = assignTeamPlayersToFormation(mockRoster, '4-4-2');
  const byCode = Object.fromEntries(assigned442.map((e) => [e.role.code, e.player]));
  assert.equal(byCode.GK.id, 'GK1');
  assert.equal(byCode.LB.id, 'B_L_SHORT');
  assert.equal(byCode.LCB.id, 'B_L_TALL');
  assert.equal(byCode.RCB.id, 'B_R_TALL');
  assert.equal(byCode.RB.id, 'B_R_SHORT');
  assert.equal(byCode.LF.id, 'F1');
  assert.equal(byCode.RF.id, 'F2');

  // (g) deriveOfficialKit: all-black when strong contrast, otherwise best of fluo yellow / fluo pink / fluo cyan
  const kitBlueRed = deriveOfficialKit(
    { shirt: { colors: [0x2563eb] } },
    { shirt: { colors: [0xdc2626] } }
  );
  assert.equal(kitBlueRed.shirt.colors[0], 0x18181b);
  const fluoSet = new Set([0xeaff00, 0xff2d95, 0x00e5ff]);
  const kitWithBlack = deriveOfficialKit(
    { shirt: { colors: [0x18181b] } },
    { shirt: { colors: [0xdc2626] } }
  );
  assert.ok(fluoSet.has(kitWithBlack.shirt.colors[0]), `Official kit must pick fluo fallback when team wears black (got 0x${kitWithBlack.shirt.colors[0].toString(16)})`);
  const kitWithDarkGreenAndYellowSky = deriveOfficialKit(
    { shirt: { colors: [0x166534, 0xfacc15] } },
    { shirt: { colors: [0x38bdf8] } }
  );
  assert.equal(kitWithDarkGreenAndYellowSky.shirt.colors[0], 0xff2d95, 'Against dark green/yellow + sky blue, fluo pink has best contrast');
}

console.log('[PASS] Gameplay, ParamRegistry, goal physics & OffballAgent/CpuGamer/MatchRules/Tackle/Formations unit tests OK');
