import { Config } from './config.js';

/**
 * Canonical catalog of gameplay sound events routed through SoundEngine.emit(event).
 * Every field sound carries a 3D world `position: { x, y, z }` for camera-distance
 * tanh attenuation and stereo panning.
 */
export const SOUND_EVENTS = {
  BALL_KICK:       'ball.kick',
  BALL_BOUNCE:     'ball.bounce',
  BALL_CONTROL:    'ball.control',
  BALL_REBOUND:    'ball.rebound',
  BALL_DRIBBLE:    'ball.dribble',
  BALL_POST:       'ball.post',
  BALL_NET:        'ball.net',
  TURF_SLIDE:      'turf.slide',
  VOICE_COLLISION: 'voice.collision',
  VOICE_MAX_SHOT:  'voice.maxShot',
  VOICE_CALL:      'voice.call',
  WHISTLE:         'match.whistle'
};

const SHOULDER_VOICE_PROFILES = {
  S: { baseF0: 178, formantScale: 1.13 },
  M: { baseF0: 128, formantScale: 1.00 },
  L: { baseF0: 90,  formantScale: 0.87 }
};

/**
 * Zero-asset procedural Web Audio sound engine for Bailon.
 * Uses 2-layer subtractive synthesis for ball touches and 3-formant source-filter
 * synthesis for mannequin vocalizations, with tanh camera-distance attenuation,
 * stereo panning, random micro-variation, and a master soft limiter.
 */
