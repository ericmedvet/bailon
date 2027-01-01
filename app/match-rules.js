import { Config } from './config.js';

/**
 * Canonical match-rules phases.
 * - LIVE: normal play; monitors full-ball line crossings (goal, throw-in, corner, goal kick) and fouls.
 * - STOPPAGE_DRIFT: whistle blown; ball drifts naturally for goalStoppageSec / outStoppageSec before teleporting to R1.
 * - RESTART_SETUP: ball placed at R1; all 22 players driven by OffballAgent under R4 constraints until R3 is satisfied.
 * - RESTART_READY: R3 satisfied -> ready whistle blown; restarting team's gamer controls taker locked in Sb while R4 stays active.
 */
export const MATCH_PHASES = {
  LIVE:           'LIVE',
  STOPPAGE_DRIFT: 'STOPPAGE_DRIFT',
  RESTART_SETUP:  'RESTART_SETUP',
  RESTART_READY:  'RESTART_READY'
};

export const RESTART_TYPES = {
  KICKOFF:   'KICKOFF',
  THROW_IN:  'THROW_IN',
  CORNER:    'CORNER',
  GOAL_KICK: 'GOAL_KICK',
  FREE_KICK: 'FREE_KICK',
  PENALTY:   'PENALTY'
};

const RESTART_LABELS = {
  KICKOFF:   'Kickoff',
  THROW_IN:  'Throw-In',
  CORNER:    'Corner',
  GOAL_KICK: 'Goal Kick',
  FREE_KICK: 'Free Kick',
  PENALTY:   'Penalty'
};

const KICKOFF_CIRCLE_RADIUS = 9.15;
const KICKOFF_MIN_TEAMMATE_DIST = 5.0;
const FREE_KICK_RADIUS = 9.15;
const PENALTY_ARC_RADIUS = 9.15;
const THROW_IN_RADIUS = 5.0;
const PENALTY_SPOT_DEPTH = 11.0;
const PENALTY_BOX_DEPTH = 16.5;
const PENALTY_BOX_HALF_WIDTH = 20.16;
const SIX_YARD_DEPTH = 5.5;
const SIX_YARD_HALF_WIDTH = 9.16;

function isInsidePenaltyBox(x, z, defendingTeamSide, halfL, margin = 0) {
  const boxHalfW = PENALTY_BOX_HALF_WIDTH + margin;
  const boxDepth = PENALTY_BOX_DEPTH + margin;
  if (Math.abs(z) > boxHalfW) return false;
  if (defendingTeamSide >= 0) {
    return x <= -halfL + boxDepth;
  }
  return x >= halfL - boxDepth;
}

