export const KEYMAP_PRESETS = {
  wasd: {
    id: 'wasd',
    label: 'WASD + J/K/L/O',
    keys: {
      up:           { codes: ['KeyW'],                 cap: 'W' },
      left:         { codes: ['KeyA'],                 cap: 'A' },
      down:         { codes: ['KeyS'],                 cap: 'S' },
      right:        { codes: ['KeyD'],                 cap: 'D' },
      pass:         { codes: ['KeyJ'],                 cap: 'J', role: 'A · Pass' },
      shoot:        { codes: ['KeyK'],                 cap: 'K', role: 'B · Shoot' },
      sprint:       { codes: ['KeyL', 'ShiftLeft', 'ShiftRight'], cap: 'L / ⇧', role: 'C · Sprint' },
      switchPlayer: { codes: ['KeyO'],                 cap: 'O', role: 'D · Switch' }
    }
  },
  arrows: {
    id: 'arrows',
    label: 'Arrows + Z/X/C/D',
    keys: {
      up:           { codes: ['ArrowUp'],              cap: '↑' },
      left:         { codes: ['ArrowLeft'],            cap: '←' },
      down:         { codes: ['ArrowDown'],            cap: '↓' },
      right:        { codes: ['ArrowRight'],           cap: '→' },
      pass:         { codes: ['KeyZ'],                 cap: 'Z', role: 'A · Pass' },
      shoot:        { codes: ['KeyX'],                 cap: 'X', role: 'B · Shoot' },
      sprint:       { codes: ['KeyC', 'ShiftLeft', 'ShiftRight'], cap: 'C / ⇧', role: 'C · Sprint' },
      switchPlayer: { codes: ['KeyD'],                 cap: 'D', role: 'D · Switch' }
    }
  }
};

/**
 * Keyboard implementation of the InputProvider interface.
 * Produces normalized 8-way directional input plus A (Pass/Tackle), B (Shoot/Slide),
 * C (Sprint), and D (Switch) action states, shared across human-gamer and cpu-gamer parity.
 */
export class KeyboardInputProvider {
  constructor(presetId = 'wasd') {
    this.presetId = KEYMAP_PRESETS[presetId] ? presetId : 'wasd';
    this.enabled = false;
    this.pressedCodes = new Set();

    this._onKeyDown = (evt) => this.#handleKeyDown(evt);
    this._onKeyUp = (evt) => this.#handleKeyUp(evt);
    this._onBlur = () => this.#handleBlur();
  }

  setPreset(presetId) {
    if (KEYMAP_PRESETS[presetId]) {
      this.presetId = presetId;
      this.pressedCodes.clear();
    }
  }

  getPreset() {
    return KEYMAP_PRESETS[this.presetId];
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === this.enabled) return;
    this.enabled = next;
    this.pressedCodes.clear();

    if (this.enabled) {
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('blur', this._onBlur);
    } else {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('blur', this._onBlur);
    }
  }

  #isManagedCode(code) {
    const map = KEYMAP_PRESETS[this.presetId].keys;
    for (const entry of Object.values(map)) {
      if (entry.codes.includes(code)) return true;
    }
    return false;
  }

  #handleKeyDown(evt) {
    if (!this.enabled) return;
    const tag = evt.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (this.#isManagedCode(evt.code)) {
      evt.preventDefault();
      this.pressedCodes.add(evt.code);
    }
  }

  #handleKeyUp(evt) {
    if (this.pressedCodes.has(evt.code)) {
      this.pressedCodes.delete(evt.code);
    }
  }

  #handleBlur() {
    this.pressedCodes.clear();
  }

  #isActionActive(actionKey) {
    const entry = KEYMAP_PRESETS[this.presetId].keys[actionKey];
    if (!entry) return false;
    return entry.codes.some((code) => this.pressedCodes.has(code));
  }

  getState() {
    const up = this.#isActionActive('up');
    const down = this.#isActionActive('down');
    const left = this.#isActionActive('left');
    const right = this.#isActionActive('right');
    const pass = this.#isActionActive('pass');
    const shoot = this.#isActionActive('shoot');
    const sprint = this.#isActionActive('sprint');
    const switchPlayer = this.#isActionActive('switchPlayer');

    let moveX = (right ? 1 : 0) - (left ? 1 : 0);
    let moveZ = (down ? 1 : 0) - (up ? 1 : 0);
    const len = Math.hypot(moveX, moveZ);
    if (len > 1e-4) {
      moveX /= len;
      moveZ /= len;
    }

    return {
      moveX,
      moveZ,
      moveMag: len > 1e-4 ? 1.0 : 0.0,
      hasMove: len > 1e-4,
      pass,
      shoot,
      sprint,
      switchPlayer,
      activeActions: { up, down, left, right, pass, shoot, sprint, switchPlayer }
    };
  }
}

export const GAMEPAD_MAPPING = {
  stickXAxis: 0,
  stickYAxis: 1,
  deadzone: 0.20,
  passButton: 0,    // B0 -> A · Pass
  shootButton: 2,   // B2 -> B · Shoot
  sprintButton: 7,  // B7 -> C · Sprint (digital or analog trigger)
  switchButton: 4,  // B4 -> D · Switch
  triggerThreshold: 0.35
};

/**
 * W3C Gamepad API implementation of the InputProvider interface with an active
 * requestAnimationFrame polling loop and radial deadzone handling for L-stick.
 */
