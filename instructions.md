# Working Plan and Collaboration Protocol

To prevent regressions (such as unintentionally recalculating already-validated poses) and keep full control as we introduce ball physics, controls, and AI, we follow these project management and collaboration guidelines:

---

## 1. Git Versioning, Minimal Changes, and Operational Boundaries
The current directory is under Git version control and we work directly on the local repository:
* **Language of versioned artifacts:** all versioned documents, code, and code comments (kept minimal) must be written in English.
* **Filesystem boundary:** no modifications are ever made outside the current project directory (never in parent directories).
* **Minimal, transparent changes:** when exploring changes to the project, proceed with minimal, incremental edits and always make clear what is being modified.
* **Commit & Push workflow with confirmation:** when we are satisfied with progress and you ask to commit:
  1. First, show a **preview of the commit message** following the **Conventional Commits** convention (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, etc.), along with the affected files.
  2. Only after your explicit confirmation, run `git commit` and `git push`.
* **Version and snapshot tracking:** historical/frozen releases are stored in `snapshots/` (e.g., `snapshots/v0.5.4.html`), and every stable HTML build keeps an identifying version comment on its first line (e.g., `<!-- VERSION: v0.5.4 -->`).
* **TODO review on every version bump:** whenever advancing the version number, always review and update `todos.md` (current state summary, newly completed items, and remaining priorities) before building and committing.
* **Living structure documentation:** keep `game-structure.md` automatically updated whenever changes affect the game's structure, architecture, terminology, or companion tools.

---

## 2. Modular Architecture ("Watertight Compartments")
While remaining a single-page application, keep the code organized into independent blocks with clear interfaces:
1. **`Config` & `ParamRegistry`**: `app/config.js` holds all base numerical parameters, poses, transitions, and physics settings; `app/params.js` authoritatively catalogs the high-impact runtime-configurable subset (with role comments, defaults, units, and numeric ranges or categorical domains) and binds live in-memory overrides into `Config` and active subsystems.
2. **`PhysicsWorld`**: `cannon-es` world management, contact materials (ball-turf bounce/friction), and collisions.
3. **`DynamicPoseController` & `Mannequin`**: **locked/frozen** unless animations are explicitly being modified; they only expose rigid-body positions/velocities and receive movement commands.
4. **`Ball`**: ball entity (mesh + spherical `CANNON.Body` with rolling friction and bounce).
5. **`BallControlSystem`**: ball possession, dribbling, shooting, and passing logic.
6. **`Gamer` (`human-gamer` / `cpu-gamer`) & `OffballAgent` (`offball-agent-planner` + `offball-agent-mover`)**: translate human inputs or AI observations into standardized `PlayerController` intents (`direction/idle`, `sprint`, and for `gamer`, `A`/`B`/`D`).

---

## 3. "Design Before Code" Rule
For complex mechanics (such as ball control and CPU intelligence):
1. **Spec sharing:** you describe the rules and controls you have in mind.
2. **Quick alignment:** I summarize the proposed architecture / state machine in a few bullet points (without writing code yet).
3. **Implementation:** only after your approval do we implement the changes incrementally and cleanly.

---

## 4. Routine Verification Checks (`checks/`)
All automated verification scripts live in `checks/` and are documented in detail in `checks/README.md`. Run the full suite before presenting pose, transition, physique, physics, parameter, or AI changes (and before every version bump):

```bash
node checks/run-all.mjs
```

The master runner executes all 6 suites:
1. **`checks/check-syntax-bundle.mjs` — Syntax & single-file bundle check:** validates `build.mjs`, all `app/**/*.js`, and all `checks/*.mjs` (`node --check`) and confirms `node build.mjs <ver> --stdout` bundles into valid ESM with no top-level identifier collisions.
2. **`checks/check-finite.mjs` — Finite-value check (`NaN`/`Inf`):** evaluates all `270` `computeBodyDimensions` combos (`XS–XL` × `S/M/L` × head modes) and every pose & transition variant to ensure no dimension or joint value becomes `NaN` or non-finite.
3. **`checks/check-ground.mjs` — Ground-clearance check:** verifies across all height presets (`XS`, `S`, `M`, `L`, `XL`) that no mannequin segment violates `groundPenetrationTolerance = 0.02 m`.
4. **`checks/check-ball-penetration.mjs` — Ball–mannequin interpenetration check:** verifies across all `290` ball poses and ball-involved transitions (`XS`–`XL`) that ball penetration never exceeds **`0.02 m` for longer than `0.10 s`** continuously.
5. **`checks/check-arm-hip.mjs` — Arm–hip self-interpenetration check:** exact 3D SAT check across all `135` physiques × `11` poses (`1,485` cases) + `188` transitions verifying arms never interpenetrate hips (`pelvis` / upper `thigh`, while tolerating intentional crossed-forearm overlaps such as in `SW`).
6. **`checks/check-gameplay-ai.mjs` — Gameplay, goals & AI unit tests:** validates `ParamRegistry`, regulation goal post/net collisions (`resolveBallGoalCollisions`), `OffballAgentPlanner` total-priority FSM (`T`/`B`/`I`/`M`/`R`/`L`), and `OffballAgentMover` (`urgent` + `45°` anti-orbiting gate).

---

## 5. Configurable Parameter Governance
Whenever a future change introduces a new parameter that has a clearly significant impact on physics, locomotion, kicks, collisions, audio, HUD, or visuals:
1. Explicitly ask the user **(i) whether the parameter should be runtime-configurable** (exposed in `app/params.js` and the `Parameters` UI tab), and **(ii) which category** it should be placed in (or whether a new category is warranted).
2. When adding a configurable parameter to `app/params.js`, always declare together:
   * a concise **role comment & description**,
   * its **default** value (matching `app/config.js`),
   * its **type** (`number` with `{ min, max, step, unit }` — always specifying the unit when dimensional — or `categorical` with a predetermined `options` domain), and
   * a live `apply(value, runtime)` binding so changes take immediate online effect without persistence.
