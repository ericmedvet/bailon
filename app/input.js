export const KEYMAP_PRESETS = {
  wasd: {
    id: 'wasd',
    label: 'WASD + J/K/L',
    keys: {
      up:    { codes: ['KeyW'],                 cap: 'W' },
      left:  { codes: ['KeyA'],                 cap: 'A' },
      down:  { codes: ['KeyS'],                 cap: 'S' },
      right: { codes: ['KeyD'],                 cap: 'D' },
      pass:  { codes: ['KeyJ'],                 cap: 'J', role: 'A · Pass' },
      shoot: { codes: ['KeyK'],                 cap: 'K', role: 'B · Shoot' },
      sprint:{ codes: ['KeyL', 'ShiftLeft', 'ShiftRight'], cap: 'L / ⇧', role: 'C · Sprint' }
    }
  },
  arrows: {
    id: 'arrows',
    label: 'Arrows + Z/X/C',
    keys: {
      up:    { codes: ['ArrowUp'],              cap: '↑' },
      left:  { codes: ['ArrowLeft'],            cap: '←' },
      down:  { codes: ['ArrowDown'],            cap: '↓' },
      right: { codes: ['ArrowRight'],           cap: '→' },
      pass:  { codes: ['KeyZ'],                 cap: 'Z', role: 'A · Pass' },
      shoot: { codes: ['KeyX'],                 cap: 'X', role: 'B · Shoot' },
      sprint:{ codes: ['KeyC', 'ShiftLeft', 'ShiftRight'], cap: 'C / ⇧', role: 'C · Sprint' }
    }
  }
};

/**
 * Keyboard implementation of the InputProvider interface.
 * Produces normalized 8-way directional input plus A (Pass/Tackle), B (Shoot/Slide),
 * and C (Sprint) action states, ready to be swapped with a Gamepad or CPU provider.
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
      hasMove: len > 1e-4,
      pass,
      shoot,
      sprint,
      activeActions: { up, down, left, right, pass, shoot, sprint }
    };
  }
}
