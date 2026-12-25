import * as THREE from 'three';
import { Config } from '../config.js';
import { PhysicsWorld } from '../physics.js';
import { Mannequin } from '../mannequin.js';
import { resolveTeamKitToMannequinKit } from '../kit.js';
import { styleToggleButton } from '../ui-helpers.js';
import {
  renderCrestHtml,
  countryCodeToFlag,
  ROLE_ORDER,
  escapeHtml,
  roleBadgeClass,
  renderSkillStarsHtml
} from '../crest.js';

const TEAM_COLUMNS = [
  { key: 'type',       label: 'Type',  numeric: false, align: 'center', title: 'Club or National Team' },
  { key: 'country',    label: 'Nat',   numeric: false, align: 'center', title: 'Country' },
  { key: 'crest',      label: 'Crest', numeric: false, align: 'center', title: 'Team Crest / Flag' },
  { key: 'shortName',  label: 'Name',  numeric: false, align: 'left',   title: 'Team Name' },
  { key: 'totalStars', label: 'Sum',   numeric: true,  align: 'right',  title: 'Total Stars of all 16 Players (96-480)' },
  { key: 'teamStars',  label: 'Stars', numeric: true,  align: 'center', title: 'Team Rating (1-5 Stars)' }
];

const ROSTER_COLUMNS = [
  { key: 'shirtNumber',   label: '#',          numeric: true,  align: 'right',  title: 'Shirt Number' },
  { key: 'country',       label: 'Nat',        numeric: false, align: 'center', title: 'Nationality' },
  { key: 'firstName',     label: 'First Name', numeric: false, align: 'left',   title: 'First Name' },
  { key: 'lastName',      label: 'Last Name',  numeric: false, align: 'left',   title: 'Last Name' },
  { key: 'role',          label: 'Role',       numeric: false, align: 'center', title: 'Role (GK / B / M / F)' },
  { key: 'heightCm',      label: 'Ht',         numeric: true,  align: 'right',  title: 'Height (cm)' },
  { key: 'weightKg',      label: 'Wt',         numeric: true,  align: 'right',  title: 'Weight (kg)' },
  { key: 'preferredFoot', label: 'Foot',       numeric: false, align: 'center', title: 'Preferred Foot' },
  { key: 'strength',      label: 'STR',        numeric: true,  align: 'center', title: 'Strength (1-5)' },
  { key: 'technique',     label: 'TEC',        numeric: true,  align: 'center', title: 'Technique (1-5)' },
  { key: 'speed',         label: 'SPD',        numeric: true,  align: 'center', title: 'Speed (1-5)' },
  { key: 'stamina',       label: 'STA',        numeric: true,  align: 'center', title: 'Stamina (1-5)' },
  { key: 'agility',       label: 'AGI',        numeric: true,  align: 'center', title: 'Agility (1-5)' },
  { key: 'intelligence',  label: 'INT',        numeric: true,  align: 'center', title: 'Intelligence (1-5)' },
  { key: 'sum',           label: 'SUM',        numeric: true,  align: 'center', title: 'Sum of 6 Skills (6-30)' }
];

const TEAM_STARS_MIN = 16 * 6;        // 96
const TEAM_STARS_MAX = 16 * 30;       // 480
const TEAM_STARS_RED_MAX = 16 * 10;   // 160 (same proportion as 6..10 on [6..30])
const TEAM_STARS_GREEN_MIN = 16 * 26; // 416 (same proportion as 26..30 on [6..30])
const HEIGHT_PRESET_ORDER = { XS: 0, S: 1, M: 2, L: 3, XL: 4 };

function applyRosterPlayerToMannequin(mannequin, player, teamKit, poseName = 'standingWide') {
  const resolvedKit = resolveTeamKitToMannequinKit(teamKit, {
    isGoalkeeper: player.role === 'GK'
  });
  mannequin.shirtNumber = player.shirtNumber ?? 1;
  mannequin.syncAestheticsFrom(
    {
      physique: {
        totalHeight: player.totalHeight,
        hipRatio: player.hipRatio,
        shoulderWidth: player.shoulderWidth,
        pelvisWidth: player.pelvisWidth
      },
      headFeatures: {
        hair: player.hair,
        beard: player.beard,
        nose: player.nose
      },
      appearance: {
        skinColor: resolveTeamSkinHex(player.skinColor),
        hairColor: resolveTeamHairHex(player.hairColor)
      },
      kit: resolvedKit,
      preferredFoot: player.preferredFoot,
      strength: player.strength,
      technique: player.technique,
      speed: player.speed,
      stamina: player.stamina,
      agility: player.agility,
      intelligence: player.intelligence
    },
    { physical: true, sport: true, kit: true }
  );
  mannequin.rootPosition.set(0, 0, 0);
  mannequin.heading = 0;
  mannequin.poseController.reset(poseName);
  mannequin.update(0);
}

/**
 * Computes the maximal axis-aligned local bounding box of a specific mannequin over its full
 * periodic pose cycle (sampling 4 phases at root (0,0,0), heading 0), including head features.
 */
function computeMannequinPoseMaxBounds(mannequin, poseName) {
  const prevVis = mannequin.visible;
  mannequin.setVisible(true);
  mannequin.rootPosition.set(0, 0, 0);
  mannequin.heading = 0;
  mannequin.poseController.reset(poseName);

  const unionBox = new THREE.Box3();
  const partBox = new THREE.Box3();
  const samplePhases = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];

  for (const phi of samplePhases) {
    mannequin.poseController.phase = phi;
    mannequin.update(0);
    for (const part of Object.values(mannequin.parts)) {
      if (!part?.mesh) continue;
      part.mesh.updateWorldMatrix(true, true);
      partBox.setFromObject(part.mesh);
      if (!partBox.isEmpty()) unionBox.union(partBox);
    }
  }

  mannequin.poseController.reset(poseName);
  mannequin.update(0);
  mannequin.setVisible(prevVis);
  return unionBox;
}

function resolveTeamSkinHex(skinId) {
  const entry = Config.skinPalette.find((s) => s.id === skinId);
  return entry ? entry.hex : Config.defaultAppearance.skinColor;
}

function resolveTeamHairHex(hairId) {
  const entry = Config.hairPalette.find((h) => h.id === hairId);
  return entry ? entry.hex : Config.defaultAppearance.hairColor;
}

