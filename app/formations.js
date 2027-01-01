import { Config } from './config.js';
import { smoothstep } from './math.js';

/**
 * Tactical formations and normalized positioning laws.
 *
 * Normalized team-relative pitch coordinates (u, v) in [-1, 1]^2:
 *   - u = -1: own goal line;    u = +1: opponent goal line
 *   - v = -1: team left flank;  v = +1: team right flank
 *
 * World transform for a team attacking along `side` (+1 toward +X, -1 toward -X):
 *   x = side * u * (fieldLength / 2)
 *   z = side * v * (fieldWidth  / 2)
 *
 * Generic elastic shape rules applied across all formations (outfield roles):
 *   1. Out of possession: narrower lateral block + nonlinear pull toward the ball
 *      that increases with distance from the ball (far-side players tuck in most).
 *   2. In possession: wider lateral spread; when the ball enters either outer 33%
 *      flank band (|bv| >= 1/3), opposite-flank players stretch wider toward the far
 *      touchline while nearby players step closer to offer passing support.
 */

function clampFormationCoord(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export const FORMATIONS = {
  '4-4-2': {
    id: '4-4-2',
    label: '4-4-2',
    description: 'Classic 4-4-2 with wide full-backs (LB/RB), wide midfielders (LM/RM), and split left/right strikers (LF/RF).',
    roles: [
      {
        code: 'GK',
        name: 'Goalkeeper',
        line: 'gk',
        corridor: { uMin: -0.99, uMax: -0.895, vMin: -0.26, vMax: 0.26 },
        attack:  { u: -0.91, v: 0.00 },
        defense: { u: -0.96, v: 0.00 },
        ballShift: { ku: 0.04, kv: 0.22 }
      },
      {
        code: 'LB',
        name: 'Left Back',
        line: 'def',
        corridor: { uMin: -0.82, uMax: 0.26, vMin: -0.96, vMax: -0.22 },
        attack:  { u: -0.16, v: -0.82 },
        defense: { u: -0.54, v: -0.72 },
        ballShift: { ku: 0.34, kv: 0.24 }
      },
      {
        code: 'LCB',
        name: 'Left Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.06, vMin: -0.58, vMax: 0.20 },
        attack:  { u: -0.28, v: -0.26 },
        defense: { u: -0.62, v: -0.22 },
        ballShift: { ku: 0.32, kv: 0.26 }
      },
      {
        code: 'RCB',
        name: 'Right Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.06, vMin: -0.20, vMax: 0.58 },
        attack:  { u: -0.28, v: 0.26 },
        defense: { u: -0.62, v: 0.22 },
        ballShift: { ku: 0.32, kv: 0.26 }
      },
      {
        code: 'RB',
        name: 'Right Back',
        line: 'def',
        corridor: { uMin: -0.82, uMax: 0.26, vMin: 0.22, vMax: 0.96 },
        attack:  { u: -0.16, v: 0.82 },
        defense: { u: -0.54, v: 0.72 },
        ballShift: { ku: 0.34, kv: 0.24 }
      },
      {
        code: 'LM',
        name: 'Left Midfielder',
        line: 'mid',
        corridor: { uMin: -0.54, uMax: 0.84, vMin: -0.96, vMax: -0.18 },
        attack:  { u: 0.32, v: -0.84 },
        defense: { u: -0.12, v: -0.70 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LCM',
        name: 'Left Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.62, uMax: 0.58, vMin: -0.65, vMax: 0.26 },
        attack:  { u: 0.14, v: -0.26 },
        defense: { u: -0.22, v: -0.22 },
        ballShift: { ku: 0.36, kv: 0.28 }
      },
      {
        code: 'RCM',
        name: 'Right Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.62, uMax: 0.58, vMin: -0.26, vMax: 0.65 },
        attack:  { u: 0.14, v: 0.26 },
        defense: { u: -0.22, v: 0.22 },
        ballShift: { ku: 0.36, kv: 0.28 }
      },
      {
        code: 'RM',
        name: 'Right Midfielder',
        line: 'mid',
        corridor: { uMin: -0.54, uMax: 0.84, vMin: 0.18, vMax: 0.96 },
        attack:  { u: 0.32, v: 0.84 },
        defense: { u: -0.12, v: 0.70 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LF',
        name: 'Left Forward',
        line: 'fwd',
        corridor: { uMin: -0.14, uMax: 0.92, vMin: -0.78, vMax: 0.14 },
        attack:  { u: 0.62, v: -0.32 },
        defense: { u: 0.14, v: -0.24 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'RF',
        name: 'Right Forward',
        line: 'fwd',
        corridor: { uMin: -0.14, uMax: 0.92, vMin: -0.14, vMax: 0.78 },
        attack:  { u: 0.62, v: 0.32 },
        defense: { u: 0.14, v: 0.24 },
        ballShift: { ku: 0.32, kv: 0.24 }
      }
    ]
  },
  '3-5-2': {
    id: '3-5-2',
    label: '3-5-2',
    description: 'Three center-backs (LCB/CB/RCB), two full-flank wing-backs (LWB/RWB), holding CDM + two central midfielders (LCM/RCM), and split strikers (LF/RF).',
    roles: [
      {
        code: 'GK',
        name: 'Goalkeeper',
        line: 'gk',
        corridor: { uMin: -0.99, uMax: -0.895, vMin: -0.26, vMax: 0.26 },
        attack:  { u: -0.91, v: 0.00 },
        defense: { u: -0.96, v: 0.00 },
        ballShift: { ku: 0.04, kv: 0.22 }
      },
      {
        code: 'LCB',
        name: 'Left Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.12, vMin: -0.78, vMax: -0.02 },
        attack:  { u: -0.28, v: -0.44 },
        defense: { u: -0.62, v: -0.38 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'CB',
        name: 'Center Back',
        line: 'def',
        corridor: { uMin: -0.88, uMax: 0.02, vMin: -0.36, vMax: 0.36 },
        attack:  { u: -0.36, v: 0.00 },
        defense: { u: -0.68, v: 0.00 },
        ballShift: { ku: 0.30, kv: 0.26 }
      },
      {
        code: 'RCB',
        name: 'Right Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.12, vMin: 0.02, vMax: 0.78 },
        attack:  { u: -0.28, v: 0.44 },
        defense: { u: -0.62, v: 0.38 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'LWB',
        name: 'Left Wing-Back',
        line: 'mid',
        corridor: { uMin: -0.76, uMax: 0.78, vMin: -0.96, vMax: -0.22 },
        attack:  { u: 0.24, v: -0.86 },
        defense: { u: -0.42, v: -0.74 },
        ballShift: { ku: 0.38, kv: 0.22 }
      },
      {
        code: 'LCM',
        name: 'Left Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.58, uMax: 0.66, vMin: -0.70, vMax: 0.18 },
        attack:  { u: 0.22, v: -0.32 },
        defense: { u: -0.18, v: -0.28 },
        ballShift: { ku: 0.36, kv: 0.26 }
      },
      {
        code: 'CDM',
        name: 'Central Defensive Midfielder',
        line: 'mid',
        corridor: { uMin: -0.66, uMax: 0.38, vMin: -0.42, vMax: 0.42 },
        attack:  { u: -0.02, v: 0.00 },
        defense: { u: -0.34, v: 0.00 },
        ballShift: { ku: 0.34, kv: 0.28 }
      },
      {
        code: 'RCM',
        name: 'Right Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.58, uMax: 0.66, vMin: -0.18, vMax: 0.70 },
        attack:  { u: 0.22, v: 0.32 },
        defense: { u: -0.18, v: 0.28 },
        ballShift: { ku: 0.36, kv: 0.26 }
      },
      {
        code: 'RWB',
        name: 'Right Wing-Back',
        line: 'mid',
        corridor: { uMin: -0.76, uMax: 0.78, vMin: 0.22, vMax: 0.96 },
        attack:  { u: 0.24, v: 0.86 },
        defense: { u: -0.42, v: 0.74 },
        ballShift: { ku: 0.38, kv: 0.22 }
      },
      {
        code: 'LF',
        name: 'Left Forward',
        line: 'fwd',
        corridor: { uMin: -0.12, uMax: 0.92, vMin: -0.76, vMax: 0.14 },
        attack:  { u: 0.64, v: -0.30 },
        defense: { u: 0.14, v: -0.24 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'RF',
        name: 'Right Forward',
        line: 'fwd',
        corridor: { uMin: -0.12, uMax: 0.92, vMin: -0.14, vMax: 0.76 },
        attack:  { u: 0.64, v: 0.30 },
        defense: { u: 0.14, v: 0.24 },
        ballShift: { ku: 0.32, kv: 0.24 }
      }
    ]
  },
  '3-4-3': {
    id: '3-4-3',
    label: '3-4-3',
    description: 'Three center-backs (LCB/CB/RCB), four midfielders (LM/LCM/RCM/RM), and a wide front three (LW/CF/RW).',
    roles: [
      {
        code: 'GK',
        name: 'Goalkeeper',
        line: 'gk',
        corridor: { uMin: -0.99, uMax: -0.895, vMin: -0.26, vMax: 0.26 },
        attack:  { u: -0.91, v: 0.00 },
        defense: { u: -0.96, v: 0.00 },
        ballShift: { ku: 0.04, kv: 0.22 }
      },
      {
        code: 'LCB',
        name: 'Left Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.12, vMin: -0.78, vMax: -0.02 },
        attack:  { u: -0.28, v: -0.46 },
        defense: { u: -0.62, v: -0.40 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'CB',
        name: 'Center Back',
        line: 'def',
        corridor: { uMin: -0.88, uMax: 0.02, vMin: -0.36, vMax: 0.36 },
        attack:  { u: -0.36, v: 0.00 },
        defense: { u: -0.68, v: 0.00 },
        ballShift: { ku: 0.30, kv: 0.26 }
      },
      {
        code: 'RCB',
        name: 'Right Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.12, vMin: 0.02, vMax: 0.78 },
        attack:  { u: -0.28, v: 0.46 },
        defense: { u: -0.62, v: 0.40 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'LM',
        name: 'Left Midfielder',
        line: 'mid',
        corridor: { uMin: -0.72, uMax: 0.72, vMin: -0.96, vMax: -0.22 },
        attack:  { u: 0.16, v: -0.84 },
        defense: { u: -0.34, v: -0.74 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LCM',
        name: 'Left Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.62, uMax: 0.54, vMin: -0.64, vMax: 0.24 },
        attack:  { u: 0.08, v: -0.26 },
        defense: { u: -0.26, v: -0.22 },
        ballShift: { ku: 0.36, kv: 0.28 }
      },
      {
        code: 'RCM',
        name: 'Right Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.62, uMax: 0.54, vMin: -0.24, vMax: 0.64 },
        attack:  { u: 0.08, v: 0.26 },
        defense: { u: -0.26, v: 0.22 },
        ballShift: { ku: 0.36, kv: 0.28 }
      },
      {
        code: 'RM',
        name: 'Right Midfielder',
        line: 'mid',
        corridor: { uMin: -0.72, uMax: 0.72, vMin: 0.22, vMax: 0.96 },
        attack:  { u: 0.16, v: 0.84 },
        defense: { u: -0.34, v: 0.74 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LW',
        name: 'Left Winger',
        line: 'fwd',
        corridor: { uMin: -0.24, uMax: 0.92, vMin: -0.96, vMax: -0.14 },
        attack:  { u: 0.58, v: -0.68 },
        defense: { u: 0.08, v: -0.58 },
        ballShift: { ku: 0.34, kv: 0.22 }
      },
      {
        code: 'CF',
        name: 'Center Forward',
        line: 'fwd',
        corridor: { uMin: -0.10, uMax: 0.94, vMin: -0.48, vMax: 0.48 },
        attack:  { u: 0.68, v: 0.00 },
        defense: { u: 0.18, v: 0.00 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'RW',
        name: 'Right Winger',
        line: 'fwd',
        corridor: { uMin: -0.24, uMax: 0.92, vMin: 0.14, vMax: 0.96 },
        attack:  { u: 0.58, v: 0.68 },
        defense: { u: 0.08, v: 0.58 },
        ballShift: { ku: 0.34, kv: 0.22 }
      }
    ]
  },
  '4-3-1-2': {
    id: '4-3-1-2',
    label: '4-3-1-2',
    description: 'Back four (LB/LCB/RCB/RB), three-man midfield (LCM/CDM/RCM), and three forwards: supporting trequartista (AM) behind split strikers (LF/RF).',
    roles: [
      {
        code: 'GK',
        name: 'Goalkeeper',
        line: 'gk',
        corridor: { uMin: -0.99, uMax: -0.895, vMin: -0.26, vMax: 0.26 },
        attack:  { u: -0.91, v: 0.00 },
        defense: { u: -0.96, v: 0.00 },
        ballShift: { ku: 0.04, kv: 0.22 }
      },
      {
        code: 'LB',
        name: 'Left Back',
        line: 'def',
        corridor: { uMin: -0.82, uMax: 0.42, vMin: -0.96, vMax: -0.22 },
        attack:  { u: -0.06, v: -0.84 },
        defense: { u: -0.54, v: -0.72 },
        ballShift: { ku: 0.36, kv: 0.24 }
      },
      {
        code: 'LCB',
        name: 'Left Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.06, vMin: -0.58, vMax: 0.20 },
        attack:  { u: -0.28, v: -0.26 },
        defense: { u: -0.62, v: -0.22 },
        ballShift: { ku: 0.32, kv: 0.26 }
      },
      {
        code: 'RCB',
        name: 'Right Center Back',
        line: 'def',
        corridor: { uMin: -0.86, uMax: 0.06, vMin: -0.20, vMax: 0.58 },
        attack:  { u: -0.28, v: 0.26 },
        defense: { u: -0.62, v: 0.22 },
        ballShift: { ku: 0.32, kv: 0.26 }
      },
      {
        code: 'RB',
        name: 'Right Back',
        line: 'def',
        corridor: { uMin: -0.82, uMax: 0.42, vMin: 0.22, vMax: 0.96 },
        attack:  { u: -0.06, v: 0.84 },
        defense: { u: -0.54, v: 0.72 },
        ballShift: { ku: 0.36, kv: 0.24 }
      },
      {
        code: 'LCM',
        name: 'Left Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.60, uMax: 0.62, vMin: -0.84, vMax: 0.14 },
        attack:  { u: 0.16, v: -0.44 },
        defense: { u: -0.22, v: -0.40 },
        ballShift: { ku: 0.36, kv: 0.26 }
      },
      {
        code: 'CDM',
        name: 'Central Defensive Midfielder',
        line: 'mid',
        corridor: { uMin: -0.68, uMax: 0.36, vMin: -0.44, vMax: 0.44 },
        attack:  { u: -0.04, v: 0.00 },
        defense: { u: -0.34, v: 0.00 },
        ballShift: { ku: 0.34, kv: 0.28 }
      },
      {
        code: 'RCM',
        name: 'Right Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.60, uMax: 0.62, vMin: -0.14, vMax: 0.84 },
        attack:  { u: 0.16, v: 0.44 },
        defense: { u: -0.22, v: 0.40 },
        ballShift: { ku: 0.36, kv: 0.26 }
      },
      {
        code: 'AM',
        name: 'Attacking Forward',
        line: 'fwd',
        corridor: { uMin: -0.30, uMax: 0.80, vMin: -0.56, vMax: 0.56 },
        attack:  { u: 0.42, v: 0.00 },
        defense: { u: -0.02, v: 0.00 },
        ballShift: { ku: 0.34, kv: 0.26 }
      },
      {
        code: 'LF',
        name: 'Left Forward',
        line: 'fwd',
        corridor: { uMin: -0.12, uMax: 0.94, vMin: -0.78, vMax: 0.14 },
        attack:  { u: 0.66, v: -0.32 },
        defense: { u: 0.16, v: -0.26 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'RF',
        name: 'Right Forward',
        line: 'fwd',
        corridor: { uMin: -0.12, uMax: 0.94, vMin: -0.14, vMax: 0.78 },
        attack:  { u: 0.66, v: 0.32 },
        defense: { u: 0.16, v: 0.26 },
        ballShift: { ku: 0.32, kv: 0.24 }
      }
    ]
  },
  '2-5-3': {
    id: '2-5-3',
    label: '2-5-3',
    description: 'Two center-backs (LCB/RCB), W-shaped five-man midfield (high wingers LM/RM, deeper interiors LCM/RCM, raised central CM), and front three (LF/CF/RF).',
    roles: [
      {
        code: 'GK',
        name: 'Goalkeeper',
        line: 'gk',
        corridor: { uMin: -0.99, uMax: -0.895, vMin: -0.26, vMax: 0.26 },
        attack:  { u: -0.91, v: 0.00 },
        defense: { u: -0.96, v: 0.00 },
        ballShift: { ku: 0.04, kv: 0.22 }
      },
      {
        code: 'LCB',
        name: 'Left Center Back',
        line: 'def',
        corridor: { uMin: -0.88, uMax: 0.04, vMin: -0.78, vMax: 0.16 },
        attack:  { u: -0.34, v: -0.34 },
        defense: { u: -0.66, v: -0.28 },
        ballShift: { ku: 0.30, kv: 0.26 }
      },
      {
        code: 'RCB',
        name: 'Right Center Back',
        line: 'def',
        corridor: { uMin: -0.88, uMax: 0.04, vMin: -0.16, vMax: 0.78 },
        attack:  { u: -0.34, v: 0.34 },
        defense: { u: -0.66, v: 0.28 },
        ballShift: { ku: 0.30, kv: 0.26 }
      },
      {
        code: 'LM',
        name: 'Left Wing Midfielder',
        line: 'mid',
        corridor: { uMin: -0.50, uMax: 0.86, vMin: -0.96, vMax: -0.26 },
        attack:  { u: 0.34, v: -0.84 },
        defense: { u: -0.06, v: -0.74 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LCM',
        name: 'Left Interior Midfielder',
        line: 'mid',
        corridor: { uMin: -0.72, uMax: 0.48, vMin: -0.76, vMax: 0.14 },
        attack:  { u: -0.02, v: -0.40 },
        defense: { u: -0.34, v: -0.34 },
        ballShift: { ku: 0.34, kv: 0.26 }
      },
      {
        code: 'CM',
        name: 'Central Midfielder',
        line: 'mid',
        corridor: { uMin: -0.52, uMax: 0.70, vMin: -0.44, vMax: 0.44 },
        attack:  { u: 0.24, v: 0.00 },
        defense: { u: -0.14, v: 0.00 },
        ballShift: { ku: 0.36, kv: 0.26 }
      },
      {
        code: 'RCM',
        name: 'Right Interior Midfielder',
        line: 'mid',
        corridor: { uMin: -0.72, uMax: 0.48, vMin: -0.14, vMax: 0.76 },
        attack:  { u: -0.02, v: 0.40 },
        defense: { u: -0.34, v: 0.34 },
        ballShift: { ku: 0.34, kv: 0.26 }
      },
      {
        code: 'RM',
        name: 'Right Wing Midfielder',
        line: 'mid',
        corridor: { uMin: -0.50, uMax: 0.86, vMin: 0.26, vMax: 0.96 },
        attack:  { u: 0.34, v: 0.84 },
        defense: { u: -0.06, v: 0.74 },
        ballShift: { ku: 0.36, kv: 0.22 }
      },
      {
        code: 'LF',
        name: 'Left Forward',
        line: 'fwd',
        corridor: { uMin: -0.16, uMax: 0.92, vMin: -0.84, vMax: -0.08 },
        attack:  { u: 0.62, v: -0.52 },
        defense: { u: 0.14, v: -0.44 },
        ballShift: { ku: 0.32, kv: 0.22 }
      },
      {
        code: 'CF',
        name: 'Center Forward',
        line: 'fwd',
        corridor: { uMin: -0.10, uMax: 0.94, vMin: -0.44, vMax: 0.44 },
        attack:  { u: 0.70, v: 0.00 },
        defense: { u: 0.20, v: 0.00 },
        ballShift: { ku: 0.32, kv: 0.24 }
      },
      {
        code: 'RF',
        name: 'Right Forward',
        line: 'fwd',
        corridor: { uMin: -0.16, uMax: 0.92, vMin: 0.08, vMax: 0.84 },
        attack:  { u: 0.62, v: 0.52 },
        defense: { u: 0.14, v: 0.44 },
        ballShift: { ku: 0.32, kv: 0.22 }
      }
    ]
  }
};

export const DEFAULT_FORMATION_ID = '4-4-2';

export function getFormation(formationId = DEFAULT_FORMATION_ID) {
  return FORMATIONS[formationId] || FORMATIONS[DEFAULT_FORMATION_ID];
}

export function listFormations() {
  return Object.values(FORMATIONS);
}

/**
 * Converts a world pitch position (x, z) to team-normalized coordinates (u, v).
 * Clamps to [-1, 1]^2 by default (for formation/planner laws); pass `clamp = false` for
 * motor tracking (mover) so players standing in the out-of-bounds apron keep exact metric distances.
 */
export function worldToTeamNormalized(worldPos, side, fieldLength, fieldWidth, clamp = true) {
  const halfL = Math.max(1, fieldLength * 0.5);
  const halfW = Math.max(1, fieldWidth * 0.5);
  const rawU = (side * worldPos.x) / halfL;
  const rawV = (side * worldPos.z) / halfW;
  if (!clamp) {
    return { u: rawU, v: rawV };
  }
  return {
    u: clampFormationCoord(rawU, -1, 1),
    v: clampFormationCoord(rawV, -1, 1)
  };
}

/**
 * Converts team-normalized coordinates (u, v) in [-1, 1]^2 back to world pitch coordinates (x, z).
 */
export function teamNormalizedToWorld(normPos, side, fieldLength, fieldWidth) {
  const halfL = fieldLength * 0.5;
  const halfW = fieldWidth * 0.5;
  return {
    x: side * normPos.u * halfL,
    z: side * normPos.v * halfW
  };
}

/**
 * Evaluates a role's normalized tactical target (u, v) from team possession and team-normalized ball (bu, bv),
 * applying the universal out-of-possession compactness / far-pull rule and in-possession width / flank rules.
 */
export function evaluateRoleNormalizedTarget(role, hasTeamPossession, ballTeamNorm) {
  const fCfg = Config.formations || {};
  const anchor = hasTeamPossession ? role.attack : role.defense;
  const ku = role.ballShift?.ku ?? 0.32;
  const kv = role.ballShift?.kv ?? 0.24;
  const c = role.corridor;

  let u = anchor.u + ku * ballTeamNorm.u;
  let v = anchor.v + kv * ballTeamNorm.v;

  // Apply formation-wide elastic deformation rules to outfield players only (GK stays goal-anchored)
  if (role.line !== 'gk') {
    const bu = ballTeamNorm.u;
    const bv = ballTeamNorm.v;

    if (!hasTeamPossession) {
      // Rule 1 (Out of possession): narrower block + far players compress more strongly toward the ball
      const widthScale = fCfg.defenseWidthScale ?? 0.72;
      const blockCenterV = bv * kv;
      v = blockCenterV + (v - blockCenterV) * widthScale;

      const du = bu - u;
      const dv = bv - v;
      const dist = Math.hypot(du, dv);
      const farPull = fCfg.defenseFarPull ?? 0.34;
      const distNorm = Math.min(1, dist / 1.45);
      const pullAlpha = farPull * Math.pow(distNorm, 1.35);

      u += du * pullAlpha * 0.80;
      v += dv * pullAlpha;
    } else {
      // Rule 2 (In possession): wider base shape + flank-channel (outer 33%) far-side stretch & near-ball support
      const attackWidthScale = fCfg.attackWidthScale ?? 1.08;
      v *= attackWidthScale;

      const flankThresh = fCfg.flankBandThreshold ?? (1 / 3);
      const absBv = Math.abs(bv);
      if (absBv > flankThresh) {
        const flankWeight = smoothstep(Math.min(1, (absBv - flankThresh) / Math.max(0.05, 0.90 - flankThresh)));
        const ballSide = Math.sign(bv); // -1 left flank, +1 right flank

        // 2a. Opposite-flank players stretch wider toward the far touchline to open switching space
        const isOppositeSide = anchor.v * ballSide < -0.05;
        if (isOppositeSide) {
          const farStretch = fCfg.attackFlankFarStretch ?? 0.26;
          const oppDir = -ballSide;
          const oppExtent = Math.min(1, Math.abs(anchor.v) / 0.75);
          // Cancel generic ball-side drift and push genuinely outward toward the opposite flank
          v -= kv * bv * flankWeight;
          v += oppDir * flankWeight * farStretch * (0.55 + 0.45 * oppExtent);
        }

        // 2b. Players close to the ball move closer to build short passing triangles (keeping minimum spacing)
        const du = bu - u;
        const dv = bv - v;
        const dist = Math.hypot(du, dv);
        const nearRadius = fCfg.attackNearRadius ?? 0.78;
        const minSpacing = fCfg.attackMinBallSpacing ?? 0.14;
        if (dist > minSpacing && dist < nearRadius) {
          const nearSupport = fCfg.attackFlankNearSupport ?? 0.30;
          const proximity = 1 - (dist - minSpacing) / Math.max(0.05, nearRadius - minSpacing);
          const supportAlpha = flankWeight * nearSupport * smoothstep(proximity);
          const maxStep = Math.max(0, dist - minSpacing);
          const stepDist = Math.min(maxStep, dist * supportAlpha);
          u += (du / dist) * stepDist;
          v += (dv / dist) * stepDist;
        }
      }
    }
  }

  return {
    u: clampFormationCoord(u, c.uMin, c.uMax),
    v: clampFormationCoord(v, c.vMin, c.vMax)
  };
}

/**
 * Evaluates a role's world-space tactical target (x, z) from the 4 formation-law factors:
 *   1. teamSide (+1 attacks +X, -1 attacks -X)
 *   2. hasTeamPossession (boolean)
 *   3. role (role definition from FORMATIONS)
 *   4. ballWorldPos ({ x, z })
 */
export function evaluateRoleWorldTarget({
  role,
  teamSide,
  hasTeamPossession,
  ballWorldPos,
  fieldLength,
  fieldWidth
}) {
  const ballTeamNorm = worldToTeamNormalized(ballWorldPos, teamSide, fieldLength, fieldWidth);
  const targetNorm = evaluateRoleNormalizedTarget(role, hasTeamPossession, ballTeamNorm);
  return teamNormalizedToWorld(targetNorm, teamSide, fieldLength, fieldWidth);
}

/**
 * Assigns players from a team roster (16 players with `role` in {'GK','B','M','F'},
 * 6 skill ratings, `preferredFoot`, `heightCm`/`totalHeight`) to the 11 tactical roles of
 * `formationId`:
 *  1. For each tactical line (`gk`->GK, `def`->B, `mid`->M, `fwd`->F), picks the highest-skill
 *     (star sum) available players of that role (breaking boundary ties by matching left/right
 *     foot needs first, then height). Falls back to remaining outfield players if a role is short.
 *  2. Within each line (k <= 5 slots), finds the exact globally optimal slot assignment matching
 *     preferred foot to flank side (left-footers on v < -0.05, right-footers on v > +0.05) first,
 *     and placing taller players strictly closer to the longitudinal center axis (|v| = 0).
 */
export function assignTeamPlayersToFormation(roster, formationId = DEFAULT_FORMATION_ID) {
  const formation = getFormation(formationId);
  const roles = formation.roles || [];
  const list = Array.isArray(roster) ? roster.filter(Boolean) : [];
  if (list.length === 0) {
    return roles.map((role) => ({ role, player: null }));
  }

  const HEIGHT_MAP = { XS: 148, S: 164, M: 180, L: 198, XL: 215 };
  const LINE_TO_ROLE = { gk: 'GK', def: 'B', mid: 'M', fwd: 'F' };
  const getSum = (p) =>
    Number.isFinite(p.sum)
      ? p.sum
      : ((p.strength || 3) + (p.technique || 3) + (p.speed || 3) + (p.stamina || 3) + (p.agility || 3) + (p.intelligence || 3));
  const getHeight = (p) =>
    Number.isFinite(p.heightCm) ? p.heightCm : (HEIGHT_MAP[p.totalHeight] || 180);

  const used = new Set();
  const assignments = new Array(roles.length).fill(null);

  const permute = (arr) => {
    if (arr.length <= 1) return [arr];
    const res = [];
    for (let i = 0; i < arr.length; i++) {
      const rest = arr.slice(0, i).concat(arr.slice(i + 1));
      for (const p of permute(rest)) {
        res.push([arr[i], ...p]);
      }
    }
    return res;
  };

  for (const line of ['gk', 'def', 'mid', 'fwd']) {
    const slotIndices = [];
    for (let i = 0; i < roles.length; i++) {
      if (roles[i].line === line) slotIndices.push(i);
    }
    const k = slotIndices.length;
    if (k === 0) continue;

    const targetRole = LINE_TO_ROLE[line];
    const slotMeta = slotIndices.map((idx) => {
      const r = roles[idx];
      const v = 0.5 * ((r.attack?.v ?? 0) + (r.defense?.v ?? 0));
      const wantFoot = v < -0.05 ? 'left' : (v > 0.05 ? 'right' : null);
      return { idx, role: r, v, absV: Math.abs(v), wantFoot };
    });

    const needLeftCount = slotMeta.filter((s) => s.wantFoot === 'left').length;
    const needRightCount = slotMeta.filter((s) => s.wantFoot === 'right').length;

    const pickFromPool = (pool, count) => {
      const remaining = [...pool].sort((a, b) => (getSum(b) - getSum(a)) || (getHeight(b) - getHeight(a)));
      const chosen = [];
      let chosenLeft = 0;
      let chosenRight = 0;

      let cursor = 0;
      while (chosen.length < count && cursor < remaining.length) {
        const tierSum = getSum(remaining[cursor]);
        const tier = [];
        while (cursor < remaining.length && getSum(remaining[cursor]) === tierSum) {
          tier.push(remaining[cursor]);
          cursor++;
        }
        const need = count - chosen.length;
        if (tier.length <= need) {
          for (const p of tier) {
            chosen.push(p);
            if (p.preferredFoot === 'left') chosenLeft++;
            else chosenRight++;
          }
        } else {
          const poolTier = [...tier];
          for (let pick = 0; pick < need; pick++) {
            const remLeft = Math.max(0, needLeftCount - chosenLeft);
            const remRight = Math.max(0, needRightCount - chosenRight);
            poolTier.sort((a, b) => {
              const aWant = (a.preferredFoot === 'left' && remLeft > 0) || (a.preferredFoot === 'right' && remRight > 0) ? 1 : 0;
              const bWant = (b.preferredFoot === 'left' && remLeft > 0) || (b.preferredFoot === 'right' && remRight > 0) ? 1 : 0;
              if (bWant !== aWant) return bWant - aWant;
              return getHeight(b) - getHeight(a);
            });
            const picked = poolTier.shift();
            chosen.push(picked);
            if (picked.preferredFoot === 'left') chosenLeft++;
            else chosenRight++;
          }
        }
      }
      return chosen;
    };

    const rolePool = list.filter((p) => !used.has(p) && p.role === targetRole);
    let selected = pickFromPool(rolePool, k);
    if (selected.length < k) {
      const fallbackPool = list.filter((p) => !used.has(p) && !selected.includes(p) && (line === 'gk' || p.role !== 'GK'));
      selected = selected.concat(pickFromPool(fallbackPool, k - selected.length));
    }
    if (selected.length < k) {
      const anyPool = list.filter((p) => !used.has(p) && !selected.includes(p));
      selected = selected.concat(pickFromPool(anyPool, k - selected.length));
    }
    for (const p of selected) used.add(p);

    const perms = permute(selected);
    let bestPerm = selected;
    let bestFootScore = -1;
    let bestCenterHeightScore = -Infinity;

    for (const perm of perms) {
      let footScore = 0;
      let centerHeightScore = 0;
      for (let i = 0; i < perm.length && i < slotMeta.length; i++) {
        const p = perm[i];
        const s = slotMeta[i];
        if (s.wantFoot && p.preferredFoot === s.wantFoot) {
          footScore += 1;
        }
        centerHeightScore += getHeight(p) * (1.0 - s.absV);
      }
      if (
        footScore > bestFootScore ||
        (footScore === bestFootScore && centerHeightScore > bestCenterHeightScore + 1e-6)
      ) {
        bestFootScore = footScore;
        bestCenterHeightScore = centerHeightScore;
        bestPerm = perm;
      }
    }

    for (let i = 0; i < slotMeta.length; i++) {
      assignments[slotMeta[i].idx] = {
        role: slotMeta[i].role,
        player: bestPerm[i] || null
      };
    }
  }

  return assignments;
}
