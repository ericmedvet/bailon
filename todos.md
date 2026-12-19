# TODO List — 3D Soccer Game Development

Current state: **`v0.6.1`** (modular ES codebase under `app/` + Node single-file builder `build.mjs`, **Game Parts Tester** tabbed UI with collapsible left sidebar, `0.25x`–`1.5x` time scale, compact In/Out Ball Trajectory grid, and interactive SVG pose-transition graph (`Aesthetics`, `Poses`, `Poses Show`), 13-rigid-body flat-faced prism mannequin with 12 joint bridges, parametric head features + skin/hair palettes, procedural GLSL vector kits, green `20m × 12m` pitch with 1m/20cm inspection grid, full pose graph $G = (P, T)$ across 11 periodic poses (`S`, `SW`, `W`, `R`, `Sb`, `SCb`, `SJb`, `Wb`, `Rb`, `GB`, `GF`) with compact multi-variant codes (`SL`/`SH`, `KPa`/`KS`/`KPo`), 3×3 first-touch kick self-transitions (`S/W/R -> S/W/R`), ball-control/juggling stances (`Sb <-> SCb <-> SJb`), fast sprint stand-up (`GF -> R`), low-slip gait transitions, zero foot–ball overlap in `Wb`/`Rb`, runtime ground-clearance enforcement, global ball–mannequin interpenetration verification, `game-structure.md` formal reference, and 12-mannequin visual test bench with per-mannequin randomize/uniform appearance controls).

---

## Recently Completed (v0.5.x – v0.6.1)
- [x] **Modular ES structure, Node build & living architecture docs (`app/`, `build.mjs`, `game-structure.md`):** split single-file app into ES modules with zero-dependency Node bundler generating `snapshots/<version>.html`, updating `snapshots/latest.html`, and formalizing game structure, notation, and routine verification checks.
- [x] **Game Parts Tester UI, pose graph & metric pitch grid (`v0.5.8`–`v0.6.0`):** `Aesthetics`, `Poses` (clickable SVG pose-transition graph with self-loops, compact variant codes `SL`/`SH` & `KPa`/`KS`/`KPo`, compact In/Out Ball Trajectory grid), and `Poses Show` tabs, collapsible sidebar, `0.25x` time scale, and 1m/20cm pitch measurement grid.
- [x] **Athletic flat-faced prism mannequin & joint bridges (`v0.5.5`–`v0.5.6`):** tapered flat-faced prisms for head and limbs, single-buffer dynamic joint bridges (12 joints, no extra rigid bodies), parametric head features (hair, beard with mouth cutout + 70s mustache, nose `S/M/L`, eyebrows), skin/hair color palettes, and green pitch.
- [x] **Procedural vector kits (`v0.5.7`):** GLSL shader-based shirt models (`Solid`, `V-Stripes`, `H-Bands` with solid primary back panel and mid-upperArm sleeves), shorts (`Short`/`Long`), and socks (`Short`/`Long`) with 8-color palette and live UI selectors.
- [x] **Base ball poses, low-slip gaits & non-overlapping dribble (`v0.5.11`–`v0.6.0`):** `Sb`, `Wb`, `Rb`, `Wb<->Rb`, `Sb<->[Wb,Rb]`, faster `R` sprint, hard-braking `R->S`, locked stance-foot `launchStandToMove`, continuous live-phase `shiftGait`, and exact toe-reach ball positioning in `Wb`/`Rb` eliminating foot–ball overlap.
- [x] **Unified periodic-pose & fall transitions (`v0.5.11`–`v0.6.1`):** removed `one-shot` pose (`FB`) and automatic transitions; variant-ready `S/W/R->GB` and speed-scaled `S/W/R->GF` forward dives, prone `GF` pose, 3-phase `GF->S` stand-up, and fast sprint-launch `GF->R`.
- [x] **Ball-trap (`SL`/`SH`), ball-release & first-touch self-transitions (`KPa`/`KS`/`KPo`, `v0.5.8`–`v0.6.0`):** `S/W/R->Sb`, `W->Wb`, `R->Rb`, all 18 ball-release transitions (`Sb/Wb/Rb -> S/W/R`), and all 9 first-touch self-transitions (`S->S`, `W->W`, and airborne leap-kick `R->R` with extended non-kicking gather takeoff).
- [x] **Expressive & technical standing poses (`v0.6.0`):** foot-on-ball `SCb` (`Sb<->SCb`), upright keep-uppy `SJb` (ball centered at 80% along flat foot, nearly-extended leg, `SCb<->SJb` 45° scoop & drop), and wide crossed-arms `SW` (`S<->SW`).
- [x] **Routine verification invariants (`v0.6.0`):** runtime ground-clearance enforcement (`<= 0.02m`), finite `NaN`/`Inf` safety in `lerpPoseState`, and global ball–mannequin interpenetration verification (`<= 0.02m` for `<= 0.10s` across all `S`/`M`/`L` poses and transitions).
- [x] **`Poses Show` visual test tab (`v0.5.9`–`v0.6.1`):** 12-mannequin synchronized showcase on an extended 26m pitch (`3 S/Sb`, `3 W/Wb`, `3 R/Rb` across `L/M/H` speeds + `3` alternating `GF`/`GB` fall lanes) inheriting live Aesthetics settings, with **Randomize Appearance** and **Uniform Appearance** controls.

