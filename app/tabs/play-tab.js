import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { createActivePlayerRing, createHeightScaledBallRing } from '../renderer.js';
import { CollisionEngine } from '../collisions.js';
import { KEYMAP_PRESETS, KeyboardInputProvider, GamepadInputProvider } from '../input.js';
import { PlayerController, selectProbableReceiver, selectManualSwitchPlayer } from '../player.js';
import { OffballAgent } from '../offball-agent.js';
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

const PLAY_IDLE_INPUT = Object.freeze({
  moveX: 0,
  moveZ: 0,
  hasMove: false,
  pass: false,
  shoot: false,
  sprint: false,
  switchPlayer: false
});

const PLAY_SQUAD_SPAWNS = [
  { id: 'PLAY_P1', label: 'P1', x: -14.0, z:   0.0, heading: Math.PI * 0.50 },
  { id: 'PLAY_P2', label: 'P2', x:   0.0, z: -15.0, heading: Math.PI * 0.45 },
  { id: 'PLAY_P3', label: 'P3', x:   9.0, z:  13.0, heading: Math.PI * 0.58 }
];

/**
 * Play tab: human control on a 52.5m x 68m half-pitch (50% length, full regulation width) with a
 * regulation goal and 2+1 Blue teammates (mini Offball Agent in state T returning non-active
 * teammates to their spawn positions), supporting live free-ball & goal physics, deterministic
 * Technique-gated pass/shot aim assist, automatic active-player switching on pass release,
 * first-touch kicks, SJb juggling trick, Stamina/Speed/Agility mechanics, and HUD bars.
 */
