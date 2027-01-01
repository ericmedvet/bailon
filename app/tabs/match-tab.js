import { Config } from '../config.js';
import { getFormation, listFormations, assignTeamPlayersToFormation } from '../formations.js';
import { resolveTeamKitToMannequinKit } from '../kit.js';
import { renderCrestHtml } from '../crest.js';
import { TacticsTab } from './tactics-tab.js';
import {
  createControlSection,
  styleToggleButton,
  buildHumanControlsWidget
} from '../ui-helpers.js';

const FIFA_COUNTRY_ABBR = {
  AR: 'ARG', FR: 'FRA', ES: 'ESP', GB: 'ENG', BR: 'BRA',
  PT: 'POR', NL: 'NED', BE: 'BEL', IT: 'ITA', DE: 'GER',
  HR: 'CRO', MA: 'MAR', CO: 'COL', UY: 'URU', MX: 'MEX',
  US: 'USA', JP: 'JPN', SN: 'SEN', CH: 'SUI', IR: 'IRN',
  DK: 'DEN', KR: 'KOR', AT: 'AUT', EC: 'ECU', SE: 'SWE'
};

const CLUB_PREFIX_STOPWORDS = new Set([
  'FC', 'AC', 'SC', 'CF', 'CD', 'CA', 'AS', 'US', 'SS', 'RC', 'SD', 'UD',
  'FK', 'SK', 'SV', 'VFB', 'VFL', 'TSV', 'DEP', 'DEPORTIVO', 'CLUB',
  'REAL', 'ATLETICO', 'SPORTING', 'OLYMPIQUE', 'INTER', 'DYNAMO', 'CSKA',
  'LOKOMOTIV', 'CS', 'CR', 'SE', 'EC', 'AA', 'NK', 'HNK', 'GNK', 'RS', 'WA'
]);

