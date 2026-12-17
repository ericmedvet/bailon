# Project History — 3D Physics Mannequin Soccer (Handoff Context)

This document summarizes the evolution, architecture, conventions, and current state of the project up to the **`v0.5.4`** baseline ([snapshots/v0.5.4.html](snapshots/v0.5.4.html)), intended as a quick-start context to continue local development with Git and Antigravity.

---

## 1. Project Goal and Philosophy
* **Application:** minimalist 3D soccer game/playground in an arcade-tactical style.
* **Current stack:** single-file HTML (zero build step), **Three.js** (`0.160.0` via importmap), **cannon-es** (`0.20.0` via importmap), **Tailwind CSS** (CDN) for the HUD.
* **Architectural principles:**
  * Minimal, modular code split into independent logical blocks (`Config`, `DynamicPoseController`, `PhysicsWorld`, `Mannequin`, `Ball`, `SceneRenderer`, `SimulationApp`).
  * **No regressions on validated poses:** changes to the ball or other systems must not alter the established kinematics of existing poses.
  * **Design before code** for complex mechanics.
  * *Zero external assets* approach wherever possible (procedural ball texture via `CanvasTexture`; in the future, procedural audio/music via Web Audio API and kits via `CanvasTexture`).

---

## 2. Version History

### `v0.5` — Poses, Transitions, and Parametric Morphology
* **13-kinematic-rigid-body mannequin** (pelvis, inverted-truncated-pyramid chest, head, two 2-segment arms, two 3-segment legs).
* **4 categorical morphological parameters (`S`, `M`, `L`):** `H` (total height), `R` (hip-height to total-height ratio), `S` (shoulder width), `P` (pelvis width).
* **5 base poses:**
  * `S` (`standing`): periodic, athletic stance.
  * `W` (`walking`): periodic, translation speed `1.56` (scaled by `legScale`).
  * `R` (`running`): periodic, speed `4.15`, torso leaning forward (`pelvisLean: 0.21`, `chestLean: 0.21`).
  * `FB` (`fallingBackward`): one-shot, backward fall with automatic `FB -> GB` transition.
  * `GB` (`groundBack`): periodic on the ground, hands and feet constrained to exactly `y = 0` via simplified inverse kinematics.
* **`GB -> S` transition (`standUpFromBack`):** 3-phase laborious get-up (torso/head lean and early lift-off of left arm, leg tuck with feet at `y = 0` and push-off with right hand on the ground, final extension up to `S`).
* Initial `10m × 6m` pitch with automatic turning at the boundaries.

### `v0.5.1` — `in-control` Ball and Doubled Pitch
* **Approved conceptual ball model:** only two modes to ensure playability:
  * **`in-control`:** ball attached to the mannequin's preferred foot (stationary when standing, elastic back-and-forth while walking/running). Turns rigidly with `heading`.
  * **`free` (to be implemented):** realistic physics with damped bounces on the pitch and selective collisions with the mannequin based on relative velocity.
* Added `Ball` class with classic procedural pentagon texture (`createSoccerBallTexture`).
* **Pitch doubled to `20m × 12m`** with default camera at `(0, 16.2, 16.2)` to frame the entire playing area at ~45°.
* Full restoration of the exact `v0.5` kinematics as baseline before proceeding with dribbling tweaks.

### `v0.5.2` — Elastic Ball Dynamics Refinement
* Introduced asymmetric impulse curve after foot contact (`pushSplit`, `pushSharpness`, `returnSharpness`).
* **`walking` (`W`):** soft push (`pushSplit: 0.26`, `pushSharpness: 2.6`), height always `y = 0` (`peakHeight: 0.0`).
* **`running` (`R`):** sharp initial burst (`pushSplit: 0.20`, `pushSharpness: 4.0`), `maxGap` reduced to 70% (`0.80m`), vertical arc (`peakHeight: 0.22m`) **only during the push-away phase**, grounded return (`y = 0`).

### `v0.5.3` — Ball-Pose Naming Convention
* **Established convention:** all poses with the ball end with a trailing lowercase **`b`**.
* Separation between poses without the ball (`S`, `W`, `R`) and poses with the ball (`Wb`, `Rb`).
* Added `Wb <-> Rb` (`walkingBall <-> runningBall`) transitions.

### `v0.5.4` — `Sb` Pose, Strong Foot, and Smooth Transitions (Current Baseline)
* Added **`Sb` (`standingBall`)** pose with the ball stationary in front of the preferred foot (`gap: 0.04`).
* Added UI **`Foot` (`L` / `R`)** selector to choose the mannequin's strong foot (parametric for `Sb`, `Wb`, `Rb`; no transition needed between left and right foot).
* Added **`Sb <-> Wb`** and **`Sb <-> Rb`** transitions.
* **Smooth ball interpolation:** during any transition between two ball poses, `Ball.#getCurrentBallLocalPos()` linearly interpolates (via `smoothstep`) the ball's local position between source and target poses.
* Playground note: cross-group buttons (e.g., from no-ball to `Sb`/`Wb`/`Rb` or back to `S`) currently perform a direct jump highlighted in light blue, pending definitive cross-group transitions.

---

## 3. Code Structure Summary (`snapshots/v0.5.4.html`)
* **`Config`**: physics parameters, pitch (`20m × 12m`), `ball.dribble` (`standingBall`, `walkingBall`, `runningBall`), `physiquePresets`, `poses` (8 poses), `transitions`, `mannequins`.
* **`DynamicPoseController`**: evaluation of periodic/one-shot poses and transition blending (including `standUpFromBack`).
* **`PhysicsWorld`**: `cannon-es` wrapper with static pitch plane.
* **`Mannequin`**: construction/regeneration of the 13 segments, pitch locomotion, forward kinematics, `getPreferredFootLocalAnchor()`.
* **`Ball`**: `in-control` mode, visual rolling proportional to displacement, kinematic body velocity, blending between ball poses.
* **`SceneRenderer`**: Three.js scene, lighting, soft shadows, pitch with minimal lines, `OrbitControls`, camera toggle `45° Field View` / `Follow P1`.
* **`SimulationApp`**: `requestAnimationFrame` loop, pause, time scale (`0.5x`, `1.0x`, `1.5x`), per-player UI card.

---

## 4. Agreed Future Explorations (in `todos.md`)
* **High priority:** cross-group transitions, `free` ball mode, ball-mannequin collisions, shooting/passing/trapping, keyboard input (`InputProvider`), tackles/falls (`FB`).
* **Medium priority:** goals/rules, local 1v1, `CPUAgent`, match HUD, **procedural kits** (`CanvasTexture`).
* **Low priority:** **Gamepad API** (polling + analog deadzone), **procedural sound effects** and **adaptive music** (Web Audio API), **dynamic commentary** (Web Speech API + priority/anti-repetition templates).

---

## 5. Local Setup Reference
1. Local Git repository initialized with `snapshots/` (including `snapshots/v0.5.4.html`), `todos.md`, `instructions.md`, and `starting-history.md`.
2. Next steps are tracked in `todos.md` and governed by the collaboration rules in `instructions.md`.