function clampMatchVal(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Projects a candidate point (x, z) outside a circular exclusion zone centered at (cx, cz)
 * of radius `minRadius`, while keeping the projected point strictly inside the pitch bounds
 * `[-limX, limX] x [-limZ, limZ]`. If pushing radially hits a corner/sideline boundary, falls
 * back smoothly along the inward vector toward pitch center (0, 0).
 */
function projectOutsideCircleInPitch(x, z, cx, cz, minRadius, limX, limZ) {
  let px = clampMatchVal(x, -limX, limX);
  let pz = clampMatchVal(z, -limZ, limZ);
  const dx = px - cx;
  const dz = pz - cz;
  const dist = Math.hypot(dx, dz);
  if (dist >= minRadius) return { x: px, z: pz };

  // Preferred outward direction: away from circle center, or toward pitch center if coincident
  let ux, uz;
  if (dist > 1e-4) {
    ux = dx / dist;
    uz = dz / dist;
  } else {
    const inLen = Math.hypot(-cx, -cz);
    if (inLen > 1e-4) {
      ux = -cx / inLen;
      uz = -cz / inLen;
    } else {
      ux = 1;
      uz = 0;
    }
  }

  let candX = clampMatchVal(cx + ux * minRadius, -limX, limX);
  let candZ = clampMatchVal(cz + uz * minRadius, -limZ, limZ);
  if (Math.hypot(candX - cx, candZ - cz) >= minRadius - 0.05) {
    return { x: candX, z: candZ };
  }

  // Fallback: push directly inward toward pitch center (always feasible even from pitch corners)
  const inDx = -cx;
  const inDz = -cz;
  const inLen = Math.hypot(inDx, inDz);
  if (inLen > 1e-4) {
    const ix = inDx / inLen;
    const iz = inDz / inLen;
    candX = clampMatchVal(cx + ix * minRadius, -limX, limX);
    candZ = clampMatchVal(cz + iz * minRadius, -limZ, limZ);
    return { x: candX, z: candZ };
  }
  return { x: candX, z: candZ };
}

/**
 * Projects a candidate point (x, z) outside a team's penalty box (16.5 m x 40.32 m + margin).
 * `defendingTeamSide`: +1 if defending -X goal (Team A), -1 if defending +X goal (Team B).
 */
function projectOutsidePenaltyBox(x, z, defendingTeamSide, halfL, halfW, margin = 0.5) {
  const limX = halfL - 0.5;
  const limZ = halfW - 0.5;
  const px = clampMatchVal(x, -limX, limX);
  const pz = clampMatchVal(z, -limZ, limZ);

  const boxHalfW = PENALTY_BOX_HALF_WIDTH + margin;
  const boxDepth = PENALTY_BOX_DEPTH + margin;

  if (defendingTeamSide >= 0) {
    // Team A defends -X goal: box spans x in [-halfL, -halfL + boxDepth], |z| <= boxHalfW
    const frontX = -halfL + boxDepth;
    if (px < frontX && Math.abs(pz) < boxHalfW) {
      const dFront = frontX - px;
      const dTop = boxHalfW - pz;
      const dBot = pz + boxHalfW;
      if (dFront <= dTop && dFront <= dBot) {
        return { x: frontX, z: pz };
      }
      return { x: px, z: dTop <= dBot ? boxHalfW : -boxHalfW };
    }
  } else {
    // Team B defends +X goal: box spans x in [halfL - boxDepth, halfL], |z| <= boxHalfW
    const frontX = halfL - boxDepth;
    if (px > frontX && Math.abs(pz) < boxHalfW) {
      const dFront = px - frontX;
      const dTop = boxHalfW - pz;
      const dBot = pz + boxHalfW;
      if (dFront <= dTop && dFront <= dBot) {
        return { x: frontX, z: pz };
      }
      return { x: px, z: dTop <= dBot ? boxHalfW : -boxHalfW };
    }
  }
  return { x: px, z: pz };
}

/**
 * Projects a player's planned target `(rawTarget.x, rawTarget.z)` into the feasible set
 * defined by the active R4 restart constraints.
 */
export function projectTargetForR4(rawTarget, playerMeta, restartCtx) {
  const fieldLength = restartCtx.fieldLength ?? Config.fullField.length;
  const fieldWidth = restartCtx.fieldWidth ?? Config.fullField.width;
  const halfL = fieldLength * 0.5;
  const halfW = fieldWidth * 0.5;
  const limX = halfL - 0.5;
  const limZ = halfW - 0.5;

  if (playerMeta.isTaker) {
    return {
      x: restartCtx.restartPos.x,
      z: restartCtx.restartPos.z
    };
  }

  let x = clampMatchVal(rawTarget?.x ?? 0, -limX, limX);
  let z = clampMatchVal(rawTarget?.z ?? 0, -limZ, limZ);
  const isOpponent = playerMeta.teamId !== restartCtx.restartTeam;
  const rx = restartCtx.restartPos.x;
  const rz = restartCtx.restartPos.z;
  const margin = 0.40; // Extra clearance margin so settled players strictly satisfy R3/R4

  switch (restartCtx.restartType) {
    case RESTART_TYPES.KICKOFF: {
      // R3/R4: All non-takers must remain in their own half (teamSide * x <= -margin)
      if (playerMeta.teamSide >= 0) {
        x = Math.min(x, -0.5);
      } else {
        x = Math.max(x, 0.5);
      }
      // R3/R4: Defending team (not in possession at kickoff) must stay >= 9.15 m from center spot
      if (isOpponent) {
        const minR = KICKOFF_CIRCLE_RADIUS + margin;
        const d = Math.hypot(x, z);
        if (d < minR) {
          if (d > 1e-4) {
            x = (x / d) * minR;
            z = (z / d) * minR;
          } else {
            x = -playerMeta.teamSide * minR;
            z = 0;
          }
          // Re-enforce own half while keeping distance >= minR
          if (playerMeta.teamSide >= 0 && x > -0.5) {
            x = -0.5;
            const zReq = Math.sqrt(Math.max(0, minR * minR - x * x));
            z = (z >= 0 ? 1 : -1) * Math.max(Math.abs(z), zReq);
          } else if (playerMeta.teamSide < 0 && x < 0.5) {
            x = 0.5;
            const zReq = Math.sqrt(Math.max(0, minR * minR - x * x));
            z = (z >= 0 ? 1 : -1) * Math.max(Math.abs(z), zReq);
          }
          x = clampMatchVal(x, -limX, limX);
          z = clampMatchVal(z, -limZ, limZ);
        }
      }
      return { x, z };
    }

    case RESTART_TYPES.GOAL_KICK: {
      if (isOpponent) {
        const restartTeamSide = restartCtx.restartTeam === 'A' ? 1 : -1;
        return projectOutsidePenaltyBox(x, z, restartTeamSide, halfL, halfW, margin);
      }
      return { x, z };
    }

    case RESTART_TYPES.CORNER:
    case RESTART_TYPES.FREE_KICK: {
      if (isOpponent) {
        return projectOutsideCircleInPitch(x, z, rx, rz, FREE_KICK_RADIUS + margin, limX, limZ);
      }
      return { x, z };
    }

    case RESTART_TYPES.PENALTY: {
      // Defending side: +1 if Team A defends -X goal (Team B taking penalty), -1 if Team B defends +X goal (Team A taking)
      const defendingSide = restartCtx.restartTeam === 'A' ? -1 : 1;
      // Defending GK stands centered on their goal line facing the penalty taker
      if (isOpponent && playerMeta.isGk) {
        return {
          x: -defendingSide * (halfL - 0.55),
          z: 0
        };
      }
      // R3/R4: ALL other non-taker players (both teams) must stay outside the defending penalty box
      // AND at distance >= 9.15 m from the penalty spot (the regulation penalty arc).
      const penMargin = 0.50;
      const outBox = projectOutsidePenaltyBox(x, z, defendingSide, halfL, halfW, penMargin);
      let px = outBox.x;
      let pz = outBox.z;
      const minR = PENALTY_ARC_RADIUS + penMargin;
      const dx = px - rx;
      const dz = pz - rz;
      const dist = Math.hypot(dx, dz);
      if (dist < minR) {
        // Push radially outward from the penalty spot away from goal (along defendingSide toward midfield)
        const minOutX = PENALTY_BOX_DEPTH - PENALTY_SPOT_DEPTH + penMargin;
        const dirX = (dx * defendingSide >= 0.5) ? dx : (defendingSide * minOutX);
        const dirZ = dz;
        const len = Math.hypot(dirX, dirZ) || 1;
        px = clampMatchVal(rx + (dirX / len) * minR, -limX, limX);
        pz = clampMatchVal(rz + (dirZ / len) * minR, -limZ, limZ);
        // Re-ensure strictly outside front line of penalty box
        if (defendingSide >= 0) {
          px = Math.max(px, -halfL + PENALTY_BOX_DEPTH + penMargin);
        } else {
          px = Math.min(px, halfL - PENALTY_BOX_DEPTH - penMargin);
        }
      }
      return { x: px, z: pz };
    }

    case RESTART_TYPES.THROW_IN: {
      if (isOpponent) {
        return projectOutsideCircleInPitch(x, z, rx, rz, THROW_IN_RADIUS + margin, limX, limZ);
      }
      return { x, z };
    }

    default:
      return { x, z };
  }
}

/**
 * Separates projected R4 kickoff targets for all players of the same team so every pair of
 * teammates (including the kickoff taker anchored at (0, 0)) maintains at least `minDist`
 * (default 5.0 m + 0.40 m margin) while strictly preserving own-half & 9.15 m circle R4 rules.
 *
 * `entries`: array of `{ id, rawTarget: { x, z }, playerMeta }` for one team.
 * Returns a `Map<id, { x, z }>`.
 */
export function separateKickoffTeamTargets(entries, restartCtx, minDist = KICKOFF_MIN_TEAMMATE_DIST) {
  const result = new Map();
  if (!Array.isArray(entries) || entries.length === 0 || !restartCtx) return result;

  const targetSep = Math.max(1.0, minDist) + 0.40;
  const nodes = entries.map((e, idx) => {
    const p = projectTargetForR4(e.rawTarget, e.playerMeta, restartCtx);
    return {
      id: e.id,
      idx,
      playerMeta: e.playerMeta,
      fixed: Boolean(e.playerMeta?.isTaker || e.playerMeta?.isGk),
      x: p.x,
      z: p.z
    };
  });

  // Deterministic pairwise relaxation (16 passes comfortably separate 11 players in half a pitch)
  for (let iter = 0; iter < 16; iter++) {
    let anyOverlap = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        if (a.fixed && b.fixed) continue;

        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        if (d >= targetSep) continue;
        anyOverlap = true;

        if (d < 1e-4) {
          // Deterministic tie-break perpendicular to pitch axis
          const ang = ((i * 7 + j * 13) % 12) * (Math.PI / 6);
          dx = Math.cos(ang);
          dz = Math.sin(ang);
          d = 1;
        }
        const push = (targetSep - d) + 0.05;
        const ux = dx / d;
        const uz = dz / d;

        if (a.fixed) {
          b.x += ux * push;
          b.z += uz * push;
        } else if (b.fixed) {
          a.x -= ux * push;
          a.z -= uz * push;
        } else {
          a.x -= ux * push * 0.5;
          a.z -= uz * push * 0.5;
          b.x += ux * push * 0.5;
          b.z += uz * push * 0.5;
        }
      }
    }

    // Re-project every movable node back into strict R4 validity (own half & >= 9.15 m circle)
    for (const n of nodes) {
      if (n.fixed) continue;
      const proj = projectTargetForR4({ x: n.x, z: n.z }, n.playerMeta, restartCtx);
      n.x = proj.x;
      n.z = proj.z;
    }
    if (!anyOverlap) break;
  }

  for (const n of nodes) {
    result.set(n.id, { x: n.x, z: n.z });
  }
  return result;
}