function computeTeamAbbreviation(team, fallback = 'TEM') {
  if (!team) return fallback;
  if (team.type === 'national' && team.country) {
    const code = String(team.country).toUpperCase();
    return FIFA_COUNTRY_ABBR[code] || code.slice(0, 3);
  }
  const raw = String(team.shortName || team.fullName || team.name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim();
  if (!raw) return fallback;
  const words = raw.split(/\s+/).filter(Boolean);
  const meaningful = words.filter((w) => !CLUB_PREFIX_STOPWORDS.has(w.toUpperCase()) && !/^\d+$/.test(w));
  const targetWord = meaningful[0] || words[0] || fallback;
  if (targetWord.length >= 3) {
    return targetWord.slice(0, 3).toUpperCase();
  }
  const joined = (meaningful.length > 0 ? meaningful : words).join('');
  return joined.slice(0, 3).toUpperCase().padEnd(3, 'X');
}

function normalizePlayerStars(player, mannequin) {
  let sum;
  if (player && Number.isFinite(player.sum)) {
    sum = player.sum;
  } else if (mannequin) {
    sum =
      (Number(mannequin.strength) || 3) +
      (Number(mannequin.technique) || 3) +
      (Number(mannequin.speed) || 3) +
      (Number(mannequin.stamina) || 3) +
      (Number(mannequin.agility) || 3) +
      (Number(mannequin.intelligence) || 3);
  } else {
    sum = 18;
  }
  return Math.max(1, Math.min(5, Math.round(1 + 4 * ((sum - 6) / 24))));
}

function formatHudPlayerName(actor) {
  const p = actor?.playerData;
  if (p && (p.lastName || p.firstName)) {
    const firstInit = p.firstName ? `${String(p.firstName).trim().charAt(0)}. ` : '';
    const last = String(p.lastName || p.firstName).trim();
    return `${firstInit}${last}`.toUpperCase();
  }
  const num = actor?.mannequin?.shirtNumber;
  const role = actor?.role?.code || 'PLR';
  return num ? `#${num} ${role}` : role;
}

function buildStarsHtml(stars) {
  const colorClass = stars <= 1
    ? 'text-rose-400'
    : stars >= 5
      ? 'text-emerald-400'
      : 'text-amber-300';
  let out = '';
  for (let i = 1; i <= 5; i++) {
    out += i <= stars
      ? `<span class="${colorClass}">★</span>`
      : '<span class="text-white/25">★</span>';
  }
  return out;
}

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
    this.useCustomMatchHud = true;
    this.teamGamerModes = { A: 'cpu', B: 'cpu' };

    this.teamsList = [];
    this.selectedTeamIds = { A: null, B: null };
    this.selectedKitSlots = { A: 'kit1', B: 'kit1' };
    this._datasetsLoading = false;

    this.matchHudRoot = null;
    this.scoreHudEls = null;
    this.playerHudEls = { A: null, B: null };
    this._lastScoreCrestKey = '';
    this._lastPlayerHudKey = { A: '', B: '' };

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
        actor.playerData = player;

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
    this._lastScoreCrestKey = '';
    this._lastPlayerHudKey.A = '';
    this._lastPlayerHudKey.B = '';
    this.onUpdateCustomHud();
  }

  #buildMatchHudOverlay() {
    if (this.matchHudRoot) return;
    const root = document.createElement('div');
    root.className = 'pointer-events-none absolute inset-0 overflow-hidden select-none z-20 hidden';

    // 1. Minimalist Broadcast Scoreboard — Top-Left (Crest + 3-letter Abbr + Score + Abbr + Crest)
    const scoreWrap = document.createElement('div');
    scoreWrap.className = 'match-hud-font absolute top-3 left-3 flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-slate-950/85 backdrop-blur-xs border border-white/20 shadow-lg';

    const barA = document.createElement('span');
    barA.className = 'w-1.5 h-7 rounded-full bg-sky-400 shrink-0';
    const crestA = document.createElement('div');
    crestA.className = 'flex items-center justify-center w-7 h-7 shrink-0';
    const abbrA = document.createElement('span');
    abbrA.className = 'text-[26px] leading-none text-white tracking-wider';
    abbrA.textContent = 'HOM';

    const scoreBox = document.createElement('div');
    scoreBox.className = 'flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-white/10 border border-white/15';
    const scoreA = document.createElement('span');
    scoreA.className = 'text-[30px] leading-none text-amber-300 tabular-nums';
    scoreA.textContent = '0';
    const scoreSep = document.createElement('span');
    scoreSep.className = 'text-[24px] leading-none text-white/50';
    scoreSep.textContent = '-';
    const scoreB = document.createElement('span');
    scoreB.className = 'text-[30px] leading-none text-amber-300 tabular-nums';
    scoreB.textContent = '0';
    scoreBox.append(scoreA, scoreSep, scoreB);

    const abbrB = document.createElement('span');
    abbrB.className = 'text-[26px] leading-none text-white tracking-wider';
    abbrB.textContent = 'AWY';
    const crestB = document.createElement('div');
    crestB.className = 'flex items-center justify-center w-7 h-7 shrink-0';
    const barB = document.createElement('span');
    barB.className = 'w-1.5 h-7 rounded-full bg-red-600 shrink-0';

    scoreWrap.append(barA, crestA, abbrA, scoreBox, abbrB, crestB, barB);
    root.appendChild(scoreWrap);
    this.scoreHudEls = { wrap: scoreWrap, crestA, abbrA, scoreA, scoreB, abbrB, crestB };

    // 2. Bottom-Left (Home / A) & Bottom-Right (Away / B) Player Cards:
    //    Row 1: Player Name + Preferred Foot badge (L / R)
    //    Row 2: Normalized Total Stars [1..5]
    //    Row 3: Stamina bar (no label, no percentage text)
    for (const teamId of ['A', 'B']) {
      const isHome = teamId === 'A';
      const card = document.createElement('div');
      card.className = isHome
        ? 'match-hud-font absolute bottom-3 left-3 w-56 px-3 py-2 rounded-xl bg-slate-950/85 backdrop-blur-xs border border-white/20 border-l-4 border-l-sky-400 shadow-lg flex flex-col gap-1 hidden'
        : 'match-hud-font absolute bottom-3 right-3 w-56 px-3 py-2 rounded-xl bg-slate-950/85 backdrop-blur-xs border border-white/20 border-r-4 border-r-red-600 shadow-lg flex flex-col gap-1 hidden';

      const row1 = document.createElement('div');
      row1.className = isHome
        ? 'flex items-center justify-between gap-2'
        : 'flex flex-row-reverse items-center justify-between gap-2';

      const nameEl = document.createElement('span');
      nameEl.className = 'text-[24px] leading-none text-white truncate tracking-wide';
      nameEl.textContent = '-';

      const footEl = document.createElement('span');
      footEl.className = 'px-1.5 py-0.5 rounded bg-white/15 border border-white/20 text-[15px] leading-none text-amber-200 shrink-0';
      footEl.textContent = 'R';

      row1.append(nameEl, footEl);

      const starsEl = document.createElement('div');
      starsEl.className = isHome
        ? 'flex items-center gap-0.5 text-[18px] leading-none'
        : 'flex items-center justify-end gap-0.5 text-[18px] leading-none';

      const stamTrack = document.createElement('div');
      stamTrack.className = 'w-full h-2.5 rounded-full bg-white/20 overflow-hidden mt-0.5';
      const stamFill = document.createElement('div');
      stamFill.className = 'h-full rounded-full bg-emerald-400';
      stamFill.style.width = '100%';
      stamTrack.appendChild(stamFill);

      card.append(row1, starsEl, stamTrack);
      root.appendChild(card);
      this.playerHudEls[teamId] = { card, nameEl, footEl, starsEl, stamFill };
    }

    this.matchHudRoot = root;
  }

  onUpdateCustomHud() {
    if (!this.matchHudRoot) return;
    this.matchHudRoot.classList.toggle('hidden', !this.isActive);
    if (!this.isActive) return;

    // 1. Update top-left broadcast scoreboard
    if (this.scoreHudEls) {
      const teamA = this.getSelectedTeam('A');
      const teamB = this.getSelectedTeam('B');
      const crestKey = `${teamA?.id || 'defA'}:${teamB?.id || 'defB'}`;
      if (crestKey !== this._lastScoreCrestKey) {
        this._lastScoreCrestKey = crestKey;
        this.scoreHudEls.abbrA.textContent = computeTeamAbbreviation(teamA, 'BLU');
        this.scoreHudEls.abbrB.textContent = computeTeamAbbreviation(teamB, 'RED');
        this.scoreHudEls.crestA.innerHTML = teamA?.crest
          ? renderCrestHtml(teamA.crest, { size: 28 })
          : '<span class="w-5 h-5 rounded-full bg-sky-500 border border-white/60 inline-block"></span>';
        this.scoreHudEls.crestB.innerHTML = teamB?.crest
          ? renderCrestHtml(teamB.crest, { size: 28 })
          : '<span class="w-5 h-5 rounded-full bg-red-600 border border-white/60 inline-block"></span>';
      }
      this.scoreHudEls.scoreA.textContent = String(this.matchRules?.score?.A ?? 0);
      this.scoreHudEls.scoreB.textContent = String(this.matchRules?.score?.B ?? 0);
    }

    // 2. Update bottom-left (Team A) & bottom-right (Team B) active-player cards
    for (const teamId of ['A', 'B']) {
      const els = this.playerHudEls[teamId];
      if (!els) continue;
      const mode = this.teamGamerModes[teamId];
      const actor = mode !== 'off' ? this.teamActiveActors[teamId] : null;
      if (!actor) {
        els.card.classList.add('hidden');
        continue;
      }
      els.card.classList.remove('hidden');

      const pc = actor.controller;
      const m = actor.mannequin;
      const foot = (actor.playerData?.preferredFoot || m?.preferredFoot || 'right') === 'left' ? 'L' : 'R';
      const stars = normalizePlayerStars(actor.playerData, m);
      const nameStr = formatHudPlayerName(actor);
      const metaKey = `${actor.id}:${nameStr}:${foot}:${stars}`;
      if (metaKey !== this._lastPlayerHudKey[teamId]) {
        this._lastPlayerHudKey[teamId] = metaKey;
        els.nameEl.textContent = nameStr;
        els.footEl.textContent = foot;
        els.footEl.title = foot === 'L' ? 'Preferred Foot: Left' : 'Preferred Foot: Right';
        els.starsEl.innerHTML = buildStarsHtml(stars);
      }

      const stamPct = Math.max(0, Math.min(100, Math.round((pc?.stamina ?? 1) * 100)));
      els.stamFill.style.width = `${stamPct}%`;
      els.stamFill.className = pc?.isExhausted
        ? 'h-full rounded-full bg-rose-500'
        : (pc?.stamina ?? 1) < 0.35
          ? 'h-full rounded-full bg-amber-400'
          : 'h-full rounded-full bg-emerald-400';
    }
  }

  mount(container) {
    super.mount(container);
    this.#buildMatchHudOverlay();
  }

  onActivate() {
    this.#ensureDatasetsLoaded();
    this.#buildMatchHudOverlay();
    const viewport = document.getElementById('viewport-container');
    if (viewport && this.matchHudRoot && !this.matchHudRoot.parentNode) {
      viewport.appendChild(this.matchHudRoot);
    }
    super.onActivate();
    this.onUpdateCustomHud();
  }

  onDeactivate() {
    super.onDeactivate();
    if (this.matchHudRoot) {
      this.matchHudRoot.classList.add('hidden');
    }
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