function playerSumCellClass(sum) {
  if (sum >= 6 && sum <= 10) return 'text-rose-600 font-bold';
  if (sum >= 26 && sum <= 30) return 'text-emerald-600 font-bold';
  return 'text-slate-800 font-semibold';
}

function teamSumCellClass(totalStars) {
  if (totalStars <= TEAM_STARS_RED_MAX) return 'text-rose-600 font-bold';
  if (totalStars >= TEAM_STARS_GREEN_MIN) return 'text-emerald-600 font-bold';
  return 'text-slate-800 font-semibold';
}

function computeRescaledTeamStars(totalStars) {
  const norm = (totalStars - TEAM_STARS_MIN) / Math.max(1, TEAM_STARS_MAX - TEAM_STARS_MIN);
  return Math.max(1, Math.min(5, Math.round(1 + 4 * norm)));
}

async function fetchJsonWithFallback(urls) {
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed to fetch ${urls[0]}`);
}

/**
 * Self-contained lightweight 3D portrait stage used for the compact right-hand
 * single-player preview inside TeamsTab (keeps the center panel free for a future team 3D view).
 */
class MiniPlayerPreviewStage {
  constructor(container) {
    this.container = container;
    this.physicsWorld = new PhysicsWorld();
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(Config.colors.background);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 80);
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    // Matching soft studio + pitch lighting
    const hemi = new THREE.HemisphereLight(0xffffff, 0x94a3b8, 0.9);
    hemi.position.set(0, 12, 0);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.05);
    dir.position.set(4, 9, 6);
    dir.castShadow = true;
    dir.shadow.mapSize.width = 512;
    dir.shadow.mapSize.height = 512;
    dir.shadow.camera.near = 1;
    dir.shadow.camera.far = 25;
    const d = 3.2;
    dir.shadow.camera.left = -d;
    dir.shadow.camera.right = d;
    dir.shadow.camera.top = d;
    dir.shadow.camera.bottom = -d;
    this.scene.add(dir);

    // Simple green turf pad
    const turf = new THREE.Mesh(
      new THREE.BoxGeometry(10, 0.25, 10),
      new THREE.MeshStandardMaterial({ color: Config.colors.fieldSurface, roughness: 0.85 })
    );
    turf.position.set(0, -0.125, 0);
    turf.receiveShadow = true;
    this.scene.add(turf);

    const baseSpawn = Config.mannequins[0];
    this.mannequin = new Mannequin(this.scene, this.physicsWorld, {
      ...baseSpawn,
      id: 'TEAMS_PLAYER_PREVIEW',
      name: 'Team Player Preview',
      shirtNumber: 1,
      x: 0,
      z: 0,
      heading: 0,
      pose: 'standingWide',
      autoTurnAtBounds: false
    });
    this.mannequin.poseController.reset('standingWide');
    this.mannequin.setVisible(false);

    this.resize();
  }

  resize() {
    if (!this.container) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  setPlayer(player, teamKit) {
    if (!player) {
      this.mannequin.setVisible(false);
      this.render();
      return;
    }

    applyRosterPlayerToMannequin(this.mannequin, player, teamKit, 'standingWide');
    this.mannequin.setVisible(true);
    this.mannequin.update(0);
    this.render();
  }

  update(dt) {
    if (this.mannequin.visible) {
      if (
        this.mannequin.poseController.currentPose !== 'standingWide' ||
        this.mannequin.poseController.isTransitioning()
      ) {
        this.mannequin.poseController.reset('standingWide');
      }
      this.mannequin.rootPosition.set(0, 0, 0);
      this.mannequin.heading = 0;
      this.mannequin.update(dt);
    }
    this.render();
  }

  render() {
    const fovDeg = 38;
    const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
    const aspect = Math.max(0.32, this.camera.aspect || 0.65);
    const distV = 2.60 / (2 * tanHalf);
    const distH = 1.15 / (2 * tanHalf * aspect);
    const dist = Math.max(distV, distH);
    const azimRad = -(10 * Math.PI) / 180; // 10 deg to the left
    const elevRad = (5 * Math.PI) / 180;   // 5 deg from above
    const lookY = 1.08;

    this.camera.position.set(
      dist * Math.cos(elevRad) * Math.sin(azimRad),
      lookY + dist * Math.sin(elevRad),
      dist * Math.cos(elevRad) * Math.cos(azimRad)
    );
    this.camera.lookAt(0, lookY, 0);
    this.renderer.render(this.scene, this.camera);
  }
}

/**
 * Self-contained 3D team-photo stage displaying all 16 squad players in 2 tightly packed rows:
 *  - Back row (8 tallest players, alphabetical by lastName left->right): pose SW
 *  - Front row (8 remaining players, alphabetical by lastName left->right): pose GB
 * Inter-player and inter-row spacing is computed from each individual mannequin's exact maximal
 * pose bounding box so players stand/lie as close as possible without interpenetration, framed
 * by the tightest possible 5-deg elevated frontal camera.
 */
class TeamPhotoStage {
  constructor(container) {
    this.container = container;
    this.physicsWorld = new PhysicsWorld();
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(Config.colors.background);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 140);
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x94a3b8, 0.92);
    hemi.position.set(0, 16, 0);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.05);
    dir.position.set(6, 14, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.width = 1024;
    dir.shadow.mapSize.height = 1024;
    dir.shadow.camera.near = 1;
    dir.shadow.camera.far = 40;
    const d = 8.5;
    dir.shadow.camera.left = -d;
    dir.shadow.camera.right = d;
    dir.shadow.camera.top = d;
    dir.shadow.camera.bottom = -d;
    this.scene.add(dir);

    const turf = new THREE.Mesh(
      new THREE.BoxGeometry(24, 0.25, 16),
      new THREE.MeshStandardMaterial({ color: Config.colors.fieldSurface, roughness: 0.85 })
    );
    turf.position.set(0, -0.125, 0);
    turf.receiveShadow = true;
    this.scene.add(turf);

    const baseSpawn = Config.mannequins[0];
    this.mannequins = [];
    this.placements = []; // [{ mannequin, x, z, poseName }]
    for (let i = 0; i < 16; i++) {
      const m = new Mannequin(this.scene, this.physicsWorld, {
        ...baseSpawn,
        id: `TEAM_PHOTO_${i + 1}`,
        name: `Squad ${i + 1}`,
        shirtNumber: i + 1,
        x: 0,
        z: 0,
        heading: 0,
        pose: 'standingWide',
        autoTurnAtBounds: false
      });
      m.setVisible(false);
      this.mannequins.push(m);
    }

    this.teamBounds = null; // THREE.Box3 enclosing all 16 positioned mannequins
    this.resize();
  }

  resize() {
    if (!this.container) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.render();
  }

  setTeam(team, activeKit) {
    this.placements = [];
    this.teamBounds = null;
    if (!team || !Array.isArray(team.resolvedRoster) || team.resolvedRoster.length === 0) {
      for (const m of this.mannequins) m.setVisible(false);
      this.render();
      return;
    }

    const roster = team.resolvedRoster.slice(0, this.mannequins.length);

    // Split by height: 8 tallest in back row (SW), remaining 8 in front row (GB)
    const byHeight = [...roster].sort((a, b) => {
      const hDiff = (Number(b.heightCm) || 0) - (Number(a.heightCm) || 0);
      if (hDiff !== 0) return hDiff;
      const pDiff = (HEIGHT_PRESET_ORDER[b.totalHeight] ?? 2) - (HEIGHT_PRESET_ORDER[a.totalHeight] ?? 2);
      if (pDiff !== 0) return pDiff;
      return String(a.lastName || '').localeCompare(String(b.lastName || ''), 'en', { sensitivity: 'base' });
    });

    const alphaByLastName = (a, b) => {
      const cmp = String(a.lastName || '').localeCompare(String(b.lastName || ''), 'en', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return String(a.firstName || '').localeCompare(String(b.firstName || ''), 'en', { sensitivity: 'base' });
    };

    const splitIdx = Math.ceil(byHeight.length / 2); // 8 for 16-player roster
    const backPlayers = byHeight.slice(0, splitIdx).sort(alphaByLastName);
    const frontPlayers = byHeight.slice(splitIdx).sort(alphaByLastName);

    const gap = 0.03; // 3 cm clearance: tightly packed without interpenetration

    const packRow = (players, poseName, startIdx) => {
      const entries = [];
      let cursorX = 0;
      let rowMinX = Infinity;
      let rowMaxX = -Infinity;
      let rowMinZ = Infinity;
      let rowMaxZ = -Infinity;

      for (let i = 0; i < players.length; i++) {
        const m = this.mannequins[startIdx + i];
        applyRosterPlayerToMannequin(m, players[i], activeKit, poseName);
        const box = computeMannequinPoseMaxBounds(m, poseName);

        let x = 0;
        if (i === 0) {
          x = -box.min.x;
        } else {
          x = cursorX + gap - box.min.x;
        }
        cursorX = x + box.max.x;
        rowMinX = Math.min(rowMinX, x + box.min.x);
        rowMaxX = Math.max(rowMaxX, x + box.max.x);
        rowMinZ = Math.min(rowMinZ, box.min.z);
        rowMaxZ = Math.max(rowMaxZ, box.max.z);
        entries.push({ mannequin: m, x, box, poseName });
      }

      const centerX = 0.5 * (rowMinX + rowMaxX);
      for (const e of entries) e.x -= centerX;
      return { entries, rowMinZ, rowMaxZ };
    };

    const back = packRow(backPlayers, 'standingWide', 0);
    const front = packRow(frontPlayers, 'standingKneeling', backPlayers.length);

    // Pack front row right in front of back row using exact per-row Z bounds
    const zBackRaw = 0;
    const zFrontRaw = front.entries.length > 0
      ? zBackRaw + back.rowMaxZ + gap - front.rowMinZ
      : zBackRaw;

    const groupMinZ = Math.min(zBackRaw + back.rowMinZ, front.entries.length > 0 ? zFrontRaw + front.rowMinZ : Infinity);
    const groupMaxZ = Math.max(zBackRaw + back.rowMaxZ, front.entries.length > 0 ? zFrontRaw + front.rowMaxZ : -Infinity);
    const centerZ = Number.isFinite(groupMinZ) && Number.isFinite(groupMaxZ) ? 0.5 * (groupMinZ + groupMaxZ) : 0;

    const zBack = zBackRaw - centerZ;
    const zFront = zFrontRaw - centerZ;

    const totalBox = new THREE.Box3();
    const placedIndices = new Set();

    const finalizeRow = (entries, zPos) => {
      for (const e of entries) {
        const m = e.mannequin;
        m.rootPosition.set(e.x, 0, zPos);
        m.heading = 0;
        m.poseController.reset(e.poseName);
        m.setVisible(true);
        m.update(0);
        this.placements.push({ mannequin: m, x: e.x, z: zPos, poseName: e.poseName });
        placedIndices.add(m);

        const shiftedMin = new THREE.Vector3(e.box.min.x + e.x, e.box.min.y, e.box.min.z + zPos);
        const shiftedMax = new THREE.Vector3(e.box.max.x + e.x, e.box.max.y, e.box.max.z + zPos);
        totalBox.expandByPoint(shiftedMin);
        totalBox.expandByPoint(shiftedMax);
      }
    };

    finalizeRow(back.entries, zBack);
    finalizeRow(front.entries, zFront);

    for (const m of this.mannequins) {
      if (!placedIndices.has(m)) m.setVisible(false);
    }

    this.teamBounds = totalBox.isEmpty() ? null : totalBox;
    this.render();
  }

  update(dt) {
    for (const item of this.placements) {
      const m = item.mannequin;
      if (!m.visible) continue;
      if (m.poseController.currentPose !== item.poseName || m.poseController.isTransitioning()) {
        m.poseController.reset(item.poseName);
      }
      m.rootPosition.set(item.x, 0, item.z);
      m.heading = 0;
      m.update(dt);
    }
    this.render();
  }

  render() {
    if (!this.teamBounds) {
      this.camera.position.set(0, 1.8, 7.5);
      this.camera.lookAt(0, 0.9, 0);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const fovDeg = 36;
    if (Math.abs(this.camera.fov - fovDeg) > 0.01) {
      this.camera.fov = fovDeg;
      this.camera.updateProjectionMatrix();
    }
    const tanHalfV = Math.tan((fovDeg * Math.PI) / 360);
    const aspect = Math.max(0.35, this.camera.aspect || 1.6);
    const tanHalfH = tanHalfV * aspect;

    // 5 deg elevated pure-frontal camera framed as tightly as possible around all 8 corners of teamBounds
    const elevRad = (5 * Math.PI) / 180;
    const cosE = Math.cos(elevRad);
    const sinE = Math.sin(elevRad);

    const cx = 0.5 * (this.teamBounds.min.x + this.teamBounds.max.x);
    const cy = 0.5 * (this.teamBounds.min.y + this.teamBounds.max.y);
    const cz = 0.5 * (this.teamBounds.min.z + this.teamBounds.max.z);

    // Camera basis vectors looking from (cx, cy + d*sinE, cz + d*cosE) toward (cx, cy, cz):
    // forward = (0, -sinE, -cosE), up = (0, cosE, -sinE), right = (1, 0, 0)
    const xs = [this.teamBounds.min.x, this.teamBounds.max.x];
    const ys = [this.teamBounds.min.y, this.teamBounds.max.y];
    const zs = [this.teamBounds.min.z, this.teamBounds.max.z];

    const margin = 1.07; // ~3.5% breathing room around the tightest possible framing
    let reqDist = 2.0;
    for (const vx of xs) {
      for (const vy of ys) {
        for (const vz of zs) {
          const dx = vx - cx;
          const dy = vy - cy;
          const dz = vz - cz;
          const rx = dx;
          const ry = dy * cosE - dz * sinE;
          const depthOffset = -(dy * sinE + dz * cosE); // positive toward camera
          const dH = (margin * Math.abs(rx)) / tanHalfH - depthOffset;
          const dV = (margin * Math.abs(ry)) / tanHalfV - depthOffset;
          if (dH > reqDist) reqDist = dH;
          if (dV > reqDist) reqDist = dV;
        }
      }
    }

    this.camera.position.set(cx, cy + reqDist * sinE, cz + reqDist * cosE);
    this.camera.lookAt(cx, cy, cz);
    this.renderer.render(this.scene, this.camera);
  }
}

/**
 * Teams tab: full-workspace procedural team & roster explorer (data/teams.json + data/players.json).
 *  - Left panel (full height): sortable list of all clubs & national teams (Type, Nat flag,
 *    16x16 Crest, Name, Sum 96..480, rescaled 1..5 Stars).
 *  - Right column (50% / 50% vertical split):
 *      - Top 50% split horizontally into 3 panels:
 *          1. Left (narrow): large crest + 1st/2nd kit selector
 *          2. Center (widest): reserved empty for upcoming team 3D scene
 *          3. Right (narrow): close-up 5 deg 3D preview of the selected roster player in SW pose
 *      - Bottom 50%: live-sortable 16-player roster table (initially sorted GK->B->M->F).
 */
export class TeamsTab {
  constructor() {
    this.id = 'teams';
    this.label = 'Teams';
    this.fullWidth = true;
    this.managesSimulation = true;
    this.layoutMode = 'full-split';
    this.capabilities = null;

    this.teams = [];
    this.sortedTeams = [];
    this.playersById = new Map();
    this.loadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
    this.loadError = '';

    this.teamSortKey = 'totalStars';
    this.teamSortDir = -1;
    this.selectedTeamId = null;
    this.selectedKitSlot = 'kit1'; // 'kit1' | 'kit2'
    this.selectedPlayerId = null;

    this.rosterSortKey = 'role';
    this.rosterSortDir = 1; // GK -> B -> M -> F

    this.rootEl = null;
    this.teamSummaryEl = null;
    this.statusBannerEl = null;
    this.teamTheadRowEl = null;
    this.teamTbodyEl = null;

    // Top-right 3-pane elements
    this.crestBoxEl = null;
    this.teamNameBadgeEl = null;
    this.kitButtons = {};
    this.centerStageEl = null;
    this.teamPhotoStage = null;
    this.playerViewportEl = null;
    this.playerCaptionEl = null;
    this.miniStage = null;

    // Bottom-right roster elements
    this.rosterHeaderEl = null;
    this.rosterTheadRowEl = null;
    this.rosterTbodyEl = null;

    this.isActive = false;
    this._onKeyDown = (evt) => this.#handleKeyDown(evt);
    this._onResize = () => {
      this.teamPhotoStage?.resize();
      this.miniStage?.resize();
    };
  }

  mount(container) {
    if (!this.rootEl) {
      this.#buildDOM();
    }
    container.innerHTML = '';
    container.appendChild(this.rootEl);

    if (this.loadState === 'idle') {
      this.#loadDatasets();
    } else {
      this.#renderTeamsTable();
      this.#syncTopIdentityPanel();
      this.#renderRosterTable();
    }
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.isActive = true;
    if (!this.teamPhotoStage && this.centerStageEl) {
      this.teamPhotoStage = new TeamPhotoStage(this.centerStageEl);
    }
    if (!this.miniStage && this.playerViewportEl) {
      this.miniStage = new MiniPlayerPreviewStage(this.playerViewportEl);
    }
    requestAnimationFrame(() => {
      this.teamPhotoStage?.resize();
      this.miniStage?.resize();
      this.#syncTeamPhotoPreview();
      this.#syncSelectedPlayerPreview();
    });
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('resize', this._onResize);
  }

  onDeactivate() {
    this.isActive = false;
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('resize', this._onResize);
  }

  onUpdate(dt) {
    if (!this.isActive) return;
    this.teamPhotoStage?.update(dt);
    this.miniStage?.update(dt);
  }

  async #loadDatasets() {
    this.loadState = 'loading';
    this.#renderStatusBanner('Loading data/teams.json and data/players.json...');
    try {
      const [teamsJson, playersJson] = await Promise.all([
        fetchJsonWithFallback(['../data/teams.json', './data/teams.json', '/data/teams.json']),
        fetchJsonWithFallback(['../data/players.json', './data/players.json', '/data/players.json'])
      ]);

      const rawPlayers = Array.isArray(playersJson) ? playersJson : (playersJson?.players || []);
      this.playersById = new Map();
      for (const p of rawPlayers) {
        const sum =
          (Number(p.strength) || 0) +
          (Number(p.technique) || 0) +
          (Number(p.speed) || 0) +
          (Number(p.stamina) || 0) +
          (Number(p.agility) || 0) +
          (Number(p.intelligence) || 0);
        this.playersById.set(p.id, { ...p, sum });
      }

      const rawTeams = Array.isArray(teamsJson) ? teamsJson : (teamsJson?.teams || []);
      this.teams = rawTeams.map((t) => {
        const resolvedRoster = (t.roster || []).map((slot) => {
          const p = this.playersById.get(slot.playerId);
          return p
            ? { ...p, shirtNumber: slot.shirtNumber }
            : {
                id: slot.playerId,
                shirtNumber: slot.shirtNumber,
                country: t.country,
                firstName: '?',
                lastName: slot.playerId,
                role: 'M',
                totalHeight: 'M',
                hipRatio: 'M',
                shoulderWidth: 'M',
                pelvisWidth: 'M',
                heightCm: 180,
                weightKg: 80,
                skinColor: 'light',
                hairColor: 'darkBrown',
                hair: 'short',
                beard: 'none',
                nose: 'medium',
                preferredFoot: 'right',
                strength: 3,
                technique: 3,
                speed: 3,
                stamina: 3,
                agility: 3,
                intelligence: 3,
                sum: 18
              };
        });
        const totalStars = resolvedRoster.reduce((acc, p) => acc + p.sum, 0);
        const teamStars = computeRescaledTeamStars(totalStars);
        return {
          ...t,
          resolvedRoster,
          totalStars,
          teamStars
        };
      });

      this.loadState = 'ready';
      this.#renderStatusBanner(null);
      this.#applyTeamSortAndRender();
      this.#syncTopIdentityPanel();
      this.#renderRosterTable();
      this.#syncTeamPhotoPreview();
      this.#syncSelectedPlayerPreview();
    } catch (err) {
      this.loadState = 'error';
      this.loadError = err?.message || 'Unable to load datasets';
      this.#renderStatusBanner(`Could not load data/teams.json or data/players.json (${this.loadError}).`);
    }
  }

  #buildDOM() {
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'flex h-full w-full min-h-0 overflow-hidden bg-slate-100';

    // =========================================================================
    // LEFT PANEL: Full-height Teams List
    // =========================================================================
    const leftPanel = document.createElement('section');
    leftPanel.className = 'w-[41%] min-w-[400px] max-w-[560px] shrink-0 h-full flex flex-col min-h-0 bg-white border-r border-slate-200';

    const leftTopBar = document.createElement('div');
    leftTopBar.className = 'shrink-0 px-3 py-2 border-b border-slate-200 bg-slate-50/90 flex items-center justify-between gap-2';
    const leftTitleWrap = document.createElement('div');
    leftTitleWrap.className = 'flex items-center gap-2 min-w-0';
    const leftTitle = document.createElement('span');
    leftTitle.className = 'text-xs font-semibold uppercase tracking-wider text-slate-700';
    leftTitle.textContent = 'Teams';
    this.teamSummaryEl = document.createElement('span');
    this.teamSummaryEl.className = 'text-[11px] text-slate-500 truncate';
    leftTitleWrap.appendChild(leftTitle);
    leftTitleWrap.appendChild(this.teamSummaryEl);
    leftTopBar.appendChild(leftTitleWrap);
    leftPanel.appendChild(leftTopBar);

    this.statusBannerEl = document.createElement('div');
    this.statusBannerEl.className = 'hidden px-3 py-2 text-xs text-amber-800 bg-amber-50 border-b border-amber-200';
    leftPanel.appendChild(this.statusBannerEl);

    const teamScroll = document.createElement('div');
    teamScroll.className = 'flex-1 min-h-0 overflow-auto';

    const teamTable = document.createElement('table');
    teamTable.className = 'w-full border-collapse text-[11px] leading-tight';

    const teamThead = document.createElement('thead');
    teamThead.className = 'sticky top-0 z-10 bg-slate-100 border-b border-slate-200 shadow-[0_1px_0_#e2e8f0]';
    this.teamTheadRowEl = document.createElement('tr');
    teamThead.appendChild(this.teamTheadRowEl);
    teamTable.appendChild(teamThead);

    this.teamTbodyEl = document.createElement('tbody');
    this.teamTbodyEl.className = 'divide-y divide-slate-100';
    this.teamTbodyEl.addEventListener('click', (evt) => {
      const tr = evt.target.closest('tr[data-team-id]');
      if (!tr) return;
      this.#selectTeam(tr.dataset.teamId);
    });
    teamTable.appendChild(this.teamTbodyEl);

    teamScroll.appendChild(teamTable);
    leftPanel.appendChild(teamScroll);
    this.rootEl.appendChild(leftPanel);

    // =========================================================================
    // RIGHT COLUMN: Top 50% (3 horizontal panes) + Bottom 50% (Selected Roster)
    // =========================================================================
    const rightCol = document.createElement('div');
    rightCol.className = 'flex-1 min-w-0 h-full flex flex-col min-h-0';

    // Top 50%: 3 horizontal sub-panels
    const topRight = document.createElement('section');
    topRight.className = 'h-1/2 min-h-0 border-b border-slate-200 flex w-full overflow-hidden bg-slate-50';

    // Top-Left (narrow): Large crest + team name + 1st/2nd Kit selector
    const topLeftPane = document.createElement('div');
    topLeftPane.className = 'w-44 lg:w-48 shrink-0 h-full border-r border-slate-200 bg-white p-2.5 flex flex-col items-center justify-between gap-2 overflow-hidden';

    const crestWrap = document.createElement('div');
    crestWrap.className = 'flex-1 min-h-0 flex flex-col items-center justify-center gap-1.5 text-center w-full';
    this.crestBoxEl = document.createElement('div');
    this.crestBoxEl.className = 'w-32 h-32 lg:w-36 lg:h-36 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-center shrink-0';
    this.teamNameBadgeEl = document.createElement('div');
    this.teamNameBadgeEl.className = 'text-xs font-semibold text-slate-700 leading-snug line-clamp-2 px-1';
    this.teamNameBadgeEl.textContent = 'No team selected';
    crestWrap.appendChild(this.crestBoxEl);
    crestWrap.appendChild(this.teamNameBadgeEl);
    topLeftPane.appendChild(crestWrap);

    const kitRow = document.createElement('div');
    kitRow.className = 'w-full flex gap-1 shrink-0';
    [
      { key: 'kit1', label: '1st Kit' },
      { key: 'kit2', label: '2nd Kit' }
    ].forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.selectedKitSlot === opt.key) return;
        this.selectedKitSlot = opt.key;
        this.#syncKitToggleStyles();
        this.#syncTeamPhotoPreview();
        this.#syncSelectedPlayerPreview();
      });
      kitRow.appendChild(btn);
      this.kitButtons[opt.key] = btn;
    });
    topLeftPane.appendChild(kitRow);
    topRight.appendChild(topLeftPane);

    // Top-Center (widest): 3D full-squad team photo (2 rows: 8 tallest in SW, 8 others in GB)
    this.centerStageEl = document.createElement('div');
    this.centerStageEl.className = 'flex-1 min-w-0 h-full border-r border-slate-200 bg-[#e8eaed] overflow-hidden';
    topRight.appendChild(this.centerStageEl);

    // Top-Right (narrow, same width class as crest pane): mini 3D preview of selected roster player
    const topRightPane = document.createElement('div');
    topRightPane.className = 'w-44 lg:w-48 shrink-0 h-full relative bg-[#e8eaed] overflow-hidden';

    this.playerViewportEl = document.createElement('div');
    this.playerViewportEl.className = 'w-full h-full';
    topRightPane.appendChild(this.playerViewportEl);

    this.playerCaptionEl = document.createElement('div');
    this.playerCaptionEl.className =
      'pointer-events-none select-none absolute inset-x-1.5 bottom-1.5 z-10 text-center text-[10px] font-medium text-slate-700 bg-white/85 backdrop-blur-xs border border-slate-200/80 rounded px-1.5 py-1 truncate shadow-xs';
    this.playerCaptionEl.textContent = 'Select a player';
    topRightPane.appendChild(this.playerCaptionEl);
    topRight.appendChild(topRightPane);

    rightCol.appendChild(topRight);

    // Bottom 50%: Selected team's roster
    const bottomRight = document.createElement('section');
    bottomRight.className = 'h-1/2 min-h-0 flex flex-col bg-white';

    const rosterBar = document.createElement('div');
    rosterBar.className = 'shrink-0 px-3 py-2 border-b border-slate-200 bg-slate-50/90 flex items-center justify-between gap-2';
    this.rosterHeaderEl = document.createElement('div');
    this.rosterHeaderEl.className = 'flex items-center gap-2 min-w-0 text-xs font-semibold text-slate-700 truncate';
    this.rosterHeaderEl.textContent = 'Roster — Select a team from the left list';
    rosterBar.appendChild(this.rosterHeaderEl);
    bottomRight.appendChild(rosterBar);

    const rosterScroll = document.createElement('div');
    rosterScroll.className = 'flex-1 min-h-0 overflow-auto';

    const rosterTable = document.createElement('table');
    rosterTable.className = 'w-full border-collapse text-[11px] leading-tight';

    const rosterThead = document.createElement('thead');
    rosterThead.className = 'sticky top-0 z-10 bg-slate-100 border-b border-slate-200 shadow-[0_1px_0_#e2e8f0]';
    this.rosterTheadRowEl = document.createElement('tr');
    rosterThead.appendChild(this.rosterTheadRowEl);
    rosterTable.appendChild(rosterThead);

    this.rosterTbodyEl = document.createElement('tbody');
    this.rosterTbodyEl.className = 'divide-y divide-slate-100';
    this.rosterTbodyEl.addEventListener('click', (evt) => {
      const tr = evt.target.closest('tr[data-player-id]');
      if (!tr) return;
      this.#selectRosterPlayer(tr.dataset.playerId);
    });
    rosterTable.appendChild(this.rosterTbodyEl);

    rosterScroll.appendChild(rosterTable);
    bottomRight.appendChild(rosterScroll);
    rightCol.appendChild(bottomRight);

    this.rootEl.appendChild(rightCol);

    this.#syncKitToggleStyles();
    this.#renderTeamHeaderCells();
    this.#renderRosterHeaderCells();
  }

  #syncKitToggleStyles() {
    for (const [key, btn] of Object.entries(this.kitButtons)) {
      styleToggleButton(btn, key === this.selectedKitSlot, 'flex-1 py-1');
    }
  }

  #renderStatusBanner(msg) {
    if (!this.statusBannerEl) return;
    if (!msg) {
      this.statusBannerEl.classList.add('hidden');
      this.statusBannerEl.textContent = '';
    } else {
      this.statusBannerEl.classList.remove('hidden');
      this.statusBannerEl.textContent = msg;
    }
  }

  #renderTeamHeaderCells() {
    if (!this.teamTheadRowEl) return;
    this.teamTheadRowEl.innerHTML = '';

    for (const col of TEAM_COLUMNS) {
      const th = document.createElement('th');
      const isSorted = this.teamSortKey === col.key;
      const alignCls =
        col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left';
      th.className = `${alignCls} px-1.5 py-2 font-semibold text-[10px] uppercase tracking-wider select-none cursor-pointer transition whitespace-nowrap ${
        isSorted ? 'text-slate-900 bg-slate-200/70' : 'text-slate-600 hover:bg-slate-200/40'
      }`;
      th.title = `${col.title} — click to sort`;
      const arrow = isSorted ? (this.teamSortDir > 0 ? ' ▲' : ' ▼') : '';
      th.textContent = `${col.label}${arrow}`;
      th.addEventListener('click', () => {
        if (this.teamSortKey === col.key) {
          this.teamSortDir = -this.teamSortDir;
        } else {
          this.teamSortKey = col.key;
          this.teamSortDir = col.numeric ? -1 : 1;
        }
        this.#renderTeamHeaderCells();
        this.#applyTeamSortAndRender();
      });
      this.teamTheadRowEl.appendChild(th);
    }
  }

  #renderRosterHeaderCells() {
    if (!this.rosterTheadRowEl) return;
    this.rosterTheadRowEl.innerHTML = '';

    for (const col of ROSTER_COLUMNS) {
      const th = document.createElement('th');
      const isSorted = this.rosterSortKey === col.key;
      const alignCls =
        col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left';
      th.className = `${alignCls} px-1.5 py-2 font-semibold text-[10px] uppercase tracking-wider select-none cursor-pointer transition whitespace-nowrap ${
        isSorted ? 'text-slate-900 bg-slate-200/70' : 'text-slate-600 hover:bg-slate-200/40'
      }`;
      th.title = `${col.title} — click to sort`;
      const arrow = isSorted ? (this.rosterSortDir > 0 ? ' ▲' : ' ▼') : '';
      th.textContent = `${col.label}${arrow}`;
      th.addEventListener('click', () => {
        if (this.rosterSortKey === col.key) {
          this.rosterSortDir = -this.rosterSortDir;
        } else {
          this.rosterSortKey = col.key;
          this.rosterSortDir = col.numeric && col.key !== 'shirtNumber' ? -1 : 1;
        }
        this.#renderRosterHeaderCells();
        this.#renderRosterTable();
      });
      this.rosterTheadRowEl.appendChild(th);
    }
  }

  #applyTeamSortAndRender() {
    const col = TEAM_COLUMNS.find((c) => c.key === this.teamSortKey) || TEAM_COLUMNS[4];
    const dir = this.teamSortDir;
    const key = col.key;

    this.sortedTeams = [...this.teams].sort((a, b) => {
      if (col.numeric) {
        const diff = (Number(a[key]) || 0) - (Number(b[key]) || 0);
        if (diff !== 0) return diff * dir;
        if (key === 'teamStars') {
          const sumDiff = (a.totalStars - b.totalStars) * dir;
          if (sumDiff !== 0) return sumDiff;
        }
      } else if (key === 'crest') {
        const va = a.crest?.type === 'flag' ? `0_${a.country}` : `1_${a.crest?.shape || ''}_${a.crest?.pattern || ''}`;
        const vb = b.crest?.type === 'flag' ? `0_${b.country}` : `1_${b.crest?.shape || ''}_${b.crest?.pattern || ''}`;
        const cmp = va.localeCompare(vb, 'en');
        if (cmp !== 0) return cmp * dir;
      } else {
        const cmp = String(a[key] || '').localeCompare(String(b[key] || ''), 'en', { sensitivity: 'base' });
        if (cmp !== 0) return cmp * dir;
      }
      return String(a.id).localeCompare(String(b.id));
    });

    this.#renderTeamsTable();
  }

  #renderTeamsTable() {
    if (!this.teamTbodyEl) return;
    if (this.teamSummaryEl) {
      const clubs = this.teams.filter((t) => t.type === 'club').length;
      const nats = this.teams.length - clubs;
      this.teamSummaryEl.textContent =
        this.teams.length > 0 ? `(${clubs} clubs · ${nats} national)` : '';
    }

    const parts = new Array(this.sortedTeams.length);
    for (let i = 0; i < this.sortedTeams.length; i++) {
      const t = this.sortedTeams[i];
      const isSel = t.id === this.selectedTeamId;
      const rowCls = isSel
        ? 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer'
        : 'hover:bg-slate-50 cursor-pointer';
      const isNat = t.type === 'national_team';
      const typeBadge = isNat
        ? '<span class="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide bg-indigo-100 text-indigo-800 border border-indigo-200">Nat</span>'
        : '<span class="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide bg-slate-100 text-slate-700 border border-slate-200">Club</span>';
      const flag = countryCodeToFlag(t.country);
      const crestHtml = renderCrestHtml(t.crest, { size: 16 });

      parts[i] =
        `<tr data-team-id="${escapeHtml(t.id)}" class="${rowCls}">` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${typeBadge}</td>` +
        `<td class="px-1.5 py-1 text-center text-sm leading-none" title="${escapeHtml(t.country)}">${flag}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap" title="${escapeHtml(t.country)}">${crestHtml}</td>` +
        `<td class="px-1.5 py-1 font-medium text-slate-900 truncate max-w-[175px]" title="${escapeHtml(t.fullName)}">${escapeHtml(t.shortName)}</td>` +
        `<td class="px-1.5 py-1 text-right font-mono tabular-nums ${teamSumCellClass(t.totalStars)}">${t.totalStars}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(t.teamStars)}</td>` +
        `</tr>`;
    }
    this.teamTbodyEl.innerHTML = parts.join('');
  }

  #getSelectedTeam() {
    return this.selectedTeamId ? this.teams.find((t) => t.id === this.selectedTeamId) || null : null;
  }

  #selectTeam(teamId) {
    if (this.selectedTeamId === teamId) return;
    const prevRow = this.selectedTeamId
      ? this.teamTbodyEl?.querySelector(`tr[data-team-id="${CSS.escape(this.selectedTeamId)}"]`)
      : null;
    if (prevRow) prevRow.className = 'hover:bg-slate-50 cursor-pointer';

    this.selectedTeamId = teamId;
    this.selectedPlayerId = null; // Default: no player selected upon switching team

    const nextRow = this.selectedTeamId
      ? this.teamTbodyEl?.querySelector(`tr[data-team-id="${CSS.escape(this.selectedTeamId)}"]`)
      : null;
    if (nextRow) nextRow.className = 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer';

    this.#syncTopIdentityPanel();
    this.#renderRosterTable();
    this.#syncTeamPhotoPreview();
    this.#syncSelectedPlayerPreview();
  }

  #selectRosterPlayer(playerId) {
    if (this.selectedPlayerId === playerId) return;
    const prevRow = this.selectedPlayerId
      ? this.rosterTbodyEl?.querySelector(`tr[data-player-id="${CSS.escape(this.selectedPlayerId)}"]`)
      : null;
    if (prevRow) prevRow.className = 'hover:bg-slate-50 cursor-pointer';

    this.selectedPlayerId = playerId;
    const nextRow = this.selectedPlayerId
      ? this.rosterTbodyEl?.querySelector(`tr[data-player-id="${CSS.escape(this.selectedPlayerId)}"]`)
      : null;
    if (nextRow) nextRow.className = 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer';

    this.#syncSelectedPlayerPreview();
  }

  #syncTopIdentityPanel() {
    const team = this.#getSelectedTeam();
    if (!this.crestBoxEl || !this.teamNameBadgeEl) return;
    if (!team) {
      this.crestBoxEl.innerHTML = '<span class="text-[11px] text-slate-400">—</span>';
      this.teamNameBadgeEl.textContent = 'No team selected';
      this.teamNameBadgeEl.title = '';
      return;
    }
    this.crestBoxEl.innerHTML = renderCrestHtml(team.crest, { size: 112 });
    this.teamNameBadgeEl.textContent = team.fullName;
    this.teamNameBadgeEl.title = team.fullName;
  }

  #syncTeamPhotoPreview() {
    const team = this.#getSelectedTeam();
    if (!team) {
      this.teamPhotoStage?.setTeam(null, null);
      return;
    }
    const activeKit = this.selectedKitSlot === 'kit2' ? team.kit2 : team.kit1;
    this.teamPhotoStage?.setTeam(team, activeKit);
  }

  #syncSelectedPlayerPreview() {
    const team = this.#getSelectedTeam();
    const player = team && this.selectedPlayerId
      ? team.resolvedRoster.find((p) => p.id === this.selectedPlayerId) || null
      : null;

    if (!player || !team) {
      this.miniStage?.setPlayer(null, null);
      if (this.playerCaptionEl) {
        this.playerCaptionEl.textContent = team ? 'Select a player' : 'No team selected';
      }
      return;
    }

    const activeKit = this.selectedKitSlot === 'kit2' ? team.kit2 : team.kit1;
    this.miniStage?.setPlayer(player, activeKit);
    if (this.playerCaptionEl) {
      const flag = countryCodeToFlag(player.country);
      this.playerCaptionEl.textContent = `#${player.shirtNumber} ${flag} ${player.lastName} (${player.role})`;
      this.playerCaptionEl.title = `#${player.shirtNumber} ${player.firstName} ${player.lastName} · ${player.role}`;
    }
  }

  #renderRosterTable() {
    if (!this.rosterTbodyEl) return;
    const team = this.#getSelectedTeam();

    if (!team) {
      if (this.rosterHeaderEl) {
        this.rosterHeaderEl.textContent = 'Roster — Select a team from the left list';
      }
      this.rosterTbodyEl.innerHTML =
        '<tr><td colspan="15" class="px-3 py-6 text-center text-xs text-slate-400">No team selected.</td></tr>';
      return;
    }

    if (this.rosterHeaderEl) {
      const crestHtml = renderCrestHtml(team.crest, { size: 16 });
      const avg = (team.totalStars / Math.max(1, team.resolvedRoster.length)).toFixed(1);
      this.rosterHeaderEl.innerHTML =
        `${crestHtml}` +
        `<span class="truncate">${escapeHtml(team.fullName)}</span>` +
        `<span class="text-[11px] font-normal text-slate-500 shrink-0">(${team.resolvedRoster.length} players · sum ${team.totalStars} · avg ${avg}★)</span>`;
    }

    const col = ROSTER_COLUMNS.find((c) => c.key === this.rosterSortKey) || ROSTER_COLUMNS[4];
    const dir = this.rosterSortDir;
    const key = col.key;

    const sortedRoster = [...team.resolvedRoster].sort((a, b) => {
      if (key === 'role') {
        const ra = ROLE_ORDER[a.role] ?? 99;
        const rb = ROLE_ORDER[b.role] ?? 99;
        if (ra !== rb) return (ra - rb) * dir;
        if (b.sum !== a.sum) return b.sum - a.sum;
        return a.shirtNumber - b.shirtNumber;
      }
      if (col.numeric) {
        const diff = (Number(a[key]) || 0) - (Number(b[key]) || 0);
        if (diff !== 0) return diff * dir;
      } else {
        const cmp = String(a[key] || '').localeCompare(String(b[key] || ''), 'en', { sensitivity: 'base' });
        if (cmp !== 0) return cmp * dir;
      }
      return a.shirtNumber - b.shirtNumber;
    });

    const parts = new Array(sortedRoster.length);
    for (let i = 0; i < sortedRoster.length; i++) {
      const p = sortedRoster[i];
      const isSel = p.id === this.selectedPlayerId;
      const rowCls = isSel
        ? 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer'
        : 'hover:bg-slate-50 cursor-pointer';
      const flag = countryCodeToFlag(p.country);
      const roleStr = p.role || '—';
      const footLbl = p.preferredFoot === 'left' ? 'L' : 'R';

      parts[i] =
        `<tr data-player-id="${escapeHtml(p.id)}" class="${rowCls}">` +
        `<td class="px-1.5 py-1 text-right font-mono text-slate-500 tabular-nums">${p.shirtNumber}</td>` +
        `<td class="px-1.5 py-1 text-center text-sm leading-none" title="${escapeHtml(p.country)}">${flag}</td>` +
        `<td class="px-1.5 py-1 text-slate-800 whitespace-nowrap">${escapeHtml(p.firstName)}</td>` +
        `<td class="px-1.5 py-1 font-medium text-slate-900 whitespace-nowrap">${escapeHtml(p.lastName)}</td>` +
        `<td class="px-1.5 py-1 text-center"><span class="inline-block min-w-[24px] px-1 rounded border text-[10px] font-semibold ${roleBadgeClass(p.role)}">${escapeHtml(roleStr)}</span></td>` +
        `<td class="px-1.5 py-1 text-right font-mono text-slate-600 tabular-nums">${p.heightCm}</td>` +
        `<td class="px-1.5 py-1 text-right font-mono text-slate-600 tabular-nums">${p.weightKg}</td>` +
        `<td class="px-1.5 py-1 text-center font-mono text-slate-600">${footLbl}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.strength)}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.technique)}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.speed)}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.stamina)}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.agility)}</td>` +
        `<td class="px-1 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.intelligence)}</td>` +
        `<td class="px-1.5 py-1 text-center font-mono tabular-nums ${playerSumCellClass(p.sum)}">${p.sum}</td>` +
        `</tr>`;
    }
    this.rosterTbodyEl.innerHTML = parts.join('');
  }

  #handleKeyDown(evt) {
    if (!this.isActive || this.sortedTeams.length === 0) return;
    if (evt.key !== 'ArrowDown' && evt.key !== 'ArrowUp') return;
    const tag = evt.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    evt.preventDefault();
    const curIdx = this.selectedTeamId
      ? this.sortedTeams.findIndex((t) => t.id === this.selectedTeamId)
      : -1;
    const nextIdx = evt.key === 'ArrowDown'
      ? Math.min(this.sortedTeams.length - 1, curIdx + 1)
      : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
    const nextTeam = this.sortedTeams[nextIdx];
    if (!nextTeam) return;

    this.#selectTeam(nextTeam.id);
    const row = this.teamTbodyEl?.querySelector(`tr[data-team-id="${CSS.escape(nextTeam.id)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }
}