export class PlayTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null, paramRegistry = null }) {
    this.id = 'play';
    this.label = 'Play';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: true, matchRules: false };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;
    this.paramRegistry = paramRegistry;

    this.fieldLength = Config.playField?.length ?? 52.5;
    this.fieldWidth = Config.playField?.width ?? 68.0;
    this.goalSides = Config.playField?.goalSides || [1];

    this.keyboardProvider = new KeyboardInputProvider('wasd');
    this.gamepadProvider = new GamepadInputProvider(0, {
      onConnectionChange: () => this.#updateGamepadStatusBadge()
    });
    this.collisionEngine = new CollisionEngine();
    this.players = [];
    this.activePlayerIndex = 0;
    this.playBall = null;
    this._prevBallMode = 'free';
    this._prevBallOwnerId = null;
    this._autoSwitchPending = false;
    this._autoSwitchTimer = 0;
    this._autoSwitchKickerId = null;
    this._switchStickLatch = null;
    this._prevSwitchPressed = false;
    this._goalResetTimer = 0;

    this.settings = {
      inputMode: 'gamepad1' // 'wasd' | 'arrows' | 'gamepad1'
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

  get playMannequin() {
    return this.players[this.activePlayerIndex]?.mannequin || null;
  }

  get playerController() {
    return this.players[this.activePlayerIndex]?.controller || null;
  }

  get activePlayer() {
    return this.players[this.activePlayerIndex] || null;
  }

  #getStaminaPlacement() {
    return Config.hud?.staminaBarPosition || 'bottom';
  }

  #getPowerPlacement() {
    return Config.hud?.powerBarPosition || 'above';
  }

  mount(container) {
    if (this.players.length === 0) {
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
    this.sceneRenderer.setFieldDimensions(this.fieldLength, this.fieldWidth, { goalSides: this.goalSides });

    if (this.players.length === 0) {
      this.#createEntities();
    }

    for (const p of this.players) {
      p.mannequin.syncAestheticsFrom(this.primaryMannequin, {
        physical: !this.isRandomized,
        sport: true,
        kit: !this.isRandomized
      });
      p.mannequin.setVisible(true);
    }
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
    const lead = this.playMannequin;
    if (lead && this.primaryMannequin) {
      this.primaryMannequin.setPreferredFoot(lead.preferredFoot);
      this.primaryMannequin.setStrength(lead.strength);
      this.primaryMannequin.setTechnique(lead.technique);
      this.primaryMannequin.setSpeed(lead.speed);
      this.primaryMannequin.setStamina(lead.stamina);
      this.primaryMannequin.setAgility(lead.agility);
      this.primaryMannequin.setIntelligence(lead.intelligence);
    }

    this.isActive = false;
    this.keyboardProvider.setEnabled(false);
    this.gamepadProvider.setEnabled(false);
    for (const p of this.players) {
      p.mannequin.setVisible(false);
    }
    this.playBall?.setEnabled(false);
    this.playerRing?.setVisible(false);
    this.ballMarkerRing?.setVisible(false);
    if (this.overlayRoot) {
      this.overlayRoot.classList.add('hidden');
    }

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
    this.sceneRenderer.setFieldDimensions(Config.field.length, Config.field.width);
  }

  onReset() {
    if (this.players.length === 0 || !this.playBall) return;
    this.activePlayerIndex = 0;
    this._autoSwitchPending = false;
    this._autoSwitchTimer = 0;
    this._autoSwitchKickerId = null;
    this._switchStickLatch = null;
    this._prevSwitchPressed = false;
    this._goalResetTimer = 0;

    for (const p of this.players) {
      if (!this.isRandomized) {
        p.mannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: false, kit: true });
      }
      p.mannequin.clearCollisionMotion();
      p.mannequin.rootPosition.set(p.spawnX, 0, p.spawnZ);
      p.mannequin.heading = p.spawnHeading;
      p.mannequin.poseController.reset('standing');
      p.mannequin.update(0);
      p.controller.reset();
      p.offballAgent.reset(
        { x: p.spawnX, z: p.spawnZ },
        {
          teamSide: 1,
          intelligence: p.mannequin.intelligence,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        }
      );
      p.lastVocalizedFallTr = null;
    }

    this.collisionEngine.reset();
    this.#dropFreeBallInFront();
    this._prevBallMode = this.playBall.mode;
    this._prevBallOwnerId = null;
    this.#updateGroundMarkers();
    this.syncAll();
    this.#updateBarsAndStatus({ activeActions: {} });
  }

  #setActivePlayer(index) {
    if (index < 0 || index >= this.players.length || index === this.activePlayerIndex) return;
    const prev = this.players[this.activePlayerIndex];
    if (prev) {
      // Cancel any residual charge state on the previously active player
      prev.controller.chargeAction = null;
      prev.controller.chargeMode = null;
      prev.controller.chargeLevel = 0;
      prev.controller.pendingPossessionKick = null;
      prev.controller.pendingFirstTouch = null;
      prev.offballAgent.reset(
        { x: prev.spawnX, z: prev.spawnZ },
        {
          teamSide: 1,
          intelligence: prev.mannequin.intelligence,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        }
      );
    }
    this.activePlayerIndex = index;
    this.#syncSportCharacteristicsFrom(this.players[index].mannequin);
  }

  #syncSportCharacteristicsFrom(sourceMannequin) {
    if (!sourceMannequin) return;
    for (const p of this.players) {
      if (p.mannequin === sourceMannequin) continue;
      p.mannequin.setPreferredFoot(sourceMannequin.preferredFoot);
      p.mannequin.setStrength(sourceMannequin.strength);
      p.mannequin.setTechnique(sourceMannequin.technique);
      p.mannequin.setSpeed(sourceMannequin.speed);
      p.mannequin.setStamina(sourceMannequin.stamina);
      p.mannequin.setAgility(sourceMannequin.agility);
      p.mannequin.setIntelligence(sourceMannequin.intelligence);
    }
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
    if (this.players.length === 0 || !this.playBall) return;

    const input = this.#getActiveInputProvider().getState();
    if (input.pass || input.shoot || input.sprint || input.switchPlayer) {
      this.soundEngine?.unlock();
    }

    // Manual player switch (button D — shared gamer logic): allowed when ball is free or held by opponent
    const switchEdge = Boolean(input.switchPlayer) && !this._prevSwitchPressed;
    this._prevSwitchPressed = Boolean(input.switchPlayer);
    if (switchEdge) {
      const teamHasBallControl =
        this.playBall.mode === 'in-control' &&
        this.players.some((p) => p.mannequin === this.playBall.owner);
      if (!teamHasBallControl) {
        const ballPos = this.playBall.mode === 'free'
          ? this.playBall.freePosition
          : (this.playBall.owner?.rootPosition || this.playBall.freePosition);
        const allSnaps = this.players.map((p, idx) => ({
          id: p.id,
          idx,
          x: p.mannequin.rootPosition.x,
          z: p.mannequin.rootPosition.z
        }));
        const nextPlayer = selectManualSwitchPlayer(ballPos, allSnaps, {
          activePlayerId: this.players[this.activePlayerIndex]?.id,
          teamHasBallControl
        });
        if (nextPlayer && nextPlayer.idx !== this.activePlayerIndex) {
          this._autoSwitchPending = false;
          this._switchStickLatch = null;
          this.#setActivePlayer(nextPlayer.idx);
        }
      }
    }

    // Keep all 3 players aligned with any sidebar Sport Characteristics edit
    this.#syncSportCharacteristicsFrom(this.players[0].mannequin);

    // Filter residual pass stick direction briefly after an automatic player switch so the
    // receiving player does not turn their back to the incoming pass; releases immediately as
    // soon as the user releases the stick or steers >= 35 deg away from the residual direction.
    let humanInput = input;
    if (this._switchStickLatch) {
      this._switchStickLatch.remaining -= dt;
      const activeHasBall =
        this.playBall.mode === 'in-control' && this.playBall.owner === this.playMannequin;
      if (this._switchStickLatch.remaining <= 0 || activeHasBall || !input.hasMove) {
        this._switchStickLatch = null;
      } else {
        const len = Math.hypot(input.moveX, input.moveZ);
        const dot = len > 1e-4
          ? (input.moveX / len) * this._switchStickLatch.dirX +
            (input.moveZ / len) * this._switchStickLatch.dirZ
          : 0;
        if (dot < Math.cos((35 * Math.PI) / 180)) {
          this._switchStickLatch = null;
        } else {
          humanInput = { ...input, moveX: 0, moveZ: 0, hasMove: false };
        }
      }
    }

    const active = this.players[this.activePlayerIndex];
    const targetGoal = {
      x: this.fieldLength * 0.5,
      innerWidth: Config.goals?.innerWidth ?? 7.32
    };
    const teammatesForActive = this.players
      .filter((p) => p !== active)
      .map((p) => ({ id: p.id, x: p.mannequin.rootPosition.x, z: p.mannequin.rootPosition.z }));
    const kickContext = { teammates: teammatesForActive, targetGoal };

    const halfL = this.fieldLength * 0.5 - 0.5;
    const halfW = this.fieldWidth * 0.5 - 0.5;

    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      const isHumanActive = i === this.activePlayerIndex;
      const hasBall = this.playBall.mode === 'in-control' && this.playBall.owner === p.mannequin;

      let ctrlInput = PLAY_IDLE_INPUT;
      if (isHumanActive) {
        ctrlInput = humanInput;
      } else if (!hasBall) {
        ctrlInput = p.offballAgent.stepWorld(dt, {
          worldPos: p.mannequin.rootPosition,
          worldHeading: p.mannequin.heading,
          fixedTargetWorld: { x: p.spawnX, z: p.spawnZ },
          teamSide: 1,
          intelligence: p.mannequin.intelligence,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        });
      }

      p.controller.update(
        dt,
        ctrlInput,
        hasBall,
        this.playBall,
        isHumanActive ? kickContext : null
      );
      p.mannequin.update(dt);
      p.mannequin.rootPosition.x = Math.max(-halfL, Math.min(halfL, p.mannequin.rootPosition.x));
      p.mannequin.rootPosition.z = Math.max(-halfW, Math.min(halfW, p.mannequin.rootPosition.z));

      // Vocalize any fall (GB/GF)
      const activeTr = p.mannequin.poseController.transition;
      if (
        activeTr &&
        activeTr !== p.lastVocalizedFallTr &&
        (activeTr.customCurve === 'fallToGroundBack' || activeTr.customCurve === 'fallToGroundFront')
      ) {
        p.lastVocalizedFallTr = activeTr;
        this.soundEngine?.emit({
          type: SOUND_EVENTS.VOICE_COLLISION,
          kind: 'fall',
          shoulderWidth: p.mannequin.physique?.shoulderWidth || 'M',
          fallPose: activeTr.toPose,
          intensity: 0.5,
          position: { x: p.mannequin.rootPosition.x, y: 1.0, z: p.mannequin.rootPosition.z }
        });
      }
    }

    this.playBall.update(dt);

    // Auto-return ball to pitch center 1.0 s after entering the goal (or escaping pitch bounds)
    if (this.playBall.mode === 'free') {
      const bp = this.playBall.freePosition;
      const inGoalOrOut =
        bp.x > this.fieldLength * 0.5 ||
        Math.abs(bp.x) > this.fieldLength * 0.5 + 0.05 ||
        Math.abs(bp.z) > this.fieldWidth * 0.5 + 0.05;
      if (inGoalOrOut) {
        this._goalResetTimer += dt;
        if (this._goalResetTimer >= 1.0) {
          this._goalResetTimer = 0;
          this._autoSwitchPending = false;
          this.playBall.launchFree(
            { x: 0, y: 0.75, z: 0 },
            { x: 0, y: 0, z: 0 },
            {
              bounceAtBounds: true,
              hasGoals: true,
              goalSides: this.goalSides,
              fieldLength: this.fieldLength,
              fieldWidth: this.fieldWidth
            }
          );
        }
      } else {
        this._goalResetTimer = 0;
      }
    } else {
      this._goalResetTimer = 0;
    }

    // Detect in-control -> free release (e.g. pass/shot) to schedule automatic switch to probable receiver
    const curMode = this.playBall.mode;
    const curOwnerId = curMode === 'in-control' ? (this.playBall.owner?.spawnConfig?.id || null) : null;
    if (this._prevBallMode === 'in-control' && curMode === 'free') {
      this._autoSwitchPending = true;
      this._autoSwitchTimer = 0.22;
      this._autoSwitchKickerId = this._prevBallOwnerId || this.playBall.lastKickerId;
    } else if (curMode === 'in-control') {
      this._autoSwitchPending = false;
      this._switchStickLatch = null;
      const ownerIdx = this.players.findIndex((p) => p.mannequin === this.playBall.owner);
      if (ownerIdx >= 0 && ownerIdx !== this.activePlayerIndex) {
        this.#setActivePlayer(ownerIdx);
      }
    }
    this._prevBallMode = curMode;
    this._prevBallOwnerId = curOwnerId;

    // Automatic switch in team possession toward the teammate most likely to receive the released ball
    if (this._autoSwitchPending && this.playBall.mode === 'free') {
      this._autoSwitchTimer -= dt;
      if (this._autoSwitchTimer <= 0) {
        this._autoSwitchPending = false;
        const allSnaps = this.players.map((p, idx) => ({
          id: p.id,
          idx,
          x: p.mannequin.rootPosition.x,
          z: p.mannequin.rootPosition.z
        }));
        const receiver = selectProbableReceiver(
          this.playBall.freePosition,
          this.playBall.freeVelocity,
          allSnaps,
          { kickerId: this._autoSwitchKickerId }
        );
        if (receiver && receiver.idx !== this.activePlayerIndex) {
          this.#setActivePlayer(receiver.idx);
          if (input.hasMove) {
            const len = Math.hypot(input.moveX, input.moveZ);
            if (len > 1e-4) {
              this._switchStickLatch = {
                dirX: input.moveX / len,
                dirZ: input.moveZ / len,
                remaining: 0.55
              };
            }
          }
        }
      }
    }

    // Resolve mannequin-mannequin collisions across all 3 teammates
    const allMannequins = this.players.map((p) => p.mannequin);
    const colEvents = this.collisionEngine.resolveMannequinCollisions(allMannequins, dt);
    if (this.soundEngine && colEvents.length > 0) {
      let voiceIdx = 0;
      for (const ev of colEvents) {
        for (const v of (ev.vocalizations || ev.falls || [])) {
          const rp = v.mannequin.rootPosition;
          this.soundEngine.emit({
            type: SOUND_EVENTS.VOICE_COLLISION,
            shoulderWidth: v.mannequin.physique?.shoulderWidth || 'M',
            kind: v.kind || 'fall',
            fallPose: v.fallPose || 'groundBack',
            intensity: v.intensity ?? 0.5,
            position: { x: rp.x, y: 1.0, z: rp.z },
            delaySec: voiceIdx === 0 ? 0 : 0.03 * voiceIdx
          });
          voiceIdx++;
        }
      }
    }

    // Resolve free-ball -> in-control & rebounds across all teammates
    // (suppress auto-pickup only on the active player while armed for a first-touch kick)
    if (this.playBall.mode === 'free') {
      const eligibleMannequins = this.players
        .filter((p, idx) => !(idx === this.activePlayerIndex && p.controller.suppressBallAutoControl))
        .map((p) => p.mannequin);
      const events = this.collisionEngine.resolveBallMannequinCollisions(this.playBall, eligibleMannequins, dt);
      if (events.length > 0) {
        for (const ev of events) {
          const energy = Math.max(0.08, Math.min(1, (ev.relSpeed || 0) / 18.0));
          const mPos = ev.mannequin?.rootPosition || this.playBall.freePosition;
          if (this.soundEngine) {
            this.soundEngine.emit({
              type: ev.controlled ? SOUND_EVENTS.BALL_CONTROL : SOUND_EVENTS.BALL_REBOUND,
              energy,
              isHigh: ev.variantCode === 'SH',
              position: { x: mPos.x, y: ev.ballHeight ?? 0.5, z: mPos.z }
            });
          }
          if (ev.controlled) {
            const catcherIdx = this.players.findIndex((p) => p.mannequin === (ev.mannequin || this.playBall.owner));
            if (catcherIdx >= 0) {
              this._autoSwitchPending = false;
              this.#setActivePlayer(catcherIdx);
            }
          }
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
    this.players = PLAY_SQUAD_SPAWNS.map((sp, idx) => {
      const mannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
        ...baseSpawn,
        id: sp.id,
        name: `Blue ${sp.label}`,
        shirtNumber: idx + 1,
        x: sp.x,
        z: sp.z,
        heading: sp.heading,
        autoTurnAtBounds: false,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });
      mannequin.setVisible(false);
      return {
        id: sp.id,
        label: sp.label,
        spawnX: sp.x,
        spawnZ: sp.z,
        spawnHeading: sp.heading,
        mannequin,
        controller: new PlayerController(mannequin),
        offballAgent: new OffballAgent(),
        lastVocalizedFallTr: null
      };
    });
    this.activePlayerIndex = 0;

    this.playBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.playBall.releaseToFreePhysics = true;
    this.playBall.bounceAtFieldBounds = true;
    this.playBall.hasGoals = true;
    this.playBall.goalSides = [...this.goalSides];
    this.playBall.fieldLength = this.fieldLength;
    this.playBall.fieldWidth = this.fieldWidth;
    this.playBall.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    this.playBall.setEnabled(false);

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
    if (!m) return;
    const fx = Math.sin(m.heading);
    const fz = Math.cos(m.heading);
    const maxX = this.fieldLength * 0.5 - 1.2;
    const maxZ = this.fieldWidth * 0.5 - 1.2;
    const bx = Math.max(-maxX, Math.min(maxX, m.rootPosition.x + fx * 2.2));
    const bz = Math.max(-maxZ, Math.min(maxZ, m.rootPosition.z + fz * 2.2));

    this._autoSwitchPending = false;
    this.playBall.launchFree(
      { x: bx, y: 0.75, z: bz },
      { x: 0, y: 0, z: 0 },
      {
        bounceAtBounds: true,
        hasGoals: true,
        goalSides: this.goalSides,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      }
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
      { key: 'pass',         badge: 'A', label: 'Pass' },
      { key: 'shoot',        badge: 'B', label: 'Shoot' },
      { key: 'sprint',       badge: 'C', label: 'Sprint' },
      { key: 'switchPlayer', badge: 'D', label: 'Switch' }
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

    // Gamepad action buttons (B0, B2, B7, B4)
    const padBtnsCol = document.createElement('div');
    padBtnsCol.className = 'flex-1 space-y-1';
    [
      { key: 'pass',         badge: 'A · Pass',   cap: 'B0', shape: 'rounded-full w-7' },
      { key: 'shoot',        badge: 'B · Shoot',  cap: 'B2', shape: 'rounded-full w-7' },
      { key: 'sprint',       badge: 'C · Sprint', cap: 'B7', shape: 'rounded-md px-2' },
      { key: 'switchPlayer', badge: 'D · Switch', cap: 'B4', shape: 'rounded-md px-2' }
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
    hint.textContent = 'Hold A/B to charge (or near free ball for 1st-touch) · Steer L/R · Pull back to loft · D: Switch · 2×C in Sb: Juggle.';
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

    // 3. Sport Characteristics (applies across all 2+1 Play squad teammates)
    this.sportControl = buildSportCharacteristicsSection(this.players[0].mannequin);
    container.appendChild(this.sportControl.section);

    // 4. Physical + Kit Randomize / Uniform (preserves Sport Characteristics)
    const { section: physKitSec } = buildRandomizeUniformSection('Physical + Kit', {
      onRandomize: () => {
        this.isRandomized = true;
        const kitProfile = buildRandomMannequinProfile({ physical: false, sport: false, kit: true });
        for (const p of this.players) {
          const physProfile = buildRandomMannequinProfile({ physical: true, sport: false, kit: false });
          p.mannequin.syncAestheticsFrom(
            { ...physProfile, ...kitProfile },
            { physical: true, sport: false, kit: true }
          );
        }
        this.playBall?.update(0);
      },
      onUniform: () => {
        this.isRandomized = false;
        for (const p of this.players) {
          p.mannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: false, kit: true });
        }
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
      const activeLbl = this.activePlayer?.label || 'P1';
      const lk = pc.lastKickSummary;
      const kickLine = lk
        ? `Last: ${lk.action} ${lk.variant} ${lk.powerPct}% (${lk.speed} m/s, ${lk.angleDeg}°, ${lk.loft}${lk.assisted ? ', fix' : ''})`
        : 'Last: —';
      this.statusReadoutEl.textContent =
        `Active: ${activeLbl} (${poseLabel})  |  Ball: ${ballState}\n` +
        `Stamina: ${stamPct}%${pc.isExhausted ? ' (recovering)' : ''}\n` +
        kickLine;
    }
  }
}
