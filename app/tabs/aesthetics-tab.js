import { Config } from '../config.js';
import {
  createControlSection,
  styleToggleButton,
  buildSwatchRow,
  styleColorSlot,
  buildModelRow,
  buildBodyDimensionsBlock,
  buildSportCharacteristicsSection,
  buildPoseSelectionSection,
  updatePoseButtonStyles
} from '../ui-helpers.js';

/**
 * Aesthetics tab: mannequin physical proportions, head features, appearance colors,
 * sport characteristics, parametric kit controls, and quick pose triggers.
 */
export class AestheticsTab {
  constructor({ mannequin }) {
    this.id = 'aesthetics';
    this.label = 'Aesthetics';
    this.capabilities = { sequences: true, physics: false, offballAgent: false, matchRules: false };
    this.mannequin = mannequin;

    this.rootEl = null;
    this.dimensionsControl = null;
    this.headFeatureButtons = null;
    this.appearanceControls = null;
    this.sportControl = null;
    this.kitControls = null;
    this.poseControl = null;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }

    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  syncAll() {
    if (!this.mannequin) return;
    this.dimensionsControl?.sync();
    this.#updateHeadFeatureStyles();
    this.#updateAppearanceStyles();
    this.sportControl?.sync();
    this.#updateKitStyles();
    this.onPoseStateChange(this.mannequin.poseController.getStateSummary());
  }

  onPoseStateChange(stateSummary) {
    if (!this.poseControl || !this.mannequin) return;
    updatePoseButtonStyles(this.poseControl.buttons, this.mannequin, stateSummary);
  }

  #buildControls(container) {
    const mannequin = this.mannequin;
    if (!mannequin) return;

    // 1. Physical characteristics (dimensions + head features + skin/hair colors)
    const physicalSection = createControlSection('Physical Characteristics');
    this.dimensionsControl = buildBodyDimensionsBlock(mannequin);
    physicalSection.appendChild(this.dimensionsControl.element);

    const headFeatureDivider = document.createElement('div');
    headFeatureDivider.className = 'pt-2 border-t border-slate-200/70 space-y-2';

