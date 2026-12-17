# TODO List — 3D Soccer Game Development

Current state: **`v0.5.4`** (13-rigid-body parametric mannequin, `20m × 12m` pitch, poses `S`, `W`, `R`, `Sb`, `Wb`, `Rb`, `FB`, `GB`, transitions `FB->GB`, `GB->S`, `Wb<->Rb`, `Sb<->[Wb,Rb]`, strong-foot selector `L/R`, and static/elastic `in-control` ball with smooth interpolation during transitions).

---

## Recently Completed (v0.5.x)
- [x] **Ball-pose naming convention:** lowercase trailing `b` suffix (`Sb`, `Wb`, `Rb`).
- [x] **`Sb` pose (Standing with Ball):** ball stationary in front of the preferred foot's toe.
- [x] **Strong-foot selector (`L`/`R`) in UI:** `Sb`, `Wb`, `Rb` parameterized relative to the preferred foot.
- [x] **Base ball transitions:** `Wb<->Rb` and `Sb<->[Wb,Rb]` with smooth ball interpolation in local space.
- [x] **Refined elastic dynamics:** fast initial impulse in `Wb` (softer) and `Rb` (max distance reduced to 70%, vertical arc only while moving away).
- [x] **Doubled pitch (`20m × 12m`)** with full framing at ~45°.

---

## High Priority (Core Gameplay & Physics)
- [ ] **Cross-group transitions (ball / no-ball):** define and implement dedicated transitions between poses without the ball (`S`, `W`, `R`) and with the ball (`Sb`, `Wb`, `Rb`), plus any one-shot kick/shoot/trap (`b`) poses.
- [ ] **`free` ball mode (free physics):** implement the `in-control -> free` transition, damped bounces on the pitch, and rolling friction.
- [ ] **Ball-mannequin collisions (`free`):** handle selective impacts between the free ball and mannequin segments based on relative velocity.
- [ ] **Basic ball actions:** shooting/kicking, passing, and trapping/pickup to return from `free` to `in-control`.
- [ ] **Human player control (Keyboard):** `InputProvider` layer to move the mannequin freely (direction + automatic transition between `S`, `W`, `R` / `Sb`, `Wb`, `Rb`).
- [ ] **Tackles and falls (`FB`):** trigger falls from collisions between two mannequins or challenges on the ball.

## Medium Priority (Match Structure & AI)
- [ ] **Goals and pitch rules:** add goals, goal detection, sidelines/endlines, and restarts/throw-ins.
- [ ] **Local 1v1 multiplayer (2 players):** second controllable mannequin with dedicated key bindings or gamepad.
- [ ] **CPU intelligence (`CPUAgent`):** decision-making logic for the computer-controlled opponent.
- [ ] **Minimalist match HUD:** score, timer, and optional status/possession indicators.
- [ ] **Procedural kits for mannequins:** dynamic texture generation for jerseys and shorts (striped patterns, bands, team colors, and back numbers via `CanvasTexture`) with no external assets.

## Low Priority (Polish, Audio & Peripherals)
- [ ] **Game controller support (Gamepad):** **W3C Gamepad API** integration (`gamepadconnected`, loop polling, deadzone handling, and smooth analog stick remapping to `PlayerIntent`).
- [ ] **Procedural sound effects (`SoundEngine`):** synthesis via **Web Audio API** without external files (kicks, bounces, `FB` fall thud, whistle) scaled to actual impact energy.
- [ ] **Procedural adaptive music:** retro-synth / chiptune sequencer via **Web Audio API** with dynamic BPM or layers reacting to match state.
- [ ] **Dynamic commentary (`CommentaryEngine`):** speech synthesis via **Web Speech API** using placeholder templates, `pitch`/`rate` modulation for queued phrases, priority/interruption system, anti-repetition memory, and cooldowns.
