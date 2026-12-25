import { Config } from '../config.js';
import { Mannequin } from '../mannequin.js';
import { resolveTeamKitToMannequinKit } from '../kit.js';
import {
  countryCodeToFlag,
  ROLE_ORDER,
  escapeHtml,
  roleBadgeClass,
  renderSkillStarsHtml
} from '../crest.js';

const COLUMNS = [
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

const FIXED_PREVIEW_KIT = {
  shirt: { model: 'solid', colors: [0x2563eb, 0xf8fafc, 0x18181b] },
  shorts: { model: 'long', color: 0x1e293b },
  socks: { model: 'long', color: 0xf8fafc }
};

function resolveSkinHex(skinId) {
  const entry = Config.skinPalette.find((s) => s.id === skinId);
  return entry ? entry.hex : Config.defaultAppearance.skinColor;
}

function resolveHairHex(hairId) {
  const entry = Config.hairPalette.find((h) => h.id === hairId);
  return entry ? entry.hex : Config.defaultAppearance.hairColor;
}

function sumCellClass(sum) {
  if (sum >= 6 && sum <= 10) return 'text-rose-600 font-bold';
  if (sum >= 26 && sum <= 30) return 'text-emerald-600 font-bold';
  return 'text-slate-800 font-semibold';
}

/**
 * Players tab: split-view roster explorer with a large sortable player table on the left
 * (loaded from data/players.json) and a close-up semi-frontal (5 deg) 3D preview of the
 * selected player in fixed SW (standingWide) pose on the right, using a uniform kit.
 */
export class PlayersTab {
  constructor({ mannequin, ball, sceneRenderer, physicsWorld }) {
    this.id = 'players';
    this.label = 'Players';
    this.managesSimulation = true;
    this.layoutMode = 'wide-left';
    this.capabilities = null; // Hide subsystem badges in this portrait preview
    this.showMeasurementGrid = false;

    this.primaryMannequin = mannequin;
    this.primaryBall = ball;
    this.sceneRenderer = sceneRenderer;
    this.physicsWorld = physicsWorld;

    this.players = [];
    this.sortedPlayers = [];
    this.nationalKit1ByCountry = new Map();
    this.loadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
    this.loadError = '';

    this.sortKey = 'sum';
    this.sortDir = -1; // -1 = desc, +1 = asc
    this.selectedId = null;

    this.previewMannequin = null;
    this.rootEl = null;
    this.headerSummaryEl = null;
    this.theadRowEl = null;
    this.tbodyEl = null;
    this.statusBannerEl = null;
    this.viewportHintEl = null;
    this.isActive = false;

    this._onKeyDown = (evt) => this.#handleKeyDown(evt);
  }

  mount(container) {
    if (!this.rootEl) {
      this.#buildDOM();
    }
    container.innerHTML = '';
    container.appendChild(this.rootEl);

    if (this.loadState === 'idle') {
      this.#loadPlayersDataset();
    } else {
      this.#renderTable();
    }
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.isActive = true;
    this.primaryMannequin.setVisible(false);
    this.primaryBall.setEnabled(false);
    this.sceneRenderer.setFieldDimensions(Config.field.length, Config.field.width);
    this.sceneRenderer.setMeasurementGridVisible(false);

    if (!this.previewMannequin) {
      this.#createPreviewMannequin();
    }

    const viewport = document.getElementById('viewport-container');
    if (viewport && !this.viewportHintEl) {
      this.viewportHintEl = document.createElement('div');
      this.viewportHintEl.className =
        'pointer-events-none select-none absolute inset-x-3 bottom-3 z-20 text-center text-xs font-medium text-slate-700 bg-white/85 backdrop-blur-xs border border-slate-200/80 rounded-md px-2.5 py-1.5 shadow-xs';
      viewport.appendChild(this.viewportHintEl);
    }
    if (this.viewportHintEl) {
      this.viewportHintEl.classList.remove('hidden');
    }

    this.#syncSelectedMannequin();
    window.addEventListener('keydown', this._onKeyDown);
  }

  onDeactivate() {
    this.isActive = false;
    window.removeEventListener('keydown', this._onKeyDown);

    if (this.previewMannequin) {
      this.previewMannequin.setVisible(false);
    }
    if (this.viewportHintEl) {
      this.viewportHintEl.classList.add('hidden');
    }

    this.primaryMannequin.setVisible(true);
    this.primaryBall.setEnabled(true);
    this.primaryBall.update(0);
  }

  onReset() {
    if (this.previewMannequin && this.selectedId) {
      this.previewMannequin.rootPosition.set(0, 0, 0);
      this.previewMannequin.heading = 0;
      this.previewMannequin.poseController.reset('standingWide');
      this.previewMannequin.update(0);
    }
  }

  onUpdate(dt) {
    if (this.previewMannequin && this.previewMannequin.visible) {
      // Keep posture locked on SW at pitch center with subtle natural idle motion
      if (
        this.previewMannequin.poseController.currentPose !== 'standingWide' ||
        this.previewMannequin.poseController.isTransitioning()
      ) {
        this.previewMannequin.poseController.reset('standingWide');
      }
      this.previewMannequin.rootPosition.set(0, 0, 0);
      this.previewMannequin.heading = 0;
      this.previewMannequin.update(dt);
    }
  }

  /**
   * Returns a fixed close-up semi-frontal portrait camera pose (10 deg to the left, 5 deg elevation)
   * so that the largest possible player (XL height 2.15 m, L shoulders) fills almost the entire right-hand 3D panel.
   */
  getFixedCameraPose(sceneRenderer) {
    const fovDeg = 38;
    const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
    const aspect = Math.max(0.32, sceneRenderer?.camera?.aspect || 0.52);

    // XL height (2.15 m + hair crest ~0.15 m) vertically + L shoulder SW span (~1.02 m) horizontally
    const distV = 2.60 / (2 * tanHalf);
    const distH = 1.15 / (2 * tanHalf * aspect);
    const dist = Math.max(distV, distH);

    const azimRad = -(10 * Math.PI) / 180; // 10 deg to the left
    const elevRad = (5 * Math.PI) / 180;   // 5 deg from above
    const lookY = 1.08;
    return {
      fov: fovDeg,
      camPos: {
        x: dist * Math.cos(elevRad) * Math.sin(azimRad),
        y: lookY + dist * Math.sin(elevRad),
        z: dist * Math.cos(elevRad) * Math.cos(azimRad)
      },
      lookAt: {
        x: 0,
        y: lookY,
        z: 0
      }
    };
  }

  #createPreviewMannequin() {
    const baseSpawn = Config.mannequins[0];
    this.previewMannequin = new Mannequin(this.sceneRenderer.scene, this.physicsWorld, {
      ...baseSpawn,
      id: 'PLAYERS_PREVIEW',
      name: 'Player Preview',
      shirtNumber: 1,
      x: 0,
      z: 0,
      heading: 0,
      pose: 'standingWide',
      autoTurnAtBounds: false
    });
    this.previewMannequin.syncAestheticsFrom({ kit: FIXED_PREVIEW_KIT }, { physical: false, sport: false, kit: true });
    this.previewMannequin.poseController.reset('standingWide');
    this.previewMannequin.setVisible(false);
  }

  async #loadPlayersDataset() {
    this.loadState = 'loading';
    this.#renderStatusBanner('Loading data/players.json...');
    const urls = ['../data/players.json', './data/players.json', '/data/players.json'];
    let lastErr = null;

    for (const url of urls) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} for ${url}`);
          continue;
        }
        const json = await res.json();
        const rawList = Array.isArray(json) ? json : (Array.isArray(json?.players) ? json.players : []);
        this.players = rawList.map((p) => ({
          ...p,
          sum:
            (Number(p.strength) || 0) +
            (Number(p.technique) || 0) +
            (Number(p.speed) || 0) +
            (Number(p.stamina) || 0) +
            (Number(p.agility) || 0) +
            (Number(p.intelligence) || 0)
        }));
        await this.#loadNationalTeamKits();
        this.loadState = 'ready';
        this.#renderStatusBanner(null);
        this.#applySortAndRender();
        if (this.selectedId) this.#syncSelectedMannequin();
        return;
      } catch (err) {
        lastErr = err;
      }
    }

    this.loadState = 'error';
    this.loadError = lastErr?.message || 'Unable to load data/players.json';
    this.#renderStatusBanner(`Could not load data/players.json (${this.loadError}). Generate it via tools/player-gen/cli.mjs.`);
  }

  async #loadNationalTeamKits() {
    const teamUrls = ['../data/teams.json', './data/teams.json', '/data/teams.json'];
    for (const url of teamUrls) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        const list = Array.isArray(json) ? json : (Array.isArray(json?.teams) ? json.teams : []);
        this.nationalKit1ByCountry.clear();
        for (const t of list) {
          if (t.type === 'national_team' && t.country && t.kit1) {
            this.nationalKit1ByCountry.set(t.country, t.kit1);
          }
        }
        return;
      } catch {
        // Optional fallback to FIXED_PREVIEW_KIT if data/teams.json is absent
      }
    }
  }

  #buildDOM() {
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'flex flex-col h-full w-full min-h-0 bg-white';

    // Top summary bar
    const topBar = document.createElement('div');
    topBar.className = 'shrink-0 px-3 py-2 border-b border-slate-200 bg-slate-50/90 flex items-center justify-between gap-3';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'flex items-center gap-2 min-w-0';
    const title = document.createElement('span');
    title.className = 'text-xs font-semibold uppercase tracking-wider text-slate-700';
    title.textContent = 'Players Dataset';
    this.headerSummaryEl = document.createElement('span');
    this.headerSummaryEl.className = 'text-[11px] text-slate-500 truncate';
    this.headerSummaryEl.textContent = '';
    titleWrap.appendChild(title);
    titleWrap.appendChild(this.headerSummaryEl);
    topBar.appendChild(titleWrap);

    const hint = document.createElement('span');
    hint.className = 'text-[10px] text-slate-400 shrink-0';
    hint.textContent = 'Click headers to sort · Click row (or ↑/↓) to preview';
    topBar.appendChild(hint);
    this.rootEl.appendChild(topBar);

    // Optional loading/error banner
    this.statusBannerEl = document.createElement('div');
    this.statusBannerEl.className = 'hidden px-3 py-2 text-xs text-amber-800 bg-amber-50 border-b border-amber-200';
    this.rootEl.appendChild(this.statusBannerEl);

    // Scrollable table container
    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'flex-1 min-h-0 overflow-auto';

    const table = document.createElement('table');
    table.className = 'w-full border-collapse text-[11px] leading-tight';

    const thead = document.createElement('thead');
    thead.className = 'sticky top-0 z-10 bg-slate-100 border-b border-slate-200 shadow-[0_1px_0_#e2e8f0]';
    this.theadRowEl = document.createElement('tr');
    thead.appendChild(this.theadRowEl);
    table.appendChild(thead);

    this.tbodyEl = document.createElement('tbody');
    this.tbodyEl.className = 'divide-y divide-slate-100';
    this.tbodyEl.addEventListener('click', (evt) => {
      const tr = evt.target.closest('tr[data-player-id]');
      if (!tr) return;
      this.#selectPlayer(tr.dataset.playerId);
    });
    table.appendChild(this.tbodyEl);

    scrollWrap.appendChild(table);
    this.rootEl.appendChild(scrollWrap);

    this.#renderHeaderCells();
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

  #renderHeaderCells() {
    if (!this.theadRowEl) return;
    this.theadRowEl.innerHTML = '';

    for (const col of COLUMNS) {
      const th = document.createElement('th');
      const isSorted = this.sortKey === col.key;
      const alignCls =
        col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left';
      th.className = `${alignCls} px-2 py-2 font-semibold text-[10px] uppercase tracking-wider select-none cursor-pointer transition whitespace-nowrap ${
        isSorted ? 'text-slate-900 bg-slate-200/70' : 'text-slate-600 hover:bg-slate-200/40'
      }`;
      th.title = `${col.title} — click to sort`;
      const arrow = isSorted ? (this.sortDir > 0 ? ' ▲' : ' ▼') : '';
      th.textContent = `${col.label}${arrow}`;
      th.addEventListener('click', () => {
        if (this.sortKey === col.key) {
          this.sortDir = -this.sortDir;
        } else {
          this.sortKey = col.key;
          this.sortDir = col.numeric ? -1 : 1;
        }
        this.#renderHeaderCells();
        this.#applySortAndRender();
      });
      this.theadRowEl.appendChild(th);
    }
  }

  #applySortAndRender() {
    const col = COLUMNS.find((c) => c.key === this.sortKey) || COLUMNS[0];
    const dir = this.sortDir;
    const key = col.key;

    this.sortedPlayers = [...this.players].sort((a, b) => {
      if (key === 'role') {
        const ra = ROLE_ORDER[a.role] ?? 99;
        const rb = ROLE_ORDER[b.role] ?? 99;
        if (ra !== rb) return (ra - rb) * dir;
      } else if (col.numeric) {
        const diff = (Number(a[key]) || 0) - (Number(b[key]) || 0);
        if (diff !== 0) return diff * dir;
      } else {
        const cmp = String(a[key] || '').localeCompare(String(b[key] || ''), 'en', { sensitivity: 'base' });
        if (cmp !== 0) return cmp * dir;
      }
      return String(a.id).localeCompare(String(b.id));
    });

    this.#renderTable();
  }

  #renderTable() {
    if (!this.tbodyEl) return;
    if (this.headerSummaryEl) {
      this.headerSummaryEl.textContent =
        this.players.length > 0 ? `(${this.players.length.toLocaleString('en-US')} players)` : '';
    }

    const parts = new Array(this.sortedPlayers.length);
    for (let i = 0; i < this.sortedPlayers.length; i++) {
      const p = this.sortedPlayers[i];
      const isSel = p.id === this.selectedId;
      const rowCls = isSel
        ? 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer'
        : 'hover:bg-slate-50 cursor-pointer';
      const flag = countryCodeToFlag(p.country);
      const roleStr = p.role || '—';
      const footLbl = p.preferredFoot === 'left' ? 'L' : 'R';

      parts[i] =
        `<tr data-player-id="${escapeHtml(p.id)}" class="${rowCls}">` +
        `<td class="px-2 py-1 text-center text-sm leading-none" title="${escapeHtml(p.country)}">${flag}</td>` +
        `<td class="px-2 py-1 text-slate-800 whitespace-nowrap">${escapeHtml(p.firstName)}</td>` +
        `<td class="px-2 py-1 font-medium text-slate-900 whitespace-nowrap">${escapeHtml(p.lastName)}</td>` +
        `<td class="px-2 py-1 text-center"><span class="inline-block min-w-[24px] px-1 py-0.2 rounded border text-[10px] font-semibold ${roleBadgeClass(p.role)}">${escapeHtml(roleStr)}</span></td>` +
        `<td class="px-2 py-1 text-right font-mono text-slate-600 tabular-nums">${p.heightCm}</td>` +
        `<td class="px-2 py-1 text-right font-mono text-slate-600 tabular-nums">${p.weightKg}</td>` +
        `<td class="px-2 py-1 text-center font-mono text-slate-600">${footLbl}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.strength)}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.technique)}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.speed)}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.stamina)}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.agility)}</td>` +
        `<td class="px-1.5 py-1 text-center whitespace-nowrap">${renderSkillStarsHtml(p.intelligence)}</td>` +
        `<td class="px-2 py-1 text-center font-mono tabular-nums ${sumCellClass(p.sum)}">${p.sum}</td>` +
        `</tr>`;
    }
    this.tbodyEl.innerHTML = parts.join('');
  }

  #selectPlayer(playerId) {
    if (this.selectedId === playerId) return;
    const prevRow = this.selectedId
      ? this.tbodyEl?.querySelector(`tr[data-player-id="${CSS.escape(this.selectedId)}"]`)
      : null;
    if (prevRow) {
      prevRow.className = 'hover:bg-slate-50 cursor-pointer';
    }

    this.selectedId = playerId;
    const nextRow = this.selectedId
      ? this.tbodyEl?.querySelector(`tr[data-player-id="${CSS.escape(this.selectedId)}"]`)
      : null;
    if (nextRow) {
      nextRow.className = 'bg-sky-100/90 hover:bg-sky-100 cursor-pointer';
    }

    this.#syncSelectedMannequin();
  }

  #handleKeyDown(evt) {
    if (!this.isActive || this.sortedPlayers.length === 0) return;
    if (evt.key !== 'ArrowDown' && evt.key !== 'ArrowUp') return;
    const tag = evt.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    evt.preventDefault();
    const curIdx = this.selectedId
      ? this.sortedPlayers.findIndex((p) => p.id === this.selectedId)
      : -1;
    const nextIdx = evt.key === 'ArrowDown'
      ? Math.min(this.sortedPlayers.length - 1, curIdx + 1)
      : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
    const nextPlayer = this.sortedPlayers[nextIdx];
    if (!nextPlayer) return;

    this.#selectPlayer(nextPlayer.id);
    const row = this.tbodyEl?.querySelector(`tr[data-player-id="${CSS.escape(nextPlayer.id)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }

  #syncSelectedMannequin() {
    if (!this.previewMannequin) return;
    const p = this.selectedId ? this.players.find((item) => item.id === this.selectedId) : null;

    if (!p) {
      this.previewMannequin.setVisible(false);
      if (this.viewportHintEl) {
        this.viewportHintEl.textContent = 'Select a player from the table';
      }
      return;
    }

    const natKit1 = this.nationalKit1ByCountry.get(p.country);
    const resolvedKit = natKit1
      ? resolveTeamKitToMannequinKit(natKit1, { isGoalkeeper: p.role === 'GK' })
      : (p.role === 'GK' ? resolveTeamKitToMannequinKit(FIXED_PREVIEW_KIT, { isGoalkeeper: true }) : FIXED_PREVIEW_KIT);

    this.previewMannequin.syncAestheticsFrom(
      {
        physique: {
          totalHeight: p.totalHeight,
          hipRatio: p.hipRatio,
          shoulderWidth: p.shoulderWidth,
          pelvisWidth: p.pelvisWidth
        },
        headFeatures: {
          hair: p.hair,
          beard: p.beard,
          nose: p.nose
        },
        appearance: {
          skinColor: resolveSkinHex(p.skinColor),
          hairColor: resolveHairHex(p.hairColor)
        },
        kit: resolvedKit,
        preferredFoot: p.preferredFoot,
        strength: p.strength,
        technique: p.technique,
        speed: p.speed,
        stamina: p.stamina,
        agility: p.agility,
        intelligence: p.intelligence
      },
      { physical: true, sport: true, kit: true }
    );

    this.previewMannequin.rootPosition.set(0, 0, 0);
    this.previewMannequin.heading = 0;
    this.previewMannequin.poseController.reset('standingWide');
    this.previewMannequin.setVisible(true);
    this.previewMannequin.update(0);

    if (this.viewportHintEl) {
      const flag = countryCodeToFlag(p.country);
      const rolePart = p.role ? ` [${p.role}]` : '';
      this.viewportHintEl.textContent =
        `${flag}${rolePart} ${p.firstName} ${p.lastName} · ${p.heightCm} cm · ${p.weightKg} kg · ${p.totalHeight}/${p.hipRatio}/${p.shoulderWidth}/${p.pelvisWidth}`;
    }
  }
}
