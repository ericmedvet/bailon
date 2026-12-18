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
    const viewport = document.getElementById('viewport-container') || document.body;
    this.sceneRenderer = new SceneRenderer(viewport);
    this.poseButtonsByPlayer = new Map();
    this.physiqueButtonsByPlayer = new Map();
    this.headFeatureButtonsByPlayer = new Map();
    this.appearanceControlsByPlayer = new Map();
    this.kitControlsByPlayer = new Map();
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
      this.#updateHeadFeatureButtonStyles(m.spawnConfig.id, m.headFeatures);
      this.#updateAppearanceButtonStyles(m.spawnConfig.id, m.appearance);
      this.#updateKitButtonStyles(m.spawnConfig.id, m.kit);
      this.#updateFootButtonStyles(m.spawnConfig.id, m.preferredFoot);
    });
  }

  #createControlSection(title) {
    const section = document.createElement('section');
    section.className = 'p-2.5 rounded-lg bg-slate-50/90 border border-slate-200/70 space-y-2';

    const heading = document.createElement('h2');
    heading.className = 'text-[10px] font-semibold uppercase tracking-wider text-slate-500';
    heading.textContent = title;

    section.appendChild(heading);
    return section;
  }

  #buildSwatchRow(labelText, titlePrefix, palette, onSelect) {
    const colorRow = document.createElement('div');
    colorRow.className = 'flex items-center justify-between gap-2';

    const colorLabel = document.createElement('span');
    colorLabel.className = 'text-xs text-slate-600';
    colorLabel.textContent = labelText;

    const swatchGroup = document.createElement('div');
    swatchGroup.className = 'flex gap-1';

    const swatches = [];
    palette.forEach((swatch) => {
      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.title = `${titlePrefix}: ${swatch.label}`;
      sBtn.style.backgroundColor = `#${swatch.hex.toString(16).padStart(6, '0')}`;
      sBtn.addEventListener('click', () => onSelect(swatch.hex));
      swatchGroup.appendChild(sBtn);
      swatches.push({ hex: swatch.hex, btn: sBtn });
    });

    colorRow.appendChild(colorLabel);
    colorRow.appendChild(swatchGroup);
    return { row: colorRow, label: colorLabel, group: swatchGroup, swatches };
  }

  #buildPlayerControlCards() {
    const container = document.getElementById('player-controls-list');
    container.innerHTML = '';

    const mannequin = this.mannequins[0];
    if (!mannequin) return;
    const cfg = mannequin.spawnConfig;

    // 1. Physical characteristics
    const physicalSection = this.#createControlSection('Physical Characteristics');
    const physiqueDims = [
      { key: 'totalHeight',   label: 'Height' },
      { key: 'hipRatio',      label: 'Hip / Height Ratio' },
      { key: 'shoulderWidth', label: 'Shoulder Width' },
      { key: 'pelvisWidth',   label: 'Pelvis Width' }
    ];
    const sizeChoices = ['S', 'M', 'L'];
    const dimBtnMap = {};

    physiqueDims.forEach((dim) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2';

      const dimLabel = document.createElement('span');
      dimLabel.className = 'text-xs text-slate-600';
      dimLabel.textContent = dim.label;

      const sizeGroup = document.createElement('div');
      sizeGroup.className = 'flex gap-1';

      dimBtnMap[dim.key] = {};
      sizeChoices.forEach((sz) => {
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.textContent = sz;
        sBtn.title = `${dim.label}: ${sz}`;
        sBtn.addEventListener('click', () => {
          mannequin.setPhysiqueParameter(dim.key, sz);
          this.#updatePhysiqueButtonStyles(cfg.id, mannequin.physique);
        });
        sizeGroup.appendChild(sBtn);
        dimBtnMap[dim.key][sz] = sBtn;
      });

      row.appendChild(dimLabel);
      row.appendChild(sizeGroup);
      physicalSection.appendChild(row);
    });
    this.physiqueButtonsByPlayer.set(cfg.id, dimBtnMap);

    const headFeatureDivider = document.createElement('div');
    headFeatureDivider.className = 'pt-2 border-t border-slate-200/70 space-y-2';

    const headFeaturesConfig = [
      {
        key: 'hair',
        label: 'Hair',
        options: [
          { value: 'none',  label: 'None' },
          { value: 'short', label: 'Short' },
          { value: 'long',  label: 'Long' }
        ]
      },
      {
        key: 'beard',
        label: 'Beard',
        options: [
          { value: 'none',     label: 'None' },
          { value: 'mustache', label: 'Mustache' },
          { value: 'short',    label: 'Short' },
          { value: 'long',     label: 'Long' }
        ]
      },
      {
        key: 'nose',
        label: 'Nose',
        options: [
          { value: 'small',  label: 'S' },
          { value: 'medium', label: 'M' },
          { value: 'large',  label: 'L' }
        ]
      }
    ];

    const headBtnMap = {};
    headFeaturesConfig.forEach((feature) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2';

      const fLabel = document.createElement('span');
      fLabel.className = 'text-xs text-slate-600';
      fLabel.textContent = feature.label;

      const optGroup = document.createElement('div');
      optGroup.className = 'flex gap-1';

      headBtnMap[feature.key] = {};
      feature.options.forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opt.label;
        btn.title = `${feature.label}: ${opt.label}`;
        btn.addEventListener('click', () => {
          mannequin.setHeadFeature(feature.key, opt.value);
          this.#updateHeadFeatureButtonStyles(cfg.id, mannequin.headFeatures);
        });
        optGroup.appendChild(btn);
        headBtnMap[feature.key][opt.value] = btn;
      });

      row.appendChild(fLabel);
      row.appendChild(optGroup);
      headFeatureDivider.appendChild(row);
    });
    this.headFeatureButtonsByPlayer.set(cfg.id, headBtnMap);

    const skinColorSlot = this.#buildSwatchRow('Skin', 'Skin Color', Config.skinPalette, (hex) => {
      mannequin.setSkinColor(hex);
      this.#updateAppearanceButtonStyles(cfg.id, mannequin.appearance);
    });
    const hairColorSlot = this.#buildSwatchRow('Hair & Beard', 'Hair & Beard Color', Config.hairPalette, (hex) => {
      mannequin.setHairColor(hex);
      this.#updateAppearanceButtonStyles(cfg.id, mannequin.appearance);
    });
    headFeatureDivider.appendChild(skinColorSlot.row);
    headFeatureDivider.appendChild(hairColorSlot.row);
    this.appearanceControlsByPlayer.set(cfg.id, { skinColorSlot, hairColorSlot });

    physicalSection.appendChild(headFeatureDivider);

    container.appendChild(physicalSection);

    // 2. Sport characteristics
    const sportSection = this.#createControlSection('Sport Characteristics');
    const footRow = document.createElement('div');
    footRow.className = 'flex items-center justify-between gap-2';

    const footLabel = document.createElement('span');
    footLabel.className = 'text-xs text-slate-600';
    footLabel.textContent = 'Preferred Foot';

    const footGroup = document.createElement('div');
    footGroup.className = 'flex gap-1';

    const footMap = {};
    [
      { value: 'left',  label: 'Left' },
      { value: 'right', label: 'Right' }
    ].forEach((opt) => {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.textContent = opt.label;
      fBtn.title = `${opt.label} Preferred Foot`;
      fBtn.addEventListener('click', () => {
        mannequin.setPreferredFoot(opt.value);
        this.#updateFootButtonStyles(cfg.id, mannequin.preferredFoot);
      });
      footGroup.appendChild(fBtn);
      footMap[opt.value] = fBtn;
    });
    this.footButtonsByPlayer.set(cfg.id, footMap);

    footRow.appendChild(footLabel);
    footRow.appendChild(footGroup);
    sportSection.appendChild(footRow);
    container.appendChild(sportSection);

    // 3. Kit (Shirt, Shorts, and Socks)
    const kitSection = this.#createControlSection('Kit');

    const buildColorRow = (labelText, titlePrefix, onSelect) =>
      this.#buildSwatchRow(labelText, titlePrefix, Config.kitPalette, onSelect);

    const buildModelRow = (labelText, modelsMap, onSelect) => {
      const modelRow = document.createElement('div');
      modelRow.className = 'flex items-center justify-between gap-2';

      const modelLabel = document.createElement('span');
      modelLabel.className = 'text-xs text-slate-600';
      modelLabel.textContent = labelText;

      const modelGroup = document.createElement('div');
      modelGroup.className = 'flex gap-1';

      const buttons = {};
      for (const [modelKey, modelCfg] of Object.entries(modelsMap)) {
        const mBtn = document.createElement('button');
        mBtn.type = 'button';
        mBtn.textContent = modelCfg.label;
        mBtn.title = `${labelText}: ${modelCfg.label}`;
        mBtn.addEventListener('click', () => onSelect(modelKey));
        modelGroup.appendChild(mBtn);
        buttons[modelKey] = mBtn;
      }

      modelRow.appendChild(modelLabel);
      modelRow.appendChild(modelGroup);
      return { row: modelRow, buttons };
    };

    // Shirt
    const shirtModelRow = buildModelRow('Shirt', Config.shirtModels, (modelKey) => {
      mannequin.setShirtModel(modelKey);
      this.#updateKitButtonStyles(cfg.id, mannequin.kit);
    });
    kitSection.appendChild(shirtModelRow.row);

    const shirtColorSlots = [];
    for (let slotIndex = 0; slotIndex < 3; slotIndex++) {
      const slot = buildColorRow(`Color ${slotIndex + 1}`, `Shirt Color ${slotIndex + 1}`, (hex) => {
        mannequin.setShirtColor(slotIndex, hex);
        this.#updateKitButtonStyles(cfg.id, mannequin.kit);
      });
      kitSection.appendChild(slot.row);
      shirtColorSlots.push(slot);
    }

    // Shorts
    const shortsBlock = document.createElement('div');
    shortsBlock.className = 'pt-2 border-t border-slate-200/70 space-y-2';
    const shortsModelRow = buildModelRow('Shorts', Config.shortsModels, (modelKey) => {
      mannequin.setShortsModel(modelKey);
      this.#updateKitButtonStyles(cfg.id, mannequin.kit);
    });
    const shortsColorSlot = buildColorRow('Color', 'Shorts Color', (hex) => {
      mannequin.setShortsColor(hex);
      this.#updateKitButtonStyles(cfg.id, mannequin.kit);
    });
    shortsBlock.appendChild(shortsModelRow.row);
    shortsBlock.appendChild(shortsColorSlot.row);
    kitSection.appendChild(shortsBlock);

    // Socks
    const socksBlock = document.createElement('div');
    socksBlock.className = 'pt-2 border-t border-slate-200/70 space-y-2';
    const socksModelRow = buildModelRow('Socks', Config.socksModels, (modelKey) => {
      mannequin.setSocksModel(modelKey);
      this.#updateKitButtonStyles(cfg.id, mannequin.kit);
    });
    const socksColorSlot = buildColorRow('Color', 'Socks Color', (hex) => {
      mannequin.setSocksColor(hex);
      this.#updateKitButtonStyles(cfg.id, mannequin.kit);
    });
    socksBlock.appendChild(socksModelRow.row);
    socksBlock.appendChild(socksColorSlot.row);
    kitSection.appendChild(socksBlock);

    this.kitControlsByPlayer.set(cfg.id, {
      shirtModelButtons: shirtModelRow.buttons,
      shirtColorSlots,
      shortsModelButtons: shortsModelRow.buttons,
      shortsColorSlot,
      socksModelButtons: socksModelRow.buttons,
      socksColorSlot
    });
    container.appendChild(kitSection);

    // 4. Pose selection
    const poseSection = this.#createControlSection('Pose');
    const poseGroup = document.createElement('div');
    poseGroup.className = 'flex flex-wrap gap-1';

    const btnMap = {};
    Object.keys(Config.poses).forEach((poseKey) => {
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
    poseSection.appendChild(poseGroup);
    container.appendChild(poseSection);
  }

  #styleToggleButton(btn, isActive, sizeClass) {
    btn.className = isActive
      ? `${sizeClass} text-[11px] font-semibold rounded bg-slate-800 text-white transition cursor-pointer`
      : `${sizeClass} text-[11px] font-medium rounded bg-slate-200/70 hover:bg-slate-300/70 text-slate-600 transition cursor-pointer`;
  }

  #updateFootButtonStyles(playerId, preferredFoot) {
    const footMap = this.footButtonsByPlayer.get(playerId);
    if (!footMap) return;

    for (const [value, btn] of Object.entries(footMap)) {
      this.#styleToggleButton(btn, value === preferredFoot, 'px-2 py-0.5');
    }
  }

  #updatePhysiqueButtonStyles(playerId, physiqueState) {
    const dimBtnMap = this.physiqueButtonsByPlayer.get(playerId);
    if (!dimBtnMap) return;

    for (const [dimKey, sizeButtons] of Object.entries(dimBtnMap)) {
      const selectedSize = physiqueState[dimKey];
      for (const [sz, btn] of Object.entries(sizeButtons)) {
        this.#styleToggleButton(btn, sz === selectedSize, 'w-6 py-0.5');
      }
    }
  }

  #updateHeadFeatureButtonStyles(playerId, headFeaturesState) {
    const headBtnMap = this.headFeatureButtonsByPlayer.get(playerId);
    if (!headBtnMap) return;

    for (const [featureKey, optionButtons] of Object.entries(headBtnMap)) {
      const selectedValue = headFeaturesState[featureKey];
      const sizeClass = featureKey === 'nose' ? 'w-6 py-0.5' : 'px-1.5 py-0.5';
      for (const [val, btn] of Object.entries(optionButtons)) {
        this.#styleToggleButton(btn, val === selectedValue, sizeClass);
      }
    }
  }

  #updateAppearanceButtonStyles(playerId, appearanceState) {
    const controls = this.appearanceControlsByPlayer.get(playerId);
    if (!controls) return;

    this.#styleColorSlot(controls.skinColorSlot, appearanceState.skinColor, true);
    this.#styleColorSlot(controls.hairColorSlot, appearanceState.hairColor, true);
  }

  #styleColorSlot(slot, selectedHex, enabled) {
    slot.label.className = enabled ? 'text-xs text-slate-600' : 'text-xs text-slate-300';
    slot.group.className = enabled ? 'flex gap-1' : 'flex gap-1 opacity-30';

    slot.swatches.forEach(({ hex, btn }) => {
      btn.disabled = !enabled;
      const isSelected = enabled && hex === selectedHex;
      const ringClass = isSelected ? 'ring-2 ring-slate-900 ring-offset-1' : 'border border-slate-300/80';
      const cursorClass = enabled ? 'cursor-pointer hover:scale-110' : 'cursor-not-allowed';
      btn.className = `w-4 h-4 rounded-full transition ${ringClass} ${cursorClass}`;
    });
  }

  #updateKitButtonStyles(playerId, kitState) {
    const kitControls = this.kitControlsByPlayer.get(playerId);
    if (!kitControls) return;

    const { shirt, shorts, socks } = kitState;
    const shirtModelCfg = Config.shirtModels[shirt.model] || Config.shirtModels.solid;

    for (const [modelKey, btn] of Object.entries(kitControls.shirtModelButtons)) {
      this.#styleToggleButton(btn, modelKey === shirt.model, 'px-1.5 py-0.5');
    }
    kitControls.shirtColorSlots.forEach((slot, idx) => {
      this.#styleColorSlot(slot, shirt.colors[idx], idx < shirtModelCfg.colorCount);
    });

    for (const [modelKey, btn] of Object.entries(kitControls.shortsModelButtons)) {
      this.#styleToggleButton(btn, modelKey === shorts.model, 'px-2 py-0.5');
    }
    this.#styleColorSlot(kitControls.shortsColorSlot, shorts.color, true);

    for (const [modelKey, btn] of Object.entries(kitControls.socksModelButtons)) {
      this.#styleToggleButton(btn, modelKey === socks.model, 'px-2 py-0.5');
    }
    this.#styleColorSlot(kitControls.socksColorSlot, socks.color, true);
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
        this.#updateHeadFeatureButtonStyles(m.spawnConfig.id, m.headFeatures);
        this.#updateAppearanceButtonStyles(m.spawnConfig.id, m.appearance);
        this.#updateKitButtonStyles(m.spawnConfig.id, m.kit);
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
