import { Config } from '../config.js';
import { getFormation, listFormations, assignTeamPlayersToFormation } from '../formations.js';
import { resolveTeamKitToMannequinKit } from '../kit.js';
import { TacticsTab } from './tactics-tab.js';
import {
  createControlSection,
  styleToggleButton,
  buildHumanControlsWidget
} from '../ui-helpers.js';

let cachedMatchDatasets = null;

async function loadMatchDatasets() {
  if (cachedMatchDatasets) return cachedMatchDatasets;
  const fetchJson = async (urls) => {
    for (const url of urls) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (_) { /* try next */ }
    }
    return null;
  };

  const [teamsData, playersData] = await Promise.all([
    fetchJson(['./data/teams.json', '../data/teams.json', '/data/teams.json']),
    fetchJson(['./data/players.json', '../data/players.json', '/data/players.json'])
  ]);

  const playersById = new Map();
  const playersList = Array.isArray(playersData) ? playersData : (playersData?.players || []);
  for (const p of playersList) {
    const sum =
      (Number(p.strength) || 0) +
      (Number(p.technique) || 0) +
      (Number(p.speed) || 0) +
      (Number(p.stamina) || 0) +
      (Number(p.agility) || 0) +
      (Number(p.intelligence) || 0);
    playersById.set(p.id, { ...p, sum });
  }

  const rawTeams = Array.isArray(teamsData) ? teamsData : (teamsData?.teams || []);
  const teams = rawTeams.map((t) => {
    const roster = (t.roster || []).map((slot) => {
      const p = playersById.get(slot.playerId);
      return p ? { ...p, shirtNumber: slot.shirtNumber } : null;
    }).filter(Boolean);
    return { ...t, roster };
  });

  // Sort cleanly: Clubs A-Z, then National Teams A-Z
  teams.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'club' ? -1 : 1;
    return (a.shortName || a.name || '').localeCompare(b.shortName || b.name || '');
  });

  cachedMatchDatasets = { teams, playersById };
  return cachedMatchDatasets;
}

function resolveMatchSkinHex(skinId) {
  const entry = Config.skinPalette.find((s) => s.id === skinId);
  return entry ? entry.hex : Config.defaultAppearance.skinColor;
}

function resolveMatchHairHex(hairId) {
  const entry = Config.hairPalette.find((h) => h.id === hairId);
  return entry ? entry.hex : Config.defaultAppearance.hairColor;
}

/**
 * Clean gameplay preview tab (`Match`):
 *  - Full 11 vs. 11 match with Referee + 2 Linesmen and Match Rules always active.
 *  - Zero Tactics debug overlays (no FSM badges, target lines, corridors, measurement grid, or subsystem pills).
 *  - Non-controllable broadcast camera locked to TV-Auto (`tvAuto`).
 *  - Minimal Match sidebar: Team A & B dropdowns (from `data/teams.json`), 1st/2nd Kit toggle,
 *    Formation selector with automatic best-role / foot-side / central-height player assignment,
 *    CPU / Human control toggle, and Restart Match button.
 */
export class MatchTab extends TacticsTab {
  constructor(context) {
    super(context);
    this.id = 'match';
    this.label = 'Match';
    this.capabilities = null; // Hide Tactics subsystem pills in Match preview
    this.showMeasurementGrid = false;
    this.lockedCameraMode = 'tvAuto';

    this.matchRulesEnabled = true;
    this.officialsEnabled = true;
    this.showTargetLines = false;
    this.showBadges = false;
    this.showBallMarker = false;
    this.showCpuActiveRings = true;
    this.teamGamerModes = { A: 'cpu', B: 'cpu' };

    this.teamsList = [];
    this.selectedTeamIds = { A: null, B: null };
    this.selectedKitSlots = { A: 'kit1', B: 'kit1' };
    this._datasetsLoading = false;

    this.matchSelects = { A: null, B: null };
    this.matchKitButtons = { A: {}, B: {} };
    this.matchFormationButtons = { A: {}, B: {} };
    this.matchControlButtons = { A: {}, B: {} };
    this.matchHumanWraps = { A: null, B: null };
    this.matchHumanWidgets = { A: null, B: null };
    this.matchDatasetNoticeEl = null;
  }

