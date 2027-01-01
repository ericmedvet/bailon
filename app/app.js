import { Config } from './config.js';
import { PhysicsWorld } from './physics.js';
import { Mannequin } from './mannequin.js';
import { Ball } from './ball.js';
import { SceneRenderer } from './renderer.js';
import { SoundEngine, SOUND_EVENTS } from './sound.js';
import { ParamRegistry } from './params.js';
import { AestheticsTab } from './tabs/aesthetics-tab.js';
import { PosesTab } from './tabs/poses-tab.js';
import { PosesShowTab } from './tabs/poses-show-tab.js';
import { CollisionsTab } from './tabs/collisions-tab.js';
import { GoalkeeperTab } from './tabs/goalkeeper-tab.js';
import { PlayTab } from './tabs/play-tab.js';
import { TacticsTab } from './tabs/tactics-tab.js';
import { MatchTab } from './tabs/match-tab.js';
import { PlayersTab } from './tabs/players-tab.js';
import { TeamsTab } from './tabs/teams-tab.js';
import { ParamsTab } from './tabs/params-tab.js';

/**
 * Application orchestrator for simulation loop, shared controls, and workspace tabs.
 */
export class SimulationApp {
  constructor() {
    this.physicsWorld = new PhysicsWorld();
    const viewport = document.getElementById('viewport-container') || document.body;
    this.sceneRenderer = new SceneRenderer(viewport);
    this.soundEngine = new SoundEngine({
      getCameraPosition: () => this.sceneRenderer.camera.position
    });
    this.paramRegistry = new ParamRegistry({
      physicsWorld: this.physicsWorld,
      sceneRenderer: this.sceneRenderer,
      soundEngine: this.soundEngine,
      refreshMannequinDimensions: () => Mannequin.refreshAllDimensions()
    });

    this.tabs = [];
    this.tabButtons = new Map();
    this.activeTab = null;

    this.mannequins = Config.mannequins.map((spawnCfg) => {
      const m = new Mannequin(
        this.sceneRenderer.scene,
        this.physicsWorld,
        spawnCfg,
        (stateSummary) => this.#notifyPoseStateChange(stateSummary)
      );
      m.onSoundEvent = (evt) => this.soundEngine.emit(evt);
      return m;
    });

    this.ball = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.ball.setOwner(this.mannequins[0]);
    this.ball.onSoundEvent = (evt) => this.soundEngine.emit(evt);
    this.lastPrimaryFallTr = null;

    this.isPaused = false;
    this.timeScale = 1.0;
    this.lastFrameTime = performance.now();

    this.#registerTabs();
    this.#buildTabBar();
    this.#bindSharedUI();
    this.paramRegistry.subscribe(() => this.#updateTabBarStyles());

    if (this.tabs.length > 0) {
      this.activateTab(this.tabs[0].id);
    }
  }

  #registerTabs() {
    const context = {
      mannequin: this.mannequins[0],
      ball: this.ball,
      sceneRenderer: this.sceneRenderer,
      physicsWorld: this.physicsWorld,
      soundEngine: this.soundEngine,
      paramRegistry: this.paramRegistry,
      onCapabilitiesChange: () => this.#updateCapabilityBadges()
    };

    this.tabs = [
      new AestheticsTab(context),
      new PosesTab(context),
      new PosesShowTab(context),
      new CollisionsTab(context),
      new GoalkeeperTab(context),
      new PlayTab(context),
      new TacticsTab(context),
      new MatchTab(context),
      new PlayersTab(context),
      new TeamsTab(context),
      new ParamsTab(context)
    ];
  }

  #buildTabBar() {
    const tabBar = document.getElementById('tab-bar');
    if (!tabBar) return;
    tabBar.innerHTML = '';