---

## High Priority (Core Gameplay & Physics)
- [ ] **Remaining cross-group transitions (as needed):** ball-possession fall transitions (`Sb/Wb/Rb->GB/GF`) and any missing direct transitions (`S->Wb/Rb`, `W->Rb`, `R->Wb`).
- [ ] **`free` ball mode (free physics):** implement the `in-control -> free` transition, damped bounces on the pitch, and rolling friction.
- [ ] **Ball-mannequin collisions (`free`):** handle selective impacts between the free ball and mannequin segments based on relative velocity.
- [ ] **Gameplay ball actions (`free <-> in-control`):** connect live shooting/passing and automatic front-facing trapping/pickup between `free` ball physics and `in-control` transitions.
- [ ] **Human player control (Keyboard):** `InputProvider` layer to move the player freely (direction + automatic transitions between `S`, `W`, `R` / `Sb`, `Wb`, `Rb`).
- [ ] **Tackles and falls (`GB`/`GF`):** trigger falls from collisions between two players or challenges on the ball.

## Medium Priority (Match Structure & AI)
- [ ] **Player sport characteristics:** define player-level attributes (*speed*, *strength*, *agility*, *stamina*, *technique*, *intelligence*) and how they govern gameplay mechanics — keeping a clear distinction between a **mannequin** (the 3D model and its motions) and a **player** (a mannequin embedded in game mechanics).
- [ ] **Goals and pitch rules:** add goals, goal detection, sidelines/endlines, and restarts/throw-ins.
- [ ] **Local 1v1 multiplayer (2 players):** second controllable player with dedicated key bindings or gamepad.
- [ ] **CPU intelligence (`CPUAgent`):** decision-making logic for the computer-controlled opponent.
- [ ] **Minimalist match HUD:** score, timer, and optional status/possession indicators.
- [ ] **Back squad numbers & extra kit details:** render player numbers on the reserved solid primary back panel (e.g., via `CanvasTexture` decal) and add any additional kit patterns/presets.

## Low Priority (Polish, Audio & Peripherals)
- [ ] **Generative pitch decorations (sponsor boards):** procedurally generated perimeter advertising/sponsor boards around the pitch without external image assets.
- [ ] **Game controller support (Gamepad):** **W3C Gamepad API** integration (`gamepadconnected`, loop polling, deadzone handling, and smooth analog stick remapping to `PlayerIntent`).
- [ ] **Procedural sound effects (`SoundEngine`):** synthesis via **Web Audio API** without external files (kicks, bounces, fall thud, whistle) scaled to actual impact energy.
- [ ] **Procedural adaptive music:** retro-synth / chiptune sequencer via **Web Audio API** with dynamic BPM or layers reacting to match state.
- [ ] **Dynamic commentary (`CommentaryEngine`):** speech synthesis via **Web Speech API** using placeholder templates, `pitch`/`rate` modulation for queued phrases, priority/interruption system, anti-repetition memory, and cooldowns.
