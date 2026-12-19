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
