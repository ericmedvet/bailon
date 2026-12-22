import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { createActivePlayerRing, createHeightScaledBallRing } from '../renderer.js';
import { CollisionEngine } from '../collisions.js';
import { KEYMAP_PRESETS, KeyboardInputProvider, GamepadInputProvider } from '../input.js';
import { PlayerController } from '../player.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  createControlSection,
  styleToggleButton,
  buildSportCharacteristicsSection,
  buildRandomMannequinProfile,
  buildRandomizeUniformSection
} from '../ui-helpers.js';

const INPUT_MODE_OPTIONS = [
  { key: 'wasd',     label: 'WASD' },
  { key: 'arrows',   label: 'Arrows' },
  { key: 'gamepad1', label: 'Gamepad 1' }
];

const BAR_PLACEMENT_OPTIONS = [
  { key: 'bottom', label: 'Bottom' },
  { key: 'above',  label: 'Above' },
  { key: 'below',  label: 'Below' }
];

/**
 * Play tab: human keyboard control of a single player with live free-ball physics,
 * automatic ball control (free -> in-control), charge-and-aim passing/shooting
 * (in-control -> free), Stamina/Speed mechanics, and configurable HUD/Floating bars.
 */
export class PlayTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null, paramRegistry = null }) {
    this.id = 'play';
    this.label = 'Play';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: false, matchRules: false };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;
    this.paramRegistry = paramRegistry;

    this.keyboardProvider = new KeyboardInputProvider('wasd');
    this.gamepadProvider = new GamepadInputProvider(0, {
      onConnectionChange: () => this.#updateGamepadStatusBadge()
    });
    this.collisionEngine = new CollisionEngine();
    this.playMannequin = null;
    this.playBall = null;
    this.playerController = null;
    this.lastVocalizedFallTr = null;

    this.settings = {
      inputMode: 'wasd' // 'wasd' | 'arrows' | 'gamepad1'
    };

    this.rootEl = null;
    this.isActive = false;
    this.isRandomized = false;
    this.inputModeButtons = {};
    this.keyboardDiagramEl = null;
    this.gamepadDiagramEl = null;
    this.keycapEls = {};
    this.padStickDotEl = null;
    this.padButtonEls = {};
    this.padStatusDotEl = null;
    this.padStatusTextEl = null;
    this.staminaPlacementButtons = {};
    this.powerPlacementButtons = {};
    this.sportControl = null;
    this.statusReadoutEl = null;
    this.unsubscribeParams = null;

    // Viewport overlays (HUD bottom & player-anchored Above / Below bars)
    this.overlayRoot = null;
    this.hudBox = null;
    this.floatingAboveBox = null;
    this.floatingBelowBox = null;
    this.staminaBar = null;
    this.powerBar = null;
  }

  #getStaminaPlacement() {
    return Config.hud?.staminaBarPosition || 'bottom';
  }

  #getPowerPlacement() {
    return Config.hud?.powerBarPosition || 'above';
  }

  mount(container) {
    if (!this.playMannequin) {
      this.#createEntities();
    }
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }
    if (!this.overlayRoot) {
      this.#buildViewportOverlays();
    }
    if (!this.unsubscribeParams && this.paramRegistry) {
      this.unsubscribeParams = this.paramRegistry.subscribe((id) => {
        if (id === '*' || id === 'hud.staminaBarPosition' || id === 'hud.powerBarPosition') {
          this.syncAll();
        }
      });
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);
    this.sceneRenderer.setFieldLength(Config.field.length);

    if (!this.playMannequin) {
      this.#createEntities();
    }

    this.playMannequin.syncAestheticsFrom(this.primaryMannequin, {
      physical: !this.isRandomized,
      sport: true,
      kit: !this.isRandomized
    });
    this.playMannequin.setVisible(true);
    this.playBall.setEnabled(true);
    this.isActive = true;
    this.#syncActiveInputProvider();

    const viewport = document.getElementById('viewport-container');
    if (viewport && this.overlayRoot && !this.overlayRoot.parentNode) {
      viewport.appendChild(this.overlayRoot);
    }
    if (this.overlayRoot) {
      this.overlayRoot.classList.remove('hidden');
    }

    this.onReset();
  }

  onDeactivate() {
    // Sync edited sport characteristics back to primary mannequin
    if (this.playMannequin && this.primaryMannequin) {
      this.primaryMannequin.setPreferredFoot(this.playMannequin.preferredFoot);
      this.primaryMannequin.setStrength(this.playMannequin.strength);
      this.primaryMannequin.setTechnique(this.playMannequin.technique);
      this.primaryMannequin.setSpeed(this.playMannequin.speed);
      this.primaryMannequin.setStamina(this.playMannequin.stamina);
      this.primaryMannequin.setAgility(this.playMannequin.agility);
      this.primaryMannequin.setIntelligence(this.playMannequin.intelligence);
    }

    this.isActive = false;
    this.keyboardProvider.setEnabled(false);
    this.gamepadProvider.setEnabled(false);
    this.playMannequin?.setVisible(false);
    this.playBall?.setEnabled(false);
    this.playerRing?.setVisible(false);
    this.ballMarkerRing?.setVisible(false);
    if (this.overlayRoot) {
      this.overlayRoot.classList.add('hidden');
    }

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    if (!this.playMannequin || !this.playBall || !this.playerController) return;
    if (!this.isRandomized) {
      this.playMannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: false, kit: true });
    }
    this.playMannequin.clearCollisionMotion();
    this.playMannequin.rootPosition.set(-2.2, 0, 0);
    this.playMannequin.heading = Math.PI * 0.5;
    this.playMannequin.poseController.reset('standing');
    this.playMannequin.update(0);

    this.playerController.reset();
    this.collisionEngine.reset();
    this.#dropFreeBallInFront();
    this.#updateGroundMarkers();
    this.syncAll();
    this.#updateBarsAndStatus({ activeActions: {} });
  }

  syncAll() {
    for (const opt of INPUT_MODE_OPTIONS) {
      const btn = this.inputModeButtons[opt.key];
      if (btn) {
        styleToggleButton(btn, opt.key === this.settings.inputMode, 'flex-1 py-1');
      }
    }
    const isGamepad = this.settings.inputMode === 'gamepad1';
    if (this.keyboardDiagramEl) {
      this.keyboardDiagramEl.classList.toggle('hidden', isGamepad);
    }
    if (this.gamepadDiagramEl) {
      this.gamepadDiagramEl.classList.toggle('hidden', !isGamepad);
    }
    const staminaPos = this.#getStaminaPlacement();
    const powerPos = this.#getPowerPlacement();
    for (const opt of BAR_PLACEMENT_OPTIONS) {
      if (this.staminaPlacementButtons[opt.key]) {
        styleToggleButton(this.staminaPlacementButtons[opt.key], opt.key === staminaPos, 'px-1.5 py-0.5');
      }
      if (this.powerPlacementButtons[opt.key]) {
        styleToggleButton(this.powerPlacementButtons[opt.key], opt.key === powerPos, 'px-1.5 py-0.5');
      }
    }
    this.#syncActiveInputProvider();
    this.#refreshKeycapLabels();
    this.#updateGamepadStatusBadge();
    this.#attachBarsToContainers();
    this.sportControl?.sync();
  }

  #syncActiveInputProvider() {
    if (!this.isActive) {
      this.keyboardProvider.setEnabled(false);
      this.gamepadProvider.setEnabled(false);
      return;
    }
    if (this.settings.inputMode === 'gamepad1') {
      this.keyboardProvider.setEnabled(false);
      this.gamepadProvider.setEnabled(true);
    } else {
      this.gamepadProvider.setEnabled(false);
      this.keyboardProvider.setPreset(this.settings.inputMode);
      this.keyboardProvider.setEnabled(true);
    }
  }

  #getActiveInputProvider() {
    return this.settings.inputMode === 'gamepad1' ? this.gamepadProvider : this.keyboardProvider;
  }

  getCameraTarget() {
    if (this.playBall?.mode === 'free') {
      const bp = this.playBall.freePosition;
      const bv = this.playBall.freeVelocity;
      return { x: bp.x, y: 0, z: bp.z, vx: bv.x || 0, vz: bv.z || 0 };
    }
    if (!this.playMannequin) return null;
    const rp = this.playMannequin.rootPosition;
    const spd = this.playMannequin.lastTranslationalSpeed || 0;
    return {
      x: rp.x,
      y: 0,
      z: rp.z,
      vx: Math.sin(this.playMannequin.heading) * spd,
      vz: Math.cos(this.playMannequin.heading) * spd
    };
  }

  onUpdate(dt) {
    if (!this.playMannequin || !this.playBall || !this.playerController) return;

    const input = this.#getActiveInputProvider().getState();
    if (input.pass || input.shoot || input.sprint) {
      this.soundEngine?.unlock();
    }
    const hasBall = this.playBall.mode === 'in-control' && this.playBall.owner === this.playMannequin;

    this.playerController.update(dt, input, hasBall, this.playBall);
    this.playMannequin.update(dt);
    this.playBall.update(dt);

    // Vocalize any fall (GB/GF) on the Play mannequin (default medium intensity 0.5 when non-collision)
    const activeTr = this.playMannequin.poseController.transition;
    if (
      activeTr &&
      activeTr !== this.lastVocalizedFallTr &&
      (activeTr.customCurve === 'fallToGroundBack' || activeTr.customCurve === 'fallToGroundFront')
    ) {
      this.lastVocalizedFallTr = activeTr;
      this.soundEngine?.emit({
        type: SOUND_EVENTS.VOICE_COLLISION,
        kind: 'fall',
        shoulderWidth: this.playMannequin.physique?.shoulderWidth || 'M',
        fallPose: activeTr.toPose,
        intensity: 0.5,
        position: { x: this.playMannequin.rootPosition.x, y: 1.0, z: this.playMannequin.rootPosition.z }
      });
    }

    if (this.playBall.mode === 'free' && !this.playerController.suppressBallAutoControl) {
      const events = this.collisionEngine.resolveBallMannequinCollisions(this.playBall, [this.playMannequin], dt);
      if (this.soundEngine && events.length > 0) {
        for (const ev of events) {
          const energy = Math.max(0.08, Math.min(1, (ev.relSpeed || 0) / 18.0));
          const pos = this.playMannequin.rootPosition;
          this.soundEngine.emit({
            type: ev.controlled ? SOUND_EVENTS.BALL_CONTROL : SOUND_EVENTS.BALL_REBOUND,
            energy,
            isHigh: ev.variantCode === 'SH',
            position: { x: pos.x, y: ev.ballHeight ?? 0.5, z: pos.z }
          });
        }
      }
    }

    this.#updateGroundMarkers();
    this.#updateBarsAndStatus(input);
  }

  #updateGroundMarkers() {
    if (this.playerRing && this.playMannequin) {
      this.playerRing.setVisible(this.isActive);
      if (this.isActive) {
        const rp = this.playMannequin.rootPosition;
        this.playerRing.setPosition(rp.x, rp.z, this.playMannequin.heading);
      }
    }
    if (this.ballMarkerRing && this.playBall) {
      const bp = this.playBall.freePosition;
      const isAirborneFree = this.isActive && this.playBall.mode === 'free' && bp.y > 0.35;
      this.ballMarkerRing.setVisible(isAirborneFree);
      if (isAirborneFree) {
        this.ballMarkerRing.update(bp.x, bp.y, bp.z, this.playBall.radius);
      }
    }
  }

  #createEntities() {
    const baseSpawn = Config.mannequins[0];
    this.playMannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
      ...baseSpawn,
      id: 'PLAY_P1',
      name: 'Human Player',
      autoTurnAtBounds: false
    });
    this.playMannequin.setVisible(false);

    this.playBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.playBall.releaseToFreePhysics = true;
    this.playBall.bounceAtFieldBounds = true;
    this.playBall.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    this.playBall.setEnabled(false);

    this.playerController = new PlayerController(this.playMannequin);

    this.playerRing = createActivePlayerRing({
      radius: 1.0,
      thickness: 0.20,
      color: 0x2563eb
    });
    this.sceneRenderer.scene.add(this.playerRing.mesh);

    this.ballMarkerRing = createHeightScaledBallRing({
      minRadius: 0.5,
      maxRadius: 1.0,
      maxHeight: 10.0,
      thickness: 0.20,
      color: 0xffffff,
      dashCount: 12
    });
    this.sceneRenderer.scene.add(this.ballMarkerRing.mesh);
  }

  #dropFreeBallInFront() {
    const m = this.playMannequin;
    const fx = Math.sin(m.heading);
    const fz = Math.cos(m.heading);
    const maxX = Config.field.length * 0.5 - 0.8;
    const maxZ = Config.field.width * 0.5 - 0.8;
    const bx = Math.max(-maxX, Math.min(maxX, m.rootPosition.x + fx * 2.2));
    const bz = Math.max(-maxZ, Math.min(maxZ, m.rootPosition.z + fz * 2.2));

    this.playBall.launchFree(
      { x: bx, y: 0.75, z: bz },
      { x: 0, y: 0, z: 0 },
      { bounceAtBounds: true, fieldLength: Config.field.length, fieldWidth: Config.field.width }
    );
  }

  #buildControls(container) {
    // 1. Input Device / Keymap Selector + Live Visual Control Diagram
    const ctrlSec = createControlSection('Controls');

    const presetRow = document.createElement('div');
    presetRow.className = 'flex gap-1';
    INPUT_MODE_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.settings.inputMode = opt.key;
        this.syncAll();
      });
      presetRow.appendChild(btn);
      this.inputModeButtons[opt.key] = btn;
    });
    ctrlSec.appendChild(presetRow);

    // 1A. Visual Keyboard D-pad + Action keycaps diagram
    const diagram = document.createElement('div');
    diagram.className = 'mt-1.5 p-2 rounded-md bg-white border border-slate-200/80 flex items-center justify-between gap-2';
    this.keyboardDiagramEl = diagram;

    const dpadGrid = document.createElement('div');
    dpadGrid.className = 'grid grid-cols-3 gap-1 w-24 shrink-0';
    const dpadSlots = [null, 'up', null, 'left', 'down', 'right'];
    dpadSlots.forEach((slot) => {
      if (!slot) {
        dpadGrid.appendChild(document.createElement('div'));
        return;
      }
      const cap = document.createElement('div');
      cap.className = 'h-6 rounded border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors';
      dpadGrid.appendChild(cap);
      this.keycapEls[slot] = cap;
    });

    const actionsCol = document.createElement('div');
    actionsCol.className = 'flex-1 space-y-1';
    [
      { key: 'pass',   badge: 'A', label: 'Pass' },
      { key: 'shoot',  badge: 'B', label: 'Shoot' },
      { key: 'sprint', badge: 'C', label: 'Sprint' }
    ].forEach((act) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-1.5';

      const desc = document.createElement('span');
      desc.className = 'text-[10px] font-medium text-slate-500';
      desc.textContent = `${act.badge} · ${act.label}`;

      const cap = document.createElement('div');
      cap.className = 'min-w-[38px] h-5 px-1.5 rounded border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors';
      this.keycapEls[act.key] = cap;

      row.appendChild(desc);
      row.appendChild(cap);
      actionsCol.appendChild(row);
    });

    diagram.appendChild(dpadGrid);
    diagram.appendChild(actionsCol);
    ctrlSec.appendChild(diagram);

    // 1B. Visual Gamepad 1 L-Stick + B0 / B2 / B7 diagram
    const padBox = document.createElement('div');
    padBox.className = 'mt-1.5 p-2 rounded-md bg-white border border-slate-200/80 space-y-1.5 hidden';
    this.gamepadDiagramEl = padBox;

    const padStatusRow = document.createElement('div');
    padStatusRow.className = 'flex items-center gap-1.5 text-[10px] text-slate-500 truncate';
    this.padStatusDotEl = document.createElement('span');
    this.padStatusDotEl.className = 'w-2 h-2 rounded-full bg-amber-400 shrink-0';
    this.padStatusTextEl = document.createElement('span');
    this.padStatusTextEl.className = 'truncate';
    this.padStatusTextEl.textContent = 'Press any button on Gamepad 1...';
    padStatusRow.appendChild(this.padStatusDotEl);
    padStatusRow.appendChild(this.padStatusTextEl);
    padBox.appendChild(padStatusRow);

    const padMainRow = document.createElement('div');
    padMainRow.className = 'flex items-center justify-between gap-3';

    // L-Stick live circular pad
    const stickCol = document.createElement('div');
    stickCol.className = 'flex flex-col items-center gap-0.5 shrink-0 pl-1';
    const stickWell = document.createElement('div');
    stickWell.className = 'relative w-14 h-14 rounded-full border border-slate-300 bg-slate-100/90 flex items-center justify-center';
    const crossH = document.createElement('div');
    crossH.className = 'absolute inset-x-2 h-px bg-slate-200';
    const crossV = document.createElement('div');
    crossV.className = 'absolute inset-y-2 w-px bg-slate-200';
    this.padStickDotEl = document.createElement('div');
    this.padStickDotEl.className = 'w-4 h-4 rounded-full bg-slate-400 border border-white shadow-xs transition-colors';
    stickWell.appendChild(crossH);
    stickWell.appendChild(crossV);
    stickWell.appendChild(this.padStickDotEl);
    const stickLbl = document.createElement('span');
    stickLbl.className = 'text-[9px] font-semibold uppercase tracking-wider text-slate-400';
    stickLbl.textContent = 'L-Stick';
    stickCol.appendChild(stickWell);
    stickCol.appendChild(stickLbl);

    // Gamepad action buttons (B0, B2, B7)
    const padBtnsCol = document.createElement('div');
    padBtnsCol.className = 'flex-1 space-y-1';
    [
      { key: 'pass',   badge: 'A · Pass',   cap: 'B0', shape: 'rounded-full w-7' },
      { key: 'shoot',  badge: 'B · Shoot',  cap: 'B2', shape: 'rounded-full w-7' },
      { key: 'sprint', badge: 'C · Sprint', cap: 'B7', shape: 'rounded-md px-2' }
    ].forEach((act) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-1.5';

      const desc = document.createElement('span');
      desc.className = 'text-[10px] font-medium text-slate-500';
      desc.textContent = act.badge;

      const cap = document.createElement('div');
      cap.textContent = act.cap;
      cap.dataset.shape = act.shape;
      cap.className = `${act.shape} h-5 border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors`;
      this.padButtonEls[act.key] = cap;

      row.appendChild(desc);
      row.appendChild(cap);
      padBtnsCol.appendChild(row);
    });

    padMainRow.appendChild(stickCol);
    padMainRow.appendChild(padBtnsCol);
    padBox.appendChild(padMainRow);
    ctrlSec.appendChild(padBox);

    const hint = document.createElement('p');
    hint.className = 'text-[10px] leading-snug text-slate-500';
    hint.textContent = 'Hold A/B to charge (or near free ball for 1st-touch) · Steer L/R · Pull back to loft · 2×C in Sb: Juggle.';
    ctrlSec.appendChild(hint);

    container.appendChild(ctrlSec);

    // 2. Bars Placement (Bottom / Above / Below — synced with Parameters -> HUD)
    const barsSec = createControlSection('Meters Placement');
    barsSec.appendChild(this.#buildPlacementRow('Stamina', this.staminaPlacementButtons, (mode) => {
      if (this.paramRegistry) {
        this.paramRegistry.set('hud.staminaBarPosition', mode);
      } else {
        Config.hud.staminaBarPosition = mode;
        this.syncAll();
      }
    }));
    barsSec.appendChild(this.#buildPlacementRow('Power', this.powerPlacementButtons, (mode) => {
      if (this.paramRegistry) {
        this.paramRegistry.set('hud.powerBarPosition', mode);
      } else {
        Config.hud.powerBarPosition = mode;
        this.syncAll();
      }
    }));
    container.appendChild(barsSec);

    // 3. Sport Characteristics (Preferred Foot, Strength, Technique, Speed, Stamina, Agility)
    this.sportControl = buildSportCharacteristicsSection(this.playMannequin);
    container.appendChild(this.sportControl.section);

    // 4. Physical + Kit Randomize / Uniform (preserves Sport Characteristics)
    const { section: physKitSec } = buildRandomizeUniformSection('Physical + Kit', {
      onRandomize: () => {
        this.isRandomized = true;
        const profile = buildRandomMannequinProfile({ physical: true, sport: false, kit: true });
        this.playMannequin?.syncAestheticsFrom(profile, { physical: true, sport: false, kit: true });
        this.playBall?.update(0);
      },
      onUniform: () => {
        this.isRandomized = false;
        this.playMannequin?.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: false, kit: true });
        this.playBall?.update(0);
      }
    });
    container.appendChild(physKitSec);

    // 5. Quick Ball Action + Live Status Readout
    const statusSec = createControlSection('Live State');
    const dropBtn = document.createElement('button');
    dropBtn.type = 'button';
    dropBtn.textContent = 'Drop Free Ball Ahead';
    dropBtn.className = 'w-full px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-white transition cursor-pointer';
    dropBtn.addEventListener('click', () => {
      this.#dropFreeBallInFront();
    });
    statusSec.appendChild(dropBtn);

    this.statusReadoutEl = document.createElement('div');
    this.statusReadoutEl.className = 'text-[11px] leading-relaxed text-slate-600 font-mono whitespace-pre-line';
    statusSec.appendChild(this.statusReadoutEl);
    container.appendChild(statusSec);
  }

  #buildPlacementRow(labelText, btnMap, onSelect) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2';

    const label = document.createElement('span');
    label.className = 'text-xs text-slate-600';
    label.textContent = labelText;

    const group = document.createElement('div');
    group.className = 'flex gap-1';

    BAR_PLACEMENT_OPTIONS.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => onSelect(opt.key));
      group.appendChild(btn);
      btnMap[opt.key] = btn;
    });

    row.appendChild(label);
    row.appendChild(group);
    return row;
  }

  #refreshKeycapLabels() {
    const presetKey = this.settings.inputMode === 'arrows' ? 'arrows' : 'wasd';
    const map = KEYMAP_PRESETS[presetKey]?.keys;
    if (!map) return;
    for (const [actionKey, el] of Object.entries(this.keycapEls)) {
      if (map[actionKey]) {
        el.textContent = map[actionKey].cap;
      }
    }
  }

  #updateGamepadStatusBadge() {
    if (!this.padStatusDotEl || !this.padStatusTextEl) return;
    if (this.gamepadProvider.connected) {
      this.padStatusDotEl.className = 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
      const shortName = this.gamepadProvider.gamepadId.replace(/\s*\(.*?\)\s*/g, ' ').trim() || 'Gamepad 1';
      this.padStatusTextEl.textContent = shortName;
      this.padStatusTextEl.title = this.gamepadProvider.gamepadId;
    } else {
      this.padStatusDotEl.className = 'w-2 h-2 rounded-full bg-amber-400 shrink-0';
      this.padStatusTextEl.textContent = 'Press any button on Gamepad 1...';
      this.padStatusTextEl.title = 'No active gamepad detected yet';
    }
  }

  #buildViewportOverlays() {
    this.overlayRoot = document.createElement('div');
    this.overlayRoot.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-10';

    // Fixed HUD container (bottom-left of 3D viewport)
    this.hudBox = document.createElement('div');
    this.hudBox.className = 'absolute bottom-4 left-4 flex flex-col gap-2 w-48';

    // Compact floating container above player's head
    this.floatingAboveBox = document.createElement('div');
    this.floatingAboveBox.className = 'absolute flex flex-col gap-0.5 w-14 -translate-x-1/2 -translate-y-full';

    // Compact floating container below player's feet
    this.floatingBelowBox = document.createElement('div');
    this.floatingBelowBox.className = 'absolute flex flex-col gap-0.5 w-14 -translate-x-1/2 mt-1.5';

    this.staminaBar = this.#createMeterWidget('STAMINA', 'bg-emerald-500');
    this.powerBar = this.#createMeterWidget('POWER', 'bg-sky-500');

    this.overlayRoot.appendChild(this.hudBox);
    this.overlayRoot.appendChild(this.floatingAboveBox);
    this.overlayRoot.appendChild(this.floatingBelowBox);
  }

  #createMeterWidget(title, fillColorClass) {
    const wrap = document.createElement('div');
    wrap.className = 'px-2 py-1.5 rounded-lg bg-slate-900/75 backdrop-blur-xs border border-white/15 shadow-sm';

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between text-[10px] font-semibold tracking-wide text-white/90 mb-1';

    const titleEl = document.createElement('span');
    titleEl.textContent = title;
    const valueEl = document.createElement('span');
    valueEl.className = 'font-mono text-white/80';
    valueEl.textContent = '100%';

    header.appendChild(titleEl);
    header.appendChild(valueEl);

    const track = document.createElement('div');
    track.className = 'w-full h-1.5 rounded-full bg-white/20 overflow-hidden';
    const fill = document.createElement('div');
    fill.className = `h-full rounded-full ${fillColorClass} transition-[width] duration-75`;
    fill.style.width = '100%';
    track.appendChild(fill);

    wrap.appendChild(header);
    wrap.appendChild(track);

    return { wrap, header, titleEl, valueEl, track, fill };
  }

  #attachBarsToContainers() {
    if (!this.hudBox || !this.floatingAboveBox || !this.floatingBelowBox || !this.staminaBar || !this.powerBar) return;

    const pickContainer = (pos) => (
      pos === 'above' ? this.floatingAboveBox
        : pos === 'below' ? this.floatingBelowBox
          : this.hudBox
    );

    const staminaPos = this.#getStaminaPlacement();
    const powerPos = this.#getPowerPlacement();
    const staminaParent = pickContainer(staminaPos);
    const powerParent = pickContainer(powerPos);

    if (this.staminaBar.wrap.parentNode !== staminaParent) {
      staminaParent.appendChild(this.staminaBar.wrap);
    }
    if (this.powerBar.wrap.parentNode !== powerParent) {
      powerParent.appendChild(this.powerBar.wrap);
    }

    // Floating bars (Above / Below) are half-size, minimal bar-only (no text or percentage)
    const styleBar = (bar, isFloating) => {
      bar.header.classList.toggle('hidden', isFloating);
      bar.track.className = isFloating
        ? 'w-full h-1 rounded-full bg-white/25 overflow-hidden'
        : 'w-full h-1.5 rounded-full bg-white/20 overflow-hidden';
      bar.wrap.className = isFloating
        ? 'p-0.5 rounded bg-slate-900/70 border border-white/20 shadow-xs'
        : 'px-2.5 py-1.5 rounded-lg bg-slate-900/80 backdrop-blur-xs border border-white/15 shadow-sm';
    };
    styleBar(this.staminaBar, staminaPos !== 'bottom');
    styleBar(this.powerBar, powerPos !== 'bottom');
  }

  #updateBarsAndStatus(input) {
    // 1. Live highlight active controls (keyboard keycaps OR gamepad L-stick & B0/B2/B7)
    const active = input?.activeActions || {};
    if (this.settings.inputMode === 'gamepad1') {
      this.#updateGamepadStatusBadge();
      if (this.padStickDotEl) {
        const sx = (input?.stickX || 0) * 18;
        const sy = (input?.stickY || 0) * 18;
        this.padStickDotEl.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        this.padStickDotEl.className = input?.hasMove
          ? 'w-4 h-4 rounded-full bg-slate-900 border border-white shadow-xs transition-colors'
          : 'w-4 h-4 rounded-full bg-slate-400 border border-white shadow-xs transition-colors';
      }
      for (const [key, el] of Object.entries(this.padButtonEls)) {
        const pressed = Boolean(active[key]);
        const shape = el.dataset.shape || 'rounded-full w-7';
        el.className = pressed
          ? `${shape} h-5 border border-slate-900 bg-slate-900 text-[10px] font-bold text-white flex items-center justify-center transition-colors`
          : `${shape} h-5 border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors`;
      }
    } else {
      for (const [key, el] of Object.entries(this.keycapEls)) {
        const pressed = Boolean(active[key]);
        el.className = key === 'pass' || key === 'shoot' || key === 'sprint'
          ? (pressed
              ? 'min-w-[38px] h-5 px-1.5 rounded border border-slate-900 bg-slate-900 text-[10px] font-bold text-white flex items-center justify-center transition-colors'
              : 'min-w-[38px] h-5 px-1.5 rounded border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors')
          : (pressed
              ? 'h-6 rounded border border-slate-900 bg-slate-900 text-[10px] font-bold text-white flex items-center justify-center transition-colors'
              : 'h-6 rounded border border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700 flex items-center justify-center shadow-[0_1px_0_#cbd5e1] transition-colors');
      }
    }

    const pc = this.playerController;
    const m = this.playMannequin;
    if (!pc || !m) return;

    // 2. Stamina bar update
    const stamPct = Math.round(pc.stamina * 100);
    this.staminaBar.fill.style.width = `${stamPct}%`;
    this.staminaBar.titleEl.textContent = pc.isExhausted ? 'STAMINA (!)' : 'STAMINA';
    this.staminaBar.valueEl.textContent = `${stamPct}%`;
    const stamColor = pc.isExhausted
      ? 'bg-rose-500'
      : pc.stamina < 0.35
        ? 'bg-amber-400'
        : 'bg-emerald-500';
    this.staminaBar.fill.className = `h-full rounded-full ${stamColor}`;

    // 3. Kick Power bar update (visible while charging A or B, or dim/idle in bottom HUD)
    const staminaPos = this.#getStaminaPlacement();
    const powerPos = this.#getPowerPlacement();
    const isCharging = Boolean(pc.chargeAction);
    const powPct = Math.round(pc.chargeLevel * 100);
    if (powerPos !== 'bottom') {
      this.powerBar.wrap.classList.toggle('hidden', !isCharging);
    } else {
      this.powerBar.wrap.classList.remove('hidden');
      this.powerBar.wrap.classList.toggle('opacity-45', !isCharging);
    }

    if (isCharging) {
      const isShoot = pc.chargeAction === 'shoot';
      this.powerBar.titleEl.textContent = isShoot ? `SHOOT · ${pc.loftLabel}` : `PASS · ${pc.loftLabel}`;
      this.powerBar.valueEl.textContent = `${powPct}%`;
      this.powerBar.fill.style.width = `${powPct}%`;
      this.powerBar.fill.className = isShoot
        ? 'h-full rounded-full bg-rose-500'
        : 'h-full rounded-full bg-sky-400';
    } else {
      this.powerBar.titleEl.textContent = 'KICK POWER';
      this.powerBar.valueEl.textContent = '—';
      this.powerBar.fill.style.width = '0%';
      this.powerBar.fill.className = 'h-full rounded-full bg-slate-400';
    }

    // 4. Floating overlay projections (above head / below feet)
    const anyAbove = staminaPos === 'above' || (powerPos === 'above' && isCharging);
    if (anyAbove) {
      const pt = this.sceneRenderer.projectWorldToViewport({
        x: m.rootPosition.x,
        y: m.dimensions.totalHeight + 0.36,
        z: m.rootPosition.z
      });
      this.floatingAboveBox.classList.toggle('hidden', !pt.visible);
      if (pt.visible) {
        this.floatingAboveBox.style.left = `${pt.x.toFixed(1)}px`;
        this.floatingAboveBox.style.top = `${pt.y.toFixed(1)}px`;
      }
    } else {
      this.floatingAboveBox.classList.add('hidden');
    }

    const anyBelow = staminaPos === 'below' || (powerPos === 'below' && isCharging);
    if (anyBelow) {
      const pt = this.sceneRenderer.projectWorldToViewport({
        x: m.rootPosition.x,
        y: 0.0,
        z: m.rootPosition.z
      });
      this.floatingBelowBox.classList.toggle('hidden', !pt.visible);
      if (pt.visible) {
        this.floatingBelowBox.style.left = `${pt.x.toFixed(1)}px`;
        this.floatingBelowBox.style.top = `${pt.y.toFixed(1)}px`;
      }
    } else {
      this.floatingBelowBox.classList.add('hidden');
    }

    // 5. Sidebar live state readout
    if (this.statusReadoutEl) {
      const poseLabel = Config.poses[m.poseController.currentPose]?.label || m.poseController.currentPose;
      const ballState = this.playBall.mode === 'in-control' ? 'IN CONTROL' : 'FREE';
      const lk = pc.lastKickSummary;
      const kickLine = lk
        ? `Last: ${lk.action} ${lk.variant} ${lk.powerPct}% (${lk.speed} m/s, ${lk.angleDeg}°, ${lk.loft})`
        : 'Last: —';
      this.statusReadoutEl.textContent =
        `Pose: ${poseLabel}  |  Ball: ${ballState}\n` +
        `Stamina: ${stamPct}%${pc.isExhausted ? ' (recovering)' : ''}\n` +
        kickLine;
    }
  }
}
