import * as THREE from 'three';
import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { Ball } from '../ball.js';
import { CollisionEngine } from '../collisions.js';
import { PlayerController } from '../player.js';
import { SOUND_EVENTS } from '../sound.js';
import {
  DEFAULT_FORMATION_ID,
  getFormation,
  listFormations,
  evaluateRoleNormalizedTarget,
  evaluateRoleWorldTarget
} from '../formations.js';
import { OffballAgent } from '../offball-agent.js';
import {
  createControlSection,
  styleToggleButton,
  buildRandomMannequinProfile,
  buildRandomizeUniformSection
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

function makeTacticsSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(TACTICS_SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/**
 * Tactics tab: full-pitch 11 vs 11 sandbox for testing tactical formations and offball-agent
 * movement (offball-agent-planner in state T + offball-agent-mover), with interactive 2D
 * formation corridor diagram, click/drag ball placement, overhead role+state labels, and
 * ground target projection lines.
 */
export class TacticsTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld, soundEngine = null, paramRegistry = null }) {
    this.id = 'tactics';
    this.label = 'Tactics';
    this.managesSimulation = true;
    this.capabilities = { sequences: true, physics: true, offballAgent: true };

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;
    this.soundEngine = soundEngine;
    this.paramRegistry = paramRegistry;
    this.collisionEngine = new CollisionEngine();
    this.collisionCount = 0;

    this.fieldLength = Config.fullField.length;
    this.fieldWidth = Config.fullField.width;

    this.teamFormations = {
      A: DEFAULT_FORMATION_ID,
      B: DEFAULT_FORMATION_ID
    };
    this.possessionTeam = 'A'; // 'A' | 'B'
    this.ballWorldPos = { x: 0, z: 0 };
    this.hoveredRoleCode = null;
    this.showTargetLines = true;
    this.showBadges = true;

    this.actors = [];
    this.tacticsBall = null;
    this.ballRingMesh = null;
    this.targetVisualsGroup = null;
    this.teamLineBuffers = {};
    this.targetMarkers = [];

