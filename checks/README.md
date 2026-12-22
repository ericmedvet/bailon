# Routine Verification Checks (`checks/`)

Zero-dependency Node.js verification scripts guarding Bailon's structural, kinematic, physical, and AI invariants. All scripts run offline directly against the ES modules in `app/` without requiring a browser or external packages.

## Quick Start

Run the full verification suite from the repository root:

```bash
node checks/run-all.mjs
```

Run any individual check directly:

```bash
node checks/<script-name>.mjs
```

---

## Check Catalog

| Script | Check | What it verifies | Tolerance / Pass Criteria |
| :--- | :--- | :--- | :--- |
| `checks/check-syntax-bundle.mjs` | **Syntax & Single-File Bundle** | Parses `build.mjs`, all `app/**/*.js`, and all `checks/*.mjs` via `node --check`, then runs `node build.mjs <version> --stdout` and validates the concatenated `<script type="module">` bundle (catching cross-module top-level identifier collisions). | Zero syntax or bundling errors. |
| `checks/check-finite.mjs` | **Finite Values (`NaN`/`Inf`)** | Evaluates `computeBodyDimensions` across all `270` combinations (`XS/S/M/L/XL` heights × `27` `S/M/L` proportions × `variableHeadSize` `off`/`on`), plus every steady pose and transition variant in `DynamicPoseController` across `XS–XL`. | Every dimension is strictly positive & finite; every numeric pose/root field is finite (`Number.isFinite`). |
| `checks/check-ground.mjs` | **Ground Clearance** | Evaluates exact 3D vertices of all 13 mannequin rigid bodies across all steady poses and transition variants on `XS` (`1.48 m`), `S` (`1.64 m`), `M` (`1.80 m`), `L` (`1.98 m`), and `XL` (`2.15 m`) physiques, mirroring runtime `#enforceGroundClearance`. | Zero vertices below `-groundPenetrationTolerance` (`-0.02 m`). |
| `checks/check-ball-penetration.mjs` | **Ball–Mannequin Penetration** | Measures exact sphere-vs-frustum interpenetration between the ball and all 13 rigid bodies across all ball-carrying steady poses and all ball-involved transitions (`290` cases across `XS/S/M/L/XL`). | Penetration `> 0.02 m` must never persist continuously for `> 0.10 s`. |
| `checks/check-arm-hip.mjs` | **Arm–Hip Self-Penetration** | Exact 3D convex Separating Axis Theorem (SAT) test between arms (`leftUpperArm`, `leftForearm`, `rightUpperArm`, `rightForearm`) and hips (`pelvis`, `leftThigh`, `rightThigh`) across all `135` physiques × `11` steady poses (`1,485` cases) plus all `188` transitions on pear-shaped & reference physiques (`XS/L/S/L`, `S/L/S/L`, `M/M/M/M`, `XL/L/S/L`). Intentional forearm-to-forearm overlap (e.g., crossed arms in `SW`) is excluded. | Steady poses: `<= 2 mm` across all `1,485` cases; transitions: `<= 20 mm` (ignoring deep floor stand-up knee-to-chest crouch `hipPitch > 1.5 rad` for thighs, while keeping `pelvis` strictly checked). |
| `checks/check-gameplay-ai.mjs` | **Gameplay, Goals & AI Units** | Pure-JS unit tests for `ParamRegistry` (`app/params.js` defaults, uniqueness, live apply & reset), FIFA regulation goal collisions (`resolveBallGoalCollisions` in `app/collisions.js`), `OffballAgentPlanner` total-priority FSM (`T`, `B`, `I`, `M`, `R`, `L`, `F` + direct phase transitions), and `OffballAgentMover` (`urgent` + `45°` anti-orbiting sprint gate). | All `node:assert/strict` assertions pass. |
| `checks/run-all.mjs` | **Master Runner** | Executes all 6 check suites sequentially, reports per-suite timings and a pass/fail summary table, and exits with status `1` if any suite fails. | `6/6` suites pass (exit code `0`). |

---

## When to Run

- **Every pose, transition, or physique change:** run `node checks/run-all.mjs` (especially `check-finite`, `check-ground`, `check-ball-penetration`, `check-arm-hip`, and `check-syntax-bundle`).
- **Every physics, goal, parameter, or AI change:** run `node checks/run-all.mjs` (especially `check-gameplay-ai` and `check-syntax-bundle`).
- **Before every version bump & snapshot build:** run `node checks/run-all.mjs` to ensure zero regressions across the entire repository.