/**
 * Pure-JS Match Rules Engine (zero Three.js / DOM dependencies; headless-compatible).
 * Manages match score, full-ball out-of-bounds & goal detection, foul hooks, stoppage drift,
 * restart setup (R1..R4), and ready-to-resume handoff to gamer.
 */
export class MatchRulesEngine {
  constructor({ fieldLength = Config.fullField.length, fieldWidth = Config.fullField.width } = {}) {
    this.fieldLength = fieldLength;
    this.fieldWidth = fieldWidth;
    this.reset();
  }

  reset({ fieldLength = this.fieldLength, fieldWidth = this.fieldWidth } = {}) {
    this.fieldLength = fieldLength;
    this.fieldWidth = fieldWidth;
    this.phase = MATCH_PHASES.LIVE;
    this.score = { A: 0, B: 0 };
    this.lastTouchTeam = 'A';
    this.stoppageReason = null; // 'GOAL' | 'THROW_IN' | 'CORNER' | 'GOAL_KICK' | 'FREE_KICK'
    this.stoppageTimer = 0;
    this.restartType = null;
    this.restartTeam = null;
    this.restartPos = { x: 0, z: 0 };
    this.takerId = null;
    this.liveGraceTimer = 0;
    this.foulCount = { A: 0, B: 0 };
    this.lastEventLabel = 'LIVE';
    this.pendingWhistle = null;
    this._setupElapsedSec = 0;
  }