export class SoundEngine {
  constructor({ getCameraPosition = null } = {}) {
    this.ctx = null;
    this.noiseBuffer = null;
    this.masterGain = null;
    this.compressor = null;
    this.getCameraPosition = getCameraPosition;
    this.enabled = true;   // User toggle in top bar (active across all tabs)
    this.tabActive = true;
    this.lastDribbleTime = -1;
    this.lastBounceTime = -1;
    this.lastPostTime = -1;
    this.lastNetTime = -1;
    this.lastSlideTime = -1;
    this.lastCallTime = -1;

    this._onUserGesture = () => this.unlock();
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this._onUserGesture, { passive: true });
      window.addEventListener('keydown', this._onUserGesture, { passive: true });
    }
  }

  setCameraPositionProvider(fn) {
    this.getCameraPosition = typeof fn === 'function' ? fn : null;
  }

  /**
   * Unified event dispatcher for all field sound emissions.
   * Accepts `{ type, position: { x, y, z }, ...params }`.
   */
  emit(event) {
    if (!event || !event.type) return;
    const pos = event.position || {};
    const coords = {
      x: pos.x ?? event.x ?? 0,
      y: pos.y ?? event.y ?? 0.5,
      z: pos.z ?? event.z ?? 0
    };

    switch (event.type) {
      case SOUND_EVENTS.BALL_KICK:
        this.playKick({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_BOUNCE:
        this.playTurfBounce({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_CONTROL:
        this.playBallControl({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_REBOUND:
        this.playBallRebound({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_DRIBBLE:
        this.playDribbleTap({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_POST:
        this.playGoalPost({ ...event, ...coords });
        break;
      case SOUND_EVENTS.BALL_NET:
        this.playGoalNet({ ...event, ...coords });
        break;
      case SOUND_EVENTS.TURF_SLIDE:
        this.playTurfSlide({ ...event, ...coords });
        break;
      case SOUND_EVENTS.VOICE_COLLISION:
        this.playCollisionVocalization({ ...event, ...coords });
        break;
      case SOUND_EVENTS.VOICE_MAX_SHOT:
        this.playMaxShotVocalization({ ...event, ...coords });
        break;
      case SOUND_EVENTS.VOICE_CALL:
        this.playCallVocalization({ ...event, ...coords });
        break;
      case SOUND_EVENTS.WHISTLE:
        this.playWhistle(event);
        break;
      default:
        break;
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
      if (typeof this.ctx.createDynamicsCompressor === 'function') {
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -6;
        this.compressor.knee.value = 12;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.003;
        this.compressor.release.value = 0.12;
        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.ctx.destination);
      } else {
        this.masterGain.connect(this.ctx.destination);
      }
      this.noiseBuffer = this.#createNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running';
  }

  #createNoiseBuffer(ctx) {
    const length = Math.floor(ctx.sampleRate * 0.85);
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

  /**
   * Computes a smooth tanh distance attenuation factor centered at refDistance (gain = 1.0),
   * bounded cleanly between [minDistanceGain, maxDistanceGain].
   */
  computeDistanceGain(x = 0, y = 0.5, z = 0) {
    const aCfg = Config.audio || {};
    if (aCfg.distanceAttenuationMode === 'off') return 1.0;
    const refDist = aCfg.refDistance ?? 15.0;
    const scaleDist = Math.max(0.5, aCfg.distanceScale ?? 8.5);
    const minGain = aCfg.minDistanceGain ?? 0.55;
    const maxGain = aCfg.maxDistanceGain ?? 1.45;
    const midGain = 0.5 * (minGain + maxGain); // 1.0 when min=0.55, max=1.45
    const halfSpan = 0.5 * (maxGain - minGain);

    const camPos = this.getCameraPosition?.();
    if (!camPos) return 1.0;

    const dx = x - (camPos.x || 0);
    const dy = y - (camPos.y || 0);
    const dz = z - (camPos.z || 0);
    const dist = Math.hypot(dx, dy, dz);
    return midGain + halfSpan * Math.tanh((refDist - dist) / scaleDist);
  }

  #getChannelGain(channel = 'ball') {
    const aCfg = Config.audio || {};
    if (channel === 'voice') {
      return Math.max(0, Number.isFinite(aCfg.voiceGain) ? aCfg.voiceGain : 0.70);
    }
    return Math.max(0, Number.isFinite(aCfg.ballGain) ? aCfg.ballGain : 1.30);
  }

  #createOutputNode(worldX = 0, worldY = 0.5, worldZ = 0, channel = 'ball') {
    if (!this.ctx || !this.masterGain) return null;
    const channelGain = this.#getChannelGain(channel);
    if (channelGain <= 1e-4) return null;

    const distGainNode = this.ctx.createGain();
    distGainNode.gain.value = this.computeDistanceGain(worldX, worldY, worldZ) * channelGain;

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      const halfLen = (Config.field.length || 20) * 0.5;
      panner.pan.value = Math.max(-0.55, Math.min(0.55, (worldX / halfLen) * 0.52));
      distGainNode.connect(panner);
      panner.connect(this.masterGain);
    } else {
      distGainNode.connect(this.masterGain);
    }
    return distGainNode;
  }

  /**
   * Core 2-layer soccer ball synthesis:
   * - Layer 1: Pitch-swept resonant cavity thump (oscillator)
   * - Layer 2: Short bandpass-filtered impact slap (leather / boot / turf transient)
   */
  #triggerBallTouch({
    worldX = 0,
    worldY = 0.2,
    worldZ = 0,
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
    const out = this.#createOutputNode(worldX, worldY, worldZ, 'ball');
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
  playKick({ action = 'pass', energy = 0.5, x = 0, y = 0.2, z = 0 } = {}) {
    const e = this.#clamp01(energy);
    const isShoot = action === 'shoot';

    if (isShoot) {
      // Shoot: deeper, punchier chest/boot crack with sub-bass weight and brighter slap at high power
      this.#triggerBallTouch({
        worldX: x,
        worldY: y,
        worldZ: z,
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
        worldY: y,
        worldZ: z,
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
  playTurfBounce({ energy = 0.3, x = 0, y = 0.11, z = 0 } = {}) {
    if (!this.#isAudible()) return;
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    if (now - this.lastBounceTime < 0.035) return;
    this.lastBounceTime = now;

    const e = this.#clamp01(energy);
    if (e < 0.04) return;

    this.#triggerBallTouch({
      worldX: x,
      worldY: y,
      worldZ: z,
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
  playBallControl({ energy = 0.3, isHigh = false, x = 0, y = 0.5, z = 0 } = {}) {
    const e = this.#clamp01(energy);
    this.#triggerBallTouch({
      worldX: x,
      worldY: y,
      worldZ: z,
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
  playBallRebound({ energy = 0.4, x = 0, y = 0.6, z = 0 } = {}) {
    const e = this.#clamp01(energy);
    this.#triggerBallTouch({
      worldX: x,
      worldY: y,
      worldZ: z,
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
  playDribbleTap({ pose = 'walkingBall', x = 0, y = 0.15, z = 0 } = {}) {
    if (!this.#isAudible()) return;
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    if (now - this.lastDribbleTime < 0.045) return;
    this.lastDribbleTime = now;

    const isRun = pose === 'runningBall' || pose === 'joggingBall';
    const isJuggle = pose === 'standingJugglingBall';

    this.#triggerBallTouch({
      worldX: x,
      worldY: y,
      worldZ: z,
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
   * Plays a short, punchy hollow metallic post/crossbar clang whose amplitude scales
   * strictly linearly with ball impact speed.
   */
  playGoalPost({ speed = null, energy = 0.5, x = 0, y = 1.2, z = 0 } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    if (now - this.lastPostTime < 0.045) return;
    this.lastPostTime = now;

    const linAmp = speed !== null
      ? Math.max(0.04, Math.min(1.0, (Number(speed) || 0) / 28.0))
      : this.#clamp01(energy);
    if (linAmp <= 0.03) return;

    const out = this.#createOutputNode(x, y, z, 'ball');
    if (!out) return;

    // Layer 1: Hollow aluminum/steel cylindrical tube inharmonic modes (short resonant clang)
    const baseHz = this.#jitter(315, 0.05);
    const modes = [
      { ratio: 1.00, wave: 'triangle', decay: 0.19, gain: 0.62 },
      { ratio: 1.56, wave: 'sine',     decay: 0.15, gain: 0.44 },
      { ratio: 2.38, wave: 'sine',     decay: 0.11, gain: 0.30 },
      { ratio: 3.74, wave: 'sine',     decay: 0.065, gain: 0.19 }
    ];
    for (const m of modes) {
      const osc = this.ctx.createOscillator();
      osc.type = m.wave;
      const f = this.#jitter(baseHz * m.ratio, 0.025);
      osc.frequency.setValueAtTime(f * 1.015, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.018);

      const g = this.ctx.createGain();
      const d = this.#jitter(m.decay, 0.07);
      const peak = this.#jitter(m.gain * linAmp, 0.05);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, now + d);

      osc.connect(g);
      g.connect(out);
      osc.start(now);
      osc.stop(now + d + 0.015);
    }

    // Layer 2: Crisp leather-on-metal initial strike thud + bright metallic click
    const thud = this.ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(this.#jitter(195, 0.06), now);
    thud.frequency.exponentialRampToValueAtTime(this.#jitter(72, 0.06), now + 0.032);
    const thudGain = this.ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(0.48 * linAmp, now + 0.002);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
    thud.connect(thudGain);
    thudGain.connect(out);
    thud.start(now);
    thud.stop(now + 0.05);

    if (this.noiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(this.#jitter(2300, 0.08), now);
      bp.Q.setValueAtTime(2.4, now);

      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.0001, now);
      cGain.gain.linearRampToValueAtTime(0.42 * linAmp, now + 0.0015);
      cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.020);

      click.connect(bp);
      bp.connect(cGain);
      cGain.connect(out);
      click.start(now, Math.random() * 0.25);
      click.stop(now + 0.026);
    }
  }

  /**
   * Plays a procedural grass-shear & turf-scrape whoosh synchronized with the central
   * sliding phase of a slide tackle (TS: S/W/J/R -> GB).
   */
  playTurfSlide({ duration = 0.62, intensity = 0.65, x = 0, y = 0.08, z = 0 } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    if (now - this.lastSlideTime < 0.08) return;
    this.lastSlideTime = now;

    const energy = Math.max(0.25, Math.min(1.0, Number(intensity) || 0.65));
    const totalDur = Math.max(0.25, Math.min(1.25, this.#jitter(Number(duration) || 0.62, 0.06)));
    const out = this.#createOutputNode(x, y, z, 'ball');
    if (!out) return;

    // Layer 1: Soft muffled hip/thigh touchdown thud onto soft grass
    const thud = this.ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(this.#jitter(98 + 24 * energy, 0.08), now);
    thud.frequency.exponentialRampToValueAtTime(this.#jitter(38, 0.08), now + 0.055);
    const thudGain = this.ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(this.#jitter(0.18 + 0.14 * energy, 0.08), now + 0.008);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    thud.connect(thudGain);
    thudGain.connect(out);
    thud.start(now);
    thud.stop(now + 0.075);

    // Layer 2: Main grass-shear broadband whoosh (downward-sweeping bandpass matching deceleration)
    const shearSrc = this.ctx.createBufferSource();
    shearSrc.buffer = this.noiseBuffer;
    shearSrc.loop = true;

    const bpMain = this.ctx.createBiquadFilter();
    bpMain.type = 'bandpass';
    bpMain.frequency.setValueAtTime(this.#jitter(1150 + 620 * energy, 0.08), now);
    bpMain.frequency.exponentialRampToValueAtTime(this.#jitter(380 + 110 * energy, 0.10), now + totalDur);
    bpMain.Q.setValueAtTime(this.#jitter(0.82, 0.12), now);

    const mainEnv = this.ctx.createGain();
    const peakMain = this.#jitter(0.36 + 0.24 * energy, 0.07);
    const attackDur = Math.min(0.06, totalDur * 0.11);
    mainEnv.gain.setValueAtTime(0.0001, now);
    mainEnv.gain.linearRampToValueAtTime(peakMain, now + attackDur);
    mainEnv.gain.exponentialRampToValueAtTime(Math.max(0.001, peakMain * 0.42), now + totalDur * 0.62);
    mainEnv.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

    shearSrc.connect(bpMain);
    bpMain.connect(mainEnv);
    mainEnv.connect(out);
    shearSrc.start(now, Math.random() * Math.max(0.01, this.noiseBuffer.duration - 0.05));
    shearSrc.stop(now + totalDur + 0.02);

    // Layer 3: Gritty grass-blade & cleat rustle texture (higher band with uneven organic flutter)
    const gritDur = totalDur * 0.88;
    const gritSrc = this.ctx.createBufferSource();
    gritSrc.buffer = this.noiseBuffer;
    gritSrc.loop = true;

    const bpGrit = this.ctx.createBiquadFilter();
    bpGrit.type = 'bandpass';
    bpGrit.frequency.setValueAtTime(this.#jitter(2650 + 750 * energy, 0.10), now);
    bpGrit.frequency.exponentialRampToValueAtTime(this.#jitter(1150, 0.12), now + gritDur);
    bpGrit.Q.setValueAtTime(this.#jitter(1.35, 0.15), now);

    const flutterGain = this.ctx.createGain();
    flutterGain.gain.value = 0.78;
    const lfo = this.ctx.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.setValueAtTime(this.#jitter(24, 0.20), now);
    const lfoDepth = this.ctx.createGain();
    lfoDepth.gain.value = 0.22;
    lfo.connect(lfoDepth);
    lfoDepth.connect(flutterGain.gain);

    const gritEnv = this.ctx.createGain();
    const peakGrit = this.#jitter(0.18 + 0.15 * energy, 0.08);
    gritEnv.gain.setValueAtTime(0.0001, now);
    gritEnv.gain.linearRampToValueAtTime(peakGrit, now + attackDur * 0.9);
    gritEnv.gain.exponentialRampToValueAtTime(Math.max(0.001, peakGrit * 0.30), now + gritDur * 0.60);
    gritEnv.gain.exponentialRampToValueAtTime(0.0001, now + gritDur);

    gritSrc.connect(bpGrit);
    bpGrit.connect(flutterGain);
    flutterGain.connect(gritEnv);
    gritEnv.connect(out);
    gritSrc.start(now, Math.random() * Math.max(0.01, this.noiseBuffer.duration - 0.05));
    gritSrc.stop(now + gritDur + 0.02);
    lfo.start(now);
    lfo.stop(now + gritDur + 0.02);
  }

  /**
   * Plays a soft, diffuse nylon-mesh rustle/brush when the ball rubs and settles into the goal net,
   * with a gentle attack, downward-sweeping fibrous friction noise, and organic variable tail.
   */
  playGoalNet({ speed = null, energy = 0.5, x = 0, y = 1.0, z = 0 } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    if (now - this.lastNetTime < 0.09) return;
    this.lastNetTime = now;

    const linAmp = speed !== null
      ? Math.max(0.10, Math.min(1.0, (Number(speed) || 0) / 24.0))
      : this.#clamp01(energy);
    if (linAmp <= 0.05) return;

    const out = this.#createOutputNode(x, y, z, 'ball');
    if (!out) return;

    // Variable organic duration (less sharp/fixed than a percussive hit)
    const totalDur = this.#jitter(0.30 + 0.20 * linAmp, 0.18);
    const attackDur = this.#jitter(0.032, 0.20);
    const maxOffset = Math.max(0.01, this.noiseBuffer.duration - totalDur - 0.04);

    // Layer 1: Fibrous mesh rustle (downward-swept bandpass noise with subtle knot-flutter AM)
    const brushSrc = this.ctx.createBufferSource();
    brushSrc.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(this.#jitter(2150 + 650 * linAmp, 0.10), now);
    bp.frequency.exponentialRampToValueAtTime(this.#jitter(860, 0.12), now + totalDur);
    bp.Q.setValueAtTime(this.#jitter(0.95, 0.15), now);

    // Gentle amplitude flutter simulating ball rubbing across mesh knots
    const flutterGain = this.ctx.createGain();
    flutterGain.gain.value = 0.84;
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(this.#jitter(21, 0.22), now);
    const lfoDepth = this.ctx.createGain();
    lfoDepth.gain.value = 0.16;
    lfo.connect(lfoDepth);
    lfoDepth.connect(flutterGain.gain);

    const env = this.ctx.createGain();
    const peakBrush = this.#jitter(0.46 * (0.28 + 0.72 * linAmp), 0.08);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakBrush, now + attackDur);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, peakBrush * 0.38), now + totalDur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

    brushSrc.connect(bp);
    bp.connect(flutterGain);
    flutterGain.connect(env);
    env.connect(out);

    brushSrc.start(now, Math.random() * maxOffset);
    brushSrc.stop(now + totalDur + 0.02);
    lfo.start(now);
    lfo.stop(now + totalDur + 0.02);

    // Layer 2: Soft low-passed billow/tension pocket sound as the net absorbs momentum
    const pocketSrc = this.ctx.createBufferSource();
    pocketSrc.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(this.#jitter(460, 0.12), now);
    lp.frequency.exponentialRampToValueAtTime(this.#jitter(190, 0.12), now + totalDur * 0.85);
    lp.Q.setValueAtTime(0.7, now);

    const pEnv = this.ctx.createGain();
    const peakPocket = this.#jitter(0.32 * (0.25 + 0.75 * linAmp), 0.08);
    pEnv.gain.setValueAtTime(0.0001, now);
    pEnv.gain.linearRampToValueAtTime(peakPocket, now + attackDur * 1.25);
    pEnv.gain.exponentialRampToValueAtTime(0.0001, now + totalDur * 0.88);

    pocketSrc.connect(lp);
    lp.connect(pEnv);
    pEnv.connect(out);
    pocketSrc.start(now, Math.random() * maxOffset);
    pocketSrc.stop(now + totalDur + 0.02);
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
    y = 1.1,
    z = 0,
    delaySec = 0
  } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime + Math.max(0, delaySec);
    const out = this.#createOutputNode(x, y, z, 'voice');
    if (!out) return;

    const inten = this.#clamp01(intensity);
    const isSideFall = kind === 'sideFall';
    const isFall = kind === 'fall' || isSideFall;
    const isFront = fallPose === 'groundFront';

    // Physique timbre scaling driven by shoulderWidth (S -> lighter/higher, L -> heavier/deeper)
    const sizeProfile = SHOULDER_VOICE_PROFILES[shoulderWidth] || SHOULDER_VOICE_PROFILES.M;

    // Wider randomization on pitch (±15%) and duration (±19%) for organic variety
    const f0 = this.#jitter(sizeProfile.baseF0 * (isSideFall ? 1.16 : (isFall && isFront ? 0.94 : 1.02)), 0.14);
    const dur = isSideFall
      ? this.#jitter(0.58 + 0.18 * inten, 0.12)
      : isFall
        ? this.#jitter(0.28 + 0.18 * inten, 0.19)
        : this.#jitter(0.095 + 0.095 * inten, 0.19);
    const voiceGainVal = isSideFall
      ? this.#jitter(0.32 + 0.26 * inten, 0.08)
      : isFall
        ? this.#jitter(0.20 + 0.28 * inten, 0.10)
        : this.#jitter(0.13 + 0.20 * inten, 0.10);

    // 1. Glottal oscillator (sawtooth smoothed by warm glottal lowpass)
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';

    const voiceEnv = this.ctx.createGain();
    voiceEnv.gain.setValueAtTime(0.0001, now);

    let vibLfo = null;
    if (isSideFall) {
      // Dramatic shouted "AAAAAAGH!" swept-off-feet scream: startled high onset scooping down with frantic vibrato
      const highHz = f0 * this.#jitter(1.74 + 0.14 * inten, 0.07);
      const midHz = f0 * this.#jitter(1.48, 0.07);
      const lowHz = Math.max(58, f0 * this.#jitter(1.15, 0.08));

      osc.frequency.setValueAtTime(highHz * 0.92, now);
      osc.frequency.linearRampToValueAtTime(highHz, now + 0.045);
      osc.frequency.exponentialRampToValueAtTime(midHz, now + dur * 0.58);
      osc.frequency.exponentialRampToValueAtTime(lowHz, now + dur);

      vibLfo = this.ctx.createOscillator();
      vibLfo.type = 'sine';
      vibLfo.frequency.setValueAtTime(this.#jitter(7.4, 0.15), now);
      const vibDepth = this.ctx.createGain();
      vibDepth.gain.setValueAtTime(highHz * 0.032, now);
      vibLfo.connect(vibDepth);
      vibDepth.connect(osc.frequency);
      vibLfo.start(now);
      vibLfo.stop(now + dur + 0.08);

      voiceEnv.gain.linearRampToValueAtTime(voiceGainVal, now + 0.025);
      voiceEnv.gain.setValueAtTime(voiceGainVal * 0.95, now + dur * 0.52);
      voiceEnv.gain.exponentialRampToValueAtTime(Math.max(0.001, voiceGainVal * 0.45), now + dur * 0.84);
      voiceEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.06);
    } else if (isFall) {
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

    // 2. Parallel 3-formant vocal tract bank (wide open shouted /a/ on sideFall, darker on Note 2 / GF / bumps)
    const baseFormants = isSideFall
      ? [
          { f1: 790,  f2: 670,  q: 3.9, gain: 1.00 },
          { f1: 1280, f2: 1120, q: 4.8, gain: 0.72 },
          { f1: 2680, f2: 2450, q: 5.8, gain: 0.30 }
        ]
      : !isFall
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

  /**
   * Plays a signature vocalization exclusively on maximum-power Shoot (B at 100% bar):
   * - syllable === 'bim': first-touch max-power shot (voiced bilabial /b/ -> bright /i/ -> nasal /m/)
   * - syllable === 'pah': in-possession max-power shot (unvoiced aspirated /p/ burst -> open /a/ -> /h/ tail)
   * Pitch and vocal-tract formants scale with mannequin shoulderWidth (S higher, L deeper) plus randomization.
   */
  playMaxShotVocalization({
    shoulderWidth = 'M',
    syllable = 'pah',
    x = 0,
    y = 1.3,
    z = 0,
    delaySec = 0
  } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime + Math.max(0, delaySec);
    const out = this.#createOutputNode(x, y, z, 'voice');
    if (!out) return;

    const sizeProfile = SHOULDER_VOICE_PROFILES[shoulderWidth] || SHOULDER_VOICE_PROFILES.M;
    const isBim = syllable === 'bim';
    const f0 = this.#jitter(sizeProfile.baseF0 * (isBim ? 1.12 : 1.04), 0.13);
    // Athletic tennis-grunt effort duration (~3.5x longer: ~0.65-0.89s) fading through the second half
    const dur = this.#jitter(isBim ? 0.78 : 0.76, 0.14);
    const gainPeak = this.#jitter(0.38, 0.08);

    if (isBim) {
      // === "BIM": voiced /b/ release -> sustained bright /i/ -> fading nasal /m/ coda ===
      // 1. Short voiced bilabial /b/ pop
      const popOsc = this.ctx.createOscillator();
      popOsc.type = 'sine';
      popOsc.frequency.setValueAtTime(this.#jitter(115 * sizeProfile.formantScale, 0.10), now);
      popOsc.frequency.exponentialRampToValueAtTime(this.#jitter(250 * sizeProfile.formantScale, 0.10), now + 0.026);
      const popGain = this.ctx.createGain();
      popGain.gain.setValueAtTime(0.0001, now);
      popGain.gain.linearRampToValueAtTime(gainPeak * 0.65, now + 0.006);
      popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      popOsc.connect(popGain);
      popGain.connect(out);
      popOsc.start(now);
      popOsc.stop(now + 0.038);

      // 2. Voiced /i/ -> /m/ glottal source (strong effort first half, decreasing smoothly in second half)
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      const tVoice = now + 0.016;
      const tHalf = tVoice + dur * 0.50;
      const tNasal = tVoice + dur * 0.56;
      const tEnd = tVoice + dur;
      osc.frequency.setValueAtTime(f0 * 1.24, tVoice);
      osc.frequency.linearRampToValueAtTime(f0 * 1.38, tVoice + dur * 0.18);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.18, tHalf);
      osc.frequency.exponentialRampToValueAtTime(Math.max(48, f0 * 0.86), tEnd);

      const glottalLP = this.ctx.createBiquadFilter();
      glottalLP.type = 'lowpass';
      glottalLP.frequency.setValueAtTime(this.#jitter(3200 * sizeProfile.formantScale, 0.08), tVoice);
      glottalLP.frequency.setValueAtTime(this.#jitter(2750 * sizeProfile.formantScale, 0.08), tHalf);
      glottalLP.frequency.exponentialRampToValueAtTime(this.#jitter(860 * sizeProfile.formantScale, 0.08), tNasal + 0.06);
      glottalLP.Q.value = 0.7;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, tVoice);
      env.gain.linearRampToValueAtTime(gainPeak, tVoice + 0.020);
      env.gain.linearRampToValueAtTime(gainPeak * 0.90, tHalf);
      env.gain.linearRampToValueAtTime(gainPeak * 0.34, tVoice + dur * 0.78);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd + 0.05);

      osc.connect(glottalLP);
      glottalLP.connect(env);

      // /i/ ("ee") formants held through first half, closing into bilabial nasal /m/ through fading second half
      const bimFormants = [
        { fStart: 310,  fEnd: 255,  q: 5.0, gain: 1.00 },
        { fStart: 2260, fEnd: 960,  q: 6.2, gain: 0.72 },
        { fStart: 2950, fEnd: 2120, q: 6.5, gain: 0.34 }
      ];
      for (const fm of bimFormants) {
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        const fA = this.#jitter(fm.fStart * sizeProfile.formantScale, 0.07);
        const fB = this.#jitter(fm.fEnd * sizeProfile.formantScale, 0.08);
        bp.frequency.setValueAtTime(fA, tVoice);
        bp.frequency.setValueAtTime(fA, tHalf);
        bp.frequency.exponentialRampToValueAtTime(Math.max(150, fB), tNasal + 0.06);
        bp.Q.value = this.#jitter(fm.q, 0.08);

        const fg = this.ctx.createGain();
        fg.gain.value = fm.gain;
        env.connect(bp);
        bp.connect(fg);
        fg.connect(out);
      }

      osc.start(tVoice);
      osc.stop(tEnd + 0.06);
      return;
    }

    // === "PAH": sharp unvoiced /p/ puff -> sustained athletic /a/ ("PAAAAH") -> fading /h/ breath ===
    // 1. Crisp voiceless bilabial /p/ plosive burst (VOT ~24ms before voicing)
    if (this.noiseBuffer) {
      const pBurst = this.ctx.createBufferSource();
      pBurst.buffer = this.noiseBuffer;
      const pFilter = this.ctx.createBiquadFilter();
      pFilter.type = 'bandpass';
      pFilter.frequency.setValueAtTime(this.#jitter(1250 * sizeProfile.formantScale, 0.10), now);
      pFilter.Q.value = 1.1;
      const pGain = this.ctx.createGain();
      pGain.gain.setValueAtTime(0.0001, now);
      pGain.gain.linearRampToValueAtTime(this.#jitter(0.28, 0.10), now + 0.004);
      pGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);
      pBurst.connect(pFilter);
      pFilter.connect(pGain);
      pGain.connect(out);
      pBurst.start(now);
      pBurst.stop(now + 0.034);
    }

    // 2. Sustained open resonant /a/ ("aa") glottal shout peaking in first half, tapering smoothly in second half
    const tVoice = now + 0.024;
    const tHalf = tVoice + dur * 0.48;
    const tEnd = tVoice + dur;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0 * 1.40, tVoice);
    osc.frequency.linearRampToValueAtTime(f0 * 1.50, tVoice + dur * 0.15);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.24, tHalf);
    osc.frequency.exponentialRampToValueAtTime(Math.max(48, f0 * 0.86), tEnd);

    const glottalLP = this.ctx.createBiquadFilter();
    glottalLP.type = 'lowpass';
    glottalLP.frequency.setValueAtTime(this.#jitter(2350 * sizeProfile.formantScale, 0.08), tVoice);
    glottalLP.frequency.exponentialRampToValueAtTime(this.#jitter(1500 * sizeProfile.formantScale, 0.08), tEnd);
    glottalLP.Q.value = 0.7;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, tVoice);
    env.gain.linearRampToValueAtTime(gainPeak * 1.06, tVoice + 0.018);
    env.gain.linearRampToValueAtTime(gainPeak * 0.90, tHalf);
    env.gain.linearRampToValueAtTime(gainPeak * 0.32, tVoice + dur * 0.78);
    env.gain.exponentialRampToValueAtTime(0.0001, tEnd + 0.05);

    osc.connect(glottalLP);
    glottalLP.connect(env);

    // Classic open /a/ ("ah") formants
    const pahFormants = [
      { freq: 760,  q: 4.2, gain: 1.00 },
      { freq: 1220, q: 5.0, gain: 0.76 },
      { freq: 2560, q: 6.0, gain: 0.30 }
    ];
    for (const fm of pahFormants) {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const fVal = this.#jitter(fm.freq * sizeProfile.formantScale, 0.07);
      bp.frequency.setValueAtTime(fVal, tVoice);
      bp.frequency.exponentialRampToValueAtTime(Math.max(180, fVal * 0.90), tEnd);
      bp.Q.value = this.#jitter(fm.q, 0.08);

      const fg = this.ctx.createGain();
      fg.gain.value = fm.gain;
      env.connect(bp);
      bp.connect(fg);
      fg.connect(out);
    }

    osc.start(tVoice);
    osc.stop(tEnd + 0.06);
  }

  /**
   * Plays a prolonged shouted "OOOOH!" call-for-ball vocalization when entering pose RC (runningCall).
   * Pitch and vocal-tract formants scale with both shoulderWidth (S higher, L deeper) and
   * mannequin totalHeight (shorter higher, taller deeper), with organic vibrato and randomization.
   */
  playCallVocalization({
    shoulderWidth = 'M',
    totalHeight = 1.80,
    x = 0,
    y = 1.6,
    z = 0,
    delaySec = 0
  } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime + Math.max(0, delaySec);
    if (now - this.lastCallTime < 0.14) return;
    this.lastCallTime = now;

    const out = this.#createOutputNode(x, y, z, 'voice');
    if (!out) return;

    const sizeProfile = SHOULDER_VOICE_PROFILES[shoulderWidth] || SHOULDER_VOICE_PROFILES.M;
    const clampedHeight = Math.max(1.40, Math.min(2.25, Number(totalHeight) || 1.80));
    const heightPitchScale = Math.pow(1.80 / clampedHeight, 0.38);
    const heightFormantScale = Math.pow(1.80 / clampedHeight, 0.22);

    const f0 = this.#jitter(sizeProfile.baseF0 * heightPitchScale, 0.10);
    const formantScale = sizeProfile.formantScale * heightFormantScale;
    const dur = this.#jitter(0.66, 0.12); // prolonged athletic call (~0.58-0.74 s)
    const gainPeak = this.#jitter(0.36, 0.08);

    // 1. Projected shout glottal source: brisk upward scoop -> sustained high "OOOOH" -> falling tail
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    const fStart = f0 * 1.46;
    const fPeak = f0 * 1.74;
    const fSustain = f0 * 1.64;
    const fEnd = Math.max(60, f0 * 1.24);

    osc.frequency.setValueAtTime(fStart, now);
    osc.frequency.exponentialRampToValueAtTime(fPeak, now + 0.085);
    osc.frequency.linearRampToValueAtTime(fSustain, now + dur * 0.62);
    osc.frequency.exponentialRampToValueAtTime(fEnd, now + dur);

    // Subtle organic vocal vibrato (~5.6 Hz) during the sustained shout
    const vibOsc = this.ctx.createOscillator();
    vibOsc.type = 'sine';
    vibOsc.frequency.setValueAtTime(this.#jitter(5.6, 0.12), now);
    const vibDepth = this.ctx.createGain();
    vibDepth.gain.setValueAtTime(0.0, now);
    vibDepth.gain.linearRampToValueAtTime(fPeak * 0.016, now + 0.14);
    vibDepth.gain.linearRampToValueAtTime(fEnd * 0.008, now + dur);
    vibOsc.connect(vibDepth);
    vibDepth.connect(osc.frequency);

    const glottalLP = this.ctx.createBiquadFilter();
    glottalLP.type = 'lowpass';
    glottalLP.frequency.setValueAtTime(this.#jitter(2650 * formantScale, 0.08), now);
    glottalLP.frequency.exponentialRampToValueAtTime(this.#jitter(1650 * formantScale, 0.08), now + dur);
    glottalLP.Q.value = 0.75;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gainPeak, now + 0.032);
    env.gain.linearRampToValueAtTime(gainPeak * 0.94, now + dur * 0.56);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak * 0.28), now + dur * 0.84);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.05);

    osc.connect(glottalLP);
    glottalLP.connect(env);

    // 2. Parallel 3-formant rounded open /o/ ("OOOOH") vocal tract with bright shout-ring F3
    const oFormants = [
      { f1: 470,  f2: 425,  q: 4.6, gain: 1.00 },
      { f1: 840,  f2: 750,  q: 5.4, gain: 0.78 },
      { f1: 2520, f2: 2320, q: 6.0, gain: 0.38 }
    ];
    for (const fm of oFormants) {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const startF = this.#jitter(fm.f1 * formantScale, 0.06);
      const endF = Math.max(180, this.#jitter(fm.f2 * formantScale, 0.06));
      bp.frequency.setValueAtTime(startF, now);
      bp.frequency.exponentialRampToValueAtTime(endF, now + dur);
      bp.Q.value = this.#jitter(fm.q, 0.08);

      const fg = this.ctx.createGain();
      fg.gain.value = fm.gain;
      env.connect(bp);
      bp.connect(fg);
      fg.connect(out);
    }

    osc.start(now);
    osc.stop(now + dur + 0.06);
    vibOsc.start(now);
    vibOsc.stop(now + dur + 0.06);

    // 3. Shout breathiness / trailing "-h" aspiration
    if (this.noiseBuffer) {
      const breath = this.ctx.createBufferSource();
      breath.buffer = this.noiseBuffer;

      const breathFilter = this.ctx.createBiquadFilter();
      breathFilter.type = 'bandpass';
      breathFilter.frequency.setValueAtTime(this.#jitter(1050 * formantScale, 0.10), now);
      breathFilter.Q.value = 1.4;

      const breathGain = this.ctx.createGain();
      const bPeak = this.#jitter(0.085, 0.12);
      breathGain.gain.setValueAtTime(0.0001, now);
      breathGain.gain.linearRampToValueAtTime(bPeak * 0.75, now + 0.04);
      breathGain.gain.linearRampToValueAtTime(bPeak, now + dur * 0.65);
      breathGain.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.05);

      breath.connect(breathFilter);
      breathFilter.connect(breathGain);
      breathGain.connect(out);
      breath.start(now);
      breath.stop(now + dur + 0.06);
    }
  }

  /**
   * Plays a procedural dual-tone pea referee whistle (stoppage blast vs. shorter higher ready pip).
   * Not distance-attenuated (referee signal heard uniformly across the pitch).
   */
  playWhistle({ kind = 'stoppage', reason = null } = {}) {
    if (!this.#isAudible()) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running' || !this.masterGain) return;

    const now = this.ctx.currentTime;
    const isReady = kind === 'ready';
    const isGoal = !isReady && reason === 'GOAL';
    const dur = isReady ? 0.16 : isGoal ? 0.56 : 0.28;
    const baseF1 = this.#jitter(isReady ? 2980 : 2720, 0.015);
    const baseF2 = baseF1 * 1.058;
    const peakGain = isReady ? 0.20 : isGoal ? 0.26 : 0.23;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.014);
    env.gain.setValueAtTime(peakGain * 0.94, now + Math.max(0.03, dur - 0.04));
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    // Classic pea-whistle flutter AM (~34 Hz)
    const trill = this.ctx.createGain();
    trill.gain.value = 0.80;
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(this.#jitter(isReady ? 30 : 36, 0.08), now);
    const lfoDepth = this.ctx.createGain();
    lfoDepth.gain.value = 0.20;
    lfo.connect(lfoDepth);
    lfoDepth.connect(trill.gain);

    const osc1 = this.ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseF1 * 0.97, now);
    osc1.frequency.linearRampToValueAtTime(baseF1, now + 0.022);
    osc1.frequency.setValueAtTime(baseF1, now + dur * 0.78);
    osc1.frequency.linearRampToValueAtTime(baseF1 * (isReady ? 1.02 : 0.96), now + dur);

    const osc2 = this.ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(baseF2, now);
    const g2 = this.ctx.createGain();
    g2.gain.value = 0.55;

    osc1.connect(trill);
    osc2.connect(g2);
    g2.connect(trill);
    trill.connect(env);
    env.connect(this.masterGain);

    osc1.start(now);
    osc1.stop(now + dur + 0.02);
    osc2.start(now);
    osc2.stop(now + dur + 0.02);
    lfo.start(now);
    lfo.stop(now + dur + 0.02);

    // Subtle air-jet hiss layer
    if (this.noiseBuffer) {
      const air = this.ctx.createBufferSource();
      air.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(baseF1 * 1.15, now);
      bp.Q.value = 3.2;
      const airGain = this.ctx.createGain();
      airGain.gain.setValueAtTime(0.0001, now);
      airGain.gain.linearRampToValueAtTime(peakGain * 0.35, now + 0.015);
      airGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      air.connect(bp);
      bp.connect(airGain);
      airGain.connect(this.masterGain);
      air.start(now);
      air.stop(now + dur + 0.02);
    }
  }
}
