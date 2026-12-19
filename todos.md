# TODO List — 3D Soccer Game Development

Current state: **`v0.5.11`** (modular ES codebase under `app/` + Node single-file builder `build.mjs`, tabbed playground UI with collapsible left sidebar (`Aesthetics`, `Poses`, `Poses Show`) and interactive SVG pose-transition graph, 13-rigid-body flat-faced prism mannequin with single-buffer joint bridges, parametric head features + skin/hair palettes, procedural GLSL vector kits, green `20m × 12m` pitch with 1m/20cm visual-test grid, unified periodic poses `S`, `W`, `R`, `Sb`, `Wb`, `Rb`, `GB`, `GF`, low-slip gait transitions `launchStandToMove` and `shiftGait`, `R->S`, variant-ready fall/stand-up transitions `S/W/R->GB`, `S/W/R->GF`, `GB->S`, `GF->S`, cross-group ball-trap transitions `S/W/R->Sb`, `W->Wb`, `R->Rb`, all 18 ball-release transitions `{Sb->S, Wb->W/S, Rb->R/W/S} × {pass, soft, power}`, global ground-clearance enforcement, and 12-mannequin visual test bench).

---

## Recently Completed (v0.5.x)
- [x] **Modular ES structure & Node build (`app/` + `build.mjs`):** split single-file app into ES modules with zero-dependency Node bundler generating `snapshots/<version>.html` and updating `snapshots/latest.html`.
- [x] **Tabbed playground UI, collapsible sidebar & pose graph (`v0.5.8`–`v0.5.11`):** `Aesthetics`, `Poses` (with clickable SVG pose-transition graph and multi-variant edge labels), and `Poses Show` tabs, collapsible left controls panel, and 1m/20cm light-green pitch measurement grid for visual inspection.
- [x] **Athletic flat-faced prism mannequin & joint bridges (`v0.5.5`–`v0.5.6`):** tapered flat-faced prisms for head and limbs, single-buffer dynamic joint bridges (12 joints, no extra rigid bodies), parametric head features (hair, beard with mouth cutout + 70s mustache, nose `S/M/L`, eyebrows), skin/hair color palettes, and green pitch.
- [x] **Procedural vector kits (`v0.5.7`):** GLSL shader-based shirt models (`Solid`, `V-Stripes`, `H-Bands` with solid primary back panel and mid-upperArm sleeves), shorts (`Short`/`Long`), and socks (`Short`/`Long`) with 8-color palette and live UI selectors.
- [x] **Ball-pose naming convention & strong-foot selector (`L`/`R`):** lowercase trailing `b` suffix (`Sb`, `Wb`, `Rb`), all ball poses and transitions parameterized relative to preferred foot.
- [x] **Base ball poses & low-slip gait transitions (`v0.5.11`):** `Sb`, `Wb`, `Rb`, `Wb<->Rb`, `Sb<->[Wb,Rb]`, refined elastic ball dynamics, faster `R` sprint pose, hard-braking `R->S`, locked stance-foot `launchStandToMove` (`S/Sb->W/Wb/R/Rb`), and continuous live-phase `shiftGait` (`W/Wb->R/Rb`).
- [x] **Unified periodic-pose & fall transitions (`v0.5.11`):** removed `one-shot` pose (`FB`) and automatic transitions; refactored backward falls into variant-ready `S/W/R->GB` transitions; added prone `GF` pose (overhead 120°-bent arms, perpendicular toes at `y = 0`), speed-scaled `S/W/R->GF` forward dives, and 3-phase `GF->S` stand-up (push-up, hip-lift + strong-knee plant, strong-leg push).
- [x] **Ball-trap cross-group transitions (`v0.5.8`):** `S/W/R->Sb`, `W->Wb`, and `R->Rb` with automatic low (foot) / high (chest) trap selection driven by incoming ball height (`Ball Trajectory` speed/height/angle controls).
- [x] **Ball-release transitions (`pass`, `soft`, `power`, `v0.5.10`):** all 18 transitions (`Sb->S`, `Wb->W/S`, `Rb->R/W/S` × 3 speeds), progressive 90° inside-foot pass ("piattone"), single-leg grounded plant on moving kicks, two-phase torso counter-rotation, arms, and natural head follow-through on `power` shots, and parametric `5.0m` post-strike ball flight.
- [x] **Global ground-clearance enforcement:** analytical clearance check keeping all mannequin limbs within `Config.physics.groundPenetrationTolerance` (`0.02m`) across all poses, transitions, and `S/M/L` physiques.
- [x] **`Poses Show` visual test tab (`v0.5.9`–`v0.5.11`):** 12-mannequin synchronized showcase on an extended 26m pitch (`3 S/Sb`, `3 W/Wb`, `3 R/Rb` across `L/M/H` speeds + `3` alternating `GF`/`GB` fall lanes for `S`/`W`/`R`) inheriting live Aesthetics settings.
- [x] **Doubled pitch (`20m × 12m`)** with full framing at ~45°.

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