export class GamepadInputProvider {
  constructor(slotIndex = 0, { onConnectionChange = null } = {}) {
    this.slotIndex = slotIndex;
    this.onConnectionChange = onConnectionChange;
    this.enabled = false;
    this.rafId = null;
    this.connected = false;
    this.gamepadId = '';
    this.activeIndex = null;

    this.latestState = this.#createIdleState();

    this._onConnected = (evt) => this.#handleConnectionEvent(evt, true);
    this._onDisconnected = (evt) => this.#handleConnectionEvent(evt, false);
    this._pollLoop = () => {
      if (!this.enabled) return;
      this.poll();
      this.rafId = requestAnimationFrame(this._pollLoop);
    };
  }

  #createIdleState() {
    return {
      moveX: 0,
      moveZ: 0,
      moveMag: 0,
      hasMove: false,
      pass: false,
      shoot: false,
      sprint: false,
      switchPlayer: false,
      stickX: 0,
      stickY: 0,
      sprintValue: 0,
      connected: this.connected,
      gamepadId: this.gamepadId,
      activeActions: { up: false, down: false, left: false, right: false, pass: false, shoot: false, sprint: false, switchPlayer: false }
    };
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === this.enabled) return;
    this.enabled = next;

    if (this.enabled) {
      if (typeof window !== 'undefined') {
        window.addEventListener('gamepadconnected', this._onConnected);
        window.addEventListener('gamepaddisconnected', this._onDisconnected);
      }
      this.poll();
      if (typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._pollLoop);
      }
    } else {
      if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('gamepadconnected', this._onConnected);
        window.removeEventListener('gamepaddisconnected', this._onDisconnected);
      }
      this.latestState = this.#createIdleState();
    }
  }

  #handleConnectionEvent(evt, isConnected) {
    const pad = evt?.gamepad;
    if (isConnected && pad && (this.activeIndex === null || pad.index === this.slotIndex)) {
      this.activeIndex = pad.index;
    } else if (!isConnected && pad && pad.index === this.activeIndex) {
      this.activeIndex = null;
    }
    this.poll();
  }

  #findTargetGamepad() {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const pads = navigator.getGamepads() || [];
    if (this.activeIndex !== null && pads[this.activeIndex]?.connected) {
      return pads[this.activeIndex];
    }
    if (pads[this.slotIndex]?.connected) {
      this.activeIndex = this.slotIndex;
      return pads[this.slotIndex];
    }
    // Fallback to the first connected gamepad if the browser assigned another slot index
    for (let i = 0; i < pads.length; i++) {
      if (pads[i]?.connected) {
        this.activeIndex = i;
        return pads[i];
      }
    }
    return null;
  }

  #readButton(pad, idx, threshold = 0.5) {
    const btn = pad.buttons?.[idx];
    if (!btn) return { pressed: false, value: 0 };
    const value = typeof btn.value === 'number' ? btn.value : (btn.pressed ? 1 : 0);
    const pressed = Boolean(btn.pressed) || value >= threshold;
    return { pressed, value };
  }

  poll() {
    const pad = this.#findTargetGamepad();
    const prevConnected = this.connected;
    const prevId = this.gamepadId;

    if (!pad) {
      this.connected = false;
      this.gamepadId = '';
      this.latestState = this.#createIdleState();
      if (prevConnected !== this.connected || prevId !== this.gamepadId) {
        this.onConnectionChange?.({ connected: false, id: '' });
      }
      return this.latestState;
    }

    this.connected = true;
    this.gamepadId = pad.id || `Gamepad ${pad.index + 1}`;
    if (prevConnected !== this.connected || prevId !== this.gamepadId) {
      this.onConnectionChange?.({ connected: true, id: this.gamepadId });
    }

    const rawX = pad.axes?.[GAMEPAD_MAPPING.stickXAxis] || 0;
    const rawY = pad.axes?.[GAMEPAD_MAPPING.stickYAxis] || 0;
    const mag = Math.hypot(rawX, rawY);
    const dz = GAMEPAD_MAPPING.deadzone;

    let moveX = 0;
    let moveZ = 0;
    let moveMag = 0;
    let hasMove = false;
    let stickX = 0;
    let stickY = 0;

    if (mag >= dz) {
      const clampedMag = Math.min(1, mag);
      const eff = (clampedMag - dz) / Math.max(0.001, 1 - dz);
      moveX = rawX / mag;
      moveZ = rawY / mag;
      moveMag = clampedMag;
      hasMove = true;
      stickX = moveX * eff;
      stickY = moveZ * eff;
    }

    const passBtn = this.#readButton(pad, GAMEPAD_MAPPING.passButton, 0.5);
    const shootBtn = this.#readButton(pad, GAMEPAD_MAPPING.shootButton, 0.5);
    const sprintBtn = this.#readButton(pad, GAMEPAD_MAPPING.sprintButton, GAMEPAD_MAPPING.triggerThreshold);
    const switchBtn = this.#readButton(pad, GAMEPAD_MAPPING.switchButton, 0.5);

    this.latestState = {
      moveX,
      moveZ,
      moveMag,
      hasMove,
      pass: passBtn.pressed,
      shoot: shootBtn.pressed,
      sprint: sprintBtn.pressed,
      switchPlayer: switchBtn.pressed,
      stickX,
      stickY,
      sprintValue: sprintBtn.value,
      connected: true,
      gamepadId: this.gamepadId,
      activeActions: {
        up: hasMove && moveZ < -0.35,
        down: hasMove && moveZ > 0.35,
        left: hasMove && moveX < -0.35,
        right: hasMove && moveX > 0.35,
        pass: passBtn.pressed,
        shoot: shootBtn.pressed,
        sprint: sprintBtn.pressed,
        switchPlayer: switchBtn.pressed
      }
    };
    return this.latestState;
  }

  getState() {
    if (!this.enabled) return this.#createIdleState();
    return this.poll();
  }
}
