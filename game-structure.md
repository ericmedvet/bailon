# Bailon — Game Structure & Architecture

This document defines the structural concepts, formal notations, and companion tools of **Bailon**. It is maintained as a living reference alongside the codebase.

---

## 1. Mannequins, Poses, and Transitions

### 1.1 Terminology
- **`mannequin`:** the 3D articulated body model and its kinematic/physical motion layer (geometry, appearance, kit, poses, and transitions), independent of *why* an action is performed.
- **`player`:** a `mannequin` endowed with sport characteristics (`preferredFoot`, `strength`, `technique`, `speed`, `stamina`, `agility`, `intelligence`) and embedded in game mechanics.
- **`gamer` (`human-gamer` | `cpu-gamer`):** the team-level active-player controller (exactly one per team). It governs the single currently active `player` on its team — always the ball carrier whenever the team is in possession, and one selectable `player` (via a future switch button `D`) when out of possession.
- **`offball-agent`:** the per-player autonomous controller governing every `player` of a team **not** controlled by the team's `gamer` (used identically for both `cpu-gamer` and `human-gamer` teams). It never controls a `player` in ball possession and is structured into two nested sub-components:
  - **`offball-agent-planner`:** lower-frequency tactical layer deciding the desired target position $\mathbf{p}^*$ (at a cadence governed by the `player`'s `intelligence`).
  - **`offball-agent-mover`:** higher-frequency motor-tracking layer converting $\mathbf{p}^*$ into movement commands.

### 1.2 Mannequin Structure & Parameterization
A mannequin is an articulated kinematic rig of **13 rigid bodies** (pelvis, chest, head, upper arms, forearms, thighs, shins, feet) sculpted as flat-faced tapered prisms, visually joined by **12 dynamic prismatic joint bridges** rendered in a single vertex-colored mesh buffer (zero extra rigid bodies).

Each mannequin is parameterized by four orthogonal configuration domains:
- **Physique (morphological dimensions):** 4 categorical presets (`S`, `M`, `L`) for `totalHeight`, `hipRatio`, `shoulderWidth`, and `pelvisWidth`, from which all segment dimensions are derived analytically.
- **Appearance & Head Features:** `skinColor` (3 tones), unified `hairColor` (4 tones), `hair` (`none`, `short`, `quiff`, `mohawk`, `ponytail`, `long`), `beard` (`none`, `mustache`, `short`, `long`), `nose` (`S`, `M`, `L`), and fixed eyebrows.
- **Kit (procedural GLSL shaders):** `shirt` (`Solid`, `V-Stripes`, `H-Bands`, mid-upper-arm sleeves, solid primary back number panel), `shorts` (`Short`, `Long`), and `socks` (`Short`, `Long`), parameterized over an 8-color palette.
- **Sport Characteristics:** `preferredFoot ∈ {left, right}` (mirrors all ball-handling and asymmetric leg kinematics), `strength ∈ {1..5}` (5-star physical strength scaling mannequin collisions and max shot power), `technique ∈ {1..5}` (5-star ball-control rating governing free-ball pickup outside the frontal cone), `speed ∈ {1..5}` (5-star sprint speed scaling only `R`/`Rb`, never `W`/`Wb`), `stamina ∈ {1..5}` (5-star sprint endurance governing continuous sprint duration), `agility ∈ {1..5}` (5-star turning agility scaling angular rotation speed linearly across locomotion modes `S/W/R`, ball possession `no/yes`, and rating `1..5`), and `intelligence ∈ {1..5}` (5-star cognitive rating linearly scaling `offball-agent-planner` decision frequency from `plannerFreqMinFactor × maxHz` at `1★` up to `plannerFreqMaxHz` at `5★`).

### 1.3 Pose–Transition Graph
The motion space of a mannequin is modeled as a finite directed graph:

$$G = (P, T)$$

where:
- **$P$ (Poses — nodes):** steady, open-loop **periodic** states in which a mannequin can remain indefinitely, parameterized by a cyclic phase $\phi \in [0, 2\pi)$ and a nominal forward speed $v_p \ge 0$.
  - **Notation:** uppercase initials identify the posture/gait; a trailing lowercase **`b`** denotes an **`in-control` ball-carrying pose**.
  - **Current node set $P$:**
    - *No-ball locomotion:* `S` (Standing), `SW` (Standing Wide — wide stance with crossed arms and subtle head nod), `W` (Walking), `R` (Running).
    - *With-ball locomotion:* `Sb` (Standing with Ball), `SCb` (Standing Control with Ball — strong-foot sole on top of the ball), `SJb` (Standing Juggling with Ball — upright keep-uppy on the strong foot up to hip height), `Wb` (Walking with Ball), `Rb` (Running with Ball).
    - *Ground postures:* `GB` (Ground Back), `GF` (Ground Front).
- **$T \subseteq P \times P$ (Transitions — directed edges):** finite-duration kinematic curves moving a mannequin from a source pose $p_1$ to a target pose $p_2$, denoted $p_1 \to p_2$.
  - There are no one-shot poses or automatic chained transitions: every transient motion (falls, stand-ups, traps, kicks, gait shifts) is represented as a directed edge in $T$.
  - **Variants & compact naming rule:** an edge $e = (p_1 \to p_2) \in T$ may define a non-empty set of behavioral variants $V(e)$ (e.g., driven by ball height, speed, or impact direction). When $|V(e)| = 1$, the edge carries no variant label; when $|V(e)| \ge 2$, each variant $v \in V(e)$ is labeled with a compact code formed by an uppercase action prefix plus a disambiguating capitalized suffix:
    - **Stop (`S`):** `SL` (Stop Low — foot), `SH` (Stop High — chest).
    - **Kick (`K`):** `KPa` (Kick Pass), `KS` (Kick Soft), `KPo` (Kick Power).
  - **Current edge families in $T$:**
    - *Intra-group gait transitions* ($|V| = 1$): all directed pairs within $\{S, W, R\}$ and $\{Sb, Wb, Rb\}$, plus `S <-> SW` (stepping the strong foot out/in while folding/unfolding arms), including low-slip launches (`S/Sb -> W/Wb/R/Rb`), continuous-phase gait shifts (`W/Wb -> R/Rb`), and hard braking (`R -> S`).
    - *Fall & stand-up transitions* ($|V| = 1$, variant-ready): `S/W/R -> GB`, `S/W/R -> GF`, `Sb/Wb/Rb -> GB`, `Sb/Wb/Rb -> GF` (detaching the ball loosely into `free` physics / roll on fall), `GB -> S`, `GF -> S`, `GF -> R` (faster 3-phase push-up & knee tuck followed by a forward-leaning sprint drive off the planted strong foot).
    - *Ball-control stance transitions* ($|V| = 1$): `Sb <-> SCb` (stepping onto/off the ball) and `SCb <-> SJb` (2-phase 45° scoop into juggling and drop-and-trap back to foot-on-ball).
    - *Ball-trap transitions* ($|V| = 2$, $V = \{\text{SL}, \text{SH}\}$): `S/W/R -> Sb`, `W -> Wb`, `R -> Rb`, where incoming ball trajectory height automatically selects foot (`SL`) vs. chest (`SH`) control.
    - *Ball-release transitions* ($|V| = 3$, $V = \{\text{KPa}, \text{KS}, \text{KPo}\}$): `Sb -> S`, `Wb -> W/S`, `Rb -> R/W/S`, where release speed (`L`/`M`/`H`) selects the kick variant and launches a parametric post-strike ball flight.
    - *First-touch kick self-transitions* ($|V| = 3$, $V = \{\text{KPa}, \text{KS}, \text{KPo}\}$): `S -> S`, `W -> W`, and airborne leap-kick `R -> R` (with knee-bend takeoff and jump height increasing across `KPa < KS < KPo`), where a low incoming ball arrives directly onto the kicking foot and is struck immediately onto a parametric outgoing flight without an intermediate stop.

### 1.4 Execution Invariants
- **Single-transition exclusivity:** at any instant, a mannequin is either in a steady pose $p \in P$ or executing one active transition $e \in T$ over normalized progress $t \in [0, 1]$.
- **Ground-clearance invariant (runtime, every frame):** at runtime on every simulation frame, immediately after forward kinematics and before updating joint bridges, all 13 rigid bodies are analytically checked and lifted uniformly if needed so that no geometry vertex penetrates below $-\varepsilon_g$ (global tolerance `groundPenetrationTolerance = 0.02 m`).
- **Ball–mannequin interpenetration bound (verified across poses & transitions):** across all ball poses and ball-involved transitions (and `S`/`M`/`L` physiques), ball penetration into any mannequin rigid body must never exceed **`0.02 m` continuously for more than `0.10 s`**.
- **Root-level collision layer & free ball physics (`app/collisions.js`, `app/ball.js`):** collisions never alter pose or transition kinematics directly. Each mannequin is represented by a smooth vertical capsule proxy (`radius` from torso/pelvis dimensions, `yMin..yMax` from live posture height, plus live 13-part AABB for zero-overlap post-impact clearance).
  - *Mannequin–mannequin:* resolves via positional separation, exponentially damped root-level knockback, smooth heading deflection, post-impact clearance, and regime-based pose transitions (`W vs W -> S/Sb`, shallow `R vs R <= 45°` billiard tangent deflection, head-on `R vs R >= 135° -> GB`, and strength-weighted `R vs S/W` braking/falls into `GB` or `GF`). When a ball-carrying mannequin (`Sb`/`Wb`/`Rb`) falls (`-> GB`/`-> GF`), it immediately loses possession (`in-control -> free`) regardless of `technique`; in all non-fall outcomes (stopping to `Sb` or deflecting), it retains possession.
  - *Free ball & ball–mannequin:* independent `free` ball physics (gravity, light air drag, damped turf bounces, rolling friction, 3D spin, and optional invisible boundary wall rebounds). On contact with an upright mannequin, relative arrival angle $\alpha \le 45^\circ$ always triggers ball control (`S->Sb`, `W->Wb`, `R->Rb` starting smoothly at contact); $\alpha > 150^\circ$ with high ball ($y \ge \text{hipHeight}$) never controls; intermediate cases are gated by `technique` (`1–5 ★`) vs. arrival angle, relative speed, and height. Non-controlled hits produce a heavily damped rebound off the smooth capsule proxy with minimal mannequin recoil. In gameplay mode (`releaseToFreePhysics = true`), kicking transitions launch the ball directly into `in-control -> free` with post-kick self-collision immunity.
- **Human Gamer Control (`app/input.js`, `app/player.js`):** decoupled `KeyboardInputProvider` (8-way directional input across `WASD + J/K/L` and `Arrows + Z/X/C` presets) and `GamepadInputProvider` (active `requestAnimationFrame` W3C Gamepad API polling loop with `0.20` radial deadzone on L-stick for continuous 360° direction, `B0` Pass, `B2` Shoot, and `B7` digital/analog Sprint) representing a `human-gamer` feeding `PlayerController`, which manages parametric `Agility`-scaled angular steering across `S/Sb/SJb`, `W/Wb`, and `R/Rb` (linearly decreasing with gait speed and ball possession, with `5★` no-ball matching the reference rates), `Speed`-scaled sprint (`R`/`Rb`), `Stamina` drain/recovery with exhaustion hysteresis, and charge-and-aim kicks both in possession (`Sb/Wb/Rb -> S/W/R`) and as live **first-touch kicks** (`S->S`, `W->W`, airborne `R->R`) when pressing `A`/`B` near a `free` ball (suppressing auto-pickup while armed, locking heading so directional input steers `±45°` aim and concordant/discordant loft, and launching real `free` physics trajectories).
- **Procedural Sound Engine (`app/sound.js`):** zero-asset Web Audio API synthesizer active across all workspace tabs via a unified event dispatcher (`SoundEngine.emit(event)` over the `SOUND_EVENTS` catalog); see **Section 1.5** for the complete sound emission specification.

### 1.5 Sound Emission Architecture & Event Catalog
All field audio is synthesized procedurally in Web Audio API (`app/sound.js`) and dispatched through `SoundEngine.emit({ type, position: { x, y, z }, ...params })`.

- **Global output chain & spatialization (all field events):**
  - **Active tabs & mute:** active across all workspace tabs (`Aesthetics`, `Poses`, `Poses Show`, `Collisions`, `Play`), gated globally by the top-bar `🔊`/`🔇` toggle and unlocked on the first user gesture.
  - **Camera-distance attenuation:** smooth bounded curve $\text{gain}(d) = 1.0 + 0.45 \cdot \tanh\!\left(\frac{15.0 - d}{8.5}\right) \in [0.55, 1.45]$ computed from 3D Euclidean distance $d$ between `position` and the active camera (`1.0×` baseline at medium distance `15 m`).
  - **Stereo pan & master limiter:** horizontal pan $\in [-0.55, +0.55]$ proportional to field $X$, routed through a master `DynamicsCompressorNode` soft limiter.
  - **Randomization:** every event applies per-trigger random micro-variation on pitch, filter cutoff/formants, duration, and gain to avoid mechanical repetition.

| Event `type` (`SOUND_EVENTS`) | Category | When it triggers | Where it is emitted | Parameter dependencies |
| :--- | :--- | :--- | :--- | :--- |
| `ball.kick` | Ball touch (2-layer) | At the exact foot-strike instant of any kick release (`Sb/Wb/Rb -> S/W/R` or first-touch `S/W/R -> S/W/R`), both in live `free` mode and in preview mode (`Poses` / `Poses Show`) | `app/ball.js` (`#launchReleasedFlight`) | `action` (`pass` tighter sine tap vs. `shoot` deeper triangle + sub-punch), `energy` (normalized launch speed or non-max preset in preview mode), `position`, random jitter (`±6–9%`) |
| `ball.bounce` | Ball touch (2-layer) | When a `free` ball hits the turf with vertical speed `\|vy\| > bounceStopVy` or when a preview `SH` chest trap drops to the turf (min `35 ms` cooldown) | `app/ball.js` (`#stepFreePhysics`, `#evaluateTrapTransitionBallLocalPos`) | `energy` (from vertical impact speed `\|vy\|`), `position`, random jitter |
| `ball.control` | Ball touch (2-layer) | When a `free` ball enters control (`Play`/`Collisions`) or at contact of a scripted trap (`SL`/`SH` in `Poses`/`Poses Show`) | `app/tabs/play-tab.js`, `app/tabs/collisions-tab.js`, `app/ball.js` | `energy` (from relative impact speed), `isHigh` (`SH` darker chest cushion vs. `SL` crisper foot tap), `position`, random jitter |
| `ball.rebound` | Ball touch (2-layer) | When a `free` ball rebounds off a mannequin capsule without control | `app/tabs/play-tab.js`, `app/tabs/collisions-tab.js` (from `CollisionEngine`) | `energy` (from relative impact speed), dull low-cutoff body timbre, `position`, random jitter |
| `ball.dribble` | Ball touch (2-layer) | Rising edge of each foot-push touch in `Wb`/`Rb` and each upward foot tap in `SJb` (min `45 ms` cooldown) | `app/ball.js` (`#evaluatePoseBallLocalPos`) | `pose` (`Wb` softest, `Rb` brisker, `SJb` brightest tap), `position`, random jitter |
| `voice.collision` | Vocalization (3-formant) | On mannequin–mannequin collision (`kind: 'bump'` for non-fall hits, `kind: 'fall'` for `GB`/`GF` falls) or non-collision `GB`/`GF` fall in any tab (`Aesthetics`, `Poses`, `Poses Show`, `Collisions`, `Play`, `Tactics`) | `app/tabs/collisions-tab.js`, `app/tabs/play-tab.js`, `app/tabs/poses-show-tab.js`, `app/tabs/tactics-tab.js`, `app/app.js` | `shoulderWidth` (`S` ~178 Hz / `×1.13` formants, `M` ~128 Hz, `L` ~90 Hz / `×0.87`), `kind` (`bump` short single-note `~95–190 ms` vs. `fall` longer descending two-note `~280–460 ms`), `fallPose` (`GB` open vs. `GF` darker), `intensity` (collision force or `0.5` default), `delaySec` stagger, `position`, wide jitter (`±15%` pitch, `±19%` duration) |
| `voice.maxShot` | Vocalization (formant + plosive) | Exclusively at foot strike of a **Shoot (`B`)** executed at **100% kick power bar** in `Play` (`isMaxPowerShot`; never emitted in preview tabs) | `app/ball.js` (`#launchReleasedFlight`, flagged by `app/player.js`) | `syllable` (`'bim'` for first-touch `S/W/R -> S/W/R`: voiced `/b/` → sustained `/i/` → fading nasal `/m/`; `'pah'` for in-possession `Sb/Wb/Rb -> S/W/R`: voiceless `/p/` burst → sustained open `/a/`), tennis-effort duration (`~650–890 ms`) tapering across the second half, `shoulderWidth` (`S`/`M`/`L` chest pitch & formant scaling), `position`, random jitter (`±13–14%`) |

### 1.6 Configurable Parameter Architecture
- **Authoritative catalog (`app/params.js`):** cleanly separates the project's high-impact tunable parameters (`CONFIGURABLE_PARAMS`) from internal animation constants in `app/config.js`.
- **Schema per parameter:** every entry explicitly documents its **role** (code comment + UI tooltip), **category**, **default** value, **type** (`number` with `{ min, max, step, unit }` for dimensional quantities, or `categorical` with a fixed `options` domain), and a live `apply(value, runtime)` hook.
- **Categories (10):** `Ball Physics`, `Locomotion & Stamina`, `Kicks & First Touch`, `Collisions & Control`, `Offball Agent`, `Formations`, `Audio`, `HUD`, `Mannequin Geometrics`, and `Visual & Pitch`.
- **Online in-memory execution (`ParamRegistry`):** edits mutate `Config` and live subsystem handles (`physicsWorld`, `sceneRenderer`, `soundEngine`) immediately across all tabs without persisting to disk; defaults remain immutable in code and can be restored per parameter, per category, or globally at any time.

### 1.7 Control Hierarchy, AI Agents (`gamer` / `offball-agent`) & Formations
- **Team-normalized interface:** all spatial coordinates and directions crossing the simulator↔agent boundary are expressed in team-relative normalized pitch coordinates $\mathbf{q} = (u, v) \in [-1, 1]^2$ ($u = -1$ own goal, $u = +1$ opponent goal; $v = -1$ left flank, $v = +1$ right flank). The simulator applies the pitch-side sign transform ($\text{side} \in \{+1, -1\}$) externally, so every agent policy is invariant to which half the team defends.
- **Control ownership invariant:** at every instant, each team has **exactly one** active `player` governed by its `gamer` (`human-gamer` or `cpu-gamer`) and **all remaining** `player`s governed individually by an `offball-agent`. Because at most one `player` per team holds the ball, a `player` in possession is *always* controlled by its team's `gamer` — an `offball-agent` never controls a ball carrier.
- **Action-space parity & execution cadence:** every autonomous component has an action space strictly consistent with `player` capabilities (`cpu-gamer` presses conceptually the exact same controls as `human-gamer`, while `offball-agent` uses only the movement subset). Each component evaluates observations and updates its action at a predefined frequency no higher than the simulation loop ($f_{\text{plan}}(I) \le f_{\text{move}} \le f_{\text{sim}}$ and $f_{\text{gamer}} \le f_{\text{sim}}$), holding its last action between ticks (*zero-order hold*). Every emitted motor action routes through the same `PlayerController`, enforcing `Speed`, `Agility`, `Stamina`, and pose-transition constraints uniformly.

| Component | Multiplicity | Update Cadence | Observation Space $\mathcal{O}$ | Action Space $\mathcal{A}$ | Policy / Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`human-gamer`** | 1 per human team | Continuous input | Viewport | $(\{\varnothing\} \cup \mathbb{S}^1) \times \{A, B, C, D\}$ | Direct keyboard / gamepad control of the active `player` (direction/idle, `A` Pass/Tackle, `B` Shoot/Slide, `C` Sprint, future `D` Switch) |
| **`cpu-gamer`** | 1 per CPU team | $f_{\text{gamer}} \le f_{\text{sim}}$ | $\mathcal{O}_{\text{gamer}}$ *(to be defined)* | $(\{\varnothing\} \cup \mathbb{S}^1) \times \{A, B, C, D\}$ | Active-`player` AI with strict input parity with `human-gamer` (to be implemented; may itself include an internal planner) |
| **`offball-agent-planner`** | 1 per non-active `player` | $f_{\text{plan}}(I)$ (scaled by `intelligence` $I \in \{1..5\}$) | Minimal sufficient tuple: currently $(\mathbf{b},\, \text{poss},\, \text{formation},\, \text{role})$ with $\mathbf{b} \in [-1, 1]^2$ | $\mathbf{p}^* \in [-1, 1]^2$ (normalized target position) | Tactical off-ball policy — currently an FSM with a single state **`T`** (*Reach Target*) evaluating the formation law; future states (e.g., press, get open) will expand $\mathcal{O}_{\text{plan}}$ minimally as needed |
| **`offball-agent-mover`** | 1 per non-active `player` | $f_{\text{move}}$ ($f_{\text{plan}}(I) \le f_{\text{move}} \le f_{\text{sim}}$) | $(\mathbf{p}^*,\, \mathbf{p},\, \theta)$ *(target, own normalized position, own heading; stamina excluded for now; obstacle positions deferred)* | $(d \in \{\varnothing\} \cup \mathbb{S}^1,\ \text{sprint} \in \{0, 1\})$ | Motor target-tracker driving `PlayerController` with stop/resume hysteresis and sprint distance/turn-angle gating |

- **Formation laws (`app/formations.js`):** each formation defines 11 uniquely labeled roles in team-normalized coordinates $(u, v) \in [-1, 1]^2$. Each role specifies an attacking anchor, defending anchor, ball-shift weights $(k_u, k_v)$, and a clamped tactical corridor $[u_{\min}, u_{\max}] \times [v_{\min}, v_{\max}]$ bounding the target $\mathbf{p}^*$ in state `T` (never physically constraining the `player` on the pitch). Two formation-wide elastic shape rules deform all outfield targets relative to the ball:
  - *Out of possession:* narrower team block (`defenseWidthScale`) with distance-weighted compression toward the ball (`defenseFarPull`, pulling far-side players inward most).
  - *In possession:* wider team spread (`attackWidthScale`); whenever the ball enters either outer 33% flank channel ($|b_v| \ge 1/3$), opposite-flank players stretch wider toward the far touchline (`attackFlankFarStretch`) while nearby players step closer to offer short support (`attackFlankNearSupport`).
  - Available formations: **`4-4-2`** (`GK`, `LB`, `LCB`, `RCB`, `RB`, `LM`, `LCM`, `RCM`, `RM`, `LF`, `RF`) and **`3-5-2`** (`GK`, `LCB`, `CB`, `RCB`, `LWB`, `LCM`, `CDM`, `RCM`, `RWB`, `LF`, `RF`).

---

## 2. Game Parts Tester UI

The current browser application serves as the **Game Parts Tester** — an interactive visual workbench for designing, tuning, and visually verifying mannequin aesthetics, poses, transitions, and ball trajectories before full match gameplay is wired in.

### 2.1 Shared Workspace Shell
- **Top bar:** displays the left-sidebar collapse/expand button, app version, workspace tab switcher, and compact simulation controls on the right (**Time Scale / Pause** `0x` / `0.25x` / `0.5x` / `1.0x` / `1.5x`, **Camera** toggle buttons `Free` orbit camera / `🏟️` 30° wide midfield TV broadcast pan / `🏃` tight player follow, a circular-arrow **Reset** icon button, and a **`🔊`/`🔇` Sound** toggle active across all tabs).
- **Left control panel:** dedicated entirely to the active tab's controls (collapsible to dedicate the full viewport to the 3D scene).
- **3D Pitch Viewport:** renders the green pitch with free orbit/zoom camera controls, an overlaid light-green **measurement grid** (1 m primary lines, 20 cm secondary lines on test pitches; 5 m / 1 m on regulation full pitch), and a non-interactive top-right **Subsystem Status** badge bar showing in green (enabled) or red (disabled) which simulation layers are active in the current tab: **`Sequences`** (poses & transitions), **`Physics`** (collisions & free ball), and **`Offball Agent`** (`offball-agent-planner` & `offball-agent-mover`).

### 2.2 Tabs & Use Cases
1. **`Aesthetics`** — *Visual design of a single mannequin.*
   - Used to tune physical proportions (`S`/`M`/`L`), skin and hair colors, head features (hair, beard, nose), and procedural kit models/colors (shirt, shorts, socks), while previewing the mannequin across base non-ball poses (`S`, `SW`, `W`, `R`, `GB`, `GF`).
   - All aesthetics changes propagate to the other tabs automatically.
2. **`Poses`** — *Interactive testing of poses, transitions, and ball trajectories.*
   - Used to verify individual poses and every directed transition on a single mannequin under different body proportions and strong-foot settings (`L`/`R`).
   - Replaces flat pose buttons with a clickable **Pose–Transition Graph** showing all nodes, directed edges, and multi-variant codes (`SL`/`SH`, `KPa`/`KS`/`KPo`): clicking a specific variant label triggers that variant directly, while clicking a destination node or edge selects the default medium variant (`KS` for speed-based kicks) using the **Ball Trajectory** grid (**Angle** In/Out, **Height** In/Out, **Speed** In).
3. **`Poses Show`** — *Visual regression bench (multi-mannequin showcase).*
   - Extends the pitch to `26 m` and lines up **12 synchronized mannequins** inheriting the current `Aesthetics` configuration by default, with a **Physical + Sport + Kit** section (**Randomize** to independently randomize every mannequin's dimensions, head features, colors, preferred foot, sport ratings, and kit; **Uniform** to restore all mannequins to the `Aesthetics` settings):
     - 9 ball-interaction lanes (`3 S/Sb`, `3 W/Wb`, `3 R/Rb`, differentiated by `L`/`M`/`H` ball speed) continuously trapping and releasing balls.
     - 3 fall/stand-up lanes (`S`, `W`, `R`) alternating between `GF` and `GB` falls, standing back up through `S` (pausing 1 s in `S` before resuming `W`/`R`).
   - Used to inspect realism, synchronization, and regressions across the main pose and transition families at a glance.
4. **`Collisions`** — *Interactive collision testing bench.*
   - Always keeps Mannequin A (primary kit, `Pose` `S`/`W`/`R`, `Strength` `1–5 ★`, `Technique` `1–5 ★`) paired exclusively with either:
     - **Mannequin B** (contrasting kit, `Pose` `S`/`W`/`R`, `Has Ball` toggle for `Sb`/`Wb`/`Rb` possession testing, `Strength` `1–5 ★`, `Technique` `1–5 ★`, incidence angles `0°`–`180°`, `Center`/`Off-Center` offset), or
     - **Free Ball** (`Speed` `L`/`M`/`H`, `Height` `L`/`LM`/`HM`/`H`, relative `Arrival Angle` `0°`–`180°`, ballistic launch with invisible perimeter wall rebounds).
   - Includes synchronized collision spawning, a **Replay Collision** trigger, and a live **Last Impact** readout.
5. **`Play`** — *Interactive `human-gamer` single-player sandbox.*
   - Connects a `human-gamer` via `PlayerController` (`WASD`, `Arrows`, or `Gamepad 1` with live visual keycap / L-stick & button feedback) to a live `free`/`in-control` ball on the pitch.
   - Supports full gameplay loop (auto-pickup `free -> in-control`, walk/sprint with `Speed` & `Stamina`, charge-and-aim pass/shoot `in-control -> free`, live first-touch kicks `S->S`/`W->W`/`R->R`, and double-tap `C` in `Sb` for in-place rotating `SJb` juggling returning to `Sb` on any button press), live Sport Characteristics editing, a **Physical + Kit** (`Randomize` / `Uniform`) section, and 3-option placement (**Screen Bottom**, **Above Player**, **Below Player**) for both the **Stamina** and **Kick Power** bars (synchronized with `Parameters -> HUD`).
6. **`Tactics`** — *Full-pitch 11 vs. 11 tactical formation, physics & `offball-agent` test bench.*
   - Expands the pitch to regulation `105 m × 68 m` (with penalty areas, 6-yard boxes, center circle, and adaptive `5 m / 1 m` grid) and spawns two 11-player teams (`Team A` blue `→`, `Team B` red `←`, distinct goalkeeper kits), all driven by `offball-agent` (`offball-agent-planner` in state `T` + `offball-agent-mover`) through `PlayerController` with live `CollisionEngine` mannequin–mannequin physics and spatialized `SoundEngine` collision/fall vocalizations (all three subsystem badges enabled: `Sequences`, `Physics`, `Offball Agent`).
   - Left sidebar provides independent formation selectors for **Team A (Blue)** and **Team B (Red)** (`4-4-2`, `3-5-2`), a binary **Ball Possession** toggle (`Team A` vs. `Team B`), an interactive **2D Formation Diagram** (showing Team A / Blue's live player positions, revealing each role's uniform-color tactical corridor on hover) where clicking/dragging places the ball, and a **Physical + Sport** (`Randomize` / `Uniform`) section keeping the Blue/Red/GK team kits fixed.
   - Overlays overhead **`ROLE · STATE`** pills (e.g., `LCB · T`) and batched ground-projected player→target lines in the 3D viewport.
7. **`Parameters`** — *Online impact-analysis workbench for high-impact parameters.*
   - Exposes all parameters cataloged in `app/params.js` grouped by category with category filter pills and a live modified-count badge on the tab button.
   - Displays range sliders (with measurement units and explicit default markers) for numeric parameters and domain pills (marking the default option) for categorical parameters, plus single-parameter (`↺`), per-category, and global **Reset All** controls.
