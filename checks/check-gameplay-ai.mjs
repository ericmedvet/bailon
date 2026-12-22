import assert from 'node:assert/strict';
import { Config } from '../app/config.js';
import { ParamRegistry, CONFIGURABLE_PARAMS } from '../app/params.js';
import { resolveBallGoalCollisions } from '../app/collisions.js';
import { OffballAgentPlanner, OffballAgentMover } from '../app/offball-agent.js';

const fieldOpts = { fieldLength: 105, fieldWidth: 68 };
const halfL = 52.5;
const halfW = 34.0;

// 1. ParamRegistry integrity & live apply/reset
{
  const reg = new ParamRegistry();
  assert.ok(CONFIGURABLE_PARAMS.length >= 65, `Expected >= 65 params, got ${CONFIGURABLE_PARAMS.length}`);
  const ids = new Set();
  for (const p of CONFIGURABLE_PARAMS) {
    assert.ok(!ids.has(p.id), `Duplicate param id: ${p.id}`);
    ids.add(p.id);
    assert.equal(reg.get(p.id), p.default, `Initial value must equal default for ${p.id}`);
  }
  reg.set('offballAgent.markZoneFraction', 45);
  assert.equal(Config.offballAgent.markZoneFraction, 0.45);
  reg.set('offballAgent.laneClearanceDistance', 5.0);
  assert.equal(Config.offballAgent.laneClearanceDistance, 5.0);
  reg.resetAll();
  assert.equal(Config.offballAgent.markZoneFraction, 0.30);
  assert.equal(Config.offballAgent.laneClearanceDistance, 3.5);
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

  // Offensive L (Passing Lane) with segment clearance around blocking opponent
  const pLane = new OffballAgentPlanner();
  const offTeammates = [
    { id: 'CAR', posNorm: { u: 0.0, v: 0.0 }, isGk: false, sprintSpeed: 5.25 },
    { id: 'TM1', posNorm: { u: 10.0 / halfL, v: 0.0 }, isGk: false, sprintSpeed: 5.25 }
  ];
  const offOpps = [{ id: 'O1', posNorm: { u: 5.0 / halfL, v: 0.0 }, isGk: false }];
  const planL = pLane.observeAndPlan({
    ballNorm: { u: 0, v: 0 }, ballVelNorm: { u: 0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: { u: 0, v: 0 },
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'TM1',
    teammates: offTeammates, opponents: offOpps
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'L');
  assert.equal(planL.urgent, false);
  assert.ok(Math.abs(planL.targetNorm.v * halfW) > 3.0);

  // Direct L -> R on pass release toward TM1
  const planR = pLane.observeAndPlan({
    ballNorm: { u: 0.5 / halfL, v: 0 }, ballVelNorm: { u: 12.0, v: 0 },
    hasTeamPossession: true, ballCarrierNorm: null,
    formationId: '4-4-2', roleCode: 'RCM', isGk: false, selfId: 'TM1',
    teammates: offTeammates, opponents: offOpps
  }, fieldOpts);
  assert.equal(pLane.stateCode, 'R');
  assert.equal(planR.urgent, true);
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

console.log('[PASS] Gameplay, ParamRegistry, goal physics & OffballAgent AI unit tests OK');