  recordTouch(teamId) {
    if (teamId === 'A' || teamId === 'B') {
      this.lastTouchTeam = teamId;
    }
  }

  getRestartContext() {
    if (this.phase !== MATCH_PHASES.RESTART_SETUP && this.phase !== MATCH_PHASES.RESTART_READY) {
      return null;
    }
    return {
      phase: this.phase,
      restartType: this.restartType,
      restartTeam: this.restartTeam,
      restartPos: { x: this.restartPos.x, z: this.restartPos.z },
      takerId: this.takerId,
      fieldLength: this.fieldLength,
      fieldWidth: this.fieldWidth
    };
  }

  getStatusSummary() {
    const scoreStr = `BLUE ${this.score.A} – ${this.score.B} RED`;
    if (this.phase === MATCH_PHASES.LIVE) {
      return `${scoreStr} · LIVE`;
    }
    const rLabel = RESTART_LABELS[this.restartType] || this.stoppageReason || '';
    const teamLbl = this.restartTeam === 'A' ? 'Blue' : this.restartTeam === 'B' ? 'Red' : '';
    if (this.phase === MATCH_PHASES.STOPPAGE_DRIFT) {
      const lead = this.stoppageReason === 'GOAL' ? 'GOAL!' : rLabel.toUpperCase();
      return `${scoreStr} · ${lead} (${this.stoppageTimer.toFixed(1)}s)`;
    }
    if (this.phase === MATCH_PHASES.RESTART_SETUP) {
      return `${scoreStr} · ${rLabel} (${teamLbl}) — Setup`;
    }
    return `${scoreStr} · ${rLabel} (${teamLbl}) — Ready`;
  }