  getSelectedTeam(teamId) {
    const id = this.selectedTeamIds[teamId];
    return this.teamsList.find((t) => t.id === id) || null;
  }

  getSelectedRawKit(teamId) {
    const team = this.getSelectedTeam(teamId);
    if (!team) return null;
    const slot = this.selectedKitSlots[teamId] || 'kit1';
    return team[slot] || team.kit1 || null;
  }

  getTeamKitForOfficials(teamId) {
    const raw = this.getSelectedRawKit(teamId);
    if (raw) {
      return resolveTeamKitToMannequinKit(raw, { isGoalkeeper: false });
    }
    return super.getTeamKitForOfficials(teamId);
  }

  #ensureDatasetsLoaded() {
    if (this.teamsList.length > 0 || this._datasetsLoading) return;
    this._datasetsLoading = true;
    loadMatchDatasets().then(({ teams }) => {
      this._datasetsLoading = false;
      this.teamsList = teams || [];
      if (this.teamsList.length >= 2) {
        if (!this.selectedTeamIds.A) this.selectedTeamIds.A = this.teamsList[0].id;
        if (!this.selectedTeamIds.B) this.selectedTeamIds.B = this.teamsList[1].id;
      } else if (this.teamsList.length === 1) {
        this.selectedTeamIds.A = this.teamsList[0].id;
        this.selectedTeamIds.B = this.teamsList[0].id;
      }
      this.#populateTeamSelects();
      if (this.isActive && this.actors.length > 0) {
        this.applyMatchRostersToActors();
        this.syncUI();
      }
    });
  }

  #populateTeamSelects() {
    for (const teamId of ['A', 'B']) {
      const sel = this.matchSelects[teamId];
      if (!sel) continue;
      sel.innerHTML = '';
      if (this.teamsList.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = teamId === 'A' ? 'Default Blue XI' : 'Default Red XI';
        sel.appendChild(opt);
        continue;
      }
      for (const team of this.teamsList) {
        const opt = document.createElement('option');
        opt.value = team.id;
        const typeTag = team.type === 'national' ? ' [NAT]' : '';
        opt.textContent = `${team.shortName || team.name}${typeTag}`;
        if (team.id === this.selectedTeamIds[teamId]) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
    }
    if (this.matchDatasetNoticeEl) {
      this.matchDatasetNoticeEl.classList.toggle('hidden', this.teamsList.length > 0);
    }
  }

  /**
   * Maps each team's 16-player dataset roster onto the 11 roles of its active tactical formation
   * via `assignTeamPlayersToFormation` (best star-sum per role, foot-side alignment, taller closer
   * to longitudinal center axis) and applies all physique, head, skill, shirt-number, and kit traits.
   */
  applyMatchRostersToActors() {
    if (this.actors.length === 0) return;

    for (const teamId of ['A', 'B']) {
      const team = this.getSelectedTeam(teamId);
      const rawKit = this.getSelectedRawKit(teamId);
      this.teamDisplayNames[teamId] = team
        ? (team.shortName || team.name || (teamId === 'A' ? 'BLUE' : 'RED')).toUpperCase()
        : (teamId === 'A' ? 'BLUE' : 'RED');

      const teamActors = this.actors.filter((a) => a.teamId === teamId);
      const formationId = this.teamFormations[teamId];
      const formation = getFormation(formationId);

      if (!team || !Array.isArray(team.roster) || team.roster.length === 0) {
        continue;
      }

      const assigned = assignTeamPlayersToFormation(team.roster, formationId);
      teamActors.forEach((actor, idx) => {
        const entry = assigned[idx];
        const role = entry?.role || formation.roles[idx % formation.roles.length];
        const player = entry?.player || null;
        actor.role = role;

        if (!player) return;
        const resolvedKit = rawKit
          ? resolveTeamKitToMannequinKit(rawKit, { isGoalkeeper: role.line === 'gk' })
          : null;

        actor.mannequin.shirtNumber = player.shirtNumber ?? (idx + 1);
        actor.mannequin.syncAestheticsFrom(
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
              skinColor: resolveMatchSkinHex(player.skinColor),
              hairColor: resolveMatchHairHex(player.hairColor)
            },
            ...(resolvedKit ? { kit: resolvedKit } : {}),
            preferredFoot: player.preferredFoot,
            strength: player.strength,
            technique: player.technique,
            speed: player.speed,
            stamina: player.stamina,
            agility: player.agility,
            intelligence: player.intelligence
          },
          { physical: true, sport: true, kit: Boolean(resolvedKit) }
        );
        actor.mannequin.update(0);
      });
    }

    this.applyOfficialKits();
  }

  onActivate() {
    this.#ensureDatasetsLoaded();
    super.onActivate();
  }

  onAfterReset() {
    this.isRandomized = true; // Prevent TacticsTab uniform physique overwrite
    this.applyMatchRostersToActors();

    // Start cleanly with a live kickoff from center spot!
    const matchPlayers = this.actors.map((a) => ({
      id: a.id,
      teamId: a.teamId,
      teamSide: a.teamSide,
      isGk: a.role.line === 'gk',
      x: a.mannequin.rootPosition.x,
      z: a.mannequin.rootPosition.z,
      hasBall: false,
      currentPose: a.mannequin.poseController.currentPose,
      isTransitioning: false
    }));
    this.possessionTeam = 'A';
    this.ballWorldPos = { x: 0, z: 0 };
    this.matchRules.startKickoff('A', matchPlayers);
  }

  buildSidebarControls(container) {
    this.#ensureDatasetsLoaded();

    const formations = listFormations();
    const teamsMeta = [
      { teamId: 'A', title: 'Home Team (→)', dotClass: 'bg-sky-500' },
      { teamId: 'B', title: 'Away Team (←)', dotClass: 'bg-red-600' }
    ];

    teamsMeta.forEach(({ teamId, title, dotClass }) => {
      const sec = createControlSection(title);

      // 1. Team dropdown
      const selectRow = document.createElement('div');
      selectRow.className = 'flex items-center gap-1.5';
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full ${dotClass} shrink-0`;
      const sel = document.createElement('select');
      sel.className = 'flex-1 min-w-0 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md px-2 py-1 focus:outline-none focus:ring-1 focus:ring-slate-500';
      sel.addEventListener('change', () => {
        this.selectedTeamIds[teamId] = sel.value || null;
        this.applyMatchRostersToActors();
        this.syncUI();
      });
      this.matchSelects[teamId] = sel;
      selectRow.appendChild(dot);
      selectRow.appendChild(sel);
      sec.appendChild(selectRow);

      // 2. 1st / 2nd Kit selector
      const kitRow = document.createElement('div');
      kitRow.className = 'flex items-center justify-between gap-2';
      const kitLbl = document.createElement('span');
      kitLbl.className = 'text-xs text-slate-600';
      kitLbl.textContent = 'Kit';
      const kitGrp = document.createElement('div');
      kitGrp.className = 'flex gap-1';
      [
        { key: 'kit1', label: '1st' },
        { key: 'kit2', label: '2nd' }
      ].forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opt.label;
        btn.addEventListener('click', () => {
          if (this.selectedKitSlots[teamId] === opt.key) return;
          this.selectedKitSlots[teamId] = opt.key;
          this.applyMatchRostersToActors();
          this.syncUI();
        });
        kitGrp.appendChild(btn);
        this.matchKitButtons[teamId][opt.key] = btn;
      });
      kitRow.appendChild(kitLbl);
      kitRow.appendChild(kitGrp);
      sec.appendChild(kitRow);

      // 3. Formation selector
      const formRow = document.createElement('div');
      formRow.className = 'space-y-1';
      const formLbl = document.createElement('div');
      formLbl.className = 'text-xs text-slate-600';
      formLbl.textContent = 'Formation';
      const formGrp = document.createElement('div');
      formGrp.className = 'flex flex-wrap gap-1';
      formations.forEach((f) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = f.label;
        btn.title = f.description;
        btn.addEventListener('click', () => {
          this.setTeamFormation(teamId, f.id);
          this.applyMatchRostersToActors();
          this.syncUI();
        });
        formGrp.appendChild(btn);
        this.matchFormationButtons[teamId][f.id] = btn;
      });
      formRow.appendChild(formLbl);
      formRow.appendChild(formGrp);
      sec.appendChild(formRow);

      // 4. Control (CPU / Human)
      const ctrlRow = document.createElement('div');
      ctrlRow.className = 'flex items-center justify-between gap-2';
      const ctrlLbl = document.createElement('span');
      ctrlLbl.className = 'text-xs text-slate-600';
      ctrlLbl.textContent = 'Control';
      const ctrlGrp = document.createElement('div');
      ctrlGrp.className = 'flex gap-1';
      [
        { key: 'cpu',   label: 'CPU' },
        { key: 'human', label: 'Human' }
      ].forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opt.label;
        btn.addEventListener('click', () => {
          this.setTeamGamerMode(teamId, opt.key);
        });
        ctrlGrp.appendChild(btn);
        this.matchControlButtons[teamId][opt.key] = btn;
      });
      ctrlRow.appendChild(ctrlLbl);
      ctrlRow.appendChild(ctrlGrp);
      sec.appendChild(ctrlRow);

      // Compact Human controls selector shown only when Human is active
      const humanWrap = document.createElement('div');
      humanWrap.className = 'hidden pt-1 border-t border-slate-200/70';
      const widget = buildHumanControlsWidget({
        onSelectMode: (mode) => this.setTeamHumanInputMode(teamId, mode),
        gamepadProvider: this.humanProviders.gamepad1,
        compact: true
      });
      humanWrap.appendChild(widget.element);
      this.matchHumanWraps[teamId] = humanWrap;
      this.matchHumanWidgets[teamId] = widget;
      sec.appendChild(humanWrap);

      container.appendChild(sec);
    });

    // Restart Match section
    const matchSec = createControlSection('Match');
    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'w-full py-1.5 px-3 text-xs font-semibold rounded-md bg-slate-900 hover:bg-slate-800 text-white transition cursor-pointer';
    restartBtn.textContent = 'Restart Match';
    restartBtn.addEventListener('click', () => {
      this.onReset();
    });
    matchSec.appendChild(restartBtn);

    const notice = document.createElement('div');
    notice.className = 'text-[10px] text-slate-500 hidden';
    notice.textContent = 'Team datasets load when served over HTTP (fallback kits active).';
    this.matchDatasetNoticeEl = notice;
    matchSec.appendChild(notice);
    container.appendChild(matchSec);

    this.#populateTeamSelects();
  }

  syncUI() {
    for (const teamId of ['A', 'B']) {
      const sel = this.matchSelects[teamId];
      if (sel && this.selectedTeamIds[teamId] && sel.value !== this.selectedTeamIds[teamId]) {
        sel.value = this.selectedTeamIds[teamId];
      }
      for (const [k, btn] of Object.entries(this.matchKitButtons[teamId])) {
        styleToggleButton(btn, this.selectedKitSlots[teamId] === k, 'px-2.5 py-0.5 text-[11px]');
      }
      for (const [fId, btn] of Object.entries(this.matchFormationButtons[teamId])) {
        styleToggleButton(btn, this.teamFormations[teamId] === fId, 'px-2 py-0.5 text-[11px]');
      }
      for (const [mode, btn] of Object.entries(this.matchControlButtons[teamId])) {
        styleToggleButton(btn, this.teamGamerModes[teamId] === mode, 'px-2.5 py-0.5 text-[11px]');
      }
      const isHuman = this.teamGamerModes[teamId] === 'human';
      if (this.matchHumanWraps[teamId]) {
        this.matchHumanWraps[teamId].classList.toggle('hidden', !isHuman);
      }
      if (isHuman && this.matchHumanWidgets[teamId]) {
        const otherId = teamId === 'A' ? 'B' : 'A';
        const disabledModes = this.teamGamerModes[otherId] === 'human'
          ? [this.teamHumanInputModes[otherId]]
          : [];
        this.matchHumanWidgets[teamId].sync(this.teamHumanInputModes[teamId], disabledModes);
      }
    }
  }
}