    this.rootEl = null;
    this.overlayRoot = null;
    this.formationButtons = { A: {}, B: {} };
    this.possessionButtons = {};
    this.overlayToggleButtons = {};
    this.miniSvg = null;
    this.miniCorridorEls = new Map();
    this.miniRoleDots = new Map();
    this.miniBallGroup = null;
    this.miniPhaseLabelEl = null;
    this.miniHoverInfoEl = null;
    this.statusReadoutEl = null;
    this.unsubscribeParams = null;
    this.isActive = false;
    this.isRandomized = false;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }
    if (!this.overlayRoot) {
      this.overlayRoot = document.createElement('div');
      this.overlayRoot.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-10 hidden';
    }
    if (!this.unsubscribeParams && this.paramRegistry) {
      this.unsubscribeParams = this.paramRegistry.subscribe((id) => {
        if (id === '*' || id.startsWith('formations.')) {
          this.#syncMiniPitch();
        }
      });
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
    this.syncUI();
  }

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

    this.isActive = true;
    this.#setSceneObjectsVisible(true);
    this.onReset();
    this.syncUI();
  }

  onDeactivate() {
    this.isActive = false;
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
      actor.badgeEl.textContent = `${role.code} · ${actor.agent.stateCode}`;
    });

    this.#syncBallVisuals();
    this.#updateTargetVisuals();
    this.#updateOverheadBadges();
    this.syncUI();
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
      actor.badgeEl.textContent = `${role.code} · ${actor.agent.stateCode}`;
    }
    if (teamId === 'A') {
      this.hoveredRoleCode = null;
      this.#rebuildMiniPitchRoles();
    }
    this.syncUI();
  }

  getCameraTarget() {
    return { x: this.ballWorldPos.x, y: 0, z: this.ballWorldPos.z };
  }

  onUpdate(dt) {
    if (!this.isActive || this.actors.length === 0) return;

    const halfL = this.fieldLength * 0.5 - 0.5;
    const halfW = this.fieldWidth * 0.5 - 0.5;
    let movingCount = 0;
    let sprintingCount = 0;

    for (const actor of this.actors) {
      const hasTeamPossession = actor.teamId === this.possessionTeam;
      const input = actor.agent.stepWorld(dt, {
        worldPos: actor.mannequin.rootPosition,
        worldHeading: actor.mannequin.heading,
        ballWorldPos: this.ballWorldPos,
        teamSide: actor.teamSide,
        hasTeamPossession,
        formationId: this.teamFormations[actor.teamId],
        roleCode: actor.role.code,
        intelligence: actor.mannequin.intelligence,
        fieldLength: this.fieldLength,
        fieldWidth: this.fieldWidth
      });

      if (input.hasMove) movingCount++;
      if (input.sprint) sprintingCount++;

      actor.controller.update(dt, input, false, null);
      actor.mannequin.update(dt);

      // Keep players cleanly inside full pitch bounds
      actor.mannequin.rootPosition.x = Math.max(-halfL, Math.min(halfL, actor.mannequin.rootPosition.x));
      actor.mannequin.rootPosition.z = Math.max(-halfW, Math.min(halfW, actor.mannequin.rootPosition.z));
    }

    // Resolve mannequin-mannequin collisions across all 22 players and emit vocalizations
    const collisionEvents = this.collisionEngine.resolveMannequinCollisions(
      this.actors.map((a) => a.mannequin),
      dt
    );
    if (collisionEvents.length > 0) {
      this.collisionCount += collisionEvents.length;
      this.#playCollisionVocalizations(collisionEvents);
    }

    this.#updateTargetVisuals();
    this.#updateOverheadBadges();

    if (this.statusReadoutEl) {
      this.statusReadoutEl.textContent =
        `Ball: (${this.ballWorldPos.x.toFixed(1)}m, ${this.ballWorldPos.z.toFixed(1)}m)\n` +
        `Moving: ${movingCount}/22 (Sprint: ${sprintingCount})\n` +
        `Collisions: ${this.collisionCount}`;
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
    if (this.tacticsBall) {
      this.tacticsBall.setEnabled(visible);
    }
    if (this.ballRingMesh) {
      this.ballRingMesh.visible = visible;
    }
    if (this.targetVisualsGroup) {
      this.targetVisualsGroup.visible = visible && this.showTargetLines;
    }
    if (this.overlayRoot) {
      this.overlayRoot.classList.toggle('hidden', !visible || !this.showBadges);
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

  #createEntities() {
    const teams = [
      { teamId: 'A', teamSide:  1, badgeClass: 'bg-blue-700/90 border-blue-200/70' },
      { teamId: 'B', teamSide: -1, badgeClass: 'bg-red-700/90 border-red-200/70' }
    ];

    this.actors = [];
    if (this.overlayRoot) {
      this.overlayRoot.innerHTML = '';
    }

    for (const team of teams) {
      const formation = getFormation(this.teamFormations[team.teamId]);
      formation.roles.forEach((role, roleIdx) => {
        const mannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
          id: `TACTICS_${team.teamId}_${role.code}_${roleIdx}`,
          name: `${team.teamId}-${role.code}`,
          x: 0,
          z: 0,
          heading: team.teamSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
          preferredFoot: role.corridor.vMax <= 0.15 ? 'left' : 'right',
          pose: 'standing',
          autoTurnAtBounds: false,
          fieldLength: this.fieldLength,
          fieldWidth: this.fieldWidth
        });
        this.#applyTeamKit(mannequin, team.teamId, role.line === 'gk');
        mannequin.setVisible(false);

        const controller = new PlayerController(mannequin);
        const agent = new OffballAgent();

        const badgeEl = document.createElement('div');
        badgeEl.className = `absolute -translate-x-1/2 -translate-y-full px-1 py-px rounded border text-[9px] leading-tight font-mono font-bold text-white whitespace-nowrap shadow-xs ${team.badgeClass}`;
        badgeEl.textContent = `${role.code} · ${agent.stateCode}`;
        this.overlayRoot?.appendChild(badgeEl);

        this.actors.push({
          teamId: team.teamId,
          teamSide: team.teamSide,
          role,
          mannequin,
          controller,
          agent,
          badgeEl
        });
      });
    }

    // Ball + high-visibility ground halo ring for full-pitch readability
    this.tacticsBall = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.tacticsBall.setEnabled(false);

    const ringGeom = new THREE.RingGeometry(0.55, 0.92, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.ballRingMesh = new THREE.Mesh(ringGeom, ringMat);
    this.ballRingMesh.rotation.x = -Math.PI * 0.5;
    this.ballRingMesh.position.set(0, 0.035, 0);
    this.ballRingMesh.visible = false;
    this.sceneRenderer.scene.add(this.ballRingMesh);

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
  }

  #syncBallVisuals() {
    if (this.tacticsBall) {
      this.tacticsBall.launchFree(
        { x: this.ballWorldPos.x, y: this.tacticsBall.radius, z: this.ballWorldPos.z },
        { x: 0, y: 0, z: 0 },
        { bounceAtBounds: false, fieldLength: this.fieldLength, fieldWidth: this.fieldWidth }
      );
      this.tacticsBall.setEnabled(this.isActive);
    }
    if (this.ballRingMesh) {
      this.ballRingMesh.position.set(this.ballWorldPos.x, 0.035, this.ballWorldPos.z);
    }
  }

  #updateTargetVisuals() {
    if (!this.targetVisualsGroup) return;
    this.targetVisualsGroup.visible = this.isActive && this.showTargetLines;
    if (!this.targetVisualsGroup.visible) return;

    const offsets = { A: 0, B: 0 };
    const lineY = 0.05;

    this.actors.forEach((actor, idx) => {
      const buf = this.teamLineBuffers[actor.teamId];
      if (buf) {
        const o = offsets[actor.teamId];
        const rp = actor.mannequin.rootPosition;
        const tp = actor.agent.targetWorld;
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
        marker.position.set(actor.agent.targetWorld.x, 0.025, actor.agent.targetWorld.z);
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

    // 2. Binary Ball Possession Toggle
    const possSec = createControlSection('Ball Possession');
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
        this.possessionTeam = opt.key;
        this.syncUI();
      });
      possRow.appendChild(btn);
      this.possessionButtons[opt.key] = btn;
    });
    possSec.appendChild(possRow);
    container.appendChild(possSec);

    // 3. Interactive Formation Mini-Pitch (Static Corridors + Click/Drag Ball)
    const diagSec = createControlSection('Formation Diagram (Click Ball)');

    const phaseRow = document.createElement('div');
    phaseRow.className = 'flex items-center justify-between gap-1 text-[10px] text-slate-500';
    this.miniPhaseLabelEl = document.createElement('span');
    this.miniPhaseLabelEl.className = 'font-medium';

    const centerBallBtn = document.createElement('button');
    centerBallBtn.type = 'button';
    centerBallBtn.textContent = 'Center Ball';
    centerBallBtn.className = 'px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 transition cursor-pointer';
    centerBallBtn.addEventListener('click', () => {
      this.#setBallWorldPos(0, 0);
    });

    phaseRow.appendChild(this.miniPhaseLabelEl);
    phaseRow.appendChild(centerBallBtn);
    diagSec.appendChild(phaseRow);

    this.miniSvg = this.#createMiniPitchSvg();
    diagSec.appendChild(this.miniSvg);
    this.#rebuildMiniPitchRoles();

    this.miniHoverInfoEl = document.createElement('div');
    this.miniHoverInfoEl.className = 'text-[10px] leading-snug text-slate-500 min-h-[14px]';
    this.miniHoverInfoEl.textContent = 'Click or drag on pitch to move ball · Hover a role for corridor.';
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
    toggleRow.className = 'flex gap-1';

    [
      { key: 'lines',  label: 'Target Lines', get: () => this.showTargetLines, toggle: () => { this.showTargetLines = !this.showTargetLines; } },
      { key: 'badges', label: 'Role · State', get: () => this.showBadges,      toggle: () => { this.showBadges = !this.showBadges; } }
    ].forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        item.toggle();
        this.#updateTargetVisuals();
        this.#updateOverheadBadges();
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

  #createMiniPitchSvg() {
    const svg = makeTacticsSvgEl('svg', {
      viewBox: `0 0 ${TACTICS_MINI_W} ${TACTICS_MINI_H}`,
      class: 'w-full h-auto rounded-md border border-emerald-700/60 bg-emerald-600 select-none cursor-crosshair touch-none shadow-inner'
    });

    const innerW = TACTICS_MINI_W - TACTICS_MINI_PAD * 2;
    const innerH = TACTICS_MINI_H - TACTICS_MINI_PAD * 2;

    // Pitch outer border & halfway line
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: TACTICS_MINI_PAD, width: innerW, height: innerH,
      fill: '#3f964d', stroke: '#f1f5f9', 'stroke-width': 1.2
    }));
    // Subtle outer 33% flank channel guides (v = -1/3, +1/3)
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

    // Penalty boxes & 6-yard boxes on both ends
    const penW = (16.5 / this.fieldLength) * innerW;
    const penH = (40.32 / this.fieldWidth) * innerH;
    const boxW = (5.5 / this.fieldLength) * innerW;
    const boxH = (18.32 / this.fieldWidth) * innerH;

    // Left (own goal for Team A)
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: (TACTICS_MINI_H - penH) * 0.5, width: penW, height: penH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_PAD, y: (TACTICS_MINI_H - boxH) * 0.5, width: boxW, height: boxH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    // Right (opponent goal for Team A)
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_W - TACTICS_MINI_PAD - penW, y: (TACTICS_MINI_H - penH) * 0.5, width: penW, height: penH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));
    svg.appendChild(makeTacticsSvgEl('rect', {
      x: TACTICS_MINI_W - TACTICS_MINI_PAD - boxW, y: (TACTICS_MINI_H - boxH) * 0.5, width: boxW, height: boxH,
      fill: 'none', stroke: '#f1f5f9', 'stroke-width': 0.9
    }));

    // Layer groups: static corridors -> player target dots -> draggable ball marker
    svg.appendChild(makeTacticsSvgEl('g', { id: 'mini-corridors-layer' }));
    svg.appendChild(makeTacticsSvgEl('g', { id: 'mini-players-layer' }));

    const ballG = makeTacticsSvgEl('g', { 'pointer-events': 'none' });
    ballG.appendChild(makeTacticsSvgEl('circle', {
      r: 6.2, fill: 'none', stroke: '#fef08a', 'stroke-width': 1.4, opacity: 0.9
    }));
    ballG.appendChild(makeTacticsSvgEl('circle', {
      r: 3.4, fill: '#ffffff', stroke: '#0f172a', 'stroke-width': 1.1
    }));
    svg.appendChild(ballG);
    this.miniBallGroup = ballG;

    // Click & drag interaction to place ball in world coordinates
    const applyPointerToBall = (evt) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const sx = ((evt.clientX - rect.left) / rect.width) * TACTICS_MINI_W;
      const sy = ((evt.clientY - rect.top) / rect.height) * TACTICS_MINI_H;
      const u = Math.max(-1, Math.min(1, ((sx - TACTICS_MINI_PAD) / innerW) * 2 - 1));
      const v = Math.max(-1, Math.min(1, ((sy - TACTICS_MINI_PAD) / innerH) * 2 - 1));
      this.#setBallWorldPos(u * this.fieldLength * 0.5, v * this.fieldWidth * 0.5);
    };

    let dragging = false;
    svg.addEventListener('pointerdown', (evt) => {
      dragging = true;
      svg.setPointerCapture?.(evt.pointerId);
      applyPointerToBall(evt);
    });
    svg.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      applyPointerToBall(evt);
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

  #rebuildMiniPitchRoles() {
    if (!this.miniSvg) return;
    const corridorsLayer = this.miniSvg.querySelector('#mini-corridors-layer');
    const playersLayer = this.miniSvg.querySelector('#mini-players-layer');
    if (!corridorsLayer || !playersLayer) return;

    corridorsLayer.innerHTML = '';
    playersLayer.innerHTML = '';
    this.miniCorridorEls.clear();
    this.miniRoleDots.clear();

    const formation = getFormation(this.teamFormations.A);
    formation.roles.forEach((role) => {
      const pMin = this.#normToMiniXY(role.corridor.uMin, role.corridor.vMin);
      const pMax = this.#normToMiniXY(role.corridor.uMax, role.corridor.vMax);

      // Uniform-color tactical corridor rectangle (hidden until hovering this role's marker)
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

      // Dynamic role target dot + synthetic label
      const g = makeTacticsSvgEl('g', { class: 'cursor-pointer' });
      const dot = makeTacticsSvgEl('circle', {
        r: 6.5,
        fill: role.line === 'gk' ? '#eab308' : '#1d4ed8',
        stroke: '#ffffff',
        'stroke-width': 1.1
      });
      const text = makeTacticsSvgEl('text', {
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: role.line === 'gk' ? '#0f172a' : '#ffffff',
        'font-size': role.code.length > 2 ? '5.4' : '6.2',
        'font-weight': '700',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'pointer-events': 'none'
      });
      text.textContent = role.code;

      g.appendChild(dot);
      g.appendChild(text);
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

      playersLayer.appendChild(g);
      this.miniRoleDots.set(role.code, g);
    });
  }

  #setBallWorldPos(x, z) {
    const halfL = this.fieldLength * 0.5;
    const halfW = this.fieldWidth * 0.5;
    this.ballWorldPos.x = Math.max(-halfL, Math.min(halfL, x));
    this.ballWorldPos.z = Math.max(-halfW, Math.min(halfW, z));
    this.#syncBallVisuals();
    this.#syncMiniPitch();
  }

  #syncMiniPitch() {
    if (!this.miniSvg) return;
    const formation = getFormation(this.teamFormations.A);
    const teamAHasBall = this.possessionTeam === 'A';
    const ballNormA = {
      u: this.ballWorldPos.x / (this.fieldLength * 0.5),
      v: this.ballWorldPos.z / (this.fieldWidth * 0.5)
    };

    if (this.miniPhaseLabelEl) {
      this.miniPhaseLabelEl.textContent = teamAHasBall
        ? `Blue (${formation.label} →) · Possession`
        : `Blue (${formation.label} →) · Defending`;
      this.miniPhaseLabelEl.className = teamAHasBall
        ? 'font-semibold text-blue-700'
        : 'font-semibold text-amber-700';
    }

    // Update ball dot on mini-pitch
    if (this.miniBallGroup) {
      const bp = this.#normToMiniXY(ballNormA.u, ballNormA.v);
      this.miniBallGroup.setAttribute('transform', `translate(${bp.x.toFixed(1)}, ${bp.y.toFixed(1)})`);
    }

    // Update role positions & corridor hover highlight
    formation.roles.forEach((role) => {
      const targetNorm = evaluateRoleNormalizedTarget(role, teamAHasBall, ballNormA);
      const pt = this.#normToMiniXY(targetNorm.u, targetNorm.v);
      const dotG = this.miniRoleDots.get(role.code);
      if (dotG) {
        dotG.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
      }

      const rect = this.miniCorridorEls.get(role.code);
      if (rect) {
        rect.setAttribute('display', this.hoveredRoleCode === role.code ? 'inline' : 'none');
      }
    });

    if (this.miniHoverInfoEl) {
      if (this.hoveredRoleCode) {
        const r = formation.roles.find((role) => role.code === this.hoveredRoleCode);
        if (r) {
          this.miniHoverInfoEl.textContent = `${r.code} (${r.name}) · corridor u[${r.corridor.uMin}, ${r.corridor.uMax}] v[${r.corridor.vMin}, ${r.corridor.vMax}]`;
        }
      } else {
        this.miniHoverInfoEl.textContent = 'Click or drag on pitch to move ball · Hover a role for corridor.';
      }
    }
  }

  syncUI() {
    for (const teamId of ['A', 'B']) {
      for (const [id, btn] of Object.entries(this.formationButtons[teamId])) {
        styleToggleButton(btn, id === this.teamFormations[teamId], 'px-2 py-0.5');
      }
    }
    for (const [teamKey, btn] of Object.entries(this.possessionButtons)) {
      styleToggleButton(btn, teamKey === this.possessionTeam, 'flex-1 py-1');
    }
    for (const item of Object.values(this.overlayToggleButtons)) {
      styleToggleButton(item.btn, item.get(), 'flex-1 py-1');
    }
    this.#syncMiniPitch();
  }
}
