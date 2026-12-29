export const TWO_PI = Math.PI * 2;

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

export function lerpPoseState(fromState, toState, alpha) {
  const result = {};
  const keys = new Set([...Object.keys(fromState), ...Object.keys(toState)]);
  for (const key of keys) {
    const isPerFootFlat = key === 'leftFlatFootBlend' || key === 'rightFlatFootBlend';
    const a = fromState[key] !== undefined ? fromState[key] : (isPerFootFlat ? (fromState.flatFootBlend ?? 0) : 0);
    const b = toState[key] !== undefined ? toState[key] : (isPerFootFlat ? (toState.flatFootBlend ?? 0) : 0);
    result[key] = lerp(a, b, alpha);
  }
  return result;
}

/**
 * Computes the TV-Auto broadcast camera FOV (deg) based on pitch depth from the camera's sideline (+Z):
 *   - 1st quarter (nearest camera, depth d in [0.00, 0.25]): tvWideFov
 *   - 2nd quarter (depth d in [0.25, 0.50]): smooth linear zoom tvWideFov -> tvNarrowFov
 *   - 3rd & 4th quarters (far half, depth d in [0.50, 1.00]): tvNarrowFov
 */
export function computeTvAutoFov(ballZ, fieldWidth, wideFov = 34, narrowFov = 22) {
  const halfW = Math.max(1, (Number(fieldWidth) || 68) * 0.5);
  const z = Number.isFinite(ballZ) ? ballZ : 0;
  // Camera stands on +Z looking toward -Z -> d = 0 at +halfW (near touchline), d = 1 at -halfW (far touchline)
  const depth = Math.max(0, Math.min(1, (halfW - z) / (2 * halfW)));
  const alpha = Math.max(0, Math.min(1, (depth - 0.25) / 0.25));
  return lerp(wideFov, narrowFov, alpha);
}
