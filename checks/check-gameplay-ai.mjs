import assert from 'node:assert/strict';
import { Config } from '../app/config.js';
import { ParamRegistry, CONFIGURABLE_PARAMS } from '../app/params.js';
import { resolveBallGoalCollisions } from '../app/collisions.js';
import { OffballAgentPlanner, OffballAgentMover } from '../app/offball-agent.js';
import { getActiveMaxTurnRate, PlayerController } from '../app/player.js';
import { DynamicPoseController } from '../app/poses.js';

const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
const halfL = 52.5;
const halfW = 34.0;

// 1. ParamRegistry integrity & live apply/reset
{
  const reg = new ParamRegistry();
  assert.ok(CONFIGURABLE_PARAMS.length >= 72, `Expected >= 72 params, got ${CONFIGURABLE_PARAMS.length}`);
  const ids = new Set();
  for (const p of CONFIGURABLE_PARAMS) {
    assert.ok(!ids.has(p.id), `Duplicate param id: ${p.id}`);
    ids.add(p.id);
    assert.equal(reg.get(p.id), p.default, `Initial value must equal default for ${p.id}`);
  }
  reg.set('offballAgent.markZoneFraction', 45);
  assert.equal(Config.offballAgent.markZoneFraction, 0.45);
  reg.set('offballAgent.laneMinAngleDeg', 35);
  assert.equal(Config.offballAgent.laneMinAngleDeg, 35);
  reg.set('visual.tvWideFov', 38);
  reg.set('visual.tvNarrowFov', 20);
  reg.set('visual.tvLeadTime', 0.80);
  assert.equal(Config.visual.tvWideFov, 38);
  assert.equal(Config.visual.tvNarrowFov, 20);
  assert.equal(Config.visual.tvLeadTime, 0.80);
  reg.resetAll();
  assert.equal(Config.offballAgent.markZoneFraction, 0.30);
  assert.equal(Config.offballAgent.laneMinAngleDeg, 25);
  assert.equal(Config.visual.tvWideFov, 34);
  assert.equal(Config.visual.tvNarrowFov, 22);
  assert.equal(Config.visual.tvLeadTime, 0.55);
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

  // Offensive L (Passing Lane): concentric rings (5m / 9m / 12m) + exact angular bisector (Option 1)
  const pLane = new OffballAgentPlanner();
  const pLane2 = new OffballAgentPlanner();
  const pLane3 = new OffballAgentPlanner();
  const savedLaneN = Config.offballAgent.laneSupportCount;
  Config.offballAgent.laneSupportCount = 3;
  const offTeammates = [
    { id: 'CAR', posNorm: { u: 0.0, v: 0.0 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'TM1', posNorm: { u: 3.0 / halfL,  v: 0.0 }, isGk: false, sprintSpeed: 5.25 }, // rank 1 -> 5m ring
    { id: 'TM2', posNorm: { u: 0.0, v: 14.0 / halfW }, isGk: false, sprintSpeed: 5.25 }, // rank 2 -> 9m ring
    { id: 'TM3', posNorm: { u: -18.0 / halfL, v: 0.0 }, isGk: false, sprintSpeed: 5.25 } // rank 3 -> 12m ring
  ];
  // Two opponents at +30 deg and -30 deg around C -> exact bisector between them is 0 deg (halfGap = 30 deg >= 25 deg!)
  const deg30 = Math.PI / 6;
  const offOpps = [
    { id: 'O1', posNorm: { u: (4.0 * Math.cos(deg30)) / halfL,  v: (4.0 * Math.sin(deg30)) / halfW },  speed: 0, isGk: false },
    { id: 'O2', posNorm: { u: (4.0 * Math.cos(-deg30)) / halfL, v: (4.0 * Math.sin(-deg30)) / halfW }, speed: 0, isGk: false }
  ];
  const obsLane = {
    ballNorm: { u: 0, v: 0 }, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: { u: 0, v: 0 },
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
  const r1 = Math.hypot(planL.targetNorm.u * halfL, planL.targetNorm.v * halfW);
  const r2 = Math.hypot(planL2.targetNorm.u * halfL, planL2.targetNorm.v * halfW);
  const r3 = Math.hypot(planL3.targetNorm.u * halfL, planL3.targetNorm.v * halfW);
  assert.ok(Math.abs(r1 - 5.0) < 0.05, `Rank 1 must sit on 5m ring, got ${r1}`);
  assert.ok(Math.abs(r2 - 9.0) < 0.05, `Rank 2 must sit on 9m ring, got ${r2}`);
  assert.ok(Math.abs(r3 - 12.0) < 0.05, `Rank 3 must sit on 12m ring, got ${r3}`);
  // TM1 at 0 deg between +30 deg and -30 deg must land on exact 0 deg bisector (qv ~ 0, qu ~ +5m)
  assert.ok(Math.abs(planL.targetNorm.u * halfL - 5.0) < 0.05 && Math.abs(planL.targetNorm.v * halfW) < 0.05,
    'Rank 1 must pick exact 0 deg bisector between +/-30 deg opponents');

  // If opponents narrow to +/-15 deg (halfGap = 15 deg < 25 deg), TM1 must swing out to the wider open bisector!
  const deg15 = Math.PI / 12;
  const planLNarrow = pLane.observeAndPlan({
    ...obsLane, roleCode: 'RCM', selfId: 'TM1',
    opponents: [
      { id: 'O1', posNorm: { u: (4.0 * Math.cos(deg15)) / halfL,  v: (4.0 * Math.sin(deg15)) / halfW },  speed: 0, isGk: false },
      { id: 'O2', posNorm: { u: (4.0 * Math.cos(-deg15)) / halfL, v: (4.0 * Math.sin(-deg15)) / halfW }, speed: 0, isGk: false }
    ]
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'L');
  assert.ok(planLNarrow.targetNorm.u * halfL < 0,
    'When forward gap is narrower than laneMinAngleDeg (15 < 25), TM1 must choose the wide open bisector');

  // Direct L -> R on pass release toward TM1
  const planR = pLane.observeAndPlan({
    ballNorm: { u: 0.5 / halfL, v: 0 }, ballVelNorm: { u: 12.0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'TM1',
    teammates: offTeammates, opponents: offOpps
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'R');
  assert.equal(planR.urgent, true);

  // State F (Free / Get Open): priority R ~ L > F > T
  const pFree = new OffballAgentPlanner();
  // Carrier back in own half with 2 closer teammates taking L -> LF is rank 3 (eligible for F, not L)
  const ballBack = { u: -0.40, v: 0.0 };
  // Compute LF natural target in 4-4-2 when possessing at ballBack = (-0.40, 0)
  pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF',
    teammates: [
      { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'LF',  posNorm: { u: 0.30, v: -0.2 }, isGk: false, sprintSpeed: 5.25 }
    ],
    opponents: []
  }, fieldOpts);
  const lfTactic = pFree.observeAndPlan({
    ballNorm: ballBack, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: ballBack,
    formationId: '4-4-2', roleCode: 'LF', isGk: false, selfId: 'LF',
    teammates: [
      { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
      { id: 'LF',  posNorm: { u: 0.30, v: -0.2 }, isGk: false, sprintSpeed: 5.25 }
    ],
    opponents: []
  }, fieldOpts).targetNorm;

  const freeTeammates = [
    { id: 'CAR', posNorm: ballBack, isGk: false, sprintSpeed: 5.25 },
    { id: 'CM1', posNorm: { u: -0.30, v: -0.1 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'CM2', posNorm: { u: -0.30, v:  0.1 }, isGk: false, sprintSpeed: 5.25 },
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

// 4. OffballAgentMover urgency & 45 deg anti-orbiting sprint gate
{
  const mover = new OffballAgentMover();
  const selfNorm = { u: 0, v: 0 };
  const targetClose = { u: 1.5 / halfL, v: 0 }; // 1.5m (< 2.0m sprint threshold) along +u (heading = pi/2)

  // Aligned (0 deg error): urgent=false -> walk; urgent=true -> sprint
  const aWalk = mover.observeAndMove({ targetNorm: targetClose, urgent: false, selfNorm, selfHeadingNorm: Math.PI * 0.5 }, fieldOpts);
  assert.equal(aWalk.sprint, false);
  const aSprint = mover.observeAndMove({ targetNorm: targetClose, urgent: true, selfNorm, selfHeadingNorm: Math.PI * 0.5 }, fieldOpts);
  assert.equal(aSprint.sprint, true);

  // Orthogonal (90 deg error > 45 deg): even with urgent=true, must walk while turning
  const aTurn = mover.observeAndMove({ targetNorm: targetClose, urgent: true, selfNorm, selfHeadingNorm: 0 }, fieldOpts);
  assert.equal(aTurn.sprint, false);
}

// 5. Per-pose & per-transition hard heading maxTurnRate caps (0 on GF/GB in/out, 0.8 on kicks, Infinity elsewhere)
{
  const ctrl = new DynamicPoseController('standing');
  assert.equal(getActiveMaxTurnRate(ctrl), Infinity, 'Standing must be unrestricted');

  ctrl.requestPose('groundFront');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'S -> GF must forbid turning (0)');

  ctrl.reset('groundFront');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GF must forbid turning (0)');
  ctrl.requestPose('running');
  assert.equal(getActiveMaxTurnRate(ctrl), 0, 'GF -> R stand-up must forbid turning (0)');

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

console.log('[PASS] Gameplay, ParamRegistry, goal physics & OffballAgent AI unit tests OK');
