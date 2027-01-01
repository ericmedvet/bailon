import * as THREE from 'three';
import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { createActivePlayerRing, createHeightScaledBallRing, createBallLandingMarker } from '../renderer.js';
import {
  CollisionEngine,
  resolveStandingTackleContact,
  resolveSlideTackleContact,
  resolveGkSmotherContact,
  evaluateCollisionFoul,
  resolveMannequinGoalCollisions
} from '../collisions.js';
import { KeyboardInputProvider, GamepadInputProvider } from '../input.js';
import { PlayerController, selectProbableReceiver, selectManualSwitchPlayer, estimateAirborneFirstBounce } from '../player.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  DEFAULT_FORMATION_ID,
  getFormation,
  listFormations,
  evaluateRoleWorldTarget
} from '../formations.js';
import { OffballAgent } from '../offball-agent.js';
import { CpuGamer } from '../cpu-gamer.js';
import { RefereeAgent, LinesmanAgent, deriveOfficialKit } from '../officials.js';
import {
  MatchRulesEngine,
  MATCH_PHASES,
  RESTART_TYPES,
  projectTargetForR4,
  separateKickoffTeamTargets
} from '../match-rules.js';
import {
  createControlSection,
  styleToggleButton,
  buildRandomMannequinProfile,
  buildRandomizeUniformSection,
  HUMAN_INPUT_MODE_OPTIONS,
  buildHumanControlsWidget
} from '../ui-helpers.js';

const TACTICS_SVG_NS = 'http://www.w3.org/2000/svg';
const TACTICS_MINI_W = 260;
const TACTICS_MINI_H = 168;
const TACTICS_MINI_PAD = 10;

const TACTICS_TEAM_KITS = {
  A: {
    outfield: {
      shirt:  { model: 'solid', colors: [0x2563eb, 0xf8fafc, 0x18181b] },
      shorts: { model: 'long',  color: 0xf8fafc },
      socks:  { model: 'long',  color: 0x2563eb }
    },
    gk: {
      shirt:  { model: 'solid', colors: [0xfacc15, 0x18181b, 0x18181b] },
      shorts: { model: 'long',  color: 0x18181b },
      socks:  { model: 'long',  color: 0xfacc15 }
    }
  },
  B: {
    outfield: {
      shirt:  { model: 'solid', colors: [0xdc2626, 0x18181b, 0xf8fafc] },
      shorts: { model: 'long',  color: 0x18181b },
      socks:  { model: 'long',  color: 0xdc2626 }
    },
    gk: {
      shirt:  { model: 'solid', colors: [0x166534, 0x18181b, 0xf8fafc] },
      shorts: { model: 'long',  color: 0x18181b },
      socks:  { model: 'long',  color: 0x166534 }
    }
  }
};

const TACTICS_CORRIDOR_COLOR = '#e0f2fe';
const IDLE_CARRIER_INPUT = {
  moveX: 0,
  moveZ: 0,
  hasMove: false,
  pass: false,
  shoot: false,
  sprint: false
};

function makeTacticsSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(TACTICS_SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function getMannequinSprintSpeed(mannequin) {
  const baseRun = Config.poses.running?.translationalSpeed ?? 5.25;
  const mults = Config.player?.runSpeedMultipliers || [0.82, 0.91, 1.0, 1.09, 1.18];
  const idx = Math.max(0, Math.min(mults.length - 1, (mannequin.speed || 3) - 1));
  return baseRun * (mults[idx] ?? 1.0);
}

/**
 * Tactics tab: full-pitch 11 vs 11 sandbox for testing tactical formations, physics collisions,
 * and offball-agent FSM states (T: Target, B: Block opponent carrier, I: Intercept free ball).
 *
 * Left-panel 2D diagram interactions:
 *   - Click a Blue or Red player dot: assign ball possession to that player (pauses its offball-agent).
 *   - Click or drag empty turf: place a stationary free ball.
 *   - Double-click anywhere on the diagram: launch a virtual ground pass from current ball position
 *     to the clicked point, showing a dashed gray 3D trajectory line.
 */
export class TacticsTab {
  constructor({
    mannequin,
    ball,
    sceneRenderer,
    physicsWorld,
    soundEngine = null,
    paramRegistry = null,
    onCapabilitiesChange = null
  }) {
    this.id = 'tactics';
    this.label = 'Tactics';
    this.managesSimulation = true;
    this.matchRulesEnabled = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: true, matchRules: true };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;
    this.paramRegistry = paramRegistry;
    this.onCapabilitiesChange = onCapabilitiesChange;
    this.collisionEngine = new CollisionEngine();
    this.collisionCount = 0;
    this.lastTackleSummary = null;

    this.fieldLength = Config.fullField.length;
    this.fieldWidth = Config.fullField.width;
    this.matchRules = new MatchRulesEngine({
      fieldLength: this.fieldLength,
      fieldWidth: this.fieldWidth
    });
    this.matchBannerEl = null;

    this.teamFormations = {
      A: DEFAULT_FORMATION_ID,
      B: DEFAULT_FORMATION_ID
    };
    this.teamGamerModes = {
      A: 'off', // 'off' | 'cpu' | 'human'
      B: 'off'
    };
    this.teamCpuSkills = {
      A: Config.cpuGamer?.defaultSkill ?? 3,
      B: Config.cpuGamer?.defaultSkill ?? 3
    };
    this.teamCpuPassBiases = {
      A: {
        low: Config.cpuGamer?.holdLowPassBias ?? 0.00,
        high: Config.cpuGamer?.holdHighPassBias ?? -0.10
      },
      B: {
        low: Config.cpuGamer?.holdLowPassBias ?? 0.00,
        high: Config.cpuGamer?.holdHighPassBias ?? -0.10
      }
    };
    this.teamHumanInputModes = {
      A: 'gamepad1', // 'wasd' | 'arrows' | 'gamepad1'
      B: 'wasd'
    };
    this.cpuGamers = {
      A: new CpuGamer(this.teamCpuSkills.A),
      B: new CpuGamer(this.teamCpuSkills.B)
    };
    this.humanProviders = {
      wasd: new KeyboardInputProvider('wasd'),
      arrows: new KeyboardInputProvider('arrows'),
      gamepad1: new GamepadInputProvider(0, {
        onConnectionChange: () => this.#syncHumanGamepadBadges()
      })
    };
    this.teamHumanState = {
      A: this.#createHumanTeamState(),
      B: this.#createHumanTeamState()
    };
    this.teamActiveActors = { A: null, B: null };

    this.possessionTeam = 'A'; // 'A' | 'B'
    this.ballWorldPos = { x: 0, z: 0 };
    this.ballCarrierActor = null;
    this._firstTouchKickerActor = null;
    this._goalResetTimer = 0;
    this.passTrajectory = null; // { startX, startZ, endX, endZ } | null
    this.hoveredRoleCode = null;
    this.showTargetLines = true;
    this.showBadges = true;
    this.showBallMarker = true;
    this.showCpuActiveRings = true;
    this.useCustomMatchHud = false;
    this.officialsEnabled = true;
    this.teamDisplayNames = { A: 'BLUE', B: 'RED' };

    this.actors = [];
    this.officialActors = [];
    this.refereeAgent = null;
    this.linesmanAgents = [];
    this.tacticsBall = null;
    this.teamActiveRings = { A: null, B: null };
    this.ballMarkerRing = null;
    this.ballLandingMarker = null;
    this._landingMarkerArcActive = false;
    this.passLineMesh = null;
    this.passLinePositions = null;
    this.targetVisualsGroup = null;
    this.teamLineBuffers = {};
    this.targetMarkers = [];

    this.rootEl = null;
    this.overlayRoot = null;
    this.humanHudRoot = null;
    this.humanFloatingMeters = { A: null, B: null };
    this.formationButtons = { A: {}, B: {} };
    this.gamerModeButtons = { A: {}, B: {} };
    this.cpuSkillRows = { A: null, B: null };
    this.cpuSkillButtons = { A: {}, B: {} };
    this.cpuBiasControls = { A: {}, B: {} };
    this.humanControlsWraps = { A: null, B: null };
    this.humanControlsWidgets = { A: null, B: null };
    this.possessionButtons = {};
    this.overlayToggleButtons = {};
    this.miniSvg = null;
    this.miniCorridorEls = new Map();
    this.miniBlueDots = [];
    this.miniRedDots = [];
    this.miniPassLineEl = null;
    this.miniBallGroup = null;
    this.miniPhaseLabelEl = null;
    this.miniHoverInfoEl = null;
    this.statusReadoutEl = null;
    this.unsubscribeParams = null;
    this.isActive = false;
    this.isRandomized = false;
    this._lastClickMeta = null;
  }

  #createHumanTeamState() {
    return {
      prevSwitchPressed: false,
      autoSwitchPending: false,
      autoSwitchTimer: 0,
      autoSwitchKickerId: null,
      stickLatch: null,
      lastRawInput: null
    };
  }

  #getOtherTeamId(teamId) {
    return teamId === 'A' ? 'B' : 'A';
  }

  #ensureExclusiveHumanInputMode(teamId) {
    const other = this.#getOtherTeamId(teamId);
    if (this.teamGamerModes[teamId] !== 'human' || this.teamGamerModes[other] !== 'human') return;
    if (this.teamHumanInputModes[teamId] !== this.teamHumanInputModes[other]) return;
    const free = HUMAN_INPUT_MODE_OPTIONS.find((opt) => opt.key !== this.teamHumanInputModes[other]);
    if (free) {
      this.teamHumanInputModes[teamId] = free.key;
    }
  }

  #syncHumanInputProviders() {
    const activeModes = new Set();
    if (this.isActive) {
      for (const tid of ['A', 'B']) {
        if (this.teamGamerModes[tid] === 'human') {
          activeModes.add(this.teamHumanInputModes[tid]);
        }
      }
    }
    for (const [mode, provider] of Object.entries(this.humanProviders)) {
      provider.setEnabled(activeModes.has(mode));
    }
  }

  #syncHumanGamepadBadges() {
    for (const tid of ['A', 'B']) {
      this.humanControlsWidgets[tid]?.updateGamepadBadge(this.humanProviders.gamepad1);
    }
  }

  #buildHumanHudOverlay() {
    this.humanHudRoot = document.createElement('div');
    this.humanHudRoot.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-20 hidden';

    const createMeterWidget = (title, fillClass) => {
      const wrap = document.createElement('div');
      wrap.className = 'px-2 py-1.5 rounded-lg bg-slate-900/80 backdrop-blur-xs border border-white/15 shadow-sm';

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
      fill.className = `h-full rounded-full ${fillClass}`;
      fill.style.width = '100%';
      track.appendChild(fill);

      wrap.appendChild(header);
      wrap.appendChild(track);
      return { wrap, header, titleEl, valueEl, track, fill };
    };

    for (const teamId of ['A', 'B']) {
      const bottomBox = document.createElement('div');
      bottomBox.className = teamId === 'A'
        ? 'absolute bottom-4 left-4 flex flex-col gap-1.5 w-48 hidden'
        : 'absolute bottom-4 right-4 flex flex-col gap-1.5 w-48 hidden';

      const teamHeader = document.createElement('div');
      teamHeader.className = 'flex items-center gap-1.5 px-2 py-0.5 rounded bg-slate-900/75 border border-white/15 text-[10px] font-semibold tracking-wide text-white/90';
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full ${teamId === 'A' ? 'bg-blue-500' : 'bg-red-500'}`;
      const teamLabel = document.createElement('span');
      teamLabel.textContent = teamId === 'A' ? 'TEAM A' : 'TEAM B';
      teamHeader.appendChild(dot);
      teamHeader.appendChild(teamLabel);
      bottomBox.appendChild(teamHeader);

      const aboveBox = document.createElement('div');
      aboveBox.className = 'absolute flex flex-col gap-0.5 w-14 -translate-x-1/2 -translate-y-full hidden';

      const belowBox = document.createElement('div');
      belowBox.className = 'absolute flex flex-col gap-0.5 w-14 -translate-x-1/2 mt-1.5 hidden';

      const staminaBar = createMeterWidget('STAMINA', 'bg-emerald-500');
      const powerBar = createMeterWidget('KICK POWER', 'bg-sky-400');

      this.humanHudRoot.appendChild(bottomBox);
      this.humanHudRoot.appendChild(aboveBox);
      this.humanHudRoot.appendChild(belowBox);
      this.humanFloatingMeters[teamId] = { bottomBox, teamLabel, aboveBox, belowBox, staminaBar, powerBar };
    }

    // Compact non-interactive top-center Match Rules scoreboard & phase pill
    this.matchBannerEl = document.createElement('div');
    this.matchBannerEl.className = 'absolute top-2.5 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-slate-900/80 backdrop-blur-xs border border-white/15 text-[11px] font-mono font-semibold tracking-wide text-white shadow-sm whitespace-nowrap hidden';
    this.matchBannerEl.textContent = 'BLUE 0 – 0 RED · LIVE';
    this.humanHudRoot.appendChild(this.matchBannerEl);

    this.#attachGamerBarsToContainers();
  }

  #attachGamerBarsToContainers() {
    const staminaPos = Config.hud?.staminaBarPosition || 'bottom';
    const powerPos = Config.hud?.powerBarPosition || 'above';

    const styleBar = (bar, isFloating) => {
      bar.header.classList.toggle('hidden', isFloating);
      bar.track.className = isFloating
        ? 'w-full h-1 rounded-full bg-white/25 overflow-hidden'
        : 'w-full h-1.5 rounded-full bg-white/20 overflow-hidden';
      bar.wrap.className = isFloating
        ? 'p-0.5 rounded bg-slate-900/75 border border-white/25 shadow-xs'
        : 'px-2.5 py-1.5 rounded-lg bg-slate-900/80 backdrop-blur-xs border border-white/15 shadow-sm';
    };

    for (const teamId of ['A', 'B']) {
      const m = this.humanFloatingMeters[teamId];
      if (!m) continue;
      const pick = (pos) => (pos === 'above' ? m.aboveBox : pos === 'below' ? m.belowBox : m.bottomBox);
      const stamParent = pick(staminaPos);
      const powParent = pick(powerPos);
      if (m.powerBar.wrap.parentNode !== powParent) powParent.appendChild(m.powerBar.wrap);
      if (m.staminaBar.wrap.parentNode !== stamParent) stamParent.appendChild(m.staminaBar.wrap);
      styleBar(m.staminaBar, staminaPos !== 'bottom');
      styleBar(m.powerBar, powerPos !== 'bottom');
    }
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.buildSidebarControls(this.rootEl);
    }
    if (!this.overlayRoot) {
      this.overlayRoot = document.createElement('div');
      this.overlayRoot.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-10 hidden';
    }
    if (!this.humanHudRoot) {
      this.#buildHumanHudOverlay();
    }
    if (!this.unsubscribeParams && this.paramRegistry) {
      this.unsubscribeParams = this.paramRegistry.subscribe((id) => {
        if (id === '*' || id.startsWith('formations.')) {
          this.#syncMiniPitch();
        }
        if (id === '*' || id === 'hud.staminaBarPosition' || id === 'hud.powerBarPosition') {
          this.#attachGamerBarsToContainers();
        }
        if (id === '*' || id === 'cpuGamer.holdLowPassBias' || id === 'cpuGamer.holdHighPassBias') {
          for (const tid of ['A', 'B']) {
            if (id === '*' || id === 'cpuGamer.holdLowPassBias') {
              this.teamCpuPassBiases[tid].low = Config.cpuGamer?.holdLowPassBias ?? 0.00;
            }
            if (id === '*' || id === 'cpuGamer.holdHighPassBias') {
              this.teamCpuPassBiases[tid].high = Config.cpuGamer?.holdHighPassBias ?? -0.10;
            }
            this.cpuGamers[tid].setPassBiases(this.teamCpuPassBiases[tid]);
          }
          this.syncUI();
        }
      });
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
    this.syncUI();
  }

  buildSidebarControls(container) {
    this.#buildControls(container);
  }

  getTeamKitForOfficials(teamId) {
    return TACTICS_TEAM_KITS[teamId]?.outfield || null;
  }

  formatMatchBanner() {
    const raw = this.matchRules.getStatusSummary();
    if (this.teamDisplayNames.A === 'BLUE' && this.teamDisplayNames.B === 'RED') {
      return raw;
    }
    return raw
      .replace(/^BLUE /, `${this.teamDisplayNames.A} `)
      .replace(/ RED\b/, ` ${this.teamDisplayNames.B}`)
      .replace('(Blue)', `(${this.teamDisplayNames.A})`)
      .replace('(Red)', `(${this.teamDisplayNames.B})`);
  }

  applyOfficialKits() {
    const kitA = this.getTeamKitForOfficials('A');
    const kitB = this.getTeamKitForOfficials('B');
    const offKit = deriveOfficialKit(kitA, kitB);
    for (const off of this.officialActors) {
      const m = off.mannequin;
      m.shirtNumber = null;
      m.setShirtModel(offKit.shirt.model);
      offKit.shirt.colors.forEach((c, idx) => m.setShirtColor(idx, c));
      m.setShortsModel(offKit.shorts.model);
      m.setShortsColor(offKit.shorts.color);
      m.setSocksModel(offKit.socks.model);
      m.setSocksColor(offKit.socks.color);
    }
  }

  setTeamFormation(teamId, formationId) {
    if (this.teamFormations[teamId] === formationId) return;
    this.teamFormations[teamId] = formationId;
    this.#applyTeamFormationLive(teamId);
  }

  setTeamGamerMode(teamId, mode) {
    if (this.teamGamerModes[teamId] === mode) return;
    this.teamGamerModes[teamId] = mode;
    if (mode === 'cpu') {
      this.cpuGamers[teamId].setSkill(this.teamCpuSkills[teamId]);
      this.cpuGamers[teamId].setPassBiases(this.teamCpuPassBiases[teamId]);
      this.cpuGamers[teamId].reset(teamId === this.possessionTeam);
      const nextAct = this.#pickInitialCpuActor(teamId);
      this.#setTeamActiveActor(teamId, nextAct);
      if (nextAct) {
        const s = nextAct.controller.stamina;
        nextAct.controller.reset();
        nextAct.controller.stamina = s;
      }
    } else if (mode === 'human') {
      this.#ensureExclusiveHumanInputMode(teamId);
      this.teamHumanState[teamId] = this.#createHumanTeamState();
      const nextAct = this.#pickInitialCpuActor(teamId);
      this.#setTeamActiveActor(teamId, nextAct);
      if (nextAct) {
        const s = nextAct.controller.stamina;
        nextAct.controller.reset();
        nextAct.controller.stamina = s;
      }
    } else {
      this.#setTeamActiveActor(teamId, null);
    }
    this.#syncHumanInputProviders();
    this.#updateGroundMarkers();
    this.#updateHumanFloatingMeters();
    this.syncUI();
  }

  setTeamHumanInputMode(teamId, inputMode) {
    if (this.teamHumanInputModes[teamId] === inputMode) return;
    const otherId = teamId === 'A' ? 'B' : 'A';
    if (this.teamGamerModes[otherId] === 'human' && this.teamHumanInputModes[otherId] === inputMode) {
      return;
    }
    this.teamHumanInputModes[teamId] = inputMode;
    this.#syncHumanInputProviders();
    this.syncUI();
  }

  onAfterReset() {}

  onUpdateCustomHud() {}

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);
    this.sceneRenderer.setFieldDimensions(this.fieldLength, this.fieldWidth);

    if (this.actors.length === 0) {
      this.#createEntities();
    }

    if (!this.isRandomized) {
      this.#applyUniformPhysicalSport();
    }

    const viewport = document.getElementById('viewport-container');
    if (viewport && this.overlayRoot && !this.overlayRoot.parentNode) {
      viewport.appendChild(this.overlayRoot);
    }
    if (viewport && this.humanHudRoot && !this.humanHudRoot.parentNode) {
      viewport.appendChild(this.humanHudRoot);
    }

    this.isActive = true;
    this.#attachGamerBarsToContainers();
    this.#syncHumanInputProviders();
    this.#setSceneObjectsVisible(true);
    this.onReset();
    this.syncUI();
  }

  onDeactivate() {
    this.isActive = false;
    this.#syncHumanInputProviders();
    this.#setSceneObjectsVisible(false);
    this.sceneRenderer.setFieldDimensions(Config.field.length, Config.field.width);

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    if (this.actors.length === 0) return;

    this.collisionEngine.reset();
    this.collisionCount = 0;
    this.lastTackleSummary = null;
    this.ballCarrierActor = null;
    this._firstTouchKickerActor = null;
    this._goalResetTimer = 0;
    this.passTrajectory = null;
    this._lastClickMeta = null;
    this.matchRules.reset({ fieldLength: this.fieldLength, fieldWidth: this.fieldWidth });
    if (this.tacticsBall) {
      this.tacticsBall.bounceAtFieldBounds = !this.matchRulesEnabled;
    }

    const rolesByTeam = {
      A: getFormation(this.teamFormations.A).roles,
      B: getFormation(this.teamFormations.B).roles
    };
    const slotByTeam = { A: 0, B: 0 };

    this.actors.forEach((actor) => {
      const roles = rolesByTeam[actor.teamId];
      const slot = slotByTeam[actor.teamId]++;
      const role = roles[slot % roles.length];
      actor.role = role;
      this.#applyTeamKit(actor.mannequin, actor.teamId, role.line === 'gk');

      const hasTeamPossession = actor.teamId === this.possessionTeam;
      const target = evaluateRoleWorldTarget({
        role,
        teamSide: actor.teamSide,
        hasTeamPossession,
        ballWorldPos: this.ballWorldPos,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });

      actor.mannequin.clearCollisionMotion();
      actor.mannequin.rootPosition.set(target.x, 0, target.z);
      const bdx = this.ballWorldPos.x - target.x;
      const bdz = this.ballWorldPos.z - target.z;
      actor.mannequin.heading = Math.hypot(bdx, bdz) > 0.25
        ? Math.atan2(bdx, bdz)
        : (actor.teamSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      actor.mannequin.poseController.reset('standing');
      actor.mannequin.update(0);

      actor.controller.reset();
      actor.agent.reset(target, {
        teamSide: actor.teamSide,
        intelligence: actor.mannequin.intelligence,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });
      this.#syncActorBadge(actor);
    });

    this.teamActiveActors = { A: null, B: null };
    for (const teamId of ['A', 'B']) {
      this.cpuGamers[teamId].setSkill(this.teamCpuSkills[teamId]);
      this.cpuGamers[teamId].setPassBiases(this.teamCpuPassBiases[teamId]);
      this.cpuGamers[teamId].reset(teamId === this.possessionTeam);
      this.teamHumanState[teamId] = this.#createHumanTeamState();
      if (this.teamGamerModes[teamId] === 'cpu' || this.teamGamerModes[teamId] === 'human') {
        this.teamActiveActors[teamId] = this.#pickInitialCpuActor(teamId);
      }
    }

    this.#resetOfficials();
    this.onAfterReset();

    this.#syncBallFreeStationary();
    this.#updatePassTrajectoryVisual();
    this.#updateTargetVisuals();
    this.#updateOverheadBadges();
    this.syncUI();
  }

  #resetOfficials() {
    if (this.officialActors.length === 0) return;
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    this.applyOfficialKits();

    for (const off of this.officialActors) {
      const m = off.mannequin;
      m.clearCollisionMotion();
      if (off.role === 'REF') {
        m.rootPosition.set(-3.0, 0, -11.5);
        m.facing = Math.atan2(3.0, 11.5);
        off.agent.reset(this.fieldLength, this.fieldWidth);
      } else {
        const s = off.sideSign;
        m.rootPosition.set(s * (halfL * 0.35), 0, s * (halfW + 1.45));
        m.facing = s > 0 ? Math.PI : 0;
        off.agent.reset(this.fieldLength, this.fieldWidth);
      }
      m.poseController.reset('refereeStanding');
      m.update(0);
      this.#syncOfficialBadge(off);
    }
  }

  #pickInitialCpuActor(teamId) {
    if (this.ballCarrierActor && this.ballCarrierActor.teamId === teamId) {
      return this.ballCarrierActor;
    }
    let best = null;
    let bestDist = Infinity;
    for (const actor of this.actors) {
      if (actor.teamId !== teamId || actor.role.line === 'gk') continue;
      const d = Math.hypot(
        actor.mannequin.rootPosition.x - this.ballWorldPos.x,
        actor.mannequin.rootPosition.z - this.ballWorldPos.z
      );
      if (d < bestDist) {
        bestDist = d;
        best = actor;
      }
    }
    return best;
  }

  #setTeamActiveActor(teamId, nextActor) {
    const prev = this.teamActiveActors[teamId];
    if (prev === nextActor) return;
    if (prev && prev !== this.ballCarrierActor) {
      prev.controller.reset();
      prev.agent.reset(prev.mannequin.rootPosition, {
        teamSide: prev.teamSide,
        intelligence: prev.mannequin.intelligence,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });
    }
    this.teamActiveActors[teamId] = nextActor;
    if (nextActor) {
      nextActor.controller.suppressHeldButtonsUntilRelease();
    }
    this.cpuGamers[teamId].presser.cancelPress();
    if (prev) this.#syncActorBadge(prev);
    if (nextActor) this.#syncActorBadge(nextActor);
  }

  #schedulePostReleaseReceiverSwitch(kickerActor) {
    if (!kickerActor) return;
    const teamId = kickerActor.teamId;
    const mode = this.teamGamerModes[teamId];
    if (mode !== 'cpu' && mode !== 'human') return;

    const pose = kickerActor.mannequin.poseController.currentPose;
    const nextPose = kickerActor.mannequin.poseController.transition?.toPose || pose;
    const fell =
      pose === 'groundBack' || pose === 'groundFront' ||
      nextPose === 'groundBack' || nextPose === 'groundFront';

    if (mode === 'human') {
      const hState = this.teamHumanState[teamId];
      if (!fell && this.tacticsBall) {
        const waitForAftertouch = Boolean(kickerActor.controller?.isShotAftertouchActive);
        hState.autoSwitchPending = true;
        hState.autoSwitchTimer = waitForAftertouch
          ? Math.max(0.22, (Config.player?.shotAftertouchWindowSec ?? 0.35) + 0.04)
          : 0.22;
        hState.autoSwitchKickerId = kickerActor.id;
      } else {
        hState.autoSwitchPending = false;
        const nextDef = this.#pickInitialCpuActor(teamId);
        if (nextDef) this.#setTeamActiveActor(teamId, nextDef);
      }
    } else if (!fell && this.tacticsBall) {
      const tmSnaps = this.actors
        .filter((a) => a.teamId === teamId)
        .map((a) => ({
          id: a.id,
          actor: a,
          x: a.mannequin.rootPosition.x,
          z: a.mannequin.rootPosition.z
        }));
      const receiver = selectProbableReceiver(
        this.tacticsBall.freePosition,
        this.tacticsBall.freeVelocity,
        tmSnaps,
        { kickerId: kickerActor.id, ballSpin: this.tacticsBall.freeSpin || 0 }
      );
      if (receiver?.actor) {
        this.#setTeamActiveActor(teamId, receiver.actor);
      }
    } else {
      const nextDef = this.#pickInitialCpuActor(teamId);
      if (nextDef) this.#setTeamActiveActor(teamId, nextDef);
    }
  }

  #handleCarrierReleasedBall() {
    if (!this.ballCarrierActor) return;
    const dropped = this.ballCarrierActor;
    this.matchRules.recordTouch(dropped.teamId);
    this.ballCarrierActor = null;
    dropped.agent.reset(dropped.mannequin.rootPosition, {
      teamSide: dropped.teamSide,
      intelligence: dropped.mannequin.intelligence,
      fieldLength: this.fieldLength,
      fieldWidth: this.fieldWidth
    });

    this.#schedulePostReleaseReceiverSwitch(dropped);
    this.#syncActorBadge(dropped);
  }

  #applyTeamFormationLive(teamId) {
    const roles = getFormation(this.teamFormations[teamId]).roles;
    let slot = 0;
    for (const actor of this.actors) {
      if (actor.teamId !== teamId) continue;
      const role = roles[slot % roles.length];
      slot++;
      actor.role = role;
      this.#applyTeamKit(actor.mannequin, actor.teamId, role.line === 'gk');
      this.#syncActorBadge(actor);
    }
    if (teamId === 'A') {
      this.hoveredRoleCode = null;
      this.#rebuildMiniPitchRoles();
    }
    this.syncUI();
  }

  getCameraTarget() {
    let vx = 0;
    let vz = 0;
    if (this.tacticsBall?.mode === 'free') {
      vx = this.tacticsBall.freeVelocity.x || 0;
      vz = this.tacticsBall.freeVelocity.z || 0;
    } else if (this.ballCarrierActor) {
      const m = this.ballCarrierActor.mannequin;
      const spd = m.getLocomotionSpeed();
      vx = Math.sin(m.heading) * spd;
      vz = Math.cos(m.heading) * spd;
    }
    return { x: this.ballWorldPos.x, y: 0, z: this.ballWorldPos.z, vx, vz };
  }

  onUpdate(dt) {
    if (!this.isActive || this.actors.length === 0) return;

    const physLimitX = this.fieldLength * 0.5 + 2.0;
    const physLimitZ = this.fieldWidth * 0.5 + 2.0;

    // 1. Step ball (free physics during virtual/CPU/Human pass, or attached to ballCarrierActor / first-touch kicker)
    if (this.tacticsBall) {
      this.tacticsBall.bounceAtFieldBounds = !this.matchRulesEnabled;
      this.tacticsBall.update(dt);
      if (this.tacticsBall.mode === 'free') {
        if (this.ballCarrierActor) {
          this.#handleCarrierReleasedBall();
        } else if (this._firstTouchKickerActor) {
          const ftKicker = this._firstTouchKickerActor;
          this._firstTouchKickerActor = null;
          this.matchRules.recordTouch(ftKicker.teamId);
          this.#schedulePostReleaseReceiverSwitch(ftKicker);
        }
        this.ballWorldPos.x = this.tacticsBall.freePosition.x;
        this.ballWorldPos.z = this.tacticsBall.freePosition.z;
        const speed = Math.hypot(this.tacticsBall.freeVelocity.x, this.tacticsBall.freeVelocity.z);
        if (this.passTrajectory && speed < 0.15) {
          this.passTrajectory = null;
        }
        // Fallback 1.5s goal auto-reset ONLY when Match Rules are disabled (sandbox mode)
        if (!this.matchRulesEnabled) {
          const halfPitchL = this.fieldLength * 0.5;
          if (Math.abs(this.tacticsBall.freePosition.x) > halfPitchL + 0.12) {
            this._goalResetTimer += dt;
            if (this._goalResetTimer >= 1.5) {
              const scoredOnTeamA = this.tacticsBall.freePosition.x < 0;
              this._goalResetTimer = 0;
              this.possessionTeam = scoredOnTeamA ? 'A' : 'B';
              this.#setBallFreeAt(0, 0);
            }
          } else {
            this._goalResetTimer = 0;
          }
        } else {
          this._goalResetTimer = 0;
        }
      } else if (this.ballCarrierActor) {
        this._goalResetTimer = 0;
        this.ballWorldPos.x = this.ballCarrierActor.mannequin.rootPosition.x;
        this.ballWorldPos.z = this.ballCarrierActor.mannequin.rootPosition.z;
      } else if (this.tacticsBall.owner) {
        const ftActor = this.actors.find((a) => a.mannequin === this.tacticsBall.owner);
        if (ftActor) {
          this._firstTouchKickerActor = ftActor;
          this.possessionTeam = ftActor.teamId;
          this.matchRules.recordTouch(ftActor.teamId);
          this.ballWorldPos.x = ftActor.mannequin.rootPosition.x;
          this.ballWorldPos.z = ftActor.mannequin.rootPosition.z;
        }
      }
    }

    // 1b. Step Match Rules Engine (goals, out-of-bounds, stoppage drift, R1..R4 setup & ready handoff)
    let matchPhase = MATCH_PHASES.LIVE;
    let restartCtx = null;
    if (this.matchRulesEnabled) {
      const matchPlayers = this.actors.map((a) => ({
        id: a.id,
        teamId: a.teamId,
        teamSide: a.teamSide,
        isGk: a.role.line === 'gk',
        x: a.mannequin.rootPosition.x,
        z: a.mannequin.rootPosition.z,
        hasBall: a === this.ballCarrierActor,
        currentPose: a.mannequin.poseController.currentPose,
        isTransitioning: a.mannequin.poseController.isTransitioning()
      }));
      const liveBallPos = this.tacticsBall?.mode === 'free'
        ? this.tacticsBall.freePosition
        : (this.tacticsBall?.mesh?.position || { x: this.ballWorldPos.x, y: Config.ball.radius, z: this.ballWorldPos.z });

      const mrStep = this.matchRules.step(dt, {
        ballPos: liveBallPos,
        ballMode: this.tacticsBall?.mode || 'free',
        ballCarrierTeam: this.ballCarrierActor?.teamId || null,
        players: matchPlayers,
        referee: (this.officialsEnabled && this.refereeAgent) ? this.refereeAgent.getR3Status() : null
      });

      if (mrStep.whistle) {
        this.soundEngine?.emit({
          type: SOUND_EVENTS.WHISTLE,
          kind: mrStep.whistle.kind,
          reason: mrStep.whistle.reason
        });
        // On ready whistle (entering RESTART_READY), clear any residual button/charge state on the taker
        if (mrStep.whistle.kind === 'ready' && this.matchRules.takerId) {
          const readyTaker = this.actors.find((a) => a.id === this.matchRules.takerId);
          if (readyTaker) {
            const savedStamina = readyTaker.controller.stamina;
            readyTaker.controller.reset();
            readyTaker.controller.stamina = savedStamina;
            this.cpuGamers[readyTaker.teamId].presser.cancelPress();
            this.teamHumanState[readyTaker.teamId].stickLatch = null;
          }
        }
        // If stoppage began while a player was dribbling out of bounds, detach ball smoothly to drift naturally
        if (mrStep.whistle.kind === 'stoppage' && this.ballCarrierActor) {
          const prev = this.ballCarrierActor;
          const spd = Math.max(1.2, Math.abs(prev.mannequin.lastTranslationalSpeed || 0));
          const h = prev.mannequin.heading;
          this.#releaseCurrentCarrierToFree();
          if (this.tacticsBall) {
            this.tacticsBall.launchFree(
              { x: liveBallPos.x, y: this.tacticsBall.radius, z: liveBallPos.z },
              { x: Math.sin(h) * spd, y: 0, z: Math.cos(h) * spd },
              { bounceAtBounds: false, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
            );
          }
        }
      }

      if (mrStep.teleportBallTo) {
        this.#releaseCurrentCarrierToFree();
        this.possessionTeam = this.matchRules.restartTeam || this.possessionTeam;
        this.passTrajectory = null;
        this.ballWorldPos.x = mrStep.teleportBallTo.x;
        this.ballWorldPos.z = mrStep.teleportBallTo.z;
        this.#syncBallFreeStationary();
        for (const tid of ['A', 'B']) {
          this.cpuGamers[tid].presser.cancelPress();
          this.teamHumanState[tid].autoSwitchPending = false;
          this.teamHumanState[tid].stickLatch = null;
        }
        this.syncUI();
      }

      if (mrStep.assignTakerBall) {
        const takerActor = this.actors.find((a) => a.id === mrStep.assignTakerBall);
        if (takerActor) {
          // Orient taker cleanly: toward opponent goal on PENALTY or close FREE_KICK,
          // otherwise toward pitch center / attacking half; place pelvis behind R1 so ball stays pinned on R1!
          const rPos = this.matchRules.restartPos;
          const oppGoalX = takerActor.teamSide * this.fieldLength * 0.5;
          const distToOppGoal = Math.hypot(oppGoalX - rPos.x, 0 - rPos.z);
          const faceGoal =
            this.matchRules.restartType === RESTART_TYPES.PENALTY ||
            (this.matchRules.restartType === RESTART_TYPES.FREE_KICK && distToOppGoal <= 30.0);
          let heading;
          if (faceGoal) {
            heading = Math.atan2(oppGoalX - rPos.x, 0 - rPos.z);
          } else {
            const toCenterX = -rPos.x;
            const toCenterZ = -rPos.z;
            const toCenterDist = Math.hypot(toCenterX, toCenterZ);
            heading = toCenterDist > 1.0
              ? Math.atan2(toCenterX, toCenterZ)
              : (takerActor.teamSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
          }
          takerActor.mannequin.heading = heading;
          const footAnchor = takerActor.mannequin.getPreferredFootLocalAnchor();
          const ballR = this.tacticsBall?.radius ?? Config.ball.radius;
          const sbGap = Config.ball?.dribble?.standingBall?.gap ?? 0.04;
          const lx = footAnchor.x;
          const lz = footAnchor.z + ballR + sbGap;
          const cosH = Math.cos(heading);
          const sinH = Math.sin(heading);
          takerActor.mannequin.rootPosition.x = rPos.x - (lx * cosH + lz * sinH);
          takerActor.mannequin.rootPosition.z = rPos.z - (-lx * sinH + lz * cosH);
          this.#assignBallCarrier(takerActor);
          this.ballWorldPos.x = rPos.x;
          this.ballWorldPos.z = rPos.z;
          const tMode = this.teamGamerModes[takerActor.teamId];
          if (tMode === 'cpu' || tMode === 'human') {
            this.#setTeamActiveActor(takerActor.teamId, takerActor);
          }
        }
      }

      if (mrStep.resumedLive) {
        this.syncUI();
      }

      matchPhase = this.matchRules.phase;
      restartCtx = this.matchRules.getRestartContext();
      if (restartCtx) {
        this.ballWorldPos.x = restartCtx.restartPos.x;
        this.ballWorldPos.z = restartCtx.restartPos.z;
      }
    }

    const isStoppageOrSetup =
      matchPhase === MATCH_PHASES.STOPPAGE_DRIFT ||
      matchPhase === MATCH_PHASES.RESTART_SETUP;
    const isRestartReady = matchPhase === MATCH_PHASES.RESTART_READY;

    // Ensure every active gamer team (CPU or Human) always has a valid active actor (carrier if in control)
    for (const teamId of ['A', 'B']) {
      const mode = this.teamGamerModes[teamId];
      if (mode !== 'cpu' && mode !== 'human') {
        this.teamActiveActors[teamId] = null;
        continue;
      }
      if (this.ballCarrierActor && this.ballCarrierActor.teamId === teamId) {
        this.#setTeamActiveActor(teamId, this.ballCarrierActor);
      } else if (!this.teamActiveActors[teamId]) {
        this.#setTeamActiveActor(teamId, this.#pickInitialCpuActor(teamId));
      }
    }

    // 2. Build team snapshots once per frame for offball-agent-planner & cpu-gamer observations
    const teamSnapshots = { A: [], B: [] };
    for (const actor of this.actors) {
      const spd = actor.mannequin.getLocomotionSpeed();
      const h = actor.mannequin.heading;
      const f = actor.mannequin.facing;
      const trTo = actor.mannequin.poseController.transition?.toPose || null;
      const isBraking = trTo === 'standing' || trTo === 'standingBall';
      teamSnapshots[actor.teamId].push({
        id: actor.id,
        actor,
        x: actor.mannequin.rootPosition.x,
        z: actor.mannequin.rootPosition.z,
        vx: Math.sin(h) * spd,
        vz: Math.cos(h) * spd,
        heading: h,
        facing: f,
        worldPos: actor.mannequin.rootPosition,
        speed: spd,
        height: actor.mannequin.dimensions.totalHeight,
        isBraking,
        isGk: actor.role.line === 'gk',
        sprintSpeed: getMannequinSprintSpeed(actor.mannequin)
      });
    }

    const ballVelWorld = this.tacticsBall?.mode === 'free'
      ? {
          x: this.tacticsBall.freeVelocity.x,
          y: this.tacticsBall.freeVelocity.y,
          z: this.tacticsBall.freeVelocity.z
        }
      : { x: 0, y: 0, z: 0 };
    const ballSpinWorld = this.tacticsBall?.mode === 'free'
      ? (this.tacticsBall.freeSpin || 0)
      : 0;
    const liveBallY = this.tacticsBall?.mode === 'free'
      ? (this.tacticsBall.freePosition.y ?? Config.ball.radius)
      : Config.ball.radius;
    const ballCarrierWorldPos = this.ballCarrierActor
      ? this.ballCarrierActor.mannequin.rootPosition
      : null;

    // True only when the current ball carrier is a GK holding the ball in their HANDS
    // (ground curled GCLb/GCRb, rising to GSb, hand-bouncing GSb/GWb, or releasing a kick from hands;
    // FALSE when the GK controls the ball at their feet in Sb/Wb/Jb/Rb or drops it to Sb).
    let carrierGkInHands = false;
    if (this.ballCarrierActor && this.ballCarrierActor.role.line === 'gk') {
      const ctrl = this.ballCarrierActor.mannequin.poseController;
      const tr = ctrl.transition;
      const isHandPose = (p) =>
        p === 'gkCurledLeftBall' ||
        p === 'gkCurledRightBall' ||
        p === 'gkStandBall' ||
        p === 'gkWalkBall';
      carrierGkInHands = tr
        ? (isHandPose(tr.toPose) || (isHandPose(tr.fromPose) && tr.toPose !== 'standingBall'))
        : isHandPose(ctrl.currentPose);
    }

    const ballOrCarrierVelWorld = this.tacticsBall?.mode === 'free'
      ? { x: this.tacticsBall.freeVelocity.x, z: this.tacticsBall.freeVelocity.z }
      : this.ballCarrierActor
        ? {
            x: Math.sin(this.ballCarrierActor.mannequin.heading) * this.ballCarrierActor.mannequin.getLocomotionSpeed(),
            z: Math.cos(this.ballCarrierActor.mannequin.heading) * this.ballCarrierActor.mannequin.getLocomotionSpeed()
          }
        : { x: 0, z: 0 };

    // 2b. Step active team gamer(s) (CPU or Human) and resolve manual (D) / auto player switching
    //     During STOPPAGE_DRIFT and RESTART_SETUP no player is controlled by a gamer;
    //     during RESTART_READY ONLY the restarting team's gamer controls the taker (locked in Sb).
    const gamerInputsByTeam = { A: null, B: null };
    for (const teamId of ['A', 'B']) {
      if (isStoppageOrSetup) continue;
      if (isRestartReady && restartCtx && teamId !== restartCtx.restartTeam) continue;

      const mode = this.teamGamerModes[teamId];
      if (mode !== 'cpu' && mode !== 'human') continue;
      const activeActor = (isRestartReady && restartCtx)
        ? (this.actors.find((a) => a.id === restartCtx.takerId) || this.teamActiveActors[teamId])
        : this.teamActiveActors[teamId];
      if (!activeActor) continue;
      if (isRestartReady) {
        this.#setTeamActiveActor(teamId, activeActor);
      }

      const oppTeamId = teamId === 'A' ? 'B' : 'A';
      const teamHasBallControl = Boolean(this.ballCarrierActor && this.ballCarrierActor.teamId === teamId);
      const activeHasBall = activeActor === this.ballCarrierActor;
      const isTeamRestartLocked = Boolean(isRestartReady && restartCtx && activeActor.id === restartCtx.takerId);

      if (mode === 'cpu') {
        const obs = {
          teamSide: activeActor.teamSide,
          hasTeamPossession: teamId === this.possessionTeam,
          teamHasBallControl,
          activeHasBall,
          restartLocked: isTeamRestartLocked,
          restartType: isTeamRestartLocked ? restartCtx.restartType : null,
          ballPos: {
            x: this.ballWorldPos.x,
            y: this.tacticsBall?.mode === 'free' ? (this.tacticsBall.freePosition.y || 0) : 0,
            z: this.ballWorldPos.z
          },
          ballVel: ballVelWorld,
          ballSpin: ballSpinWorld,
          ballCarrierId: this.ballCarrierActor?.id || null,
          ballCarrierPos: ballCarrierWorldPos
            ? { x: ballCarrierWorldPos.x, z: ballCarrierWorldPos.z }
            : null,
          carrierGkInHands,
          activePlayer: {
            id: activeActor.id,
            x: activeActor.mannequin.rootPosition.x,
            z: activeActor.mannequin.rootPosition.z,
            heading: activeActor.mannequin.heading,
            facing: activeActor.mannequin.facing,
            speed: activeActor.mannequin.getLocomotionSpeed(),
            height: activeActor.mannequin.dimensions.totalHeight,
            preferredFoot: activeActor.mannequin.preferredFoot,
            technique: activeActor.mannequin.technique,
            agility: activeActor.mannequin.agility,
            isGk: activeActor.role.line === 'gk',
            sprintSpeed: getMannequinSprintSpeed(activeActor.mannequin)
          },
          teammates: teamSnapshots[teamId],
          opponents: teamSnapshots[oppTeamId],
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        };

        const cpuInput = this.cpuGamers[teamId].step(dt, obs);
        if (cpuInput.switchPlayer && !teamHasBallControl && !isTeamRestartLocked) {
          const controllable = teamSnapshots[teamId].filter((tm) => !tm.isGk);
          const switched = selectManualSwitchPlayer(this.ballWorldPos, controllable, {
            activePlayerId: activeActor.id,
            teamHasBallControl,
            ballVel: ballOrCarrierVelWorld
          });
          if (switched?.actor && switched.actor !== activeActor) {
            this.#setTeamActiveActor(teamId, switched.actor);
          }
        }
        gamerInputsByTeam[teamId] = cpuInput;
      } else {
        // Human gamer mode: shared Keyboard/Gamepad provider + live Controls diagram + D switch + auto-switch latch
        const inputMode = this.teamHumanInputModes[teamId];
        const provider = this.humanProviders[inputMode];
        const rawInput = provider ? provider.getState() : IDLE_CARRIER_INPUT;
        const hState = this.teamHumanState[teamId];
        hState.lastRawInput = rawInput;

        if (rawInput.pass || rawInput.shoot || rawInput.sprint || rawInput.switchPlayer) {
          this.soundEngine?.unlock();
        }
        this.humanControlsWidgets[teamId]?.updateLive(inputMode, rawInput, this.humanProviders.gamepad1);

        // Manual switch (D rising edge) when ball is free or controlled by opponent
        const switchEdge = Boolean(rawInput.switchPlayer) && !hState.prevSwitchPressed;
        hState.prevSwitchPressed = Boolean(rawInput.switchPlayer);
        if (switchEdge && !teamHasBallControl && !isTeamRestartLocked) {
          const controllable = teamSnapshots[teamId].filter((tm) => !tm.isGk);
          const switched = selectManualSwitchPlayer(this.ballWorldPos, controllable, {
            activePlayerId: activeActor.id,
            teamHasBallControl,
            ballVel: ballOrCarrierVelWorld
          });
          if (switched?.actor && switched.actor !== activeActor) {
            hState.autoSwitchPending = false;
            hState.stickLatch = null;
            this.#setTeamActiveActor(teamId, switched.actor);
          }
        }

        // Delayed automatic switch after releasing a pass in possession (0.22s delay + 0.55s residual stick latch)
        if (hState.autoSwitchPending && this.tacticsBall?.mode === 'free') {
          hState.autoSwitchTimer -= dt;
          if (hState.autoSwitchTimer <= 0) {
            hState.autoSwitchPending = false;
            const receiver = selectProbableReceiver(
              this.tacticsBall.freePosition,
              this.tacticsBall.freeVelocity,
              teamSnapshots[teamId],
              { kickerId: hState.autoSwitchKickerId, ballSpin: this.tacticsBall.freeSpin || 0 }
            );
            if (receiver?.actor && receiver.actor !== this.teamActiveActors[teamId]) {
              this.#setTeamActiveActor(teamId, receiver.actor);
              if (rawInput.hasMove) {
                const len = Math.hypot(rawInput.moveX, rawInput.moveZ);
                if (len > 1e-4) {
                  hState.stickLatch = {
                    dirX: rawInput.moveX / len,
                    dirZ: rawInput.moveZ / len,
                    remaining: 0.55
                  };
                }
              }
            }
          }
        } else if (teamHasBallControl) {
          hState.autoSwitchPending = false;
          hState.stickLatch = null;
        }

        let humanInput = rawInput;
        if (hState.stickLatch && !isTeamRestartLocked) {
          hState.stickLatch.remaining -= dt;
          if (hState.stickLatch.remaining <= 0 || activeHasBall || !rawInput.hasMove) {
            hState.stickLatch = null;
          } else {
            const len = Math.hypot(rawInput.moveX, rawInput.moveZ);
            const dot = len > 1e-4
              ? (rawInput.moveX / len) * hState.stickLatch.dirX +
                (rawInput.moveZ / len) * hState.stickLatch.dirZ
              : 0;
            if (dot < Math.cos((35 * Math.PI) / 180)) {
              hState.stickLatch = null;
            } else {
              humanInput = { ...rawInput, moveX: 0, moveZ: 0, moveMag: 0, hasMove: false };
            }
          }
        }

        gamerInputsByTeam[teamId] = humanInput;
      }
    }

    // 3. Step all 22 players (active CPU/Human gamer via PlayerController, idle carrier, or offball-agent)
    let movingCount = 0;
    let sprintingCount = 0;
    let blockCount = 0;
    let closeCount = 0;
    let interceptCount = 0;
    let markCount = 0;
    let receiveCount = 0;
    let deepRunCount = 0;
    let laneCount = 0;
    let freeCount = 0;

    // Precompute R3 snapshots and kickoff >= 5 m same-team separated R4 targets when in restart setup/ready
    const allPlayerSnaps = restartCtx
      ? this.actors.map((a) => ({
          id: a.id,
          teamId: a.teamId,
          teamSide: a.teamSide,
          isGk: a.role.line === 'gk',
          x: a.mannequin.rootPosition.x,
          z: a.mannequin.rootPosition.z
        }))
      : null;
    let kickoffSeparatedTargets = null;
    if (restartCtx && restartCtx.restartType === RESTART_TYPES.KICKOFF) {
      kickoffSeparatedTargets = new Map();
      for (const tid of ['A', 'B']) {
        const teamEntries = this.actors
          .filter((a) => a.teamId === tid)
          .map((a) => {
            const isTk = a.id === restartCtx.takerId;
            const rawTarget = isTk
              ? { x: restartCtx.restartPos.x, z: restartCtx.restartPos.z }
              : evaluateRoleWorldTarget({
                  role: a.role,
                  teamSide: a.teamSide,
                  hasTeamPossession: tid === restartCtx.restartTeam,
                  ballWorldPos: restartCtx.restartPos,
                  fieldLength: this.fieldLength,
                  fieldWidth: this.fieldWidth
                });
            return {
              id: a.id,
              rawTarget,
              playerMeta: {
                id: a.id,
                teamId: a.teamId,
                teamSide: a.teamSide,
                isGk: a.role.line === 'gk',
                isTaker: isTk
              }
            };
          });
        const sep = separateKickoffTeamTargets(teamEntries, restartCtx, 5.0);
        for (const [k, v] of sep.entries()) {
          kickoffSeparatedTargets.set(k, v);
        }
      }
    }

    for (const actor of this.actors) {
      const teamMode = this.teamGamerModes[actor.teamId];
      const isTaker = Boolean(restartCtx && actor.id === restartCtx.takerId);
      const isGamerActive =
        !isStoppageOrSetup &&
        (teamMode === 'cpu' || teamMode === 'human') &&
        (isRestartReady
          ? (isTaker && actor.teamId === restartCtx.restartTeam)
          : actor === this.teamActiveActors[actor.teamId]);

      if (isGamerActive) {
        const gamerInput = gamerInputsByTeam[actor.teamId] || IDLE_CARRIER_INPUT;
        const hasBall = actor === this.ballCarrierActor;
        const kickContext = {
          teammates: teamSnapshots[actor.teamId].filter((tm) => tm.id !== actor.id),
          targetGoal: {
            x: actor.teamSide * this.fieldLength * 0.5,
            innerWidth: Config.goals?.innerWidth ?? 7.32
          },
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        };
        if (gamerInput.hasMove) movingCount++;
        if (gamerInput.sprint) sprintingCount++;
        actor.controller.update(
          dt,
          gamerInput,
          hasBall,
          this.tacticsBall,
          kickContext,
          {
            lockedInSb: Boolean(isRestartReady && isTaker),
            ballAnchor: (isRestartReady && isTaker && restartCtx) ? restartCtx.restartPos : null,
            allowTackle: matchPhase === MATCH_PHASES.LIVE
          }
        );
        actor.mannequin.update(dt);
      } else if (actor === this.ballCarrierActor) {
        actor.controller.update(
          dt,
          IDLE_CARRIER_INPUT,
          true,
          this.tacticsBall,
          null,
          {
            lockedInSb: Boolean(restartCtx && isTaker),
            ballAnchor: (restartCtx && isTaker) ? restartCtx.restartPos : null
          }
        );
        actor.mannequin.update(dt);
      } else {
        const hasTeamPossession = restartCtx
          ? (actor.teamId === restartCtx.restartTeam)
          : (actor.teamId === this.possessionTeam);
        const oppTeamId = actor.teamId === 'A' ? 'B' : 'A';

        // During RESTART_SETUP, taker runs straight to R1 (urgent when >2.2m away, smooth deceleration on arrival);
        // during RESTART_SETUP & RESTART_READY, all other players run normal OffballAgentPlanner with R4 target projection!
        let fixedTargetWorld = null;
        let fixedTargetUrgent = false;
        let ignoreObstacles = false;
        let targetPostProcess = null;
        let disabledStates = null;
        let effectiveBallPos = this.ballWorldPos;
        let effectiveCarrierPos = ballCarrierWorldPos;

        // Match-restart planner state restrictions (across STOPPAGE_DRIFT, RESTART_SETUP, RESTART_READY):
        // - After a GOAL (KICKOFF): ONLY base state T is enabled for both teams.
        // - On any restart against this team (opponent restarts): disable B (Block), I (Intercept) & D (Deep Run).
        // - On own non-kickoff restarts: disable D (Deep Run) until play resumes LIVE.
        if (this.matchRulesEnabled && matchPhase !== MATCH_PHASES.LIVE) {
          const mrType = this.matchRules.restartType;
          const mrTeam = this.matchRules.restartTeam;
          if (mrType === RESTART_TYPES.KICKOFF) {
            disabledStates = new Set(['B', 'C', 'I', 'M', 'R', 'D', 'L', 'F']);
          } else if (mrTeam && mrTeam !== actor.teamId) {
            disabledStates = new Set(['B', 'I', 'D']);
          } else {
            disabledStates = new Set(['D']);
          }
        }

        if (restartCtx) {
          effectiveBallPos = restartCtx.restartPos;
          effectiveCarrierPos = restartCtx.restartPos;
          if (isTaker && matchPhase === MATCH_PHASES.RESTART_SETUP) {
            fixedTargetWorld = restartCtx.restartPos;
            const dTaker = Math.hypot(
              actor.mannequin.rootPosition.x - restartCtx.restartPos.x,
              actor.mannequin.rootPosition.z - restartCtx.restartPos.z
            );
            fixedTargetUrgent = dTaker > 2.2;
            ignoreObstacles = dTaker < 2.5;
          } else {
            const playerMeta = {
              id: actor.id,
              teamId: actor.teamId,
              teamSide: actor.teamSide,
              isGk: actor.role.line === 'gk',
              isTaker: false
            };
            const playerSnap = {
              id: actor.id,
              teamId: actor.teamId,
              teamSide: actor.teamSide,
              isGk: actor.role.line === 'gk',
              x: actor.mannequin.rootPosition.x,
              z: actor.mannequin.rootPosition.z
            };
            targetPostProcess = (rawTgt) => {
              const sepTgt = kickoffSeparatedTargets?.get(actor.id) || null;
              const proj = sepTgt || projectTargetForR4(rawTgt, playerMeta, restartCtx);
              const violatingR3 = this.matchRules.isPlayerViolatingR3(playerSnap, allPlayerSnaps);
              return {
                x: proj.x,
                z: proj.z,
                urgent: Boolean(rawTgt.urgent || violatingR3)
              };
            };
          }
        }

        const input = actor.agent.stepWorld(dt, {
          worldPos: actor.mannequin.rootPosition,
          worldHeading: actor.mannequin.heading,
          worldFacing: actor.mannequin.facing,
          selfSpeed: actor.mannequin.getLocomotionSpeed(),
          selfHeight: actor.mannequin.dimensions.totalHeight,
          ballWorldPos: { x: effectiveBallPos.x, y: restartCtx ? Config.ball.radius : liveBallY, z: effectiveBallPos.z },
          ballVelWorld: restartCtx ? { x: 0, y: 0, z: 0 } : ballVelWorld,
          ballSpin: restartCtx ? 0 : ballSpinWorld,
          ballCarrierWorldPos: effectiveCarrierPos,
          carrierGkInHands: restartCtx ? false : carrierGkInHands,
          fixedTargetWorld,
          fixedTargetUrgent,
          ignoreObstacles,
          targetPostProcess,
          disabledStates,
          teamSide: actor.teamSide,
          hasTeamPossession,
          formationId: this.teamFormations[actor.teamId],
          roleCode: actor.role.code,
          isGk: actor.role.line === 'gk',
          selfId: actor.id,
          teammatesWorld: teamSnapshots[actor.teamId],
          opponentsWorld: teamSnapshots[oppTeamId],
          intelligence: actor.mannequin.intelligence,
          strength: actor.mannequin.strength,
          agility: actor.mannequin.agility,
          bodyDimensions: actor.mannequin.dimensions,
          preferredFoot: actor.mannequin.preferredFoot,
          isDiving: actor.mannequin.poseController.transition?.customCurve === 'gkDive',
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        });

        if (input.hasMove) movingCount++;
        if (input.sprint) sprintingCount++;
        if (actor.agent.stateCode === 'B') blockCount++;
        if (actor.agent.stateCode === 'C') closeCount++;
        if (actor.agent.stateCode === 'I') interceptCount++;
        if (actor.agent.stateCode === 'M') markCount++;
        if (actor.agent.stateCode === 'R') receiveCount++;
        if (actor.agent.stateCode === 'D') deepRunCount++;
        if (actor.agent.stateCode === 'L') laneCount++;
        if (actor.agent.stateCode === 'F') freeCount++;

        if (
          input.diveCode &&
          actor.role.line === 'gk' &&
          actor.mannequin.poseController.transition?.customCurve !== 'gkDive'
        ) {
          actor.mannequin.poseController.requestGkDive(input.diveCode, 'parry', {
            isRushClaim: Boolean(input.diveIsRushClaim)
          });
        }
        actor.controller.update(dt, input, false, null);
        actor.mannequin.update(dt);
      }

      // Physical apron boundary (+2.0 m outside white lines; planner targets remain strictly inside the pitch)
      actor.mannequin.rootPosition.x = Math.max(-physLimitX, Math.min(physLimitX, actor.mannequin.rootPosition.x));
      actor.mannequin.rootPosition.z = Math.max(-physLimitZ, Math.min(physLimitZ, actor.mannequin.rootPosition.z));
      this.#syncActorBadge(actor);
    }

    // 3b. Step Match Officials (Referee & 2 Assistant Referees / Linesmen)
    if (this.officialsEnabled && this.officialActors.length > 0) {
      const halfL = this.fieldLength * 0.5;
      const halfGoalW = (Config.goals?.innerWidth ?? 7.32) * 0.5;
      const goalpostObstacles = [
        { x: -halfL, z: -halfGoalW, vx: 0, vz: 0, isGoalpost: true },
        { x: -halfL, z:  halfGoalW, vx: 0, vz: 0, isGoalpost: true },
        { x:  halfL, z: -halfGoalW, vx: 0, vz: 0, isGoalpost: true },
        { x:  halfL, z:  halfGoalW, vx: 0, vz: 0, isGoalpost: true }
      ];
      const playerObstacles = this.actors.map((a) => {
        const m = a.mannequin;
        const spd = m.getLocomotionSpeed();
        return {
          id: a.id,
          teamId: a.teamId,
          x: m.rootPosition.x,
          z: m.rootPosition.z,
          vx: Math.sin(m.heading) * spd,
          vz: Math.cos(m.heading) * spd
        };
      });
      const officialObsBase = {
        ballPos: { x: this.ballWorldPos.x, z: this.ballWorldPos.z },
        matchPhase: this.matchRulesEnabled ? this.matchRules.phase : MATCH_PHASES.LIVE,
        stoppageReason: this.matchRulesEnabled ? this.matchRules.stoppageReason : null,
        restartType: this.matchRulesEnabled ? this.matchRules.restartType : null,
        restartTeam: this.matchRulesEnabled ? this.matchRules.restartTeam : 'A',
        restartPos: this.matchRulesEnabled ? this.matchRules.restartPos : { x: this.ballWorldPos.x, z: this.ballWorldPos.z },
        players: playerObstacles
      };

      const offLimitX = halfL + 2.5;
      const offLimitZ = this.fieldWidth * 0.5 + 2.5;
      for (const off of this.officialActors) {
        const otherOfficials = this.officialActors
          .filter((o) => o !== off)
          .map((o) => {
            const om = o.mannequin;
            const ospd = om.getLocomotionSpeed();
            return { x: om.rootPosition.x, z: om.rootPosition.z, vx: Math.sin(om.heading) * ospd, vz: Math.cos(om.heading) * ospd };
          });
        off.agent.step(dt, {
          ...officialObsBase,
          obstacles: [...playerObstacles, ...otherOfficials, ...goalpostObstacles]
        }, { fieldLength: this.fieldLength, fieldWidth: this.fieldWidth });
        off.mannequin.update(dt);
        off.mannequin.rootPosition.x = Math.max(-offLimitX, Math.min(offLimitX, off.mannequin.rootPosition.x));
        if (off.role !== 'REF' && off.sideSign) {
          // Keep assistant referees strictly outside the touchline (never stepping into the field of play)
          const minAbsZ = this.fieldWidth * 0.5 + 0.90;
          if (off.sideSign > 0) {
            off.mannequin.rootPosition.z = Math.max(minAbsZ, Math.min(offLimitZ, off.mannequin.rootPosition.z));
          } else {
            off.mannequin.rootPosition.z = Math.min(-minAbsZ, Math.max(-offLimitZ, off.mannequin.rootPosition.z));
          }
        } else {
          off.mannequin.rootPosition.z = Math.max(-offLimitZ, Math.min(offLimitZ, off.mannequin.rootPosition.z));
        }
        this.#syncOfficialBadge(off);
      }
    }

    // 4. Resolve active Standing Tackles (TK), Slide Tackles (TS), and GK 6-Yard Smother dives (GKC) before body-body collisions
    if (matchPhase === MATCH_PHASES.LIVE) {
      this.#resolveActiveStandingTackles();
      this.#resolveActiveSlideTackles();
      this.#resolveActiveGkSmothers();
    }

    // 4b. Resolve mannequin-mannequin collisions across active players + officials + vocalizations
    //     Exclude a planted set-piece taker (in Sb on R1) so passing players can never bump/knock them off R1!
    const officialMannequins = this.officialsEnabled ? this.officialActors.map((o) => o.mannequin) : [];
    const collisionMannequins = [
      ...this.actors
        .filter((a) => !(restartCtx && a.id === restartCtx.takerId && a === this.ballCarrierActor))
        .map((a) => a.mannequin),
      ...officialMannequins
    ];
    const collisionEvents = this.collisionEngine.resolveMannequinCollisions(collisionMannequins, dt);
    if (collisionEvents.length > 0) {
      this.collisionCount += collisionEvents.length;
      this.#playCollisionVocalizations(collisionEvents);

      // Award FREE_KICK fouls on violent non-tackle opponent-vs-opponent collisions (only in LIVE, never involving officials)
      if (this.matchRulesEnabled && this.matchRules.phase === MATCH_PHASES.LIVE) {
        for (const ev of collisionEvents) {
          if (ev.mannequinA?.isOfficial || ev.mannequinB?.isOfficial) continue;
          const actorA = this.actors.find((a) => a.mannequin === ev.mannequinA);
          const actorB = this.actors.find((a) => a.mannequin === ev.mannequinB);
          if (!actorA || !actorB || actorA.teamId === actorB.teamId) continue;

          const foul = evaluateCollisionFoul(ev, actorA.teamId, actorB.teamId);
          if (foul) {
            const offender = foul.offenderMannequin === actorA.mannequin ? actorA : actorB;
            const victim = foul.victimMannequin === actorA.mannequin ? actorA : actorB;
            this.lastTackleSummary = `Collision FOUL: ${offender.teamId} ${offender.role.code} on ${victim.teamId} ${victim.role.code} (${foul.reason})`;
            const delaySec = this.officialsEnabled ? (Config.matchRules?.foulWhistleDelaySec ?? 0.28) : 0;
            const mrEv = this.matchRules.triggerFoul(foul.spot, foul.fouledTeam, { whistleDelaySec: delaySec });
            if (mrEv?.whistle) {
              this.soundEngine?.emit({
                type: SOUND_EVENTS.WHISTLE,
                kind: mrEv.whistle.kind,
                reason: mrEv.whistle.reason
              });
            }
            this.syncUI();
            break;
          }
        }
      }
    }

    // 4c. Solid non-penetrating collisions between mannequins (players + officials) and goalposts / crossbar
    resolveMannequinGoalCollisions(
      [...this.actors.map((a) => a.mannequin), ...officialMannequins],
      this.fieldLength,
      Config.goals,
      [-1, 1]
    );

    // Detect if ball carrier lost possession on fall (Ball switched from in-control -> free)
    if (this.ballCarrierActor && this.tacticsBall && this.tacticsBall.mode === 'free') {
      this.#handleCarrierReleasedBall();
    }

    // 5. Resolve free-ball -> in-control & damped rebounds identically to PlayTab
    //    (paused during Match Rules stoppages/setups; suppresses auto-pickup on first-touch armed player;
    //     includes officials for realistic physical rebounds without ever granting them possession)
    if (this.tacticsBall && this.tacticsBall.mode === 'free' && !isStoppageOrSetup && !isRestartReady) {
      const eligibleBallMannequins = [
        ...this.actors
          .filter((a) => {
            const mode = this.teamGamerModes[a.teamId];
            const isActive = (mode === 'cpu' || mode === 'human') && a === this.teamActiveActors[a.teamId];
            return !(isActive && a.controller.suppressBallAutoControl);
          })
          .map((a) => a.mannequin),
        ...officialMannequins
      ];
      const bEvents = this.collisionEngine.resolveBallMannequinCollisions(
        this.tacticsBall,
        eligibleBallMannequins,
        dt
      );
      if (bEvents.length > 0) {
        this.#handleBallEvents(bEvents);
      }
    }

    // 6. Update visuals & 2D diagram live positions
    this.#updateGroundMarkers();
    this.#updatePassTrajectoryVisual();
    this.#updateTargetVisuals();
    this.#updateOverheadBadges();
    this.#updateHumanFloatingMeters();
    this.#syncMiniPitch();

    if (this.statusReadoutEl) {
      const carrierLabel = this.ballCarrierActor
        ? `${this.ballCarrierActor.teamId === 'A' ? 'Blue' : 'Red'} ${this.ballCarrierActor.role.code}`
        : 'Free ball';
      const gamerLines = [];
      for (const tid of ['A', 'B']) {
        const actRole = this.teamActiveActors[tid]?.role?.code || '-';
        if (this.teamGamerModes[tid] === 'cpu') {
          gamerLines.push(`CPU ${tid}(${this.teamCpuSkills[tid]}★): ${actRole} ${this.cpuGamers[tid].statusCode}`);
        } else if (this.teamGamerModes[tid] === 'human') {
          const modeLbl = HUMAN_INPUT_MODE_OPTIONS.find((o) => o.key === this.teamHumanInputModes[tid])?.label || this.teamHumanInputModes[tid];
          gamerLines.push(`HUM ${tid}(${modeLbl}): ${actRole}`);
        }
      }
      const matchLine = this.matchRulesEnabled ? `${this.matchRules.getStatusSummary()}\n` : '';
      const tackleSuffix = this.lastTackleSummary ? `\nTackle: ${this.lastTackleSummary}` : '';
      const gamerSuffix = gamerLines.length > 0 ? `\n${gamerLines.join('  |  ')}` : '';
      this.statusReadoutEl.textContent =
        `${matchLine}` +
        `Ball: ${carrierLabel} (${this.ballWorldPos.x.toFixed(1)}m, ${this.ballWorldPos.z.toFixed(1)}m)\n` +
        `States: B=${blockCount} C=${closeCount} I=${interceptCount} M=${markCount} R=${receiveCount} D=${deepRunCount} L=${laneCount} F=${freeCount}\n` +
        `Moving: ${movingCount}/22  |  Collisions: ${this.collisionCount}${gamerSuffix}${tackleSuffix}`;
    }
  }

  #resolveActiveGkSmothers() {
    for (const gkActor of this.actors) {
      if (gkActor.role.line !== 'gk') continue;
      const gCtrl = gkActor.mannequin.poseController;
      const tr = gCtrl.transition;
      if (!tr || tr.customCurve !== 'gkDive' || !tr.isRushClaim || tr.smotherResolved) continue;

      const u = tr.duration > 0 ? (tr.elapsed / tr.duration) : 1;
      if (u < 0.14 || u > 0.72) continue;

      const gm = gkActor.mannequin;
      const gSpd = Math.max(3.2, gm.getLocomotionSpeed());
      const gSnap = {
        x: gm.rootPosition.x,
        z: gm.rootPosition.z,
        facing: gm.facing,
        heading: gm.heading,
        speed: gSpd,
        vx: Math.sin(gm.facing) * gSpd,
        vz: Math.cos(gm.facing) * gSpd,
        strength: gm.strength,
        technique: gm.technique,
        agility: gm.agility
      };

      // Check opposing ball carrier first, then any nearby upright opponent (never strip a teammate!)
      const candidates = this.actors
        .filter((a) => {
          if (a === gkActor || a.teamId === gkActor.teamId) return false;
          const p = a.mannequin.poseController.currentPose;
          return p !== 'groundBack' && p !== 'groundFront';
        })
        .sort((a, b) => (b === this.ballCarrierActor ? 1 : 0) - (a === this.ballCarrierActor ? 1 : 0));

      for (const target of candidates) {
        const targetHasBall = target === this.ballCarrierActor;
        if (!targetHasBall && target.teamId === gkActor.teamId) continue;

        const om = target.mannequin;
        const oSpd = om.getLocomotionSpeed();
        const isOpponent = target.teamId !== gkActor.teamId;
        const ballPos = targetHasBall
          ? (this.tacticsBall?.mesh?.position || this.ballWorldPos)
          : null;

        const res = resolveGkSmotherContact({
          gk: gSnap,
          target: {
            x: om.rootPosition.x,
            z: om.rootPosition.z,
            facing: om.facing,
            heading: om.heading,
            speed: oSpd,
            vx: Math.sin(om.heading) * oSpd,
            vz: Math.cos(om.heading) * oSpd,
            strength: om.strength,
            technique: om.technique
          },
          targetHasBall,
          isOpponent,
          ballWorldPos: ballPos
        });
        if (!res) continue;

        tr.smotherResolved = true;
        const oCtrl = om.poseController;
        const targetPrevPose = oCtrl.currentPose;
        let didFall = false;

        // 1. Physical knockback & optional fall
        om.applyCollisionImpulse(res.knockbackDir.x * 1.4, res.knockbackDir.z * 1.4, 0);
        if (res.fallPose) {
          didFall = true;
          if (targetHasBall && res.outcome !== 'steal') {
            this.#releaseCurrentCarrierToFree({ preservePose: true });
          }
          if (oCtrl.isTransitioning()) oCtrl.reset('standing');
          const fallTarget = res.fallPose === 'groundFront' ? 'groundFront' : 'groundBack';
          if (oCtrl.canTransitionTo(fallTarget)) {
            oCtrl.requestPose(fallTarget);
          } else {
            oCtrl.reset(fallTarget);
          }
        }

        // 2. Ball outcome (steal -> GK in-place promotion to GCLb/GCRb/GSb; dislodge -> loose ball pushed away from goal)
        if (targetHasBall && res.outcome === 'steal') {
          this.#releaseCurrentCarrierToFree({ preservePose: true });
          if (!didFall && (targetPrevPose === 'joggingBall' || targetPrevPose === 'runningBall')) {
            oCtrl.reset(targetPrevPose === 'runningBall' ? 'running' : 'jogging');
            if (oCtrl.canTransitionTo('walking')) oCtrl.requestPose('walking');
          } else if (!didFall && Config.poses[oCtrl.currentPose]?.hasBall) {
            oCtrl.reset('standing');
          }

          gCtrl.promoteGkDiveToCatch();
          this.ballCarrierActor = gkActor;
          this.possessionTeam = gkActor.teamId;
          this.matchRules.recordTouch(gkActor.teamId);
          this.passTrajectory = null;
          if (this.tacticsBall) {
            const bx = ballPos?.x ?? res.handsWorld.x;
            const bz = ballPos?.z ?? res.handsWorld.z;
            const rem = Math.max(0.16, tr.duration - tr.elapsed);
            this.tacticsBall.captureByMannequin(gm, { x: bx, y: 0.22, z: bz }, rem);
          }
          const gMode = this.teamGamerModes[gkActor.teamId];
          if (gMode === 'cpu' || gMode === 'human') {
            this.#setTeamActiveActor(gkActor.teamId, gkActor);
          }
          this.soundEngine?.emit({
            type: SOUND_EVENTS.BALL_CONTROL,
            energy: 0.55,
            isHigh: false,
            position: { x: res.handsWorld.x, y: 0.25, z: res.handsWorld.z }
          });
          this.#syncBallRingColor();
        } else if (targetHasBall && res.outcome === 'dislodge') {
          const bx = ballPos?.x ?? om.rootPosition.x;
          const bz = ballPos?.z ?? om.rootPosition.z;
          this.#releaseCurrentCarrierToFree({ preservePose: true });
          if (!didFall && Config.poses[oCtrl.currentPose]?.hasBall) {
            oCtrl.reset('walking');
          }
          this.matchRules.recordTouch(gkActor.teamId);
          // Push loose ball out away from own goal along GK's rush vector
          const pushSpd = 7.2;
          if (this.tacticsBall) {
            this.tacticsBall.launchFree(
              { x: bx, y: this.tacticsBall.radius + 0.08, z: bz },
              { x: res.knockbackDir.x * pushSpd, y: 1.4, z: res.knockbackDir.z * pushSpd },
              { bounceAtBounds: !this.matchRulesEnabled, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
            );
            this.tacticsBall.lastKickerId = gm.spawnConfig?.id || null;
            this.tacticsBall.kickIgnoreTimer = 0.28;
          }
          this.soundEngine?.emit({
            type: SOUND_EVENTS.BALL_REBOUND,
            energy: 0.58,
            position: { x: bx, y: 0.22, z: bz }
          });
        }

        // 3. Foul check (strictly ONLY if target is an opponent -> PENALTY inside the box!)
        const tag = res.isFoul ? 'FOUL' : res.outcome.toUpperCase();
        this.lastTackleSummary = `${gkActor.teamId} GK (GKC) -> ${tag}${isOpponent ? '' : ' [TM]'} (Q=${res.score.toFixed(2)})`;
        if (res.isFoul && isOpponent && this.matchRulesEnabled) {
          const delaySec = this.officialsEnabled ? (Config.matchRules?.foulWhistleDelaySec ?? 0.28) : 0;
          const ev = this.matchRules.triggerFoul(
            { x: om.rootPosition.x, z: om.rootPosition.z },
            target.teamId,
            { whistleDelaySec: delaySec }
          );
          if (ev?.whistle) {
            this.soundEngine?.emit({
              type: SOUND_EVENTS.WHISTLE,
              kind: ev.whistle.kind,
              reason: ev.whistle.reason
            });
          }
          if (!didFall) {
            const isVictimGrounded = oCtrl.currentPose === 'groundBack' || oCtrl.currentPose === 'groundFront';
            if (!isVictimGrounded) {
              if (target === this.ballCarrierActor) {
                this.#releaseCurrentCarrierToFree({ preservePose: true });
              }
              const stumbleFrom = Config.transitions[`${targetPrevPose}->standing`]?.stumbleVariant
                ? targetPrevPose
                : 'standing';
              oCtrl.reset(stumbleFrom);
              oCtrl.requestPose('standing', { variant: 'stumble', stumbleSide: om.preferredFoot });
            }
          }
        }

        this.#syncActorBadge(gkActor);
        this.#syncActorBadge(target);
        break;
      }
    }
  }

  #resolveActiveStandingTackles() {
    for (const tackler of this.actors) {
      const ctrl = tackler.mannequin.poseController;
      const tr = ctrl.transition;
      if (!tr || tr.customCurve !== 'standingTackle' || tr.tackleResolved) continue;

      const u = tr.duration > 0 ? (tr.elapsed / tr.duration) : 1;
      const sStart = tr.variantConfig?.strikeStart ?? 0.22;
      const sEnd = tr.variantConfig?.strikeEnd ?? 0.54;
      if (u < sStart || u > sEnd) continue;

      const tm = tackler.mannequin;
      const tSpd = tm.getLocomotionSpeed();
      const tSnap = {
        x: tm.rootPosition.x,
        z: tm.rootPosition.z,
        heading: tm.heading,
        facing: tm.facing,
        speed: tSpd,
        vx: Math.sin(tm.heading) * tSpd,
        vz: Math.cos(tm.heading) * tSpd,
        strength: tm.strength,
        preferredFoot: tm.preferredFoot,
        hipHeight: tm.dimensions.hipHeight
      };

      // Prioritize the opposing ball carrier if in reach, otherwise check nearest opposing player
      const opponents = this.actors
        .filter((a) => {
          if (a.teamId === tackler.teamId) return false;
          const p = a.mannequin.poseController.currentPose;
          return p !== 'groundBack' && p !== 'groundFront';
        })
        .sort((a, b) => (b === this.ballCarrierActor ? 1 : 0) - (a === this.ballCarrierActor ? 1 : 0));

      for (const target of opponents) {
        const om = target.mannequin;
        const oSpd = om.getLocomotionSpeed();
        const targetHasBall = target === this.ballCarrierActor;
        const ballPos = targetHasBall
          ? (this.tacticsBall?.mesh?.position || this.ballWorldPos)
          : null;

        const res = resolveStandingTackleContact({
          tackler: tSnap,
          target: {
            x: om.rootPosition.x,
            z: om.rootPosition.z,
            heading: om.heading,
            facing: om.facing,
            speed: oSpd,
            vx: Math.sin(om.heading) * oSpd,
            vz: Math.cos(om.heading) * oSpd,
            strength: om.strength,
            technique: om.technique,
            isGk: target.role.line === 'gk'
          },
          targetHasBall,
          ballWorldPos: ballPos,
          tackleSide: tr.tackleSide,
          fromPose: tr.fromPose
        });
        if (!res) continue;

        tr.tackleResolved = true;

        // 1. Apply physical impulse & independent fall (Axis 2)
        const oCtrl = om.poseController;
        const targetPrevPose = oCtrl.transition ? oCtrl.transition.toPose : oCtrl.currentPose;
        const targetFromPose = oCtrl.transition ? oCtrl.transition.fromPose : oCtrl.currentPose;
        const targetPrevPhase = oCtrl.transition ? (oCtrl.transition.livePhase ?? oCtrl.phase) : oCtrl.phase;

        om.applyCollisionImpulse(
          res.knockbackDir.x * res.knockbackSpeed,
          res.knockbackDir.z * res.knockbackSpeed,
          0
        );
        let didFall = false;
        if (res.fallPose) {
          const alreadyGrounded =
            targetPrevPose === 'groundBack' || targetPrevPose === 'groundFront' ||
            oCtrl.currentPose === 'groundBack' || oCtrl.currentPose === 'groundFront';
          if (!alreadyGrounded) {
            if (!oCtrl.isTransitioning() && oCtrl.canTransitionTo(res.fallPose)) {
              didFall = oCtrl.requestPose(res.fallPose);
            } else {
              // Force fall cleanly even mid-transition (e.g. gait shift Wb->Jb or trap) so transitions never grant fall immunity
              const fallStartPose = Config.transitions[`${targetPrevPose}->${res.fallPose}`]
                ? targetPrevPose
                : (targetHasBall ? 'standingBall' : 'standing');
              oCtrl.reset(fallStartPose);
              oCtrl.phase = targetPrevPhase;
              didFall = oCtrl.requestPose(res.fallPose);
              om.update(0);
            }
          }
        }
        if (this.soundEngine) {
          this.soundEngine.emit({
            type: SOUND_EVENTS.VOICE_COLLISION,
            shoulderWidth: om.physique?.shoulderWidth || 'M',
            kind: res.fallPose ? 'fall' : 'bump',
            fallPose: res.fallPose || 'groundBack',
            intensity: res.impactIntensity,
            position: { x: om.rootPosition.x, y: 1.0, z: om.rootPosition.z }
          });
        }

        // Helper: when dispossessed (steal/dislodge) without falling, smoothly decelerate Jb/Rb -> W
        // (preserving gait phase through J->W / R->W so PlayerController completes the slowdown)
        const applyDispossessedSlowdown = () => {
          if (didFall) return;
          if (targetPrevPose === 'joggingBall' || targetPrevPose === 'runningBall') {
            const noBallPose = targetPrevPose === 'runningBall' ? 'running' : 'jogging';
            oCtrl.reset(noBallPose);
            oCtrl.phase = targetPrevPhase;
            oCtrl.requestPose('walking');
            om.update(0);
          } else if (targetPrevPose === 'walkingBall') {
            oCtrl.reset('walking');
            oCtrl.phase = targetPrevPhase;
            om.update(0);
          } else if (Config.poses[targetPrevPose]?.hasBall) {
            oCtrl.reset('standing');
            om.update(0);
          }
        };

        // 2. Apply ball outcome (Axis 1: steal | dislodge | miss)
        if (targetHasBall && res.outcome === 'steal') {
          this.#releaseCurrentCarrierToFree({ preservePose: true });
          applyDispossessedSlowdown();
          ctrl.promoteTackleTransitionToBall();
          this.ballCarrierActor = tackler;
          this.possessionTeam = tackler.teamId;
          this.matchRules.recordTouch(tackler.teamId);
          this.passTrajectory = null;
          if (this.tacticsBall) {
            this.tacticsBall.setOwner(tm);
            this.tacticsBall.setEnabled(this.isActive);
          }
          const tMode = this.teamGamerModes[tackler.teamId];
          if (tMode === 'cpu' || tMode === 'human') {
            this.#setTeamActiveActor(tackler.teamId, tackler);
          }
          if (this.soundEngine) {
            this.soundEngine.emit({
              type: SOUND_EVENTS.BALL_CONTROL,
              energy: 0.45,
              isHigh: false,
              position: { x: res.footWorld.x, y: 0.25, z: res.footWorld.z }
            });
          }
        } else if (targetHasBall && res.outcome === 'dislodge') {
          const bx = ballPos?.x ?? om.rootPosition.x;
          const bz = ballPos?.z ?? om.rootPosition.z;
          this.#releaseCurrentCarrierToFree({ preservePose: true });
          applyDispossessedSlowdown();
          this.matchRules.recordTouch(tackler.teamId);
          const sideSign = res.tackleSide === 'left' ? 1 : -1;
          const pokeSpeed = 6.5;
          const dirX = Math.sin(tm.heading) * 0.85 + Math.cos(tm.heading) * 0.35 * sideSign;
          const dirZ = Math.cos(tm.heading) * 0.85 - Math.sin(tm.heading) * 0.35 * sideSign;
          const dLen = Math.hypot(dirX, dirZ) || 1;
          if (this.tacticsBall) {
            this.tacticsBall.launchFree(
              { x: bx, y: this.tacticsBall.radius + 0.05, z: bz },
              { x: (dirX / dLen) * pokeSpeed, y: 0.8, z: (dirZ / dLen) * pokeSpeed },
              { bounceAtBounds: !this.matchRulesEnabled, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
            );
            this.tacticsBall.lastKickerId = om.spawnConfig?.id || null;
            this.tacticsBall.kickIgnoreTimer = 0.28;
          }
          if (this.soundEngine) {
            this.soundEngine.emit({
              type: SOUND_EVENTS.BALL_KICK,
              action: 'pass',
              kickType: 'pass',
              energy: 0.35,
              position: { x: bx, y: 0.2, z: bz }
            });
          }
        }

        // 3. Apply independent Foul -> MatchRules FREE_KICK / PENALTY
        const tag = res.isFoul ? 'FOUL' : res.outcome.toUpperCase();
        const fallTag = res.fallPose ? ` + ${res.fallPose === 'groundFront' ? 'GF' : 'GB'}` : '';
        this.lastTackleSummary = `${tackler.teamId} ${tackler.role.code} (${res.tackleSide[0].toUpperCase()}) -> ${tag}${fallTag} (Q=${res.score.toFixed(2)}, adv=${res.sAdv.toFixed(2)}m)`;

        if (!res.isFoul && res.outcome !== 'miss' && this.officialsEnabled) {
          this.refereeAgent?.requestWaveNo();
        }
        if (res.isFoul && this.matchRulesEnabled) {
          const delaySec = this.officialsEnabled ? (Config.matchRules?.foulWhistleDelaySec ?? 0.28) : 0;
          const ev = this.matchRules.triggerFoul(
            { x: om.rootPosition.x, z: om.rootPosition.z },
            target.teamId,
            { whistleDelaySec: delaySec }
          );
          if (ev?.whistle) {
            this.soundEngine?.emit({
              type: SOUND_EVENTS.WHISTLE,
              kind: ev.whistle.kind,
              reason: ev.whistle.reason
            });
          }

          // Theatrical 3-step stumble (ST) whenever play stops for a foul and the fouled player stays upright
          if (!didFall) {
            const STUMBLE_MOVING_POSES = new Set([
              'walking', 'jogging', 'running', 'runningCall',
              'walkingBall', 'joggingBall', 'runningBall'
            ]);
            const isVictimGrounded =
              oCtrl.currentPose === 'groundBack' || oCtrl.currentPose === 'groundFront' ||
              targetPrevPose === 'groundBack' || targetPrevPose === 'groundFront';
            if (!isVictimGrounded) {
              // Use targetPrevPose if moving; if braking toward S/Sb while still moving, use targetFromPose;
              // otherwise stumble from standing (S->S ST).
              let stumbleFrom;
              if (STUMBLE_MOVING_POSES.has(targetPrevPose)) {
                stumbleFrom = targetPrevPose;
              } else if (STUMBLE_MOVING_POSES.has(targetFromPose) && oSpd > 0.6) {
                stumbleFrom = targetFromPose;
              } else {
                stumbleFrom = 'standing';
              }

              // Choose stumble side along the lateral direction of the foul knock
              const leftX = Math.cos(om.heading);
              const leftZ = -Math.sin(om.heading);
              const latKnock = res.knockbackDir.x * leftX + res.knockbackDir.z * leftZ;
              const stumbleSide = latKnock >= 0 ? 'left' : 'right';

              if (target === this.ballCarrierActor) {
                const bx = this.tacticsBall?.mesh?.position?.x ?? om.rootPosition.x;
                const bz = this.tacticsBall?.mesh?.position?.z ?? om.rootPosition.z;
                const driftSpd = Math.max(1.8, oSpd * 0.85);
                this.#releaseCurrentCarrierToFree({ preservePose: true });
                if (this.tacticsBall) {
                  this.tacticsBall.launchFree(
                    { x: bx, y: this.tacticsBall.radius, z: bz },
                    { x: Math.sin(om.heading) * driftSpd, y: 0, z: Math.cos(om.heading) * driftSpd },
                    { bounceAtBounds: false, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
                  );
                }
              }
              const noBallStumbleFrom = stumbleFrom.endsWith('Ball')
                ? stumbleFrom.slice(0, -4)
                : stumbleFrom;
              oCtrl.reset(noBallStumbleFrom);
              oCtrl.phase = targetPrevPhase;
              oCtrl.requestPose('standing', { variant: 'stumble', stumbleSide });
              om.update(0);
            }
          }
        }

        this.syncUI();
        break;
      }
    }
  }

  #resolveActiveSlideTackles() {
    const sCfg = Config.slideTackle || {};
    const sStart = sCfg.strikeStart ?? 0.14;
    const sEnd = sCfg.strikeEnd ?? 0.64;

    for (const tackler of this.actors) {
      const ctrl = tackler.mannequin.poseController;
      const tr = ctrl.transition;
      if (!tr || tr.customCurve !== 'fallToGroundBack' || tr.variant !== 'slide' || tr.tackleResolved) continue;

      const u = tr.duration > 0 ? (tr.elapsed / tr.duration) : 1;
      if (u < sStart || u > sEnd) continue;

      const tm = tackler.mannequin;
      const tSpd = tm.getLocomotionSpeed();
      const tSnap = {
        x: tm.rootPosition.x,
        z: tm.rootPosition.z,
        heading: tm.heading,
        facing: tm.facing,
        speed: tSpd,
        vx: Math.sin(tm.heading) * tSpd,
        vz: Math.cos(tm.heading) * tSpd,
        agility: tm.agility,
        strength: tm.strength,
        preferredFoot: tm.preferredFoot,
        hipHeight: tm.dimensions.hipHeight
      };

      const opponents = this.actors
        .filter((a) => {
          if (a.teamId === tackler.teamId) return false;
          const p = a.mannequin.poseController.currentPose;
          return p !== 'groundBack' && p !== 'groundFront';
        })
        .sort((a, b) => (b === this.ballCarrierActor ? 1 : 0) - (a === this.ballCarrierActor ? 1 : 0));

      for (const target of opponents) {
        const om = target.mannequin;
        const oSpd = om.getLocomotionSpeed();
        const targetHasBall = target === this.ballCarrierActor;
        const ballPos = targetHasBall
          ? (this.tacticsBall?.mesh?.position || this.ballWorldPos)
          : null;

        const res = resolveSlideTackleContact({
          tackler: tSnap,
          target: {
            x: om.rootPosition.x,
            z: om.rootPosition.z,
            heading: om.heading,
            facing: om.facing,
            speed: oSpd,
            vx: Math.sin(om.heading) * oSpd,
            vz: Math.cos(om.heading) * oSpd,
            strength: om.strength,
            technique: om.technique,
            isGk: target.role.line === 'gk'
          },
          targetHasBall,
          ballWorldPos: ballPos,
          fromPose: tr.fromPose
        });
        if (!res) continue;

        tr.tackleResolved = true;

        const oCtrl = om.poseController;
        const targetPrevPose = oCtrl.transition ? oCtrl.transition.toPose : oCtrl.currentPose;
        const targetFromPose = oCtrl.transition ? oCtrl.transition.fromPose : oCtrl.currentPose;
        const targetPrevPhase = oCtrl.transition ? (oCtrl.transition.livePhase ?? oCtrl.phase) : oCtrl.phase;

        // Outcome A: Carrier cleanly hurdles over the slide (HP), keeping possession!
        if (targetHasBall && res.evadeHop) {
          const hopPose = ['standingBall', 'walkingBall', 'joggingBall', 'runningBall'].includes(targetPrevPose)
            ? targetPrevPose
            : 'standingBall';
          if (!oCtrl.isTransitioning() && oCtrl.currentPose === hopPose && oCtrl.canTransitionTo(hopPose)) {
            oCtrl.requestPose(hopPose, { variant: 'hop' });
          } else {
            oCtrl.reset(hopPose);
            oCtrl.phase = targetPrevPhase;
            oCtrl.requestPose(hopPose, { variant: 'hop' });
            om.update(0);
          }
          this.lastTackleSummary = `${tackler.teamId} ${tackler.role.code} (SLIDE) -> EVADE HP (Q=${res.score.toFixed(2)})`;
          this.syncUI();
          break;
        }

        // Outcome B/C: Contact with impact — apply knockback & inverted slide fall (GB / GF / FSL / FSR)
        om.applyCollisionImpulse(
          res.knockbackDir.x * res.knockbackSpeed,
          res.knockbackDir.z * res.knockbackSpeed,
          0
        );

        let didFall = false;
        const fallOpts = res.fallVariant ? { variant: res.fallVariant } : {};
        if (res.fallPose) {
          const alreadyGrounded =
            targetPrevPose === 'groundBack' || targetPrevPose === 'groundFront' ||
            oCtrl.currentPose === 'groundBack' || oCtrl.currentPose === 'groundFront';
          if (!alreadyGrounded) {
            if (!oCtrl.isTransitioning() && oCtrl.canTransitionTo(res.fallPose)) {
              didFall = oCtrl.requestPose(res.fallPose, fallOpts);
            } else {
              const fallStartPose = Config.transitions[`${targetPrevPose}->${res.fallPose}`]
                ? targetPrevPose
                : (targetHasBall ? 'standingBall' : 'standing');
              oCtrl.reset(fallStartPose);
              oCtrl.phase = targetPrevPhase;
              didFall = oCtrl.requestPose(res.fallPose, fallOpts);
              om.update(0);
            }
          }
        }

        // Note: sideLeft/sideRight (FSL/FSR) emit their own dramatic 'sideFall' scream inside poses.js!
        const isSideFall = res.fallVariant === 'sideLeft' || res.fallVariant === 'sideRight';
        if (this.soundEngine && !isSideFall) {
          this.soundEngine.emit({
            type: SOUND_EVENTS.VOICE_COLLISION,
            shoulderWidth: om.physique?.shoulderWidth || 'M',
            kind: res.fallPose ? 'fall' : 'bump',
            fallPose: res.fallPose || 'groundFront',
            intensity: res.impactIntensity,
            position: { x: om.rootPosition.x, y: 1.0, z: om.rootPosition.z }
          });
        }

        // Dislodge (best clean outcome — NEVER direct steal): poke ball gently along slide direction
        if (targetHasBall && res.outcome === 'dislodge') {
          const bx = ballPos?.x ?? om.rootPosition.x;
          const bz = ballPos?.z ?? om.rootPosition.z;
          this.#releaseCurrentCarrierToFree({ preservePose: true });
          if (!didFall) {
            if (targetPrevPose === 'joggingBall' || targetPrevPose === 'runningBall') {
              const noBallPose = targetPrevPose === 'runningBall' ? 'running' : 'jogging';
              oCtrl.reset(noBallPose);
              oCtrl.phase = targetPrevPhase;
              oCtrl.requestPose('walking');
              om.update(0);
            } else if (targetPrevPose === 'walkingBall') {
              oCtrl.reset('walking');
              oCtrl.phase = targetPrevPhase;
              om.update(0);
            } else if (Config.poses[targetPrevPose]?.hasBall) {
              oCtrl.reset('standing');
              om.update(0);
            }
          }
          this.matchRules.recordTouch(tackler.teamId);
          if (this.tacticsBall) {
            this.tacticsBall.launchFree(
              { x: bx, y: this.tacticsBall.radius + 0.04, z: bz },
              { x: res.slideDir.x * res.pokeSpeed, y: 0.30, z: res.slideDir.z * res.pokeSpeed },
              { bounceAtBounds: !this.matchRulesEnabled, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
            );
            this.tacticsBall.lastKickerId = om.spawnConfig?.id || null;
            this.tacticsBall.kickIgnoreTimer = 0.28;
          }
          if (this.soundEngine) {
            this.soundEngine.emit({
              type: SOUND_EVENTS.BALL_KICK,
              action: 'pass',
              kickType: 'pass',
              energy: 0.30,
              position: { x: bx, y: 0.2, z: bz }
            });
          }
        }

        const tag = res.isFoul ? 'FOUL' : res.outcome.toUpperCase();
        const fallCode = res.fallVariant === 'sideLeft'
          ? 'FSL'
          : res.fallVariant === 'sideRight'
            ? 'FSR'
            : res.fallPose === 'groundFront'
              ? 'GF'
              : res.fallPose === 'groundBack'
                ? 'GB'
                : '';
        const fallTag = fallCode ? ` + ${fallCode}` : '';
        this.lastTackleSummary = `${tackler.teamId} ${tackler.role.code} (SLIDE) -> ${tag}${fallTag} (Q=${res.score.toFixed(2)}, adv=${res.sAdv.toFixed(2)}m)`;

        if (!res.isFoul && res.outcome !== 'miss' && this.officialsEnabled) {
          this.refereeAgent?.requestWaveNo();
        }
        if (res.isFoul && this.matchRulesEnabled) {
          const delaySec = this.officialsEnabled ? (Config.matchRules?.foulWhistleDelaySec ?? 0.28) : 0;
          const ev = this.matchRules.triggerFoul(
            { x: om.rootPosition.x, z: om.rootPosition.z },
            target.teamId,
            { whistleDelaySec: delaySec }
          );
          if (ev?.whistle) {
            this.soundEngine?.emit({
              type: SOUND_EVENTS.WHISTLE,
              kind: ev.whistle.kind,
              reason: ev.whistle.reason
            });
          }

          if (!didFall) {
            const STUMBLE_MOVING_POSES = new Set([
              'walking', 'jogging', 'running', 'runningCall',
              'walkingBall', 'joggingBall', 'runningBall'
            ]);
            const isVictimGrounded =
              oCtrl.currentPose === 'groundBack' || oCtrl.currentPose === 'groundFront' ||
              targetPrevPose === 'groundBack' || targetPrevPose === 'groundFront';
            if (!isVictimGrounded) {
              let stumbleFrom;
              if (STUMBLE_MOVING_POSES.has(targetPrevPose)) {
                stumbleFrom = targetPrevPose;
              } else if (STUMBLE_MOVING_POSES.has(targetFromPose) && oSpd > 0.6) {
                stumbleFrom = targetFromPose;
              } else {
                stumbleFrom = 'standing';
              }
              const leftX = Math.cos(om.heading);
              const leftZ = -Math.sin(om.heading);
              const latKnock = res.knockbackDir.x * leftX + res.knockbackDir.z * leftZ;
              const stumbleSide = latKnock >= 0 ? 'left' : 'right';

              if (target === this.ballCarrierActor) {
                const bx = this.tacticsBall?.mesh?.position?.x ?? om.rootPosition.x;
                const bz = this.tacticsBall?.mesh?.position?.z ?? om.rootPosition.z;
                const driftSpd = Math.max(1.8, oSpd * 0.85);
                this.#releaseCurrentCarrierToFree({ preservePose: true });
                if (this.tacticsBall) {
                  this.tacticsBall.launchFree(
                    { x: bx, y: this.tacticsBall.radius, z: bz },
                    { x: Math.sin(om.heading) * driftSpd, y: 0, z: Math.cos(om.heading) * driftSpd },
                    { bounceAtBounds: false, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
                  );
                }
              }
              const noBallStumbleFrom = stumbleFrom.endsWith('Ball')
                ? stumbleFrom.slice(0, -4)
                : stumbleFrom;
              oCtrl.reset(noBallStumbleFrom);
              oCtrl.phase = targetPrevPhase;
              oCtrl.requestPose('standing', { variant: 'stumble', stumbleSide });
              om.update(0);
            }
          }
        }

        this.syncUI();
        break;
      }
    }
  }

  #handleBallEvents(events) {
    for (const ev of events) {
      const energy = Math.max(0.08, Math.min(1, (ev.relSpeed || 0) / 18.0));
      if (this.soundEngine) {
        this.soundEngine.emit({
          type: ev.controlled ? SOUND_EVENTS.BALL_CONTROL : SOUND_EVENTS.BALL_REBOUND,
          energy,
          isHigh: ev.variantCode === 'SH' || ev.variantCode === 'SHH',
          position: {
            x: this.ballWorldPos.x,
            y: ev.ballHeight ?? 0.35,
            z: this.ballWorldPos.z
          }
        });
      }

      const touchedMannequin = ev.mannequin || this.tacticsBall?.owner;
      const touchedActor = this.actors.find((a) => a.mannequin === touchedMannequin);
      if (touchedActor) {
        this.matchRules.recordTouch(touchedActor.teamId);
      }

      if (ev.controlled) {
        const catcher = touchedActor;
        if (catcher) {
          this.ballCarrierActor = catcher;
          this.possessionTeam = catcher.teamId;
          this.passTrajectory = null;
          const mode = this.teamGamerModes[catcher.teamId];
          if (mode === 'cpu' || mode === 'human') {
            this.#setTeamActiveActor(catcher.teamId, catcher);
            if (mode === 'human') {
              this.teamHumanState[catcher.teamId].autoSwitchPending = false;
              this.teamHumanState[catcher.teamId].stickLatch = null;
            }
          }
          this.#syncBallRingColor();
          this.#syncActorBadge(catcher);
          this.syncUI();
        }
      }
    }
  }

  #playCollisionVocalizations(events) {
    if (!this.soundEngine) return;
    let voiceIdx = 0;
    for (const ev of events) {
      const list = ev.vocalizations || ev.falls || [];
      for (const v of list) {
        const rp = v.mannequin.rootPosition;
        this.soundEngine.emit({
          type: SOUND_EVENTS.VOICE_COLLISION,
          shoulderWidth: v.mannequin.physique?.shoulderWidth || 'M',
          kind: v.kind || 'fall',
          fallPose: v.fallPose || 'groundBack',
          intensity: v.intensity ?? 0.5,
          position: { x: rp.x, y: 1.0, z: rp.z },
          delaySec: voiceIdx === 0 ? 0 : (0.025 + Math.random() * 0.025) * voiceIdx
        });
        voiceIdx++;
      }
    }
  }

  #setSceneObjectsVisible(visible) {
    for (const actor of this.actors) {
      actor.mannequin.setVisible(visible);
    }
    for (const off of this.officialActors) {
      off.mannequin.setVisible(visible && this.officialsEnabled);
    }
    if (this.tacticsBall) {
      this.tacticsBall.setEnabled(visible);
    }
    this.#updateGroundMarkers();
    if (this.passLineMesh) {
      this.passLineMesh.visible = visible && Boolean(this.passTrajectory);
    }
    if (this.targetVisualsGroup) {
      this.targetVisualsGroup.visible = visible && this.showTargetLines;
    }
    if (this.overlayRoot) {
      this.overlayRoot.classList.toggle('hidden', !visible || !this.showBadges);
    }
    if (this.humanHudRoot) {
      const showHud = this.matchRulesEnabled || this.teamGamerModes.A !== 'off' || this.teamGamerModes.B !== 'off';
      this.humanHudRoot.classList.toggle('hidden', !visible || !showHud);
    }
  }

  #applyTeamKit(mannequin, teamId, isGk) {
    const kitSpec = isGk ? TACTICS_TEAM_KITS[teamId].gk : TACTICS_TEAM_KITS[teamId].outfield;
    mannequin.setShirtModel(kitSpec.shirt.model);
    kitSpec.shirt.colors.forEach((c, idx) => mannequin.setShirtColor(idx, c));
    mannequin.setShortsModel(kitSpec.shorts.model);
    mannequin.setShortsColor(kitSpec.shorts.color);
    mannequin.setSocksModel(kitSpec.socks.model);
    mannequin.setSocksColor(kitSpec.socks.color);
  }

  #syncActorBadge(actor) {
    const isCarrier = actor === this.ballCarrierActor;
    const mode = this.teamGamerModes[actor.teamId];
    const mPhase = this.matchRulesEnabled ? this.matchRules.phase : MATCH_PHASES.LIVE;
    const gamersPaused = mPhase === MATCH_PHASES.STOPPAGE_DRIFT || mPhase === MATCH_PHASES.RESTART_SETUP;
    const isRestartReadyOtherTeam =
      mPhase === MATCH_PHASES.RESTART_READY && this.matchRules.restartTeam !== actor.teamId;
    const gamerActiveOnActor = !gamersPaused && !isRestartReadyOtherTeam && actor === this.teamActiveActors[actor.teamId];
    const isCpuActive = mode === 'cpu' && gamerActiveOnActor;
    const isHumanActive = mode === 'human' && gamerActiveOnActor;

    let stateCode;
    if (isCpuActive) {
      const cpuTag = this.cpuGamers[actor.teamId].statusCode;
      stateCode = isCarrier ? `★ ${cpuTag}` : cpuTag;
    } else if (isHumanActive) {
      stateCode = isCarrier ? '★ HUM' : 'HUM';
    } else {
      stateCode = isCarrier ? '★' : actor.agent.stateCode;
    }

    const baseBg = actor.teamId === 'A' ? 'bg-blue-700/90' : 'bg-red-700/90';
    const borderClass = (isCarrier || isCpuActive || isHumanActive)
      ? 'border-yellow-300 ring-1 ring-yellow-300/80'
      : (actor.teamId === 'A' ? 'border-blue-200/70' : 'border-red-200/70');

    actor.badgeEl.className = `absolute -translate-x-1/2 -translate-y-full px-1 py-px rounded border text-[9px] leading-tight font-mono font-bold text-white whitespace-nowrap shadow-xs ${baseBg} ${borderClass}`;
    actor.badgeEl.textContent = `${actor.role.code} · ${stateCode}`;
  }

  #syncOfficialBadge(off) {
    if (!off?.badgeEl) return;
    const code = off.agent?.planner?.stateCode || 'F';
    off.badgeEl.className = 'absolute -translate-x-1/2 -translate-y-full px-1 py-px rounded border border-amber-300/80 text-[9px] leading-tight font-mono font-bold text-amber-100 bg-slate-900/90 whitespace-nowrap shadow-xs';
    off.badgeEl.textContent = `${off.role} · ${code}`;
  }

  #createEntities() {
    const teams = [
      { teamId: 'A', teamSide:  1 },
      { teamId: 'B', teamSide: -1 }
    ];

    this.actors = [];
    if (this.overlayRoot) {
      this.overlayRoot.innerHTML = '';
    }

    for (const team of teams) {
      const formation = getFormation(this.teamFormations[team.teamId]);
      formation.roles.forEach((role, roleIdx) => {
        const actorId = `TACTICS_${team.teamId}_${roleIdx}`;
        const mannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
          id: actorId,
          name: `${team.teamId}-${role.code}`,
          isGk: role.line === 'gk',
          shirtNumber: roleIdx + 1,
          x: 0,
          z: 0,
          heading: team.teamSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
          preferredFoot: role.corridor.vMax <= 0.15 ? 'left' : 'right',
          pose: 'standing',
          autoTurnAtBounds: false,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth,
          apronMargin: 2.0
        });
        this.#applyTeamKit(mannequin, team.teamId, role.line === 'gk');
        mannequin.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
        mannequin.setVisible(false);

        const controller = new PlayerController(mannequin);
        const agent = new OffballAgent();

        const badgeEl = document.createElement('div');
        this.overlayRoot?.appendChild(badgeEl);

        const actor = {
          id: actorId,
          slotIdx: roleIdx,
          teamId: team.teamId,
          teamSide: team.teamSide,
          role,
          mannequin,
          controller,
          agent,
          badgeEl
        };
        this.#syncActorBadge(actor);
        this.actors.push(actor);
      });
    }

    // Match Officials: 1 Referee (REF) + 2 Assistant Referees / Linesmen (AR1 near/+X, AR2 far/-X)
    this.officialActors = [];
    this.refereeAgent = null;
    this.linesmanAgents = [];
    const officialSpecs = [
      { id: `${this.id.toUpperCase()}_REF`, role: 'REF', sideSign: 0,  hasFlag: false, x: -3.0, z: -11.5, facing: 0 },
      { id: `${this.id.toUpperCase()}_AR1`, role: 'AR1', sideSign: 1,  hasFlag: true,  x: 18.0, z:  this.fieldWidth * 0.5 + 1.45, facing: Math.PI },
      { id: `${this.id.toUpperCase()}_AR2`, role: 'AR2', sideSign: -1, hasFlag: true,  x: -18.0, z: -(this.fieldWidth * 0.5 + 1.45), facing: 0 }
    ];
    for (const spec of officialSpecs) {
      const m = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
        id: spec.id,
        name: spec.role,
        isOfficial: true,
        shirtNumber: null,
        hasAssistantFlag: spec.hasFlag,
        x: spec.x,
        z: spec.z,
        heading: spec.facing,
        preferredFoot: 'right',
        strength: 3,
        technique: 3,
        speed: 3,
        stamina: 5,
        agility: 4,
        intelligence: 5,
        pose: 'refereeStanding',
        autoTurnAtBounds: false,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth,
        apronMargin: 2.5
      });
      m.isOfficial = true;
      m.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
      m.setVisible(false);

      const agent = spec.role === 'REF' ? new RefereeAgent(m) : new LinesmanAgent(m, spec.sideSign);
      if (spec.role === 'REF') this.refereeAgent = agent;
      else this.linesmanAgents.push(agent);

      const badgeEl = document.createElement('div');
      this.overlayRoot?.appendChild(badgeEl);

      const off = { id: spec.id, role: spec.role, sideSign: spec.sideSign, mannequin: m, agent, badgeEl };
      this.#syncOfficialBadge(off);
      this.officialActors.push(off);
    }
    this.applyOfficialKits();

    // Ball + team-colored ground ring
    this.tacticsBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.tacticsBall.releaseToFreePhysics = true;
    this.tacticsBall.bounceAtFieldBounds = !this.matchRulesEnabled;
    this.tacticsBall.hasGoals = true;
    this.tacticsBall.onSoundEvent = (evt) => this.soundEngine?.emit(evt);
    this.tacticsBall.setEnabled(false);

    // Active gamer/carrier continuous ground rings (one per team: Sky-Blue & Red, 2.0 m diameter, 0.20 m thick)
    this.teamActiveRings = {
      A: createActivePlayerRing({ radius: 1.0, thickness: 0.20, color: 0x38bdf8 }),
      B: createActivePlayerRing({ radius: 1.0, thickness: 0.20, color: 0xdc2626 })
    };
    this.sceneRenderer.scene.add(this.teamActiveRings.A.mesh);
    this.sceneRenderer.scene.add(this.teamActiveRings.B.mesh);

    // Height-scaled white dashed ground marker for the ball (1.0 m -> 2.0 m diameter at 0 -> 10 m height)
    this.ballMarkerRing = createHeightScaledBallRing({
      minRadius: 0.5,
      maxRadius: 1.0,
      maxHeight: 10.0,
      thickness: 0.20,
      color: 0xffffff,
      dashCount: 12
    });
    this.sceneRenderer.scene.add(this.ballMarkerRing.mesh);

    // 4-triangle ground landing reticle at estimated first bounce of long airborne flights (> 1 s)
    this.ballLandingMarker = createBallLandingMarker({
      radius: 1.0,
      thickness: 0.22,
      color: 0xffffff,
      opacity: 0.92
    });
    this.sceneRenderer.scene.add(this.ballLandingMarker.mesh);
    this.#updateGroundMarkers();

    // Dashed gray 3D pass trajectory line
    this.passLinePositions = new Float32Array(2 * 3);
    const passGeom = new THREE.BufferGeometry();
    passGeom.setAttribute('position', new THREE.BufferAttribute(this.passLinePositions, 3));
    const passMat = new THREE.LineDashedMaterial({
      color: 0xcbd5e1,
      dashSize: 1.0,
      gapSize: 0.6,
      transparent: true,
      opacity: 0.9,
      depthWrite: false
    });
    this.passLineMesh = new THREE.Line(passGeom, passMat);
    this.passLineMesh.frustumCulled = false;
    this.passLineMesh.visible = false;
    this.sceneRenderer.scene.add(this.passLineMesh);

    // Batched ground target projection lines (1 LineSegments per team) + ground target dots
    this.targetVisualsGroup = new THREE.Group();
    this.targetVisualsGroup.visible = false;

    const buildTeamLines = (teamId, colorHex) => {
      const count = getFormation(this.teamFormations[teamId]).roles.length;
      const positions = new Float32Array(count * 2 * 3);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.85,
        depthWrite: false
      });
      const lines = new THREE.LineSegments(geom, mat);
      lines.frustumCulled = false;
      this.targetVisualsGroup.add(lines);
      this.teamLineBuffers[teamId] = { positions, attr: geom.getAttribute('position') };
    };

    buildTeamLines('A', 0x60a5fa);
    buildTeamLines('B', 0xf87171);

    const discGeom = new THREE.CircleGeometry(0.42, 16);
    const matA = new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.72, depthWrite: false });
    const matB = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.72, depthWrite: false });
    this.targetMarkers = this.actors.map((actor) => {
      const mesh = new THREE.Mesh(discGeom, actor.teamId === 'A' ? matA : matB);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.position.set(0, 0.025, 0);
      this.targetVisualsGroup.add(mesh);
      return mesh;
    });

    this.sceneRenderer.scene.add(this.targetVisualsGroup);
    this.#rebuildMiniPitchRoles();
  }

  #releaseCurrentCarrierToFree({ preservePose = false } = {}) {
    if (!this.ballCarrierActor) return null;
    const prev = this.ballCarrierActor;
    this.ballCarrierActor = null;
    if (!preservePose) {
      const ctrl = prev.mannequin.poseController;
      const curPose = ctrl.transition ? ctrl.transition.toPose : ctrl.currentPose;
      if (Config.poses[curPose]?.hasBall) {
        ctrl.reset('standing');
        prev.mannequin.update(0);
      }
    }
    prev.agent.reset(prev.mannequin.rootPosition, {
      teamSide: prev.teamSide,
      intelligence: prev.mannequin.intelligence,
      fieldLength: this.fieldLength,
      fieldWidth: this.fieldWidth
    });
    this.#syncActorBadge(prev);
    return prev;
  }

  #assignBallCarrier(actor) {
    if (!actor) return;
    if (this.ballCarrierActor && this.ballCarrierActor !== actor) {
      this.#releaseCurrentCarrierToFree();
    }

    this.ballCarrierActor = actor;
    this.possessionTeam = actor.teamId;
    this.matchRules.recordTouch(actor.teamId);
    this.passTrajectory = null;

    actor.mannequin.clearCollisionMotion();
    actor.mannequin.poseController.reset('standingBall');
    actor.mannequin.update(0);
    // Clear any stale charge/tackle/latch controller state (preserving stamina)
    const prevStamina = actor.controller.stamina;
    actor.controller.reset();
    actor.controller.stamina = prevStamina;

    if (this.tacticsBall) {
      this.tacticsBall.setOwner(actor.mannequin);
      this.tacticsBall.setEnabled(this.isActive);
      this.tacticsBall.update(0);
    }
    this.ballWorldPos.x = actor.mannequin.rootPosition.x;
    this.ballWorldPos.z = actor.mannequin.rootPosition.z;

    this.#updateGroundMarkers();
    this.#syncActorBadge(actor);
    this.#updatePassTrajectoryVisual();
    this.syncUI();
  }

  #syncBallRingColor() {
    this.#updateGroundMarkers();
  }

  #updateGroundMarkers() {
    for (const teamId of ['A', 'B']) {
      const ring = this.teamActiveRings?.[teamId];
      if (!ring) continue;
      let targetActor = null;
      if (this.teamGamerModes[teamId] === 'human') {
        targetActor = this.teamActiveActors[teamId];
      } else if (this.teamGamerModes[teamId] === 'cpu' && this.showCpuActiveRings) {
        targetActor = this.teamActiveActors[teamId];
      } else if (this.showCpuActiveRings && this.ballCarrierActor?.teamId === teamId) {
        targetActor = this.ballCarrierActor;
      }
      const show = Boolean(this.isActive && targetActor);
      ring.setVisible(show);
      if (show) {
        const m = targetActor.mannequin;
        ring.setPosition(m.rootPosition.x, m.rootPosition.z, m.facing);
      }
    }
    if (this.ballMarkerRing) {
      const bp = this.tacticsBall?.mesh?.position;
      const bx = bp ? bp.x : this.ballWorldPos.x;
      const by = bp ? bp.y : (this.tacticsBall?.radius ?? Config.ball.radius);
      const bz = bp ? bp.z : this.ballWorldPos.z;
      // When Ball Marker toggle is off, hide it on turf (y <= 0.35m) while always keeping it visible when airborne!
      const isAirborne = this.tacticsBall?.mode === 'free' && by > 0.35;
      const showBall = Boolean(this.isActive && (this.showBallMarker || isAirborne));
      this.ballMarkerRing.setVisible(showBall);
      if (showBall) {
        this.ballMarkerRing.update(bx, by, bz, this.tacticsBall?.radius ?? Config.ball.radius);
      }
    }
    if (this.ballLandingMarker) {
      const enabled = Config.visual?.ballLandingMarker !== 'off';
      const r = this.tacticsBall?.radius ?? Config.ball.radius;
      const isFree = this.isActive && enabled && this.tacticsBall?.mode === 'free';
      const fp = isFree ? this.tacticsBall.freePosition : null;
      const fv = isFree ? this.tacticsBall.freeVelocity : null;
      const isAirborneArc = Boolean(isFree && fp && fv && (fp.y > r + 0.05 || fv.y > 0.2));
      if (!isAirborneArc) {
        this._landingMarkerArcActive = false;
        this.ballLandingMarker.setVisible(false);
      } else {
        const bounce = estimateAirborneFirstBounce(fp, fv, { ballRadius: r, ballSpin: this.tacticsBall.freeSpin || 0 });
        if (bounce && bounce.flightTime > 1.0) {
          this._landingMarkerArcActive = true;
        }
        if (this._landingMarkerArcActive && bounce) {
          this.ballLandingMarker.setPosition(bounce.x, bounce.z, bounce.arrivalHeading);
          this.ballLandingMarker.setVisible(true);
        } else {
          this.ballLandingMarker.setVisible(false);
        }
      }
    }
  }

  #syncBallFreeStationary() {
    if (this.tacticsBall) {
      this.tacticsBall.launchFree(
        { x: this.ballWorldPos.x, y: this.tacticsBall.radius, z: this.ballWorldPos.z },
        { x: 0, y: 0, z: 0 },
        { bounceAtBounds: !this.matchRulesEnabled, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
      );
      this.tacticsBall.setEnabled(this.isActive);
    }
    this.#updateGroundMarkers();
  }

  #launchVirtualPass(startX, startZ, destX, destZ, passingTeam, kickerActor = null) {
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    const goalHalfW = (Config.goals?.innerWidth ?? 7.32) * 0.5;
    const goalDepth = Config.goals?.depth ?? 2.0;
    const sx = Math.max(-halfL - goalDepth, Math.min(halfL + goalDepth, startX));
    const sz = Math.max(-halfW, Math.min(halfW, startZ));
    const ez = Math.max(-halfW, Math.min(halfW, destZ));
    const maxDestX = Math.abs(ez) <= goalHalfW ? (halfL + goalDepth) : halfL;
    const ex = Math.max(-maxDestX, Math.min(maxDestX, destX));
    const dx = ex - sx;
    const dz = ez - sz;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.75) {
      this.#setBallFreeAt(ex, ez);
      return;
    }

    const released = this.#releaseCurrentCarrierToFree();
    const passer = kickerActor || released;
    if (passer) {
      passer.mannequin.heading = Math.atan2(dx, dz);
      passer.mannequin.update(0);
    }

    this.possessionTeam = passingTeam || this.possessionTeam;
    this.ballWorldPos.x = sx;
    this.ballWorldPos.z = sz;

    // Ground rolling velocity sized so the ball reaches the double-clicked destination smoothly
    const aRoll = Math.max(0.5, Config.ball?.freePhysics?.rollingFriction ?? 8.0);
    const speed = Math.max(6.5, Math.min(26.0, Math.sqrt(2 * aRoll * dist)));
    const vx = (dx / dist) * speed;
    const vz = (dz / dist) * speed;

    if (this.tacticsBall) {
      this.tacticsBall.launchFree(
        { x: sx, y: this.tacticsBall.radius, z: sz },
        { x: vx, y: 0, z: vz },
        { bounceAtBounds: !this.matchRulesEnabled, hasGoals: true, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
      );
      this.tacticsBall.lastKickerId = passer?.mannequin.spawnConfig?.id || null;
      this.tacticsBall.kickIgnoreTimer = 0.38;
      this.tacticsBall.setEnabled(this.isActive);
    }

    if (this.soundEngine) {
      this.soundEngine.emit({
        type: SOUND_EVENTS.BALL_KICK,
        action: 'pass',
        kickType: 'pass',
        energy: Math.max(0.18, Math.min(0.85, speed / 22.0)),
        position: { x: sx, y: this.tacticsBall?.radius ?? 0.11, z: sz }
      });
    }

    this.passTrajectory = { startX: sx, startZ: sz, endX: ex, endZ: ez };
    this.#updatePassTrajectoryVisual();
    this.syncUI();
  }

  #updatePassTrajectoryVisual() {
    if (!this.passLineMesh || !this.passLinePositions) return;
    const show = this.isActive && Boolean(this.passTrajectory);
    this.passLineMesh.visible = show;
    if (!show) return;

    const lineY = 0.065;
    this.passLinePositions[0] = this.passTrajectory.startX;
    this.passLinePositions[1] = lineY;
    this.passLinePositions[2] = this.passTrajectory.startZ;
    this.passLinePositions[3] = this.passTrajectory.endX;
    this.passLinePositions[4] = lineY;
    this.passLinePositions[5] = this.passTrajectory.endZ;
    this.passLineMesh.geometry.getAttribute('position').needsUpdate = true;
    this.passLineMesh.computeLineDistances();
  }

  #updateTargetVisuals() {
    if (!this.targetVisualsGroup) return;
    this.targetVisualsGroup.visible = this.isActive && this.showTargetLines;
    if (!this.targetVisualsGroup.visible) return;

    const offsets = { A: 0, B: 0 };
    const lineY = 0.05;

    this.actors.forEach((actor, idx) => {
      const mode = this.teamGamerModes[actor.teamId];
      const isGamerControlled =
        actor === this.ballCarrierActor ||
        ((mode === 'cpu' || mode === 'human') && actor === this.teamActiveActors[actor.teamId]);
      const buf = this.teamLineBuffers[actor.teamId];
      if (buf) {
        const o = offsets[actor.teamId];
        const rp = actor.mannequin.rootPosition;
        const tp = isGamerControlled ? rp : actor.agent.targetWorld;
        buf.positions[o]     = rp.x;
        buf.positions[o + 1] = lineY;
        buf.positions[o + 2] = rp.z;
        buf.positions[o + 3] = tp.x;
        buf.positions[o + 4] = lineY;
        buf.positions[o + 5] = tp.z;
        offsets[actor.teamId] = o + 6;
      }

      const marker = this.targetMarkers[idx];
      if (marker) {
        marker.visible = !isGamerControlled;
        if (!isGamerControlled) {
          marker.position.set(actor.agent.targetWorld.x, 0.025, actor.agent.targetWorld.z);
        }
      }
    });

    for (const buf of Object.values(this.teamLineBuffers)) {
      buf.attr.needsUpdate = true;
    }
  }

  #updateOverheadBadges() {
    if (!this.overlayRoot) return;
    const show = this.isActive && this.showBadges;
    this.overlayRoot.classList.toggle('hidden', !show);
    if (!show) return;

    for (const actor of this.actors) {
      const rp = actor.mannequin.rootPosition;
      const pt = this.sceneRenderer.projectWorldToViewport({
        x: rp.x,
        y: actor.mannequin.dimensions.totalHeight + 0.42,
        z: rp.z
      });
      actor.badgeEl.classList.toggle('hidden', !pt.visible);
      if (pt.visible) {
        actor.badgeEl.style.left = `${pt.x.toFixed(1)}px`;
        actor.badgeEl.style.top = `${pt.y.toFixed(1)}px`;
      }
    }

    for (const off of this.officialActors) {
      if (!off.badgeEl) continue;
      if (!this.officialsEnabled) {
        off.badgeEl.classList.add('hidden');
        continue;
      }
      const rp = off.mannequin.rootPosition;
      const pt = this.sceneRenderer.projectWorldToViewport({
        x: rp.x,
        y: off.mannequin.dimensions.totalHeight + 0.42,
        z: rp.z
      });
      off.badgeEl.classList.toggle('hidden', !pt.visible);
      if (pt.visible) {
        off.badgeEl.style.left = `${pt.x.toFixed(1)}px`;
        off.badgeEl.style.top = `${pt.y.toFixed(1)}px`;
      }
    }
  }

  #updateHumanFloatingMeters() {
    if (!this.humanHudRoot) return;
    const anyGamer = this.teamGamerModes.A !== 'off' || this.teamGamerModes.B !== 'off';
    const showRoot = this.isActive && (anyGamer || this.matchRulesEnabled);
    this.humanHudRoot.classList.toggle('hidden', !showRoot);
    if (!showRoot) return;

    if (this.matchBannerEl) {
      this.matchBannerEl.classList.toggle('hidden', !this.matchRulesEnabled);
      if (this.matchRulesEnabled) {
        this.matchBannerEl.textContent = this.formatMatchBanner();
      }
    }

    const staminaPos = Config.hud?.staminaBarPosition || 'bottom';
    const powerPos = Config.hud?.powerBarPosition || 'above';

    for (const teamId of ['A', 'B']) {
      const meter = this.humanFloatingMeters[teamId];
      if (!meter) continue;
      const mode = this.teamGamerModes[teamId];
      const actor = mode !== 'off' ? this.teamActiveActors[teamId] : null;
      if (!actor) {
        meter.bottomBox.classList.add('hidden');
        meter.aboveBox.classList.add('hidden');
        meter.belowBox.classList.add('hidden');
        continue;
      }

      const pc = actor.controller;
      const m = actor.mannequin;

      // 1. Update bottom header tag (Team A/B · CPU/HUM · ROLE)
      const modeTag = mode === 'cpu' ? `CPU ${this.teamCpuSkills[teamId]}★` : 'HUM';
      meter.teamLabel.textContent = `TEAM ${teamId} · ${modeTag} · ${actor.role?.code || '-'}`;

      // 2. Stamina bar
      const stamPct = Math.round(pc.stamina * 100);
      meter.staminaBar.titleEl.textContent = pc.isExhausted ? 'STAMINA (!)' : 'STAMINA';
      meter.staminaBar.valueEl.textContent = `${stamPct}%`;
      meter.staminaBar.fill.style.width = `${stamPct}%`;
      meter.staminaBar.fill.className = pc.isExhausted
        ? 'h-full rounded-full bg-rose-500'
        : pc.stamina < 0.35
          ? 'h-full rounded-full bg-amber-400'
          : 'h-full rounded-full bg-emerald-500';

      // 3. Kick Power bar
      const isCharging = Boolean(pc.chargeAction);
      const powPct = Math.round(pc.chargeLevel * 100);
      if (powerPos !== 'bottom') {
        meter.powerBar.wrap.classList.toggle('hidden', !isCharging);
        meter.powerBar.wrap.classList.remove('opacity-45');
      } else {
        meter.powerBar.wrap.classList.remove('hidden');
        meter.powerBar.wrap.classList.toggle('opacity-45', !isCharging);
      }

      if (isCharging) {
        const isShoot = pc.chargeAction === 'shoot';
        meter.powerBar.titleEl.textContent = isShoot ? `SHOOT · ${pc.loftLabel}` : `PASS · ${pc.loftLabel}`;
        meter.powerBar.valueEl.textContent = `${powPct}%`;
        meter.powerBar.fill.style.width = `${powPct}%`;
        meter.powerBar.fill.className = isShoot
          ? 'h-full rounded-full bg-rose-500'
          : 'h-full rounded-full bg-sky-400';
      } else {
        meter.powerBar.titleEl.textContent = 'KICK POWER';
        meter.powerBar.valueEl.textContent = '—';
        meter.powerBar.fill.style.width = '0%';
        meter.powerBar.fill.className = 'h-full rounded-full bg-slate-400';
      }

      // 4. Container visibility & world-to-viewport projections
      const anyBottom = !this.useCustomMatchHud && (staminaPos === 'bottom' || powerPos === 'bottom');
      meter.bottomBox.classList.toggle('hidden', !anyBottom);

      const anyAbove = staminaPos === 'above' || (powerPos === 'above' && isCharging);
      if (anyAbove) {
        const yOffset = this.showBadges ? (m.dimensions.totalHeight + 0.82) : (m.dimensions.totalHeight + 0.36);
        const pt = this.sceneRenderer.projectWorldToViewport({
          x: m.rootPosition.x,
          y: yOffset,
          z: m.rootPosition.z
        });
        meter.aboveBox.classList.toggle('hidden', !pt.visible);
        if (pt.visible) {
          meter.aboveBox.style.left = `${pt.x.toFixed(1)}px`;
          meter.aboveBox.style.top = `${pt.y.toFixed(1)}px`;
        }
      } else {
        meter.aboveBox.classList.add('hidden');
      }

      const anyBelow = staminaPos === 'below' || (powerPos === 'below' && isCharging);
      if (anyBelow) {
        const pt = this.sceneRenderer.projectWorldToViewport({
          x: m.rootPosition.x,
          y: 0.0,
          z: m.rootPosition.z
        });
        meter.belowBox.classList.toggle('hidden', !pt.visible);
        if (pt.visible) {
          meter.belowBox.style.left = `${pt.x.toFixed(1)}px`;
          meter.belowBox.style.top = `${pt.y.toFixed(1)}px`;
        }
      } else {
        meter.belowBox.classList.add('hidden');
      }
    }

    if (this.useCustomMatchHud) {
      this.onUpdateCustomHud();
    }
  }

  // ---------------------------------------------------------------------------
  // Left Sidebar UI & Interactive 2D Formation Mini-Pitch
  // ---------------------------------------------------------------------------

  #buildControls(container) {
    // 1. Formation Selectors (independent per team: Blue & Red)
    const formSec = createControlSection('Formations');
    const formations = listFormations();

    [
      { teamId: 'A', label: 'Team A (Blue →)', dotClass: 'bg-blue-600' },
      { teamId: 'B', label: 'Team B (Red ←)',  dotClass: 'bg-red-600' }
    ].forEach((team) => {
      const row = document.createElement('div');
      row.className = 'space-y-1';

      const lblWrap = document.createElement('div');
      lblWrap.className = 'flex items-center gap-1.5 text-xs text-slate-600';
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full ${team.dotClass} shrink-0`;
      const lbl = document.createElement('span');
      lbl.textContent = team.label;
      lblWrap.appendChild(dot);
      lblWrap.appendChild(lbl);

      const group = document.createElement('div');
      group.className = 'flex flex-wrap gap-1';
      formations.forEach((form) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = form.label;
        btn.title = form.description;
        btn.addEventListener('click', () => {
          if (this.teamFormations[team.teamId] === form.id) return;
          this.teamFormations[team.teamId] = form.id;
          this.#applyTeamFormationLive(team.teamId);
        });
        group.appendChild(btn);
        this.formationButtons[team.teamId][form.id] = btn;
      });

      row.appendChild(lblWrap);
      row.appendChild(group);
      formSec.appendChild(row);
    });
    container.appendChild(formSec);

    // 1b. Per-Team Gamer Mode Selector (Off / CPU / Human) + CPU Skill (1-5★) / Human Controls
    const gamerSec = createControlSection('Team Gamers');
    [
      { teamId: 'A', label: 'Team A', dotClass: 'bg-blue-600' },
      { teamId: 'B', label: 'Team B', dotClass: 'bg-red-600' }
    ].forEach((team) => {
      const wrap = document.createElement('div');
      wrap.className = 'space-y-1.5';

      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2';

      const lblWrap = document.createElement('div');
      lblWrap.className = 'flex items-center gap-1.5 text-xs text-slate-600';
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full ${team.dotClass} shrink-0`;
      const lbl = document.createElement('span');
      lbl.textContent = team.label;
      lblWrap.appendChild(dot);
      lblWrap.appendChild(lbl);

      const group = document.createElement('div');
      group.className = 'flex gap-1';
      [
        { key: 'off',   label: 'Off',   title: 'No active gamer (manual clicks only)' },
        { key: 'cpu',   label: 'CPU',   title: 'Enable cpu-gamer (HOLD / PRESS)' },
        { key: 'human', label: 'Human', title: 'Control this team as human-gamer (exclusive input mode)' }
      ].forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opt.label;
        btn.title = opt.title;
        btn.addEventListener('click', () => {
          if (this.teamGamerModes[team.teamId] === opt.key) return;
          this.teamGamerModes[team.teamId] = opt.key;
          if (opt.key === 'cpu') {
            this.cpuGamers[team.teamId].setSkill(this.teamCpuSkills[team.teamId]);
            this.cpuGamers[team.teamId].setPassBiases(this.teamCpuPassBiases[team.teamId]);
            this.cpuGamers[team.teamId].reset(team.teamId === this.possessionTeam);
            const nextAct = this.#pickInitialCpuActor(team.teamId);
            this.#setTeamActiveActor(team.teamId, nextAct);
            if (nextAct) {
              const s = nextAct.controller.stamina;
              nextAct.controller.reset();
              nextAct.controller.stamina = s;
            }
          } else if (opt.key === 'human') {
            this.#ensureExclusiveHumanInputMode(team.teamId);
            this.teamHumanState[team.teamId] = this.#createHumanTeamState();
            const nextAct = this.#pickInitialCpuActor(team.teamId);
            this.#setTeamActiveActor(team.teamId, nextAct);
            if (nextAct) {
              const s = nextAct.controller.stamina;
              nextAct.controller.reset();
              nextAct.controller.stamina = s;
            }
          } else {
            this.#setTeamActiveActor(team.teamId, null);
          }
          this.#syncHumanInputProviders();
          this.#updateGroundMarkers();
          this.#updateTargetVisuals();
          this.#updateHumanFloatingMeters();
          this.syncUI();
        });
        group.appendChild(btn);
        this.gamerModeButtons[team.teamId][opt.key] = btn;
      });

      row.appendChild(lblWrap);
      row.appendChild(group);
      wrap.appendChild(row);

      // Compact CPU settings block (visible only when CPU is active for this team):
      //   - 1★..5★ CPU Level
      //   - Two pass-style bias sliders (Low Pass Bias & High Pass Bias; lowering both favors Evade)
      const cpuBlock = document.createElement('div');
      cpuBlock.className = 'space-y-1 pl-3.5 hidden';

      const skillRow = document.createElement('div');
      skillRow.className = 'flex items-center justify-between gap-2';
      const skillLbl = document.createElement('span');
      skillLbl.className = 'text-[10px] text-slate-500';
      skillLbl.textContent = 'CPU Level';
      const skillGroup = document.createElement('div');
      skillGroup.className = 'flex gap-0.5';
      for (let s = 1; s <= 5; s++) {
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.textContent = `${s}★`;
        sBtn.addEventListener('click', () => {
          this.teamCpuSkills[team.teamId] = s;
          this.cpuGamers[team.teamId].setSkill(s);
          this.syncUI();
        });
        skillGroup.appendChild(sBtn);
        this.cpuSkillButtons[team.teamId][s] = sBtn;
      }
      skillRow.appendChild(skillLbl);
      skillRow.appendChild(skillGroup);
      cpuBlock.appendChild(skillRow);

      [
        { key: 'low',  label: 'Low Pass',  title: 'Bonus/malus on low ground pass score (lowering both favors Evade)' },
        { key: 'high', label: 'High Pass', title: 'Bonus/malus on high lofted pass score (lowering both favors Evade)' }
      ].forEach((biasCfg) => {
        const bRow = document.createElement('div');
        bRow.className = 'flex items-center justify-between gap-1.5 min-w-0';
        bRow.title = biasCfg.title;

        const bLbl = document.createElement('span');
        bLbl.className = 'text-[10px] text-slate-500 w-12 shrink-0';
        bLbl.textContent = biasCfg.label;

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '-0.50';
        slider.max = '0.30';
        slider.step = '0.05';
        slider.value = String(this.teamCpuPassBiases[team.teamId][biasCfg.key]);
        slider.className = 'flex-1 min-w-0 w-full h-1.5 accent-slate-800 cursor-pointer';

        const valEl = document.createElement('span');
        valEl.className = 'text-[10px] font-mono text-slate-600 w-8 text-right shrink-0';

        slider.addEventListener('input', () => {
          const v = Math.round(Number(slider.value) * 100) / 100;
          this.teamCpuPassBiases[team.teamId][biasCfg.key] = v;
          this.cpuGamers[team.teamId].setPassBiases(this.teamCpuPassBiases[team.teamId]);
          valEl.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
        });

        bRow.appendChild(bLbl);
        bRow.appendChild(slider);
        bRow.appendChild(valEl);
        cpuBlock.appendChild(bRow);
        this.cpuBiasControls[team.teamId][biasCfg.key] = { slider, valEl };
      });

      wrap.appendChild(cpuBlock);
      this.cpuSkillRows[team.teamId] = cpuBlock;

      // Reused Human Controls widget (visible only when Human is active for this team)
      const humanWrap = document.createElement('div');
      humanWrap.className = 'pl-2 pt-0.5 hidden';
      const ctrlWidget = buildHumanControlsWidget({
        compact: true,
        showHint: false,
        onSelectMode: (inputMode) => {
          const other = this.#getOtherTeamId(team.teamId);
          if (this.teamGamerModes[other] === 'human' && this.teamHumanInputModes[other] === inputMode) {
            return;
          }
          this.teamHumanInputModes[team.teamId] = inputMode;
          this.#syncHumanInputProviders();
          this.syncUI();
        }
      });
      humanWrap.appendChild(ctrlWidget.element);
      wrap.appendChild(humanWrap);
      this.humanControlsWraps[team.teamId] = humanWrap;
      this.humanControlsWidgets[team.teamId] = ctrlWidget;

      gamerSec.appendChild(wrap);
    });
    container.appendChild(gamerSec);

    // 2. Binary Ball Possession Toggle
    const possSec = createControlSection('Team Possession');
    const possRow = document.createElement('div');
    possRow.className = 'flex gap-1';

    [
      { key: 'A', label: 'Team A (Blue →)' },
      { key: 'B', label: 'Team B (Red ←)' }
    ].forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.ballCarrierActor && this.ballCarrierActor.teamId !== opt.key) {
          this.#releaseCurrentCarrierToFree();
          this.#syncBallFreeStationary();
        }
        this.possessionTeam = opt.key;
        this.syncUI();
      });
      possRow.appendChild(btn);
      this.possessionButtons[opt.key] = btn;
    });
    possSec.appendChild(possRow);
    container.appendChild(possSec);

    // 3. Interactive Formation Mini-Pitch
    const diagSec = createControlSection('Pitch Diagram (Click / 2×Click Pass)');

    const phaseRow = document.createElement('div');
    phaseRow.className = 'flex items-center justify-between gap-1 text-[10px] text-slate-500';
    this.miniPhaseLabelEl = document.createElement('span');
    this.miniPhaseLabelEl.className = 'font-medium';

    const centerBallBtn = document.createElement('button');
    centerBallBtn.type = 'button';
    centerBallBtn.textContent = 'Center Ball';
    centerBallBtn.className = 'px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 transition cursor-pointer';
    centerBallBtn.addEventListener('click', () => {
      this.#setBallFreeAt(0, 0);
    });

    phaseRow.appendChild(this.miniPhaseLabelEl);
    phaseRow.appendChild(centerBallBtn);
    diagSec.appendChild(phaseRow);

    this.miniSvg = this.#createMiniPitchSvg();
    diagSec.appendChild(this.miniSvg);
    this.#rebuildMiniPitchRoles();

    this.miniHoverInfoEl = document.createElement('div');
    this.miniHoverInfoEl.className = 'text-[10px] leading-snug text-slate-500 min-h-[26px]';
    this.miniHoverInfoEl.textContent = 'Click player: give ball · Click turf: free ball · Double-click: virtual pass.';
    diagSec.appendChild(this.miniHoverInfoEl);

    container.appendChild(diagSec);

    // 4. Physical + Sport Randomize / Uniform across all 22 players (team kits stay fixed Blue/Red/GK)
    const { section: physSportSec } = buildRandomizeUniformSection('Physical + Sport', {
      onRandomize: () => this.#randomizePhysicalSport(),
      onUniform: () => this.#applyUniformPhysicalSport()
    });
    container.appendChild(physSportSec);

    // 5. Overlays & Readout
    const viewSec = createControlSection('3D Overlays & Status');
    const toggleRow = document.createElement('div');
    toggleRow.className = 'grid grid-cols-2 gap-1';

    [
      {
        key: 'matchRules',
        label: 'Match Rules',
        get: () => this.matchRulesEnabled,
        toggle: () => {
          this.matchRulesEnabled = !this.matchRulesEnabled;
          this.capabilities.matchRules = this.matchRulesEnabled;
          this.matchRules.reset({ fieldLength: this.fieldLength, fieldWidth: this.fieldWidth });
          if (this.tacticsBall) {
            this.tacticsBall.bounceAtFieldBounds = !this.matchRulesEnabled;
          }
          this.onCapabilitiesChange?.();
        }
      },
      {
        key: 'officials',
        label: 'Officials',
        get: () => this.officialsEnabled,
        toggle: () => {
          this.officialsEnabled = !this.officialsEnabled;
          for (const off of this.officialActors) {
            off.mannequin.setVisible(this.isActive && this.officialsEnabled);
          }
          if (this.officialsEnabled) {
            this.#resetOfficials();
          }
        }
      },
      { key: 'lines',      label: 'Target Lines', get: () => this.showTargetLines, toggle: () => { this.showTargetLines = !this.showTargetLines; } },
      { key: 'badges',     label: 'Role · State', get: () => this.showBadges,      toggle: () => { this.showBadges = !this.showBadges; } },
      { key: 'ballMarker', label: 'Ball Marker',  get: () => this.showBallMarker,  toggle: () => { this.showBallMarker = !this.showBallMarker; } }
    ].forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        item.toggle();
        this.#updateGroundMarkers();
        this.#updateTargetVisuals();
        this.#updateOverheadBadges();
        this.#updateHumanFloatingMeters();
        this.syncUI();
      });
      toggleRow.appendChild(btn);
      this.overlayToggleButtons[item.key] = { btn, get: item.get };
    });
    viewSec.appendChild(toggleRow);

    this.statusReadoutEl = document.createElement('div');
    this.statusReadoutEl.className = 'text-[10px] leading-relaxed text-slate-600 font-mono whitespace-pre-line pt-0.5';
    viewSec.appendChild(this.statusReadoutEl);
    container.appendChild(viewSec);
  }

  #randomizePhysicalSport() {
    this.isRandomized = true;
    for (const actor of this.actors) {
      const profile = buildRandomMannequinProfile({ physical: true, sport: true, kit: false });
      actor.mannequin.syncAestheticsFrom(profile, { physical: true, sport: true, kit: false });
    }
    this.#updateOverheadBadges();
  }

  #applyUniformPhysicalSport() {
    this.isRandomized = false;
    for (const actor of this.actors) {
      actor.mannequin.syncAestheticsFrom(this.primaryMannequin, { physical: true, sport: true, kit: false });
    }
    this.#updateOverheadBadges();
  }

  #normToMiniXY(u, v) {
    const innerW = TACTICS_MINI_W - TACTICS_MINI_PAD * 2;
    const innerH = TACTICS_MINI_H - TACTICS_MINI_PAD * 2;
    return {
      x: TACTICS_MINI_PAD + (u * 0.5 + 0.5) * innerW,
      y: TACTICS_MINI_PAD + (v * 0.5 + 0.5) * innerH
    };
  }

  #eventToPitchWorld(evt) {
    const rect = this.miniSvg.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, z: 0 };
    const innerW = TACTICS_MINI_W - TACTICS_MINI_PAD * 2;
    const innerH = TACTICS_MINI_H - TACTICS_MINI_PAD * 2;
    const sx = ((evt.clientX - rect.left) / rect.width) * TACTICS_MINI_W;
    const sy = ((evt.clientY - rect.top) / rect.height) * TACTICS_MINI_H;
    const rawU = ((sx - TACTICS_MINI_PAD) / innerW) * 2 - 1;
    const v = Math.max(-1, Math.min(1, ((sy - TACTICS_MINI_PAD) / innerH) * 2 - 1));
    const goalHalfV = ((Config.goals?.innerWidth ?? 7.32) * 0.5) / (this.fieldWidth * 0.5);
    const maxU = Math.abs(v) <= goalHalfV ? (1 + (Config.goals?.depth ?? 2.0) / (this.fieldLength * 0.5)) : 1;
    const u = Math.max(-maxU, Math.min(maxU, rawU));
    return {
      x: u * this.fieldLength * 0.5,
      z: v * this.fieldWidth * 0.5
    };
  }

  #createMiniPitchSvg() {
    const svg = makeTacticsSvgEl('svg', {
      viewBox: `0 0 ${TACTICS_MINI_W} ${TACTICS_MINI_H}`,
      class: 'w-full h-auto rounded-md border border-emerald-700/60 bg-emerald-600 select-none cursor-crosshair touch-none shadow-inner'
    });

    const innerW = TACTICS_MINI_W - TACTICS_MINI_PAD * 2;
    const innerH = TACTICS_MINI_H - TACTICS_MINI_PAD * 2;

    // Pitch outer border & flank guides
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: TACTICS_MINI_PAD, width: innerW, height: innerH,
      fill: '#3f964d', stroke: '#f1f5f9', 'stroke-width': 1.2
    }));
    const flankYTop = TACTICS_MINI_PAD + innerH / 3;
    const flankYBot = TACTICS_MINI_PAD + (innerH * 2) / 3;
    [flankYTop, flankYBot].forEach((fy) => {
      svg.appendChild(makeTacticsSvgEl('line', {
        x1: TACTICS_MINI_PAD, y1: fy.toFixed(1), x2: TACTICS_MINI_W - TACTICS_MINI_PAD, y2: fy.toFixed(1),
        stroke: '#d1fae5', 'stroke-width': 0.7, 'stroke-dasharray': '3 3', opacity: 0.45
      }));
    });
    svg.appendChild(makeTacticsSvgEl('line', {
      x1: TACTICS_MINI_W * 0.5, y1: TACTICS_MINI_PAD, x2: TACTICS_MINI_W * 0.5, y2: TACTICS_MINI_H - TACTICS_MINI_PAD,
      stroke: '#f1f5f9', 'stroke-width': 1
    }));
    svg.appendChild(makeTacticsSvgEl('circle', {
      cx: TACTICS_MINI_W * 0.5, cy: TACTICS_MINI_H * 0.5, r: (9.15 / this.fieldWidth) * innerH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 1
    }));

    const penW = (16.5 / this.fieldLength) * innerW;
    const penH = (40.32 / this.fieldWidth) * innerH;
    const boxW = (5.5 / this.fieldLength) * innerW;
    const boxH = (18.32 / this.fieldWidth) * innerH;

    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: (TACTICS_MINI_H - penH) * 0.5, width: penW, height: penH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: (TACTICS_MINI_H - boxH) * 0.5, width: boxW, height: boxH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_W - TACTICS_MINI_PAD - penW, y: (TACTICS_MINI_H - penH) * 0.5, width: penW, height: penH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_W - TACTICS_MINI_PAD - boxW, y: (TACTICS_MINI_H - boxH) * 0.5, width: boxW, height: boxH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));

    // Regulation goal boxes on both ends (red net tint, clickable for passes into goal!)
    const goalW = Math.max(4.5, ((Config.goals?.depth ?? 2.0) / this.fieldLength) * innerW);
    const goalH = ((Config.goals?.innerWidth ?? 7.32) / this.fieldWidth) * innerH;
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD - goalW, y: (TACTICS_MINI_H - goalH) * 0.5, width: goalW, height: goalH,
      fill: 'rgba(220, 38, 38, 0.35)', stroke: '#ffffff', 'stroke-width': 1.0
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_W - TACTICS_MINI_PAD, y: (TACTICS_MINI_H - goalH) * 0.5, width: goalW, height: goalH,
      fill: 'rgba(220, 38, 38, 0.35)', stroke: '#ffffff', 'stroke-width': 1.0
    }));

    // Layers: corridors -> dashed pass line -> Red dots -> Blue dots -> Ball marker
    svg.appendChild(makeTacticsSvgEl('g', { id: 'mini-corridors-layer' }));

    this.miniPassLineEl = makeTacticsSvgEl('line', {
      stroke: '#e2e8f0',
      'stroke-width': 1.2,
      'stroke-dasharray': '3 2.2',
      opacity: 0.9,
      display: 'none',
      'pointer-events': 'none'
    });
    svg.appendChild(this.miniPassLineEl);

    svg.appendChild(makeTacticsSvgEl('g', { id: 'mini-red-layer' }));
    svg.appendChild(makeTacticsSvgEl('g', { id: 'mini-blue-layer' }));

    const ballG = makeTacticsSvgEl('g', { 'pointer-events': 'none' });
    this.miniBallHaloEl = makeTacticsSvgEl('circle', {
      r: 6.2, fill: 'none', stroke: '#3b82f6', 'stroke-width': 2.0, opacity: 0.95
    });
    ballG.appendChild(makeTacticsSvgEl('circle', {
      r: 7.2, fill: 'none', stroke: '#ffffff', 'stroke-width': 0.9, opacity: 0.9
    }));
    ballG.appendChild(this.miniBallHaloEl);
    ballG.appendChild(makeTacticsSvgEl('circle', {
      r: 3.1, fill: '#ffffff', stroke: '#0f172a', 'stroke-width': 1.1
    }));
    svg.appendChild(ballG);
    this.miniBallGroup = ballG;

    // Click / drag on turf + double-click virtual pass (preserving pre-first-click origin)
    let dragging = false;
    svg.addEventListener('pointerdown', (evt) => {
      if (evt.button !== 0) return;
      const now = performance.now();
      const pt = this.#eventToPitchWorld(evt);
      const prev = this._lastClickMeta;
      const isDoubleClick =
        prev &&
        (now - prev.time) < 360 &&
        Math.hypot(evt.clientX - prev.clientX, evt.clientY - prev.clientY) < 12;

      if (isDoubleClick) {
        this._lastClickMeta = null;
        this.#launchVirtualPass(
          prev.prevBallX,
          prev.prevBallZ,
          pt.x,
          pt.z,
          prev.prevPossTeam,
          prev.prevCarrier
        );
        return;
      }

      this._lastClickMeta = {
        time: now,
        clientX: evt.clientX,
        clientY: evt.clientY,
        prevBallX: this.ballWorldPos.x,
        prevBallZ: this.ballWorldPos.z,
        prevPossTeam: this.possessionTeam,
        prevCarrier: this.ballCarrierActor
      };
      dragging = true;
      svg.setPointerCapture?.(evt.pointerId);
      this.#setBallFreeAt(pt.x, pt.z);
    });

    svg.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      const pt = this.#eventToPitchWorld(evt);
      this.#setBallFreeAt(pt.x, pt.z);
    });

    const endDrag = (evt) => {
      if (!dragging) return;
      dragging = false;
      svg.releasePointerCapture?.(evt.pointerId);
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);

    return svg;
  }

  #onMiniPlayerPointerDown(evt, teamId, slotIdx) {
    if (evt.button !== 0) return;
    evt.stopPropagation();

    const actor = this.actors.find((a) => a.teamId === teamId && a.slotIdx === slotIdx);
    if (!actor) return;

    const now = performance.now();
    const prev = this._lastClickMeta;
    const isDoubleClick =
      prev &&
      (now - prev.time) < 360 &&
      Math.hypot(evt.clientX - prev.clientX, evt.clientY - prev.clientY) < 12;

    if (isDoubleClick) {
      this._lastClickMeta = null;
      this.#launchVirtualPass(
        prev.prevBallX,
        prev.prevBallZ,
        actor.mannequin.rootPosition.x,
        actor.mannequin.rootPosition.z,
        prev.prevPossTeam,
        prev.prevCarrier
      );
      return;
    }

    this._lastClickMeta = {
      time: now,
      clientX: evt.clientX,
      clientY: evt.clientY,
      prevBallX: this.ballWorldPos.x,
      prevBallZ: this.ballWorldPos.z,
      prevPossTeam: this.possessionTeam,
      prevCarrier: this.ballCarrierActor
    };
    this.#assignBallCarrier(actor);
  }

  #rebuildMiniPitchRoles() {
    if (!this.miniSvg) return;
    const corridorsLayer = this.miniSvg.querySelector('#mini-corridors-layer');
    const redLayer = this.miniSvg.querySelector('#mini-red-layer');
    const blueLayer = this.miniSvg.querySelector('#mini-blue-layer');
    if (!corridorsLayer || !redLayer || !blueLayer) return;

    corridorsLayer.innerHTML = '';
    redLayer.innerHTML = '';
    blueLayer.innerHTML = '';
    this.miniCorridorEls.clear();
    this.miniBlueDots = [];
    this.miniRedDots = [];

    // Red team (Team B): lighter clickable markers, no role labels, no hover corridor
    const formB = getFormation(this.teamFormations.B);
    formB.roles.forEach((_role, slotIdx) => {
      const g = makeTacticsSvgEl('g', { class: 'cursor-pointer' });
      const dot = makeTacticsSvgEl('circle', {
        r: 4.9,
        fill: '#f87171',
        'fill-opacity': 0.80,
        stroke: '#fee2e2',
        'stroke-width': 0.9
      });
      g.appendChild(dot);
      g.addEventListener('pointerdown', (evt) => this.#onMiniPlayerPointerDown(evt, 'B', slotIdx));
      redLayer.appendChild(g);
      this.miniRedDots.push({ g, dot, slotIdx });
    });

    // Blue team (Team A): role-labeled markers + uniform-color hover corridors
    const formA = getFormation(this.teamFormations.A);
    formA.roles.forEach((role, slotIdx) => {
      const pMin = this.#normToMiniXY(role.corridor.uMin, role.corridor.vMin);
      const pMax = this.#normToMiniXY(role.corridor.uMax, role.corridor.vMax);

      const rect = makeTacticsSvgEl('rect', {
        x: pMin.x.toFixed(1),
        y: pMin.y.toFixed(1),
        width: Math.max(2, pMax.x - pMin.x).toFixed(1),
        height: Math.max(2, pMax.y - pMin.y).toFixed(1),
        rx: 2,
        fill: TACTICS_CORRIDOR_COLOR,
        'fill-opacity': 0.28,
        stroke: '#ffffff',
        'stroke-opacity': 0.92,
        'stroke-width': 1.25,
        'stroke-dasharray': '3 2',
        display: 'none',
        'pointer-events': 'none'
      });
      corridorsLayer.appendChild(rect);
      this.miniCorridorEls.set(role.code, rect);

      const g = makeTacticsSvgEl('g', { class: 'cursor-pointer' });
      const dot = makeTacticsSvgEl('circle', {
        r: 6.4,
        fill: role.line === 'gk' ? '#eab308' : '#1d4ed8',
        stroke: '#ffffff',
        'stroke-width': 1.1
      });
      const text = makeTacticsSvgEl('text', {
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: role.line === 'gk' ? '#0f172a' : '#ffffff',
        'font-size': role.code.length > 2 ? '5.3' : '6.1',
        'font-weight': '700',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'pointer-events': 'none'
      });
      text.textContent = role.code;

      g.appendChild(dot);
      g.appendChild(text);
      g.addEventListener('pointerdown', (evt) => this.#onMiniPlayerPointerDown(evt, 'A', slotIdx));
      g.addEventListener('pointerenter', () => {
        this.hoveredRoleCode = role.code;
        this.#syncMiniPitch();
      });
      g.addEventListener('pointerleave', () => {
        if (this.hoveredRoleCode === role.code) {
          this.hoveredRoleCode = null;
          this.#syncMiniPitch();
        }
      });

      blueLayer.appendChild(g);
      this.miniBlueDots.push({ g, dot, role, slotIdx });
    });
  }

  #setBallFreeAt(x, z) {
    this.#releaseCurrentCarrierToFree();
    this.passTrajectory = null;
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    this.ballWorldPos.x = Math.max(-halfL, Math.min(halfL, x));
    this.ballWorldPos.z = Math.max(-halfW, Math.min(halfW, z));
    this.#syncBallFreeStationary();
    this.#updatePassTrajectoryVisual();
    this.#syncBallRingColor();
    this.#syncMiniPitch();
  }

  #syncMiniPitch() {
    if (!this.miniSvg) return;
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    const formA = getFormation(this.teamFormations.A);
    const teamAHasBall = this.possessionTeam === 'A';
    const ballNormA = {
      u: this.ballWorldPos.x / halfL,
      v: this.ballWorldPos.z / halfW
    };

    if (this.miniPhaseLabelEl) {
      this.miniPhaseLabelEl.textContent = teamAHasBall
        ? `Blue (${formA.label} →) · Possession`
        : `Blue (${formA.label} →) · Defending`;
      this.miniPhaseLabelEl.className = teamAHasBall
        ? 'font-semibold text-blue-700'
        : 'font-semibold text-amber-700';
    }

    // Update dashed pass line on 2D diagram
    if (this.miniPassLineEl) {
      if (this.passTrajectory) {
        const p0 = this.#normToMiniXY(this.passTrajectory.startX / halfL, this.passTrajectory.startZ / halfW);
        const p1 = this.#normToMiniXY(this.passTrajectory.endX / halfL, this.passTrajectory.endZ / halfW);
        this.miniPassLineEl.setAttribute('x1', p0.x.toFixed(1));
        this.miniPassLineEl.setAttribute('y1', p0.y.toFixed(1));
        this.miniPassLineEl.setAttribute('x2', p1.x.toFixed(1));
        this.miniPassLineEl.setAttribute('y2', p1.y.toFixed(1));
        this.miniPassLineEl.setAttribute('display', 'inline');
      } else {
        this.miniPassLineEl.setAttribute('display', 'none');
      }
    }

    // Update ball dot & possession ring color on mini-pitch
    if (this.miniBallHaloEl) {
      this.miniBallHaloEl.setAttribute('stroke', teamAHasBall ? '#2563eb' : '#ef4444');
    }
    if (this.miniBallGroup) {
      const bp = this.#normToMiniXY(ballNormA.u, ballNormA.v);
      this.miniBallGroup.setAttribute('transform', `translate(${bp.x.toFixed(1)}, ${bp.y.toFixed(1)})`);
    }

    // Position Blue & Red dots at live actor world locations (fallback to formation targets before spawn)
    this.miniBlueDots.forEach((item) => {
      const actor = this.actors.find((a) => a.teamId === 'A' && a.slotIdx === item.slotIdx);
      const u = actor
        ? actor.mannequin.rootPosition.x / halfL
        : evaluateRoleWorldTarget({
            role: item.role,
            teamSide: 1,
            hasTeamPossession: teamAHasBall,
            ballWorldPos: this.ballWorldPos,
            fieldLength: this.fieldLength,
            fieldWidth: this.fieldWidth
          }).x / halfL;
      const v = actor
        ? actor.mannequin.rootPosition.z / halfW
        : evaluateRoleWorldTarget({
            role: item.role,
            teamSide: 1,
            hasTeamPossession: teamAHasBall,
            ballWorldPos: this.ballWorldPos,
            fieldLength: this.fieldLength,
            fieldWidth: this.fieldWidth
          }).z / halfW;
      const pt = this.#normToMiniXY(u, v);
      item.g.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);

      const isCarrier = actor && actor === this.ballCarrierActor;
      item.dot.setAttribute('stroke', isCarrier ? '#fde047' : '#ffffff');
      item.dot.setAttribute('stroke-width', isCarrier ? '1.8' : '1.1');

      const rect = this.miniCorridorEls.get(item.role.code);
      if (rect) {
        rect.setAttribute('display', this.hoveredRoleCode === item.role.code ? 'inline' : 'none');
      }
    });

    const formB = getFormation(this.teamFormations.B);
    this.miniRedDots.forEach((item) => {
      const actor = this.actors.find((a) => a.teamId === 'B' && a.slotIdx === item.slotIdx);
      const roleB = formB.roles[item.slotIdx % formB.roles.length];
      let wx, wz;
      if (actor) {
        wx = actor.mannequin.rootPosition.x;
        wz = actor.mannequin.rootPosition.z;
      } else {
        const t = evaluateRoleWorldTarget({
          role: roleB,
          teamSide: -1,
          hasTeamPossession: !teamAHasBall,
          ballWorldPos: this.ballWorldPos,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        });
        wx = t.x;
        wz = t.z;
      }
      const pt = this.#normToMiniXY(wx / halfL, wz / halfW);
      item.g.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);

      const isCarrier = actor && actor === this.ballCarrierActor;
      item.dot.setAttribute('stroke', isCarrier ? '#fde047' : '#fee2e2');
      item.dot.setAttribute('stroke-width', isCarrier ? '1.8' : '0.9');
    });

    if (this.miniHoverInfoEl) {
      if (this.hoveredRoleCode) {
        const r = formA.roles.find((role) => role.code === this.hoveredRoleCode);
        if (r) {
          this.miniHoverInfoEl.textContent = `${r.code} (${r.name}) · corridor u[${r.corridor.uMin}, ${r.corridor.uMax}] v[${r.corridor.vMin}, ${r.corridor.vMax}]`;
        }
      } else {
        this.miniHoverInfoEl.textContent = 'Click player: give ball · Click turf: free ball · Double-click: virtual pass.';
      }
    }
  }

  syncUI() {
    for (const teamId of ['A', 'B']) {
      for (const [id, btn] of Object.entries(this.formationButtons[teamId])) {
        styleToggleButton(btn, id === this.teamFormations[teamId], 'px-1.5 py-0.5 text-[10px]');
      }
      for (const [mode, btn] of Object.entries(this.gamerModeButtons[teamId])) {
        styleToggleButton(btn, mode === this.teamGamerModes[teamId], 'px-1.5 py-0.5');
      }
      if (this.cpuSkillRows[teamId]) {
        this.cpuSkillRows[teamId].classList.toggle('hidden', this.teamGamerModes[teamId] !== 'cpu');
      }
      for (let s = 1; s <= 5; s++) {
        const sBtn = this.cpuSkillButtons[teamId][s];
        if (sBtn) {
          styleToggleButton(sBtn, s === this.teamCpuSkills[teamId], 'px-1.5 py-0.5 text-[10px]');
        }
      }
      for (const biasKey of ['low', 'high']) {
        const ctrl = this.cpuBiasControls[teamId]?.[biasKey];
        if (ctrl) {
          const v = this.teamCpuPassBiases[teamId][biasKey];
          ctrl.slider.value = String(v);
          ctrl.valEl.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
        }
      }
      const isHuman = this.teamGamerModes[teamId] === 'human';
      if (this.humanControlsWraps[teamId]) {
        this.humanControlsWraps[teamId].classList.toggle('hidden', !isHuman);
      }
      if (this.humanControlsWidgets[teamId]) {
        const other = this.#getOtherTeamId(teamId);
        const disabledModes = this.teamGamerModes[other] === 'human'
          ? new Set([this.teamHumanInputModes[other]])
          : null;
        this.humanControlsWidgets[teamId].sync(this.teamHumanInputModes[teamId], {
          disabledModes,
          disabledReason: `In use by Team ${other}`,
          gamepadProvider: this.humanProviders.gamepad1
        });
      }
    }
    for (const [teamKey, btn] of Object.entries(this.possessionButtons)) {
      styleToggleButton(btn, teamKey === this.possessionTeam, 'flex-1 py-1');
    }
    for (const item of Object.values(this.overlayToggleButtons)) {
      styleToggleButton(item.btn, item.get(), 'flex-1 py-1');
    }
    this.#syncBallRingColor();
    this.#syncMiniPitch();
  }
}