    this.tabs.forEach((tab) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = tab.label;
      btn.addEventListener('click', () => this.activateTab(tab.id));
      tabBar.appendChild(btn);
      this.tabButtons.set(tab.id, btn);
    });
  }

  activateTab(tabId) {
    const nextTab = this.tabs.find((t) => t.id === tabId);
    if (!nextTab || nextTab === this.activeTab) return;

    const panelContainer = document.getElementById('tab-panel-container');
    if (!panelContainer) return;

    if (this.activeTab) {
      this.activeTab.onDeactivate?.();
      this.activeTab.unmount();
    }

    this.activeTab = nextTab;
    this.activeTab.mount(panelContainer);
    this.activeTab.onActivate?.();
    this.sceneRenderer.setMeasurementGridVisible(
      Config.visual.measurementGrid !== 'off' && this.activeTab.showMeasurementGrid !== false
    );
    if (this.activeTab.lockedCameraMode) {
      const target = this.activeTab.getCameraTarget?.() ?? this.mannequins[0]?.rootPosition;
      this.sceneRenderer.setCameraMode(this.activeTab.lockedCameraMode, target);
    }
    this._syncCameraButtons?.();
    this.#syncWorkspaceLayout();
    this.#updateTabBarStyles();
    this.#updateCapabilityBadges();
  }

  #syncWorkspaceLayout() {
    const sidebar = document.getElementById('ui-sidebar');
    const panelContainer = document.getElementById('tab-panel-container');
    const viewport = document.getElementById('viewport-container');
    const sidebarToggleBtn = document.getElementById('btn-sidebar-toggle');
    const isFull = Boolean(this.activeTab?.fullWidth);
    const isFullSplit = this.activeTab?.layoutMode === 'full-split';
    const isWideLeft = this.activeTab?.layoutMode === 'wide-left';

    if (viewport) {
      viewport.classList.toggle('hidden', isFull);
      viewport.classList.toggle('flex-1', !isWideLeft);
      viewport.classList.toggle('min-w-0', !isWideLeft);
      viewport.classList.toggle('w-[340px]', isWideLeft);
      viewport.classList.toggle('lg:w-[400px]', isWideLeft);
      viewport.classList.toggle('shrink-0', isWideLeft);
    }
    if (sidebar) {
      const customSidebarW = this.activeTab?.sidebarWidthClass || 'w-80';
      sidebar.classList.remove('w-80', 'w-[432px]');
      if (isFullSplit) {
        sidebar.classList.remove('hidden', 'shrink-0', 'border-r', 'overflow-y-auto', 'p-4');
        sidebar.classList.add('flex', 'w-full', 'flex-1', 'min-w-0', 'overflow-hidden', 'p-0');
      } else if (isFull) {
        sidebar.classList.remove('hidden', 'shrink-0', 'border-r', 'overflow-hidden', 'p-0');
        sidebar.classList.add('flex', 'w-full', 'flex-1', 'overflow-y-auto', 'p-4');
      } else if (isWideLeft) {
        sidebar.classList.remove('hidden', 'w-full', 'shrink-0', 'overflow-y-auto', 'p-4');
        sidebar.classList.add('flex', 'flex-1', 'min-w-0', 'border-r', 'overflow-hidden', 'p-0');
      } else {
        sidebar.classList.remove('w-full', 'flex-1', 'min-w-0', 'overflow-hidden', 'p-0');
        sidebar.classList.add(customSidebarW, 'shrink-0', 'border-r', 'overflow-y-auto', 'p-4');
        sidebar.classList.toggle('hidden', Boolean(this.isSidebarCollapsed));
        sidebar.classList.toggle('flex', !this.isSidebarCollapsed);
      }
    }
    if (panelContainer) {
      const fillHeight = isWideLeft || isFullSplit;
      panelContainer.classList.toggle('h-full', fillHeight);
      panelContainer.classList.toggle('w-full', isFullSplit);
      panelContainer.classList.toggle('space-y-2.5', !fillHeight);
    }
    if (sidebarToggleBtn) {
      const disableToggle = isFull || isWideLeft;
      sidebarToggleBtn.disabled = disableToggle;
      sidebarToggleBtn.classList.toggle('opacity-35', disableToggle);
      sidebarToggleBtn.classList.toggle('pointer-events-none', disableToggle);
    }

    if (!isFull) {
      if (!isWideLeft) {
        if (this.sceneRenderer.controls) {
          this.sceneRenderer.controls.enabled = this.sceneRenderer.cameraMode === 'field';
        }
        this.sceneRenderer.syncActiveCameraFov();
      }
      this.sceneRenderer.resize();
      requestAnimationFrame(() => this.sceneRenderer.resize());
    }
  }

  #updateCapabilityBadges() {
    const host = document.getElementById('viewport-capabilities');
    if (!host || !this.activeTab) return;
    if (!this.activeTab.capabilities) {
      host.innerHTML = '';
      return;
    }

    const caps = this.activeTab.capabilities;
    const items = [
      { key: 'sequences',    label: 'Sequences',     title: 'Poses & Transitions' },
      { key: 'physics',      label: 'Physics',       title: 'Collisions & Free Ball Physics' },
      { key: 'offballAgent', label: 'Offball Agent', title: 'Offball-Agent Planner & Mover' },
      { key: 'matchRules',   label: 'Match Rules',   title: 'Out-of-Bounds, Goals, Fouls & Restarts' }
    ];

    host.innerHTML = '';
    items.forEach((item) => {
      const enabled = Boolean(caps[item.key]);
      const pill = document.createElement('span');
      pill.title = `${item.title}: ${enabled ? 'Enabled' : 'Disabled'}`;
      pill.className = enabled
        ? 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide bg-emerald-950/75 text-emerald-100 border border-emerald-400/50 backdrop-blur-xs shadow-xs'
        : 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide bg-rose-950/70 text-rose-200/90 border border-rose-400/40 backdrop-blur-xs shadow-xs';

      const dot = document.createElement('span');
      dot.className = enabled
        ? 'w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0'
        : 'w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0';

      const text = document.createElement('span');
      text.textContent = item.label;

      pill.appendChild(dot);
      pill.appendChild(text);
      host.appendChild(pill);
    });
  }

  #updateTabBarStyles() {
    const modParams = this.paramRegistry?.getModifiedCount() || 0;
    for (const [tabId, btn] of this.tabButtons.entries()) {
      const tab = this.tabs.find((t) => t.id === tabId);
      const isActive = this.activeTab && this.activeTab.id === tabId;
      if (tabId === 'params' && tab) {
        btn.textContent = modParams > 0 ? `${tab.label} (${modParams})` : tab.label;
      }
      btn.className = isActive
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-slate-900 text-white transition cursor-pointer'
        : tabId === 'params' && modParams > 0
          ? 'px-3 py-1 text-xs font-semibold rounded-md text-amber-800 bg-amber-50 hover:bg-amber-100 transition cursor-pointer'
          : 'px-3 py-1 text-xs font-medium rounded-md text-slate-600 hover:bg-slate-100 transition cursor-pointer';
    }
  }

  #notifyPoseStateChange(stateSummary) {
    this.activeTab?.onPoseStateChange?.(stateSummary);
  }

  #bindSharedUI() {
    const resetBtn = document.getElementById('btn-reset');
    const soundBtn = document.getElementById('btn-sound');
    const speedBtns = document.querySelectorAll('.speed-btn');
    const cameraBtns = document.querySelectorAll('.camera-btn');
    const sidebar = document.getElementById('ui-sidebar');
    const sidebarToggleBtn = document.getElementById('btn-sidebar-toggle');
    const sidebarToggleChevron = document.getElementById('sidebar-toggle-chevron');

    if (sidebar && sidebarToggleBtn) {
      this.isSidebarCollapsed = false;
      sidebarToggleBtn.addEventListener('click', () => {
        this.isSidebarCollapsed = !this.isSidebarCollapsed;
        sidebar.classList.toggle('hidden', this.isSidebarCollapsed);
        sidebar.classList.toggle('flex', !this.isSidebarCollapsed);
        sidebarToggleBtn.setAttribute('aria-expanded', String(!this.isSidebarCollapsed));
        const label = this.isSidebarCollapsed ? 'Expand controls panel' : 'Collapse controls panel';
        sidebarToggleBtn.title = label;
        sidebarToggleBtn.setAttribute('aria-label', label);
        if (sidebarToggleChevron) {
          sidebarToggleChevron.setAttribute(
            'points',
            this.isSidebarCollapsed ? '10.5 7.5 13 10 10.5 12.5' : '12.5 7.5 10 10 12.5 12.5'
          );
        }
      });
    }

    const inactivePillClass = 'px-1.5 py-1 text-[11px] font-medium rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer';
    const activePillClass = 'px-1.5 py-1 text-[11px] font-medium rounded-md bg-slate-900 text-white transition cursor-pointer';
    const pausedPillClass = 'px-1.5 py-1 text-[11px] font-medium rounded-md bg-amber-500 text-white transition cursor-pointer';

    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const speed = parseFloat(btn.dataset.speed);
        this.timeScale = speed;
        this.isPaused = speed <= 0;
        speedBtns.forEach((b) => {
          b.className = `speed-btn ${inactivePillClass}`;
        });
        btn.className = `speed-btn ${this.isPaused ? pausedPillClass : activePillClass}`;
      });
    });

    const syncCameraButtons = () => {
      const locked = Boolean(this.activeTab?.lockedCameraMode);
      cameraBtns.forEach((btn) => {
        const isActive = btn.dataset.camera === this.sceneRenderer.cameraMode;
        btn.disabled = locked;
        const lockCls = locked ? ' opacity-40 pointer-events-none' : '';
        btn.className = `camera-btn ${isActive ? activePillClass : inactivePillClass}${lockCls}`;
      });
    };
    this._syncCameraButtons = syncCameraButtons;

    cameraBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.activeTab?.lockedCameraMode) return;
        const mode = btn.dataset.camera;
        const target = this.activeTab?.getCameraTarget?.() ?? this.mannequins[0]?.rootPosition;
        this.sceneRenderer.setCameraMode(mode, target);
        syncCameraButtons();
      });
    });
    syncCameraButtons();

    resetBtn.addEventListener('click', () => {
      if (typeof this.activeTab?.onReset === 'function') {
        this.activeTab.onReset();
      } else {
        this.mannequins.forEach((m) => m.reset());
        this.ball.reset();
      }
      if (this.sceneRenderer.cameraMode === 'field') {
        this.sceneRenderer.resetCameraView();
      }
      this.activeTab?.syncAll?.();
    });

    if (soundBtn) {
      const syncSoundBtn = () => {
        const on = this.soundEngine.enabled;
        soundBtn.textContent = on ? '🔊' : '🔇';
        soundBtn.title = on ? 'Sound On' : 'Sound Off';
        soundBtn.setAttribute('aria-pressed', String(on));
        soundBtn.className = on
          ? 'inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-900 bg-slate-900 text-white text-xs transition cursor-pointer'
          : 'inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-500 text-xs transition cursor-pointer';
      };
      soundBtn.addEventListener('click', () => {
        this.soundEngine.setEnabled(!this.soundEngine.enabled);
        syncSoundBtn();
      });
      syncSoundBtn();
    }
  }

  start() {
    const animate = (now) => {
      requestAnimationFrame(animate);

      const rawDt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
      this.lastFrameTime = now;

      if (this.activeTab?.fullWidth) {
        if (this.activeTab?.managesSimulation) {
          const dt = this.isPaused ? 0 : rawDt * this.timeScale;
          this.activeTab.onUpdate?.(dt);
        }
        return;
      }

      if (!this.isPaused) {
        const dt = rawDt * this.timeScale;
        if (this.activeTab?.managesSimulation) {
          this.activeTab.onUpdate?.(dt);
        } else {
          for (const mannequin of this.mannequins) {
            mannequin.update(dt);
            const activeTr = mannequin.poseController.transition;
            if (
              activeTr &&
              activeTr !== this.lastPrimaryFallTr &&
              activeTr.variant !== 'slide' &&
              activeTr.variant !== 'sideLeft' &&
              activeTr.variant !== 'sideRight' &&
              (activeTr.customCurve === 'fallToGroundBack' || activeTr.customCurve === 'fallToGroundFront')
            ) {
              this.lastPrimaryFallTr = activeTr;
              this.soundEngine.emit({
                type: SOUND_EVENTS.VOICE_COLLISION,
                kind: 'fall',
                shoulderWidth: mannequin.physique?.shoulderWidth || 'M',
                fallPose: activeTr.toPose,
                intensity: 0.5,
                position: { x: mannequin.rootPosition.x, y: 1.0, z: mannequin.rootPosition.z }
              });
            }
          }
          this.ball.update(dt);
          this.activeTab?.onUpdate?.(dt);
        }
        this.physicsWorld.step(dt);
      }

      if (typeof this.activeTab?.getFixedCameraPose === 'function') {
        const fixedCam = this.activeTab.getFixedCameraPose(this.sceneRenderer);
        if (fixedCam) {
          this.sceneRenderer.renderFixedCamera(fixedCam.camPos, fixedCam.lookAt, fixedCam.fov ?? null);
          return;
        }
      }

      const cameraTarget = this.activeTab?.getCameraTarget?.() ?? this.mannequins[0]?.rootPosition;
      this.sceneRenderer.render(cameraTarget);
    };

    requestAnimationFrame(animate);
  }
}

window.addEventListener('load', () => {
  const app = new SimulationApp();
  app.start();
});