  /**
   * Checks whether a single player's ACTUAL position currently violates an R3 constraint
   * (used during RESTART_SETUP to flag urgent=true on players who must rush back into position).
   */
  isPlayerViolatingR3(player, allPlayers = null) {
    if (this.phase !== MATCH_PHASES.RESTART_SETUP) return false;
    if (player.id === this.takerId) return false;

    if (this.restartType === RESTART_TYPES.KICKOFF) {
      // Own half check
      if (player.teamSide * player.x > 0.20) return true;
      // Defending team outside 9.15 m center circle
      if (player.teamId !== this.restartTeam) {
        if (Math.hypot(player.x, player.z) < KICKOFF_CIRCLE_RADIUS - 0.25) return true;
      }
      // Same-team minimum 5 m spacing check
      if (Array.isArray(allPlayers)) {
        const minPair = KICKOFF_MIN_TEAMMATE_DIST - 0.25;
        for (const other of allPlayers) {
          if (!other || other.id === player.id || other.teamId !== player.teamId) continue;
          if (Math.hypot(player.x - other.x, player.z - other.z) < minPair) return true;
        }
      }
      return false;
    }

    if (this.restartType === RESTART_TYPES.PENALTY) {
      // Defending goalkeeper stays on their goal line; all other non-takers must be outside
      // the defending penalty box AND >= 9.15 m from the penalty spot.
      if (player.isGk && player.teamId !== this.restartTeam) return false;
      const halfL = this.fieldLength * 0.5;
      const defendingSide = this.restartTeam === 'A' ? -1 : 1;
      if (isInsidePenaltyBox(player.x, player.z, defendingSide, halfL, -0.20)) return true;
      if (Math.hypot(player.x - this.restartPos.x, player.z - this.restartPos.z) < PENALTY_ARC_RADIUS - 0.25) {
        return true;
      }
      return false;
    }

    return false;
  }

