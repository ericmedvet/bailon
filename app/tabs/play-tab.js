import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { CollisionEngine } from '../collisions.js';
import { KEYMAP_PRESETS, KeyboardInputProvider } from '../input.js';
import { PlayerController } from '../player.js';
import {
  createControlSection,
  styleToggleButton,
  buildSportCharacteristicsSection
} from '../ui-helpers.js';

const BAR_PLACEMENT_OPTIONS = [
  { key: 'hud',      label: 'HUD' },
  { key: 'floating', label: 'Floating' }
];

/**
 * Play tab: human keyboard control of a single player with live free-ball physics,
 * automatic ball control (free -> in-control), charge-and-aim passing/shooting
 * (in-control -> free), Stamina/Speed mechanics, and configurable HUD/Floating bars.
 */
export class PlayTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld }) {
    this.id = 'play';
    this.label = 'Play';
    this.managesSimulation = true;

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;

    this.inputProvider = new KeyboardInputProvider('wasd');
    this.collisionEngine = new CollisionEngine();
    this.playMannequin = null;
    this.playBall = null;
    this.playerController = null;

    this.settings = {
      keymap: 'wasd',
      staminaPlacement: 'hud',
      powerPlacement: 'floating'
    };

    this.rootEl = null;
    this.keymapButtons = {};
    this.keycapEls = {};
    this.staminaPlacementButtons = {};
    this.powerPlacementButtons = {};
    this.sportControl = null;
    this.statusReadoutEl = null;

    // Viewport overlays (HUD & Floating bars)
    this.overlayRoot = null;
    this.hudBox = null;
    this.floatingBox = null;
    this.staminaBar = null;
    this.powerBar = null;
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

