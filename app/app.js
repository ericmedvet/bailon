import { Config } from './config.js';
import { PhysicsWorld } from './physics.js';
import { Mannequin } from './mannequin.js';
import { Ball } from './ball.js';
import { SceneRenderer } from './renderer.js';
import { AestheticsTab } from './tabs/aesthetics-tab.js';
import { PosesTab } from './tabs/poses-tab.js';
import { PosesShowTab } from './tabs/poses-show-tab.js';

/**
 * Application orchestrator for simulation loop, shared controls, and workspace tabs.
 */
export class SimulationApp {
  constructor() {
    this.physicsWorld = new PhysicsWorld();
    const viewport = document.getElementById('viewport-container') || document.body;
    this.sceneRenderer = new SceneRenderer(viewport);

    this.tabs = [];
    this.tabButtons = new Map();
    this.activeTab = null;

    this.mannequins = Config.mannequins.map((spawnCfg) => {
      return new Mannequin(
        this.sceneRenderer.scene,
        this.physicsWorld,
        spawnCfg,
        (stateSummary) => this.#notifyPoseStateChange(stateSummary)
      );
    });

    this.ball = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.ball.setOwner(this.mannequins[0]);

    this.isPaused = false;
    this.timeScale = 1.0;
    this.lastFrameTime = performance.now();

    this.#registerTabs();
    this.#buildTabBar();
    this.#bindSharedUI();

    if (this.tabs.length > 0) {
      this.activateTab(this.tabs[0].id);
    }
  }

  #registerTabs() {
    const context = {
      mannequin: this.mannequins[0],
      ball: this.ball,
      sceneRenderer: this.sceneRenderer,
      physicsWorld: this.physicsWorld
    };

    this.tabs = [
      new AestheticsTab(context),
      new PosesTab(context),
      new PosesShowTab(context)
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
    this.sceneRenderer.setMeasurementGridVisible(this.activeTab.showMeasurementGrid !== false);
    this.#updateTabBarStyles();
  }

  #updateTabBarStyles() {
    for (const [tabId, btn] of this.tabButtons.entries()) {
      const isActive = this.activeTab && this.activeTab.id === tabId;
      btn.className = isActive
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-slate-900 text-white transition cursor-pointer'
        : 'px-3 py-1 text-xs font-medium rounded-md text-slate-600 hover:bg-slate-100 transition cursor-pointer';
    }
  }

  #notifyPoseStateChange(stateSummary) {
    this.activeTab?.onPoseStateChange?.(stateSummary);
  }

  #bindSharedUI() {
    const toggleBtn = document.getElementById('btn-toggle');
    const statusBadge = document.getElementById('status-badge');
    const cameraBtn = document.getElementById('btn-camera');
    const resetBtn = document.getElementById('btn-reset');
    const speedBtns = document.querySelectorAll('.speed-btn');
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

    toggleBtn.addEventListener('click', () => {
      this.isPaused = !this.isPaused;
      toggleBtn.textContent = this.isPaused ? 'Resume' : 'Pause';
      statusBadge.textContent = this.isPaused ? 'Paused' : 'Active';
      statusBadge.className = this.isPaused
        ? 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 shrink-0'
        : 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0';
    });

    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.timeScale = parseFloat(btn.dataset.speed);
        speedBtns.forEach((b) => {
          b.className = 'speed-btn px-1.5 py-1 text-xs rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer';
        });
        btn.className = 'speed-btn px-1.5 py-1 text-xs rounded-md bg-slate-900 text-white transition cursor-pointer';
      });
    });

    cameraBtn.addEventListener('click', () => {
      this.sceneRenderer.followTarget = !this.sceneRenderer.followTarget;
      if (!this.sceneRenderer.followTarget) {
        this.sceneRenderer.resetCameraView();
        cameraBtn.textContent = '45° Field View';
        cameraBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer';
      } else {
        cameraBtn.textContent = 'Follow P1';
        cameraBtn.className = 'px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white transition cursor-pointer';
      }
    });

    resetBtn.addEventListener('click', () => {
      if (typeof this.activeTab?.onReset === 'function') {
        this.activeTab.onReset();
      } else {
        this.mannequins.forEach((m) => m.reset());
        this.ball.reset();
      }
      if (!this.sceneRenderer.followTarget) {
        this.sceneRenderer.resetCameraView();
      }
      this.activeTab?.syncAll?.();
    });
  }

  start() {
    const animate = (now) => {
      requestAnimationFrame(animate);

      const rawDt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
      this.lastFrameTime = now;

      if (!this.isPaused) {
        const dt = rawDt * this.timeScale;
        if (this.activeTab?.managesSimulation) {
          this.activeTab.onUpdate?.(dt);
        } else {
          for (const mannequin of this.mannequins) {
            mannequin.update(dt);
          }
          this.ball.update(dt);
          this.activeTab?.onUpdate?.(dt);
        }
        this.physicsWorld.step(dt);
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
