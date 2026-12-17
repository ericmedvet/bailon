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
  for (const key of Object.keys(fromState)) {
    result[key] = lerp(fromState[key], toState[key], alpha);
  }
  return result;
}
