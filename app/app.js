import { Config } from './config.js';
import { PhysicsWorld } from './physics.js';
import { Mannequin } from './mannequin.js';
import { Ball } from './ball.js';
import { SceneRenderer } from './renderer.js';

/**
 * Application orchestrator for simulation loop and UI controls.
 */
export class SimulationApp {
  constructor() {
    this.physicsWorld = new PhysicsWorld();
    this.sceneRenderer = new SceneRenderer();
    this.poseButtonsByPlayer = new Map();
    this.physiqueButtonsByPlayer = new Map();
    this.footButtonsByPlayer = new Map();

    this.mannequins = Config.mannequins.map((spawnCfg) => {
      return new Mannequin(
        this.sceneRenderer.scene,
        this.physicsWorld,
        spawnCfg,
        (stateSummary) => this.#updatePoseButtonStyles(spawnCfg.id, stateSummary)
      );
    });

    this.ball = new Ball(this.sceneRenderer.scene, this.physicsWorld);
    this.ball.setOwner(this.mannequins[0]);

    this.isPaused = false;
    this.timeScale = 1.0;
    this.lastFrameTime = performance.now();

    this.#buildPlayerControlCards();
    this.#bindUI();

    this.mannequins.forEach((m) => {
      this.#updatePoseButtonStyles(m.spawnConfig.id, m.poseController.getStateSummary());
      this.#updatePhysiqueButtonStyles(m.spawnConfig.id, m.physique);
      this.#updateFootButtonStyles(m.spawnConfig.id, m.preferredFoot);
    });
  }

  #buildPlayerControlCards() {
    const container = document.getElementById('player-controls-list');
    container.innerHTML = '';

    const poseKeys = Object.keys(Config.poses);
    const physiqueDims = [
      { key: 'totalHeight',   label: 'H', title: 'Total Height' },
      { key: 'hipRatio',      label: 'R', title: 'Hip / Height Ratio' },
      { key: 'shoulderWidth', label: 'S', title: 'Shoulder Width' },
      { key: 'pelvisWidth',   label: 'P', title: 'Pelvis Width' }
    ];
    const sizeChoices = ['S', 'M', 'L'];