    this.playMannequin.syncAestheticsFrom(this.primaryMannequin);
    this.playMannequin.setVisible(true);
    this.playBall.setEnabled(true);
    this.inputProvider.setEnabled(true);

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
    }

    this.inputProvider.setEnabled(false);
    this.playMannequin?.setVisible(false);
    this.playBall?.setEnabled(false);
    if (this.overlayRoot) {
      this.overlayRoot.classList.add('hidden');
    }

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    if (!this.playMannequin || !this.playBall || !this.playerController) return;
    this.playMannequin.syncAestheticsFrom(this.primaryMannequin);
    this.playMannequin.clearCollisionMotion();
    this.playMannequin.rootPosition.set(-2.2, 0, 0);
    this.playMannequin.heading = Math.PI * 0.5;
    this.playMannequin.poseController.reset('standing');
    this.playMannequin.update(0);

    this.playerController.reset();
    this.collisionEngine.reset();
    this.#dropFreeBallInFront();
    this.syncAll();
    this.#updateBarsAndStatus({ activeActions: {} });
  }

  syncAll() {
    for (const preset of Object.values(KEYMAP_PRESETS)) {
      const btn = this.keymapButtons[preset.id];
      if (btn) {
        styleToggleButton(btn, preset.id === this.settings.keymap, 'flex-1 py-1');
      }
    }
    for (const opt of BAR_PLACEMENT_OPTIONS) {
      if (this.staminaPlacementButtons[opt.key]) {
        styleToggleButton(this.staminaPlacementButtons[opt.key], opt.key === this.settings.staminaPlacement, 'px-2 py-0.5');
      }
      if (this.powerPlacementButtons[opt.key]) {
        styleToggleButton(this.powerPlacementButtons[opt.key], opt.key === this.settings.powerPlacement, 'px-2 py-0.5');
      }
    }
    this.#refreshKeycapLabels();
    this.#attachBarsToContainers();
    this.sportControl?.sync();
  }

  getCameraTarget() {
    return this.playMannequin?.rootPosition || null;
  }

  onUpdate(dt) {
    if (!this.playMannequin || !this.playBall || !this.playerController) return;

    const input = this.inputProvider.getState();
    const hasBall = this.playBall.mode === 'in-control' && this.playBall.owner === this.playMannequin;

    this.playerController.update(dt, input, hasBall);
    this.playMannequin.update(dt);
    this.playBall.update(dt);

    if (this.playBall.mode === 'free') {
      this.collisionEngine.resolveBallMannequinCollisions(this.playBall, [this.playMannequin], dt);
    }

    this.#updateBarsAndStatus(input);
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
    this.playBall.setEnabled(false);

    this.playerController = new PlayerController(this.playMannequin);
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
    // 1. Keymap Selector + Live Visual Keycap Diagram
    const ctrlSec = createControlSection('Keyboard Controls');

    const presetRow = document.createElement('div');
    presetRow.className = 'flex gap-1';
    for (const preset of Object.values(KEYMAP_PRESETS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        this.settings.keymap = preset.id;
        this.inputProvider.setPreset(preset.id);
        this.syncAll();
      });
      presetRow.appendChild(btn);
      this.keymapButtons[preset.id] = btn;
    }
    ctrlSec.appendChild(presetRow);

    // Visual D-pad + Action keycaps diagram
    const diagram = document.createElement('div');
    diagram.className = 'mt-1.5 p-2 rounded-md bg-white border border-slate-200/80 flex items-center justify-between gap-2';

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

    const hint = document.createElement('p');
    hint.className = 'text-[10px] leading-snug text-slate-500';
    hint.textContent = 'Hold A/B to charge · Steer left/right · Pull back to loft.';
    ctrlSec.appendChild(hint);

    container.appendChild(ctrlSec);

    // 2. Bars Placement (HUD vs Floating)
    const barsSec = createControlSection('Meters Placement');
    barsSec.appendChild(this.#buildPlacementRow('Stamina Bar', this.staminaPlacementButtons, (mode) => {
      this.settings.staminaPlacement = mode;
      this.syncAll();
    }));
    barsSec.appendChild(this.#buildPlacementRow('Kick Power Bar', this.powerPlacementButtons, (mode) => {
      this.settings.powerPlacement = mode;
      this.syncAll();
    }));
    container.appendChild(barsSec);

    // 3. Sport Characteristics (Preferred Foot, Strength, Technique, Speed, Stamina)
    this.sportControl = buildSportCharacteristicsSection(this.playMannequin);
    container.appendChild(this.sportControl.section);

    // 4. Quick Ball Action + Live Status Readout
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
    const map = KEYMAP_PRESETS[this.settings.keymap]?.keys;
    if (!map) return;
    for (const [actionKey, el] of Object.entries(this.keycapEls)) {
      if (map[actionKey]) {
        el.textContent = map[actionKey].cap;
      }
    }
  }

  #buildViewportOverlays() {
    this.overlayRoot = document.createElement('div');
    this.overlayRoot.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-10';

    // Fixed HUD container (bottom-left of 3D viewport)
    this.hudBox = document.createElement('div');
    this.hudBox.className = 'absolute bottom-4 left-4 flex flex-col gap-2 w-48';

    // Floating container (compact, bar-only, dynamically positioned above player)
    this.floatingBox = document.createElement('div');
    this.floatingBox.className = 'absolute flex flex-col gap-0.5 w-14 -translate-x-1/2 -translate-y-full';

    this.staminaBar = this.#createMeterWidget('STAMINA', 'bg-emerald-500');
    this.powerBar = this.#createMeterWidget('POWER', 'bg-sky-500');

    this.overlayRoot.appendChild(this.hudBox);
    this.overlayRoot.appendChild(this.floatingBox);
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
    if (!this.hudBox || !this.floatingBox || !this.staminaBar || !this.powerBar) return;

    const staminaParent = this.settings.staminaPlacement === 'hud' ? this.hudBox : this.floatingBox;
    const powerParent = this.settings.powerPlacement === 'hud' ? this.hudBox : this.floatingBox;

    if (this.staminaBar.wrap.parentNode !== staminaParent) {
      staminaParent.appendChild(this.staminaBar.wrap);
    }
    if (this.powerBar.wrap.parentNode !== powerParent) {
      powerParent.appendChild(this.powerBar.wrap);
    }

    // Floating bars are half-size, minimal bar-only (no text or percentage)
    const styleBar = (bar, isFloating) => {
      bar.header.classList.toggle('hidden', isFloating);
      bar.track.className = isFloating
        ? 'w-full h-1 rounded-full bg-white/25 overflow-hidden'
        : 'w-full h-1.5 rounded-full bg-white/20 overflow-hidden';
      bar.wrap.className = isFloating
        ? 'p-0.5 rounded bg-slate-900/70 border border-white/20 shadow-xs'
        : 'px-2.5 py-1.5 rounded-lg bg-slate-900/80 backdrop-blur-xs border border-white/15 shadow-sm';
    };
    styleBar(this.staminaBar, this.settings.staminaPlacement === 'floating');
    styleBar(this.powerBar, this.settings.powerPlacement === 'floating');
  }

  #updateBarsAndStatus(input) {
    // 1. Live highlight active keycaps
    const active = input?.activeActions || {};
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

    // 3. Kick Power bar update (visible while charging A or B, or dim/idle in HUD)
    const isCharging = Boolean(pc.chargeAction);
    const powPct = Math.round(pc.chargeLevel * 100);
    if (this.settings.powerPlacement === 'floating') {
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

    // 4. Floating overlay projection above player's head
    const anyFloating = this.settings.staminaPlacement === 'floating' || (this.settings.powerPlacement === 'floating' && isCharging);
    if (anyFloating) {
      const anchor = {
        x: m.rootPosition.x,
        y: m.dimensions.totalHeight + 0.36,
        z: m.rootPosition.z
      };
      const pt = this.sceneRenderer.projectWorldToViewport(anchor);
      this.floatingBox.classList.toggle('hidden', !pt.visible);
      if (pt.visible) {
        this.floatingBox.style.left = `${pt.x.toFixed(1)}px`;
        this.floatingBox.style.top = `${pt.y.toFixed(1)}px`;
      }
    } else {
      this.floatingBox.classList.add('hidden');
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
