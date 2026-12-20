import { Config } from './config.js';

/**
 * Zero-asset procedural Web Audio sound engine for Bailon.
 * Uses 2-layer subtractive synthesis (pitch-swept cavity thump + filtered noise slap)
 * scaled by physical impact energy, with randomized parameter micro-variation and stereo panning.
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.noiseBuffer = null;
    this.masterGain = null;
    this.enabled = true;   // User toggle in top bar
    this.tabActive = false; // Sound plays only while the Play tab is active
    this.lastDribbleTime = -1;
    this.lastBounceTime = -1;

    this._onUserGesture = () => this.unlock();
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this._onUserGesture, { passive: true });
      window.addEventListener('keydown', this._onUserGesture, { passive: true });
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (this.enabled) {
      this.unlock();
    }
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.#isAudible() ? 0.85 : 0.0, now, 0.015);
    }
  }

  setTabActive(active) {
    this.tabActive = Boolean(active);
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.#isAudible() ? 0.85 : 0.0, now, 0.015);
    }
  }

  #isAudible() {
    return this.enabled && this.tabActive;
  }

  unlock() {
    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.#isAudible() ? 0.85 : 0.0;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.#createNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running';
  }

  #createNoiseBuffer(ctx) {
    const length = Math.floor(ctx.sampleRate * 0.25);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Lightly pink-tilted white noise for warmer leather/turf transients
    let b0 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.45 * b0 + 0.55 * white;
      data[i] = b0 * 1.4;
    }
    return buffer;
  }

  #jitter(value, pct = 0.07) {
    return value * (1 + (Math.random() * 2 - 1) * pct);
  }

  #clamp01(v) {
    return Math.max(0, Math.min(1, Number(v) || 0));
  }

  #createOutputNode(worldX = 0) {
    if (!this.ctx || !this.masterGain) return null;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      const halfLen = (Config.field.length || 20) * 0.5;
      panner.pan.value = Math.max(-0.55, Math.min(0.55, (worldX / halfLen) * 0.52));
      panner.connect(this.masterGain);
      return panner;
    }
    return this.masterGain;
  }

  /**
   * Core 2-layer soccer ball synthesis:
   * - Layer 1: Pitch-swept resonant cavity thump (oscillator)
   * - Layer 2: Short bandpass-filtered impact slap (leather / boot / turf transient)
   */
  #triggerBallTouch({
    worldX = 0,
    thumpStartHz = 170,
    thumpEndHz = 62,
    thumpDecay = 0.055,
    thumpGain = 0.5,
    thumpWave = 'sine',
    slapFreqHz = 1600,
    slapQ = 1.4,
    slapDecay = 0.024,
    slapGain = 0.25,
    subPunchGain = 0.0
  }) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const out = this.#createOutputNode(worldX);
    if (!out) return;

    const startHz = this.#jitter(thumpStartHz, 0.07);
    const endHz = Math.max(30, this.#jitter(thumpEndHz, 0.06));
    const tDecay = this.#jitter(thumpDecay, 0.08);
    const tGainVal = this.#jitter(thumpGain, 0.06);

    // Layer 1: Ball air-chamber thump
    const osc = this.ctx.createOscillator();
    osc.type = thumpWave;
    osc.frequency.setValueAtTime(startHz, now);
    osc.frequency.exponentialRampToValueAtTime(endHz, now + tDecay);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.linearRampToValueAtTime(tGainVal, now + 0.003);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + tDecay + 0.035);

    osc.connect(oscGain);
    oscGain.connect(out);
    osc.start(now);
    osc.stop(now + tDecay + 0.045);

    // Optional warm low sub-punch for powerful shots
    if (subPunchGain > 0.01) {
      const subOsc = this.ctx.createOscillator();
      subOsc.type = 'triangle';
      subOsc.frequency.setValueAtTime(this.#jitter(98, 0.06), now);
      subOsc.frequency.exponentialRampToValueAtTime(this.#jitter(42, 0.06), now + tDecay * 1.15);

      const subGain = this.ctx.createGain();
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(this.#jitter(subPunchGain, 0.06), now + 0.004);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + tDecay * 1.25 + 0.03);

      subOsc.connect(subGain);
      subGain.connect(out);
      subOsc.start(now);
      subOsc.stop(now + tDecay * 1.3 + 0.04);
    }

    // Layer 2: Filtered leather / boot / turf transient slap
    if (this.noiseBuffer && slapGain > 0.005) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(this.#jitter(slapFreqHz, 0.09), now);
      filter.Q.setValueAtTime(this.#jitter(slapQ, 0.10), now);

      const sDecay = this.#jitter(slapDecay, 0.09);
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.0001, now);
      nGain.gain.linearRampToValueAtTime(this.#jitter(slapGain, 0.07), now + 0.002);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + sDecay);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(out);
      noise.start(now);
      noise.stop(now + sDecay + 0.015);
    }
  }

  /**
   * Plays a pass (A) or shot (B) kick sound with distinct timbre and continuous power scaling.
   */
  playKick({ action = 'pass', energy = 0.5, x = 0 } = {}) {
    const e = this.#clamp01(energy);
    const isShoot = action === 'shoot';

    if (isShoot) {
      // Shoot: deeper, punchier chest/boot crack with sub-bass weight and brighter slap at high power
      this.#triggerBallTouch({
        worldX: x,
        thumpStartHz: 185 + 75 * e,
        thumpEndHz: 56 - 14 * e,
        thumpDecay: 0.045 + 0.028 * e,
        thumpGain: 0.34 + 0.44 * e,
        thumpWave: 'triangle',
        slapFreqHz: 1350 + 1150 * e,
        slapQ: 1.15,
        slapDecay: 0.022 + 0.022 * e,
        slapGain: 0.22 + 0.34 * e,
        subPunchGain: 0.14 + 0.30 * e
      });
    } else {
      // Pass: tighter, cleaner instep tap with slightly higher cavity pitch and shorter tail
      this.#triggerBallTouch({
        worldX: x,
        thumpStartHz: 165 + 48 * e,
        thumpEndHz: 76 - 12 * e,
        thumpDecay: 0.030 + 0.016 * e,
        thumpGain: 0.22 + 0.34 * e,
        thumpWave: 'sine',
        slapFreqHz: 1700 + 850 * e,
        slapQ: 1.75,
        slapDecay: 0.014 + 0.012 * e,
        slapGain: 0.14 + 0.24 * e,
        subPunchGain: 0.0
      });
    }
  }

  /**
   * Plays a turf bounce sound scaled by vertical impact speed.
   */
  playTurfBounce({ energy = 0.3, x = 0 } = {}) {
    if (!this.#isAudible()) return;
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    if (now - this.lastBounceTime < 0.045) return;
    this.lastBounceTime = now;

    const e = this.#clamp01(energy);
    if (e < 0.04) return;

    this.#triggerBallTouch({
      worldX: x,
      thumpStartHz: 135 + 45 * e,
      thumpEndHz: 60 - 10 * e,
      thumpDecay: 0.032 + 0.020 * e,
      thumpGain: 0.10 + 0.34 * e,
      thumpWave: 'sine',
      slapFreqHz: 550 + 420 * e,
      slapQ: 1.0,
      slapDecay: 0.018 + 0.014 * e,
      slapGain: 0.05 + 0.14 * e
    });
  }

  /**
   * Plays a cushioned ball-control / trap touch (foot SL or chest SH).
   */
  playBallControl({ energy = 0.3, isHigh = false, x = 0 } = {}) {
    const e = this.#clamp01(energy);
    this.#triggerBallTouch({
      worldX: x,
      thumpStartHz: isHigh ? (115 + 25 * e) : (145 + 35 * e),
      thumpEndHz: isHigh ? 48 : 66,
      thumpDecay: isHigh ? 0.042 : 0.028,
      thumpGain: 0.14 + 0.22 * e,
      thumpWave: 'sine',
      slapFreqHz: isHigh ? (520 + 260 * e) : (1250 + 500 * e),
      slapQ: isHigh ? 0.9 : 1.5,
      slapDecay: isHigh ? 0.028 : 0.015,
      slapGain: 0.07 + 0.14 * e
    });
  }

  /**
   * Plays a dull muffled body rebound when the ball bounces off a mannequin without control.
   */
  playBallRebound({ energy = 0.4, x = 0 } = {}) {
    const e = this.#clamp01(energy);
    this.#triggerBallTouch({
      worldX: x,
      thumpStartHz: 110 + 35 * e,
      thumpEndHz: 46,
      thumpDecay: 0.045,
      thumpGain: 0.18 + 0.28 * e,
      thumpWave: 'sine',
      slapFreqHz: 480 + 320 * e,
      slapQ: 0.85,
      slapDecay: 0.026,
      slapGain: 0.10 + 0.18 * e
    });
  }

  /**
   * Plays subtle rhythmic foot touches during dribbling (Wb, Rb) or juggling (SJb).
   */
  playDribbleTap({ pose = 'walkingBall', x = 0 } = {}) {
    if (!this.#isAudible()) return;
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    if (now - this.lastDribbleTime < 0.14) return;
    this.lastDribbleTime = now;

    const isRun = pose === 'runningBall';
    const isJuggle = pose === 'standingJugglingBall';

    this.#triggerBallTouch({
      worldX: x,
      thumpStartHz: isJuggle ? 182 : isRun ? 164 : 146,
      thumpEndHz: isJuggle ? 82 : isRun ? 70 : 66,
      thumpDecay: isJuggle ? 0.024 : 0.028,
      thumpGain: isRun ? 0.18 : isJuggle ? 0.17 : 0.12,
      thumpWave: 'sine',
      slapFreqHz: isJuggle ? 1900 : isRun ? 1500 : 1200,
      slapQ: 1.7,
      slapDecay: 0.013,
      slapGain: isRun ? 0.11 : isJuggle ? 0.10 : 0.07
    });
  }

  /**
   * Plays a procedural formant-synthesized vocalization for collisions:
   * - kind === 'bump' (non-fall collision): short single-syllable effort grunt (~100-190ms).
   * - kind === 'fall' (GB / GF): longer expressive two-note descending vocalization (~280-460ms,
   *   higher first note stepping down to a lower second note).
   * Pitch & formants scale with shoulderWidth (S higher, L deeper), with wide randomization.
   */
  playCollisionVocalization({
    shoulderWidth = 'M',
    kind = 'fall',
    fallPose = 'groundBack',
    intensity = 0.5,
    x = 0,
    delaySec = 0
  } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime + Math.max(0, delaySec);
    const out = this.#createOutputNode(x);
    if (!out) return;

    const inten = this.#clamp01(intensity);
    const isFall = kind === 'fall';
    const isFront = fallPose === 'groundFront';

    // Physique timbre scaling driven by shoulderWidth (S -> lighter/higher, L -> heavier/deeper)
    const sizeProfile = shoulderWidth === 'S'
      ? { baseF0: 178, formantScale: 1.13 }
      : shoulderWidth === 'L'
        ? { baseF0: 90, formantScale: 0.87 }
        : { baseF0: 128, formantScale: 1.00 };

    // Wider randomization on pitch (±15%) and duration (±19%) for organic variety
    const f0 = this.#jitter(sizeProfile.baseF0 * (isFall && isFront ? 0.94 : 1.02), 0.15);
    const dur = isFall
      ? this.#jitter(0.28 + 0.18 * inten, 0.19)
      : this.#jitter(0.095 + 0.095 * inten, 0.19);
    const voiceGainVal = isFall
      ? this.#jitter(0.20 + 0.28 * inten, 0.10)
      : this.#jitter(0.13 + 0.20 * inten, 0.10);

    // 1. Glottal oscillator (sawtooth smoothed by warm glottal lowpass)
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';

    const voiceEnv = this.ctx.createGain();
    voiceEnv.gain.setValueAtTime(0.0001, now);

    if (isFall) {
      // Two-note fall contour: higher expressive Note 1 -> crisp step down -> lower trailing Note 2
      const note1Hz = f0 * this.#jitter(1.42 + 0.14 * inten, 0.08);
      const note2Hz = Math.max(44, f0 * this.#jitter(0.90 - 0.08 * inten, 0.08));
      const tailHz = Math.max(38, note2Hz * 0.84);
      const tStepStart = dur * this.#jitter(0.36, 0.10);
      const tStepEnd = dur * this.#jitter(0.50, 0.08);

      osc.frequency.setValueAtTime(note1Hz * 0.96, now);
      osc.frequency.linearRampToValueAtTime(note1Hz, now + 0.025);
      osc.frequency.setValueAtTime(note1Hz * 0.98, now + tStepStart);
      osc.frequency.exponentialRampToValueAtTime(note2Hz, now + tStepEnd);
      osc.frequency.exponentialRampToValueAtTime(tailHz, now + dur);

      // Subtle two-syllable breath dip right across the note transition
      voiceEnv.gain.linearRampToValueAtTime(voiceGainVal, now + 0.018);
      voiceEnv.gain.setValueAtTime(voiceGainVal * 0.92, now + tStepStart);
      voiceEnv.gain.linearRampToValueAtTime(voiceGainVal * 0.62, now + (tStepStart + tStepEnd) * 0.5);
      voiceEnv.gain.linearRampToValueAtTime(voiceGainVal * 0.86, now + tStepEnd + 0.02);
      voiceEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.05);
    } else {
      // Short single-note collision grunt
      osc.frequency.setValueAtTime(f0 * (1.06 + 0.10 * inten), now);
      osc.frequency.linearRampToValueAtTime(f0 * (1.12 + 0.08 * inten), now + 0.018);
      osc.frequency.exponentialRampToValueAtTime(Math.max(42, f0 * (0.78 - 0.10 * inten)), now + dur);

      voiceEnv.gain.linearRampToValueAtTime(voiceGainVal, now + 0.012);
      voiceEnv.gain.setValueAtTime(voiceGainVal * 0.85, now + dur * 0.40);
      voiceEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.03);
    }

    const glottalLP = this.ctx.createBiquadFilter();
    glottalLP.type = 'lowpass';
    glottalLP.frequency.setValueAtTime(this.#jitter(1750 * sizeProfile.formantScale, 0.10), now);
    glottalLP.Q.value = 0.7;

    osc.connect(glottalLP);
    glottalLP.connect(voiceEnv);

    // 2. Parallel 3-formant vocal tract bank (more open on Note 1 of falls, darker on Note 2 / GF / bumps)
    const baseFormants = !isFall
      ? [
          { f1: 520, f2: 450, q: 4.6, gain: 1.00 },
          { f1: 1040, f2: 920, q: 5.4, gain: 0.58 },
          { f1: 2320, f2: 2150, q: 6.2, gain: 0.22 }
        ]
      : isFront
        ? [
            { f1: 560, f2: 410, q: 4.5, gain: 1.00 },
            { f1: 1120, f2: 860, q: 5.3, gain: 0.60 },
            { f1: 2380, f2: 2100, q: 6.2, gain: 0.24 }
          ]
        : [
            { f1: 680, f2: 470, q: 4.2, gain: 1.00 },
            { f1: 1260, f2: 960, q: 5.1, gain: 0.66 },
            { f1: 2540, f2: 2220, q: 6.2, gain: 0.26 }
          ];

    for (const fm of baseFormants) {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const startF = this.#jitter(fm.f1 * sizeProfile.formantScale, 0.10);
      const endF = Math.max(170, this.#jitter(fm.f2 * sizeProfile.formantScale, 0.10));
      bp.frequency.setValueAtTime(startF, now);
      if (isFall) {
        bp.frequency.setValueAtTime(startF, now + dur * 0.36);
        bp.frequency.exponentialRampToValueAtTime(endF, now + dur * 0.56);
        bp.frequency.exponentialRampToValueAtTime(Math.max(160, endF * 0.92), now + dur);
      } else {
        bp.frequency.exponentialRampToValueAtTime(endF, now + dur);
      }
      bp.Q.value = this.#jitter(fm.q, 0.10);

      const fg = this.ctx.createGain();
      fg.gain.value = fm.gain;

      voiceEnv.connect(bp);
      bp.connect(fg);
      fg.connect(out);
    }

    osc.start(now);
    osc.stop(now + dur + 0.06);

    // 3. Forced-air breath aspiration layer
    if (this.noiseBuffer) {
      const breath = this.ctx.createBufferSource();
      breath.buffer = this.noiseBuffer;

      const breathFilter = this.ctx.createBiquadFilter();
      breathFilter.type = 'bandpass';
      breathFilter.frequency.setValueAtTime(this.#jitter(1120 * sizeProfile.formantScale, 0.12), now);
      breathFilter.Q.value = 1.25;

      const breathGain = this.ctx.createGain();
      const bPeak = this.#jitter((isFall ? 0.055 : 0.04) + 0.08 * inten, 0.12);
      breathGain.gain.setValueAtTime(0.0001, now);
      breathGain.gain.linearRampToValueAtTime(bPeak, now + 0.014);
      breathGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.85 + 0.03);

      breath.connect(breathFilter);
      breathFilter.connect(breathGain);
      breathGain.connect(out);
      breath.start(now);
      breath.stop(now + dur + 0.04);
    }
  }

  /**
   * Convenience wrapper for fall vocalizations (GB / GF).
   */
  playFallVocalization(options = {}) {
    this.playCollisionVocalization({ ...options, kind: 'fall' });
  }
}