    this.mannequins.forEach((mannequin) => {
      const cfg = mannequin.spawnConfig;
      const card = document.createElement('div');
      card.className = 'p-2.5 rounded-lg bg-slate-50/90 border border-slate-200/70 space-y-2';

      // Header row: Color dot + Player name + Preferred Foot selector (L/R)
      const topRow = document.createElement('div');
      topRow.className = 'flex items-center justify-between gap-2';

      const identity = document.createElement('div');
      identity.className = 'flex items-center gap-1.5 min-w-0';

      const dot = document.createElement('span');
      dot.className = 'w-2.5 h-2.5 rounded-full shrink-0';
      dot.style.backgroundColor = `#${cfg.shirtColor.toString(16).padStart(6, '0')}`;

      const label = document.createElement('span');
      label.className = 'text-xs font-medium text-slate-700 truncate';
      label.textContent = cfg.name;

      identity.appendChild(dot);
      identity.appendChild(label);

      // Preferred foot selector (Left / Right)
      const footControl = document.createElement('div');
      footControl.className = 'flex items-center gap-1 shrink-0';

      const footLabel = document.createElement('span');
      footLabel.className = 'text-[10px] font-semibold text-slate-400';
      footLabel.textContent = 'Foot';

      const footGroup = document.createElement('div');
      footGroup.className = 'flex gap-0.5';

      const footMap = {};
      [
        { value: 'left',  label: 'L', title: 'Left Preferred Foot' },
        { value: 'right', label: 'R', title: 'Right Preferred Foot' }
      ].forEach((opt) => {
        const fBtn = document.createElement('button');
        fBtn.type = 'button';
        fBtn.textContent = opt.label;
        fBtn.title = opt.title;
        fBtn.className = 'w-5 py-0.2 text-[10px] font-medium rounded transition cursor-pointer';
        fBtn.addEventListener('click', () => {
          mannequin.setPreferredFoot(opt.value);
          this.#updateFootButtonStyles(cfg.id, mannequin.preferredFoot);
        });
        footGroup.appendChild(fBtn);
        footMap[opt.value] = fBtn;
      });
      this.footButtonsByPlayer.set(cfg.id, footMap);

      footControl.appendChild(footLabel);
      footControl.appendChild(footGroup);

      topRow.appendChild(identity);
      topRow.appendChild(footControl);
      card.appendChild(topRow);

      // Pose buttons row (S, W, R, Sb, Wb, Rb, FB, GB)
      const poseGroup = document.createElement('div');
      poseGroup.className = 'flex flex-wrap gap-1';

      const btnMap = {};
      poseKeys.forEach((poseKey) => {
        const poseCfg = Config.poses[poseKey];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = poseCfg.label;
        btn.title = poseCfg.title;
        btn.className = 'min-w-[26px] px-1.5 py-0.5 text-[10px] font-semibold rounded transition cursor-pointer';
        btn.addEventListener('click', () => {
          mannequin.poseController.requestPose(poseKey);
        });
        poseGroup.appendChild(btn);
        btnMap[poseKey] = btn;
      });

      this.poseButtonsByPlayer.set(cfg.id, btnMap);
      card.appendChild(poseGroup);

      // Physique 2x2 grid: H, R, S, P each with [S, M, L]
      const physGrid = document.createElement('div');
      physGrid.className = 'grid grid-cols-2 gap-x-2.5 gap-y-1 pt-1.5 border-t border-slate-200/60';

      const dimBtnMap = {};
      physiqueDims.forEach((dim) => {
        const cell = document.createElement('div');
        cell.className = 'flex items-center justify-between gap-1';

        const dimLabel = document.createElement('span');
        dimLabel.className = 'text-[10px] font-semibold text-slate-400';
        dimLabel.textContent = dim.label;
        dimLabel.title = dim.title;

        const sizeGroup = document.createElement('div');
        sizeGroup.className = 'flex gap-0.5';

        dimBtnMap[dim.key] = {};
        sizeChoices.forEach((sz) => {
          const sBtn = document.createElement('button');
          sBtn.type = 'button';
          sBtn.textContent = sz;
          sBtn.title = `${dim.title}: ${sz}`;
          sBtn.className = 'w-5 py-0.2 text-[10px] font-medium rounded transition cursor-pointer';
          sBtn.addEventListener('click', () => {
            mannequin.setPhysiqueParameter(dim.key, sz);
            this.#updatePhysiqueButtonStyles(cfg.id, mannequin.physique);
          });
          sizeGroup.appendChild(sBtn);
          dimBtnMap[dim.key][sz] = sBtn;
        });

        cell.appendChild(dimLabel);
        cell.appendChild(sizeGroup);
        physGrid.appendChild(cell);
      });

      this.physiqueButtonsByPlayer.set(cfg.id, dimBtnMap);
      card.appendChild(physGrid);
      container.appendChild(card);
    });
  }

  #updateFootButtonStyles(playerId, preferredFoot) {
    const footMap = this.footButtonsByPlayer.get(playerId);
    if (!footMap) return;

    for (const [value, btn] of Object.entries(footMap)) {
      if (value === preferredFoot) {
        btn.className = 'w-5 py-0.2 text-[10px] font-semibold rounded bg-slate-800 text-white transition cursor-pointer';
      } else {
        btn.className = 'w-5 py-0.2 text-[10px] font-medium rounded bg-slate-200/70 hover:bg-slate-300/70 text-slate-600 transition cursor-pointer';
      }
    }
  }

  #updatePhysiqueButtonStyles(playerId, physiqueState) {
    const dimBtnMap = this.physiqueButtonsByPlayer.get(playerId);
    if (!dimBtnMap) return;

    for (const [dimKey, sizeButtons] of Object.entries(dimBtnMap)) {
      const selectedSize = physiqueState[dimKey];
      for (const [sz, btn] of Object.entries(sizeButtons)) {
        if (sz === selectedSize) {
          btn.className = 'w-5 py-0.2 text-[10px] font-semibold rounded bg-slate-800 text-white transition cursor-pointer';
        } else {
          btn.className = 'w-5 py-0.2 text-[10px] font-medium rounded bg-slate-200/70 hover:bg-slate-300/70 text-slate-600 transition cursor-pointer';
        }
      }
    }
  }

  #updatePoseButtonStyles(playerId, stateSummary) {
    const btnMap = this.poseButtonsByPlayer.get(playerId);
    if (!btnMap) return;

    const mannequin = this.mannequins.find((m) => m.spawnConfig.id === playerId);
    const baseClasses = 'min-w-[26px] px-1.5 py-0.5 text-[10px] font-semibold rounded transition';
    const isTransitioning = stateSummary.status === 'transitioning';

    for (const [poseName, btn] of Object.entries(btnMap)) {
      if (!isTransitioning) {
        if (poseName === stateSummary.activePose) {
          btn.disabled = false;
          btn.className = `${baseClasses} bg-emerald-600 text-white shadow-xs cursor-pointer`;
        } else if (mannequin && mannequin.poseController.canTransitionTo(poseName)) {
          btn.disabled = false;
          btn.className = `${baseClasses} bg-slate-200/80 hover:bg-slate-300/80 text-slate-600 cursor-pointer`;
        } else if (mannequin && mannequin.poseController.canJumpInPlayground(poseName)) {
          btn.disabled = false;
          btn.className = `${baseClasses} bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/70 cursor-pointer`;
        } else {
          btn.disabled = true;
          btn.className = `${baseClasses} bg-slate-200/50 text-slate-400 opacity-45 cursor-not-allowed`;
        }
      } else {
        btn.disabled = true;
        if (poseName === stateSummary.fromPose) {
          btn.className = `${baseClasses} bg-rose-600 text-white cursor-not-allowed`;
        } else if (poseName === stateSummary.toPose) {
          btn.className = `${baseClasses} bg-amber-400 text-slate-900 cursor-not-allowed`;
        } else {
          btn.className = `${baseClasses} bg-slate-200/70 text-slate-400 opacity-50 cursor-not-allowed`;
        }
      }
    }
  }

  #bindUI() {
    const toggleBtn = document.getElementById('btn-toggle');
    const statusBadge = document.getElementById('status-badge');
    const cameraBtn = document.getElementById('btn-camera');
    const resetBtn = document.getElementById('btn-reset');
    const speedBtns = document.querySelectorAll('.speed-btn');

    toggleBtn.addEventListener('click', () => {
      this.isPaused = !this.isPaused;
      toggleBtn.textContent = this.isPaused ? 'Resume' : 'Pause';
      statusBadge.textContent = this.isPaused ? 'Paused' : 'Active';
      statusBadge.className = this.isPaused
        ? 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700'
        : 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700';
    });

    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.timeScale = parseFloat(btn.dataset.speed);
        speedBtns.forEach((b) => {
          b.className = 'speed-btn px-2 py-1 text-xs rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer';
        });
        btn.className = 'speed-btn px-2 py-1 text-xs rounded-md bg-slate-900 text-white transition cursor-pointer';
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
      this.mannequins.forEach((m) => {
        m.reset();
        this.#updateFootButtonStyles(m.spawnConfig.id, m.preferredFoot);
      });
      this.ball.reset();
      if (!this.sceneRenderer.followTarget) {
        this.sceneRenderer.resetCameraView();
      }
    });
  }

  start() {
    const animate = (now) => {
      requestAnimationFrame(animate);

      const rawDt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
      this.lastFrameTime = now;

      if (!this.isPaused) {
        const dt = rawDt * this.timeScale;
        for (const mannequin of this.mannequins) {
          mannequin.update(dt);
        }
        this.ball.update(dt);
        this.physicsWorld.step(dt);
      }

      this.sceneRenderer.render(this.mannequins[0]?.rootPosition);
    };

    requestAnimationFrame(animate);
  }
}

window.addEventListener('load', () => {
  const app = new SimulationApp();
  app.start();
});