  /**
   * Evaluates whether ALL R3 resumption constraints are satisfied
   * (including optional Referee arrival at their restart target, with a 12 s anti-deadlock cap).
   */
  checkR3Satisfied(players, referee = null) {
    if (this.phase !== MATCH_PHASES.RESTART_SETUP) return false;
    const taker = players.find((p) => p.id === this.takerId);
    if (!taker) return false;

    const distTaker = Math.hypot(taker.x - this.restartPos.x, taker.z - this.restartPos.z);
    const takerReady =
      taker.hasBall &&
      taker.currentPose === 'standingBall' &&
      !taker.isTransitioning &&
      distTaker <= 1.25;
    if (!takerReady) return false;

    if (referee && !referee.atTarget && this._setupElapsedSec < 12.0) {
      return false;
    }

    if (this.restartType === RESTART_TYPES.KICKOFF) {
      const minPair = KICKOFF_MIN_TEAMMATE_DIST - 0.25;
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (p.id !== this.takerId) {
          if (p.teamSide * p.x > 0.20) return false;
          if (p.teamId !== this.restartTeam) {
            if (Math.hypot(p.x, p.z) < KICKOFF_CIRCLE_RADIUS - 0.25) return false;
          }
        }
        // Same-team minimum 5 m spacing on kickoff (relaxed after 12 s cap above)
        if (this._setupElapsedSec < 12.0) {
          for (let j = i + 1; j < players.length; j++) {
            const q = players[j];
            if (q.teamId !== p.teamId) continue;
            if (Math.hypot(p.x - q.x, p.z - q.z) < minPair) return false;
          }
        }
      }
    } else if (this.restartType === RESTART_TYPES.PENALTY) {
      const halfL = this.fieldLength * 0.5;
      const defendingSide = this.restartTeam === 'A' ? -1 : 1;
      for (const p of players) {
        if (p.id === this.takerId) continue;
        if (p.isGk && p.teamId !== this.restartTeam) continue;
        if (isInsidePenaltyBox(p.x, p.z, defendingSide, halfL, -0.20)) return false;
        if (Math.hypot(p.x - this.restartPos.x, p.z - this.restartPos.z) < PENALTY_ARC_RADIUS - 0.25) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Stops play cleanly on a foul and awards either a PENALTY (if inside the offending team's
   * penalty box, placed at the 11 m penalty spot) or a FREE_KICK at `spot`.
   * Optional `whistleDelaySec` introduces a realistic fractional-second referee reaction delay.
   */
  triggerFoul(spot, fouledTeam, { whistleDelaySec = 0 } = {}) {
    if (this.phase !== MATCH_PHASES.LIVE) return null;
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    const offendingTeam = fouledTeam === 'A' ? 'B' : 'A';
    const offendingSide = offendingTeam === 'A' ? 1 : -1;
    this.foulCount[offendingTeam] = (this.foulCount[offendingTeam] || 0) + 1;
    const stopDur = Math.max(0.2, Config.matchRules?.outStoppageSec ?? 2.5);

    const sx = clampMatchVal(spot?.x ?? 0, -halfL + 0.5, halfL - 0.5);
    const sz = clampMatchVal(spot?.z ?? 0, -halfW + 0.5, halfW - 0.5);

    const ev = isInsidePenaltyBox(sx, sz, offendingSide, halfL, 0)
      ? this.#enterStoppage({
          reason: 'PENALTY',
          restartType: RESTART_TYPES.PENALTY,
          restartTeam: fouledTeam,
          restartPos: {
            x: -offendingSide * (halfL - PENALTY_SPOT_DEPTH),
            z: 0
          },
          durationSec: stopDur
        })
      : this.#enterStoppage({
          reason: 'FREE_KICK',
          restartType: RESTART_TYPES.FREE_KICK,
          restartTeam: fouledTeam,
          restartPos: {
            x: clampMatchVal(sx, -halfL + 1.0, halfL - 1.0),
            z: clampMatchVal(sz, -halfW + 1.0, halfW - 1.0)
          },
          durationSec: stopDur
        });

    if (whistleDelaySec > 0 && ev?.whistle) {
      this.pendingWhistle = { remaining: whistleDelaySec, whistle: ev.whistle };
      return { whistle: null, delayedWhistle: ev.whistle };
    }
    return ev;
  }

  /**
   * Starts a fresh kickoff immediately at center (e.g. match start / reset).
   */
  startKickoff(restartTeam = 'A', players = []) {
    this.phase = MATCH_PHASES.RESTART_SETUP;
    this.stoppageReason = 'KICKOFF';
    this.stoppageTimer = 0;
    this._setupElapsedSec = 0;
    this.pendingWhistle = null;
    this.restartType = RESTART_TYPES.KICKOFF;
    this.restartTeam = restartTeam;
    this.restartPos = { x: 0, z: 0 };
    this.takerId = this.#selectTaker(players, restartTeam, RESTART_TYPES.KICKOFF, this.restartPos);
    this.liveGraceTimer = 0;
    return {
      phase: this.phase,
      teleportBallTo: { x: 0, z: 0 },
      takerId: this.takerId,
      whistle: null
    };
  }

  /**
   * Advances the match rules state machine by `dt`.
   */
  step(dt, { ballPos, ballMode = 'free', ballCarrierTeam = null, players = [], referee = null }) {
    const safeDt = Math.max(0, dt || 0);
    const out = {
      phase: this.phase,
      whistle: null,
      teleportBallTo: null,
      assignTakerBall: null,
      resumedLive: false
    };

    if (this.pendingWhistle) {
      this.pendingWhistle.remaining -= safeDt;
      if (this.pendingWhistle.remaining <= 0) {
        out.whistle = this.pendingWhistle.whistle;
        this.pendingWhistle = null;
      }
    }

    if (ballCarrierTeam === 'A' || ballCarrierTeam === 'B') {
      this.lastTouchTeam = ballCarrierTeam;
    }

    // -------------------------------------------------------------------------
    // 1. LIVE: check full ball crossings (Goal, Endline -> Corner/GoalKick, Sideline -> Throw-In)
    // -------------------------------------------------------------------------
    if (this.phase === MATCH_PHASES.LIVE) {
      if (this.liveGraceTimer > 0) {
        this.liveGraceTimer = Math.max(0, this.liveGraceTimer - safeDt);
      }
      if (!ballPos) return out;

      const halfL = this.fieldLength * 0.5;
      const halfW = this.fieldWidth * 0.5;
      const r = Config.ball?.radius ?? 0.11;
      const halfGoalW = (Config.goals?.innerWidth ?? 7.32) * 0.5;
      const goalH = Config.goals?.innerHeight ?? 2.44;
      const bx = ballPos.x || 0;
      const by = ballPos.y ?? r;
      const bz = ballPos.z || 0;

      const goalStopSec = Math.max(0.2, Config.matchRules?.goalStoppageSec ?? 5.0);
      const outStopSec = Math.max(0.2, Config.matchRules?.outStoppageSec ?? 2.5);

      // (a) Endline / Goal-line full crossing: |x| > halfL + r
      if (Math.abs(bx) > halfL + r) {
        const isGoal = Math.abs(bz) < halfGoalW && by < goalH;
        if (isGoal) {
          const scoredBy = bx > 0 ? 'A' : 'B';
          const concededBy = bx > 0 ? 'B' : 'A';
          this.score[scoredBy] += 1;
          const ev = this.#enterStoppage({
            reason: 'GOAL',
            restartType: RESTART_TYPES.KICKOFF,
            restartTeam: concededBy,
            restartPos: { x: 0, z: 0 },
            durationSec: goalStopSec
          });
          out.phase = this.phase;
          out.whistle = ev.whistle;
          return out;
        }

        // Not a goal -> Corner vs Goal Kick based on lastTouchTeam (skip during tiny corner launch grace)
        if (this.liveGraceTimer <= 0) {
          const defendingTeam = bx > 0 ? 'B' : 'A';
          const lastTouch = this.lastTouchTeam || defendingTeam;
          if (lastTouch === defendingTeam) {
            const attackingTeam = defendingTeam === 'A' ? 'B' : 'A';
            const cornerX = Math.sign(bx) * (halfL - 0.14);
            const cornerZ = (bz >= 0 ? 1 : -1) * (halfW - 0.14);
            const ev = this.#enterStoppage({
              reason: 'CORNER',
              restartType: RESTART_TYPES.CORNER,
              restartTeam: attackingTeam,
              restartPos: { x: cornerX, z: cornerZ },
              durationSec: outStopSec
            });
            out.phase = this.phase;
            out.whistle = ev.whistle;
            return out;
          } else {
            const gkX = Math.sign(bx) * (halfL - SIX_YARD_DEPTH);
            const gkZ = clampMatchVal(bz, -SIX_YARD_HALF_WIDTH, SIX_YARD_HALF_WIDTH);
            const ev = this.#enterStoppage({
              reason: 'GOAL_KICK',
              restartType: RESTART_TYPES.GOAL_KICK,
              restartTeam: defendingTeam,
              restartPos: { x: gkX, z: gkZ },
              durationSec: outStopSec
            });
            out.phase = this.phase;
            out.whistle = ev.whistle;
            return out;
          }
        }
      }

      // (b) Sideline full crossing: |z| > halfW + r
      if (Math.abs(bz) > halfW + r && this.liveGraceTimer <= 0) {
        const lastTouch = this.lastTouchTeam || 'A';
        const restartTeam = lastTouch === 'A' ? 'B' : 'A';
        const throwX = clampMatchVal(bx, -halfL + 0.5, halfL - 0.5);
        // Place dead-center on the 14cm white touchline (centerline at halfW - 0.07)
        const throwZ = Math.sign(bz) * (halfW - 0.07);
        const ev = this.#enterStoppage({
          reason: 'THROW_IN',
          restartType: RESTART_TYPES.THROW_IN,
          restartTeam,
          restartPos: { x: throwX, z: throwZ },
          durationSec: outStopSec
        });
        out.phase = this.phase;
        out.whistle = ev.whistle;
        return out;
      }

      return out;
    }

    // -------------------------------------------------------------------------
    // 2. STOPPAGE_DRIFT: wait for stoppage timer, then teleport ball to R1 & pick taker
    // -------------------------------------------------------------------------
    if (this.phase === MATCH_PHASES.STOPPAGE_DRIFT) {
      this.stoppageTimer -= safeDt;
      if (this.stoppageTimer <= 0) {
        this.stoppageTimer = 0;
        this._setupElapsedSec = 0;
        this.phase = MATCH_PHASES.RESTART_SETUP;
        this.takerId = this.#selectTaker(players, this.restartTeam, this.restartType, this.restartPos);
        out.phase = this.phase;
        out.teleportBallTo = { x: this.restartPos.x, z: this.restartPos.z };
      }
      return out;
    }

    // -------------------------------------------------------------------------
    // 3. RESTART_SETUP: wait for taker to arrive on R1 & take Sb, and for all R3 constraints
    // -------------------------------------------------------------------------
    if (this.phase === MATCH_PHASES.RESTART_SETUP) {
      this._setupElapsedSec += safeDt;
      if (!this.takerId || !players.some((p) => p.id === this.takerId)) {
        this.takerId = this.#selectTaker(players, this.restartTeam, this.restartType, this.restartPos);
      }

      const taker = players.find((p) => p.id === this.takerId);
      if (taker && !taker.hasBall) {
        const distTaker = Math.hypot(taker.x - this.restartPos.x, taker.z - this.restartPos.z);
        // Must strictly exceed OffballAgentMover's arriveResumeRadius (0.95 m) so a stopped taker can never deadlock!
        if (distTaker <= 1.08) {
          out.assignTakerBall = taker.id;
        }
      }

      if (this.checkR3Satisfied(players, referee)) {
        this.phase = MATCH_PHASES.RESTART_READY;
        out.phase = this.phase;
        out.whistle = { kind: 'ready', reason: this.restartType };
      }
      return out;
    }

    // -------------------------------------------------------------------------
    // 4. RESTART_READY: taker is controlled by gamer in locked Sb; resumes LIVE on kick release!
    // -------------------------------------------------------------------------
    if (this.phase === MATCH_PHASES.RESTART_READY) {
      if (ballMode === 'free') {
        this.phase = MATCH_PHASES.LIVE;
        this.liveGraceTimer = (
          this.restartType === RESTART_TYPES.THROW_IN ||
          this.restartType === RESTART_TYPES.CORNER
        ) ? 0.25 : 0.0;
        this.lastTouchTeam = this.restartTeam || this.lastTouchTeam;
        this.takerId = null;
        this.stoppageReason = null;
        out.phase = this.phase;
        out.resumedLive = true;
      }
      return out;
    }

    return out;
  }

  #enterStoppage({ reason, restartType, restartTeam, restartPos, durationSec }) {
    this.phase = MATCH_PHASES.STOPPAGE_DRIFT;
    this.stoppageReason = reason;
    this.stoppageTimer = durationSec;
    this.restartType = restartType;
    this.restartTeam = restartTeam;
    this.restartPos = { x: restartPos.x, z: restartPos.z };
    this.takerId = null;
    this.lastEventLabel = reason;
    return {
      whistle: { kind: 'stoppage', reason }
    };
  }

  #selectTaker(players, teamId, restartType, restartPos) {
    const teamPlayers = players.filter((p) => p.teamId === teamId);
    if (teamPlayers.length === 0) return null;

    if (restartType === RESTART_TYPES.GOAL_KICK) {
      const gk = teamPlayers.find((p) => p.isGk);
      if (gk) return gk.id;
    }

    const outfield = teamPlayers.filter((p) => !p.isGk);
    const pool = outfield.length > 0 ? outfield : teamPlayers;
    let best = pool[0];
    let bestDist = Infinity;
    for (const p of pool) {
      const d = Math.hypot(p.x - restartPos.x, p.z - restartPos.z);
      if (d < bestDist - 1e-6) {
        bestDist = d;
        best = p;
      }
    }
    return best ? best.id : null;
  }
}