    const headFeaturesConfig = [
      {
        key: 'hair',
        label: 'Hair',
        options: [
          { value: 'none',     label: 'None' },
          { value: 'short',    label: 'Short' },
          { value: 'quiff',    label: 'Quiff' },
          { value: 'mohawk',   label: 'Mohawk' },
          { value: 'ponytail', label: 'Ponytail' },
          { value: 'long',     label: 'Long' },
          { value: 'mane',     label: 'Mane' },
          { value: 'afro',     label: 'Afro' }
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
      optGroup.className = 'flex flex-wrap justify-end gap-1';

      headBtnMap[feature.key] = {};
      feature.options.forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opt.label;
        btn.title = `${feature.label}: ${opt.label}`;
        btn.addEventListener('click', () => {
          mannequin.setHeadFeature(feature.key, opt.value);
          this.#updateHeadFeatureStyles();
        });
        optGroup.appendChild(btn);
        headBtnMap[feature.key][opt.value] = btn;
      });

      row.appendChild(fLabel);
      row.appendChild(optGroup);
      headFeatureDivider.appendChild(row);
    });
    this.headFeatureButtons = headBtnMap;

    const skinColorSlot = buildSwatchRow('Skin', 'Skin Color', Config.skinPalette, (hex) => {
      mannequin.setSkinColor(hex);
      this.#updateAppearanceStyles();
    });
    const hairColorSlot = buildSwatchRow('Hair & Beard', 'Hair & Beard Color', Config.hairPalette, (hex) => {
      mannequin.setHairColor(hex);
      this.#updateAppearanceStyles();
    });
    headFeatureDivider.appendChild(skinColorSlot.row);
    headFeatureDivider.appendChild(hairColorSlot.row);
    this.appearanceControls = { skinColorSlot, hairColorSlot };

    physicalSection.appendChild(headFeatureDivider);
    container.appendChild(physicalSection);

    // 2. Sport characteristics
    this.sportControl = buildSportCharacteristicsSection(mannequin);
    container.appendChild(this.sportControl.section);

    // 3. Kit (Shirt, Shorts, and Socks)
    const kitSection = createControlSection('Kit');

    const shirtModelRow = buildModelRow('Shirt', Config.shirtModels, (modelKey) => {
      mannequin.setShirtModel(modelKey);
      this.#updateKitStyles();
    });
    kitSection.appendChild(shirtModelRow.row);

    const shirtColorSlots = [];
    for (let slotIndex = 0; slotIndex < 2; slotIndex++) {
      const slot = buildSwatchRow(`Color ${slotIndex + 1}`, `Shirt Color ${slotIndex + 1}`, Config.kitPalette, (hex) => {
        mannequin.setShirtColor(slotIndex, hex);
        this.#updateKitStyles();
      });
      kitSection.appendChild(slot.row);
      shirtColorSlots.push(slot);
    }

    const shortsBlock = document.createElement('div');
    shortsBlock.className = 'pt-2 border-t border-slate-200/70 space-y-2';
    const shortsModelRow = buildModelRow('Shorts', Config.shortsModels, (modelKey) => {
      mannequin.setShortsModel(modelKey);
      this.#updateKitStyles();
    });
    const shortsColorSlot = buildSwatchRow('Color', 'Shorts Color', Config.kitPalette, (hex) => {
      mannequin.setShortsColor(hex);
      this.#updateKitStyles();
    });
    shortsBlock.appendChild(shortsModelRow.row);
    shortsBlock.appendChild(shortsColorSlot.row);
    kitSection.appendChild(shortsBlock);

    const socksBlock = document.createElement('div');
    socksBlock.className = 'pt-2 border-t border-slate-200/70 space-y-2';
    const socksModelRow = buildModelRow('Socks', Config.socksModels, (modelKey) => {
      mannequin.setSocksModel(modelKey);
      this.#updateKitStyles();
    });
    const socksColorSlot = buildSwatchRow('Color', 'Socks Color', Config.kitPalette, (hex) => {
      mannequin.setSocksColor(hex);
      this.#updateKitStyles();
    });
    socksBlock.appendChild(socksModelRow.row);
    socksBlock.appendChild(socksColorSlot.row);
    kitSection.appendChild(socksBlock);

    this.kitControls = {
      shirtModelButtons: shirtModelRow.buttons,
      shirtColorSlots,
      shortsModelButtons: shortsModelRow.buttons,
      shortsColorSlot,
      socksModelButtons: socksModelRow.buttons,
      socksColorSlot
    };
    container.appendChild(kitSection);

    // 4. Base pose selection (no ball poses in Aesthetics)
    this.poseControl = buildPoseSelectionSection(mannequin, {
      poseKeys: ['standing', 'standingWide', 'standingKneeling', 'walking', 'jogging', 'running', 'groundBack', 'groundFront']
    });
    container.appendChild(this.poseControl.section);
  }

  #updateHeadFeatureStyles() {
    if (!this.headFeatureButtons) return;
    for (const [featureKey, optionButtons] of Object.entries(this.headFeatureButtons)) {
      const selectedValue = this.mannequin.headFeatures[featureKey];
      const sizeClass = featureKey === 'nose' ? 'w-6 py-0.5' : 'px-1.5 py-0.5';
      for (const [val, btn] of Object.entries(optionButtons)) {
        styleToggleButton(btn, val === selectedValue, sizeClass);
      }
    }
  }

  #updateAppearanceStyles() {
    if (!this.appearanceControls) return;
    styleColorSlot(this.appearanceControls.skinColorSlot, this.mannequin.appearance.skinColor, true);
    styleColorSlot(this.appearanceControls.hairColorSlot, this.mannequin.appearance.hairColor, true);
  }

  #updateKitStyles() {
    if (!this.kitControls) return;
    const { shirt, shorts, socks } = this.mannequin.kit;
    const shirtModelCfg = Config.shirtModels[shirt.model] || Config.shirtModels.solid;

    for (const [modelKey, btn] of Object.entries(this.kitControls.shirtModelButtons)) {
      styleToggleButton(btn, modelKey === shirt.model, 'px-1.5 py-0.5');
    }
    this.kitControls.shirtColorSlots.forEach((slot, idx) => {
      styleColorSlot(slot, shirt.colors[idx], idx < shirtModelCfg.colorCount);
    });

    for (const [modelKey, btn] of Object.entries(this.kitControls.shortsModelButtons)) {
      styleToggleButton(btn, modelKey === shorts.model, 'px-2 py-0.5');
    }
    styleColorSlot(this.kitControls.shortsColorSlot, shorts.color, true);

    for (const [modelKey, btn] of Object.entries(this.kitControls.socksModelButtons)) {
      styleToggleButton(btn, modelKey === socks.model, 'px-2 py-0.5');
    }
    styleColorSlot(this.kitControls.socksColorSlot, socks.color, true);
  }
}
