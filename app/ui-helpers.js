import { Config } from './config.js';

export function createControlSection(title) {
  const section = document.createElement('section');
  section.className = 'p-2.5 rounded-lg bg-slate-50/90 border border-slate-200/70 space-y-2';

  const heading = document.createElement('h2');
  heading.className = 'text-[10px] font-semibold uppercase tracking-wider text-slate-500';
  heading.textContent = title;

  section.appendChild(heading);
  return section;
}

export function styleToggleButton(btn, isActive, sizeClass) {
  btn.className = isActive
    ? `${sizeClass} text-[11px] font-semibold rounded bg-slate-800 text-white transition cursor-pointer`
    : `${sizeClass} text-[11px] font-medium rounded bg-slate-200/70 hover:bg-slate-300/70 text-slate-600 transition cursor-pointer`;
}

export function buildSwatchRow(labelText, titlePrefix, palette, onSelect) {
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

export function styleColorSlot(slot, selectedHex, enabled) {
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

export function buildModelRow(labelText, modelsMap, onSelect) {
  const count = Object.keys(modelsMap).length;
  const modelRow = document.createElement('div');
  modelRow.className = count > 3 ? 'flex items-start justify-between gap-2' : 'flex items-center justify-between gap-2';

  const modelLabel = document.createElement('span');
  modelLabel.className = count > 3 ? 'text-xs text-slate-600 pt-0.5 shrink-0' : 'text-xs text-slate-600 shrink-0';
  modelLabel.textContent = labelText;

  const modelGroup = document.createElement('div');
  modelGroup.className = 'flex flex-wrap justify-end gap-1';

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
}

export function buildBodyDimensionsBlock(mannequin) {
  const wrapper = document.createElement('div');
  wrapper.className = 'space-y-2';

  const physiqueDims = [
    { key: 'totalHeight',   label: 'Height',            unit: 'm' },
    { key: 'hipRatio',      label: 'Hip / Height Ratio' },
    { key: 'shoulderWidth', label: 'Shoulder Width',    unit: 'm' },
    { key: 'pelvisWidth',   label: 'Pelvis Width',      unit: 'm' }
  ];
  const buttons = {};
  const choiceCountByDim = {};

  const sync = () => {
    for (const [dimKey, sizeButtons] of Object.entries(buttons)) {
      const selectedSize = mannequin.physique[dimKey];
      const padClass = choiceCountByDim[dimKey] > 3 ? 'px-1.5 py-0.5' : 'w-6 py-0.5';
      for (const [sz, btn] of Object.entries(sizeButtons)) {
        styleToggleButton(btn, sz === selectedSize, padClass);
      }
    }
  };

  physiqueDims.forEach((dim) => {
    const presetMap = Config.physiquePresets[dim.key] || { S: 0, M: 0, L: 0 };
    const sizeChoices = Object.keys(presetMap);
    choiceCountByDim[dim.key] = sizeChoices.length;

    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2';

    const dimLabel = document.createElement('span');
    dimLabel.className = 'text-xs text-slate-600';
    dimLabel.textContent = dim.label;

    const sizeGroup = document.createElement('div');
    sizeGroup.className = 'flex gap-1';

    buttons[dim.key] = {};
    sizeChoices.forEach((sz) => {
      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.textContent = sz;
      const val = presetMap[sz];
      sBtn.title = dim.unit ? `${dim.label}: ${sz} (${val.toFixed(2)} ${dim.unit})` : `${dim.label}: ${sz}`;
      sBtn.addEventListener('click', () => {
        mannequin.setPhysiqueParameter(dim.key, sz);
        sync();
      });
      sizeGroup.appendChild(sBtn);
      buttons[dim.key][sz] = sBtn;
    });

    row.appendChild(dimLabel);
    row.appendChild(sizeGroup);
    wrapper.appendChild(row);
  });

  return { element: wrapper, buttons, sync };
}

export function buildStarRatingRow(getRating, setRating, { label = 'Rating', min = 1, max = 5, onChange = null } = {}) {
  const row = document.createElement('div');
  row.className = 'flex items-center justify-between gap-2';

  const rowLabel = document.createElement('span');
  rowLabel.className = 'text-xs text-slate-600';
  rowLabel.textContent = label;

  const starsGroup = document.createElement('div');
  starsGroup.className = 'flex items-center gap-0.5';

  const starButtons = [];

  const sync = () => {
    const current = getRating();
    starButtons.forEach(({ value, btn }) => {
      const filled = value <= current;
      btn.className = filled
        ? 'text-sm leading-none text-amber-400 hover:scale-110 transition cursor-pointer px-0.5'
        : 'text-sm leading-none text-slate-300 hover:text-amber-300 hover:scale-110 transition cursor-pointer px-0.5';
      btn.setAttribute('aria-pressed', String(filled));
    });
  };

  for (let s = min; s <= max; s++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '★';
    btn.title = `${label}: ${s} / ${max}`;
    btn.addEventListener('click', () => {
      setRating(s);
      sync();
      onChange?.(s);
    });
    starsGroup.appendChild(btn);
    starButtons.push({ value: s, btn });
  }

  row.appendChild(rowLabel);
  row.appendChild(starsGroup);
  sync();

  return { row, starButtons, sync };
}

export function buildStrengthStarsRow(getStrength, setStrength, { label = 'Strength', onChange = null } = {}) {
  return buildStarRatingRow(getStrength, setStrength, {
    label,
    min: Config.sport.minStrength ?? 1,
    max: Config.sport.maxStrength ?? 5,
    onChange
  });
}

export function buildTechniqueStarsRow(getTechnique, setTechnique, { label = 'Technique', onChange = null } = {}) {
  return buildStarRatingRow(getTechnique, setTechnique, {
    label,
    min: Config.sport.minTechnique ?? 1,
    max: Config.sport.maxTechnique ?? 5,
    onChange
  });
}

export function buildSpeedStarsRow(getSpeed, setSpeed, { label = 'Speed', onChange = null } = {}) {
  return buildStarRatingRow(getSpeed, setSpeed, {
    label,
    min: Config.sport.minSpeed ?? 1,
    max: Config.sport.maxSpeed ?? 5,
    onChange
  });
}

export function buildStaminaStarsRow(getStamina, setStamina, { label = 'Stamina', onChange = null } = {}) {
  return buildStarRatingRow(getStamina, setStamina, {
    label,
    min: Config.sport.minStamina ?? 1,
    max: Config.sport.maxStamina ?? 5,
    onChange
  });
}

export function buildAgilityStarsRow(getAgility, setAgility, { label = 'Agility', onChange = null } = {}) {
  return buildStarRatingRow(getAgility, setAgility, {
    label,
    min: Config.sport.minAgility ?? 1,
    max: Config.sport.maxAgility ?? 5,
    onChange
  });
}

export function buildIntelligenceStarsRow(getIntelligence, setIntelligence, { label = 'Intelligence', onChange = null } = {}) {
  return buildStarRatingRow(getIntelligence, setIntelligence, {
    label,
    min: Config.sport.minIntelligence ?? 1,
    max: Config.sport.maxIntelligence ?? 5,
    onChange
  });
}

export function buildSportCharacteristicsSection(mannequin) {
  const section = createControlSection('Sport Characteristics');
  const footRow = document.createElement('div');
  footRow.className = 'flex items-center justify-between gap-2';

  const footLabel = document.createElement('span');
  footLabel.className = 'text-xs text-slate-600';
  footLabel.textContent = 'Preferred Foot';

  const footGroup = document.createElement('div');
  footGroup.className = 'flex gap-1';

  const buttons = {};
  const strengthControl = buildStrengthStarsRow(
    () => mannequin.strength,
    (val) => mannequin.setStrength(val)
  );
  const techniqueControl = buildTechniqueStarsRow(
    () => mannequin.technique,
    (val) => mannequin.setTechnique(val)
  );
  const speedControl = buildSpeedStarsRow(
    () => mannequin.speed,
    (val) => mannequin.setSpeed(val)
  );
  const staminaControl = buildStaminaStarsRow(
    () => mannequin.stamina,
    (val) => mannequin.setStamina(val)
  );
  const agilityControl = buildAgilityStarsRow(
    () => mannequin.agility,
    (val) => mannequin.setAgility(val)
  );
  const intelligenceControl = buildIntelligenceStarsRow(
    () => mannequin.intelligence,
    (val) => mannequin.setIntelligence(val)
  );

  const sync = () => {
    for (const [value, btn] of Object.entries(buttons)) {
      styleToggleButton(btn, value === mannequin.preferredFoot, 'px-2 py-0.5');
    }
    strengthControl.sync();
    techniqueControl.sync();
    speedControl.sync();
    staminaControl.sync();
    agilityControl.sync();
    intelligenceControl.sync();
  };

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
      sync();
    });
    footGroup.appendChild(fBtn);
    buttons[opt.value] = fBtn;
  });

  footRow.appendChild(footLabel);
  footRow.appendChild(footGroup);
  section.appendChild(footRow);
  section.appendChild(strengthControl.row);
  section.appendChild(techniqueControl.row);
  section.appendChild(speedControl.row);
  section.appendChild(staminaControl.row);
  section.appendChild(agilityControl.row);
  section.appendChild(intelligenceControl.row);

  return { section, buttons, strengthControl, techniqueControl, speedControl, staminaControl, agilityControl, intelligenceControl, sync };
}

export function buildPoseSelectionSection(
  mannequin,
  { poseKeys = Object.keys(Config.poses), getRequestOptions = null, allowSelfTransition = false } = {}
) {
  const section = createControlSection('Pose');
  const poseGroup = document.createElement('div');
  poseGroup.className = 'flex flex-wrap gap-1';

  const buttons = {};
  poseKeys.forEach((poseKey) => {
    const poseCfg = Config.poses[poseKey];
    if (!poseCfg) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = poseCfg.label;
    btn.title = poseCfg.title;
    btn.className = 'min-w-[26px] px-1.5 py-0.5 text-[10px] font-semibold rounded transition cursor-pointer';
    btn.addEventListener('click', () => {
      if (!allowSelfTransition && poseKey === mannequin.poseController.currentPose) return;
      const options = typeof getRequestOptions === 'function' ? getRequestOptions(poseKey) : undefined;
      mannequin.poseController.requestPose(poseKey, options);
    });
    poseGroup.appendChild(btn);
    buttons[poseKey] = btn;
  });

  section.appendChild(poseGroup);
  return { section, buttons };
}

export function updatePoseButtonStyles(poseButtons, mannequin, stateSummary) {
  if (!poseButtons || !mannequin) return;

  const baseClasses = 'min-w-[26px] px-1.5 py-0.5 text-[10px] font-semibold rounded transition';
  const isTransitioning = stateSummary.status === 'transitioning';

  for (const [poseName, btn] of Object.entries(poseButtons)) {
    if (!isTransitioning) {
      if (poseName === stateSummary.activePose) {
        btn.disabled = false;
        btn.className = `${baseClasses} bg-emerald-600 text-white shadow-xs cursor-pointer`;
      } else if (mannequin.poseController.canTransitionTo(poseName)) {
        btn.disabled = false;
        btn.className = `${baseClasses} bg-slate-200/80 hover:bg-slate-300/80 text-slate-600 cursor-pointer`;
      } else if (mannequin.poseController.canJumpInPlayground(poseName)) {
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

function pickRandomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function randomSportInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Generates a randomized profile across the requested mannequin domains:
 * physical (dimensions + head features + skin/hair colors), sport (foot + 5-star ratings),
 * and kit (shirt/shorts/socks models & colors).
 */
export function buildRandomMannequinProfile({ physical = true, sport = true, kit = true } = {}) {
  const profile = {};

  if (physical) {
    const physique = {};
    for (const [paramKey, sizes] of Object.entries(Config.physiquePresets)) {
      physique[paramKey] = pickRandomItem(Object.keys(sizes));
    }
    const headFeatures = {};
    for (const [featureKey, values] of Object.entries(Config.headFeaturePresets)) {
      headFeatures[featureKey] = pickRandomItem(values);
    }
    profile.physique = physique;
    profile.headFeatures = headFeatures;
    profile.appearance = {
      skinColor: pickRandomItem(Config.skinPalette).hex,
      hairColor: pickRandomItem(Config.hairPalette).hex
    };
  }

  if (kit) {
    const paletteHexes = Config.kitPalette.map((swatch) => swatch.hex);
    const shirtPrimary = pickRandomItem(paletteHexes);
    const altPalette = paletteHexes.filter((hex) => hex !== shirtPrimary);
    const shirtSecondary = pickRandomItem(altPalette.length > 0 ? altPalette : paletteHexes);
    const shirtTertiary = pickRandomItem(altPalette.length > 0 ? altPalette : paletteHexes);

    profile.kit = {
      shirt: {
        model: pickRandomItem(Object.keys(Config.shirtModels)),
        colors: [shirtPrimary, shirtSecondary, shirtTertiary]
      },
      shorts: {
        model: pickRandomItem(Object.keys(Config.shortsModels)),
        color: pickRandomItem(paletteHexes)
      },
      socks: {
        model: pickRandomItem(Object.keys(Config.socksModels)),
        color: pickRandomItem(paletteHexes)
      }
    };
  }

  if (sport) {
    profile.preferredFoot = Math.random() < 0.5 ? 'left' : 'right';
    profile.strength  = randomSportInt(Config.sport.minStrength ?? 1,  Config.sport.maxStrength ?? 5);
    profile.technique = randomSportInt(Config.sport.minTechnique ?? 1, Config.sport.maxTechnique ?? 5);
    profile.speed     = randomSportInt(Config.sport.minSpeed ?? 1,     Config.sport.maxSpeed ?? 5);
    profile.stamina      = randomSportInt(Config.sport.minStamina ?? 1,      Config.sport.maxStamina ?? 5);
    profile.agility      = randomSportInt(Config.sport.minAgility ?? 1,      Config.sport.maxAgility ?? 5);
    profile.intelligence = randomSportInt(Config.sport.minIntelligence ?? 1, Config.sport.maxIntelligence ?? 5);
  }

  return profile;
}

/**
 * Builds a consistent compact sidebar section with a descriptive scope label
 * (e.g. "Physical + Sport + Kit", "Physical + Kit", "Physical + Sport")
 * and paired Randomize / Uniform buttons.
 */
export function buildRandomizeUniformSection(scopeLabel, { onRandomize, onUniform } = {}) {
  const section = createControlSection(scopeLabel);
  const btnRow = document.createElement('div');
  btnRow.className = 'flex gap-1.5';

  const randomizeBtn = document.createElement('button');
  randomizeBtn.type = 'button';
  randomizeBtn.textContent = 'Randomize';
  randomizeBtn.title = `Randomize ${scopeLabel}`;
  randomizeBtn.className =
    'flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-white transition cursor-pointer';
  randomizeBtn.addEventListener('click', () => onRandomize?.());

  const uniformBtn = document.createElement('button');
  uniformBtn.type = 'button';
  uniformBtn.textContent = 'Uniform';
  uniformBtn.title = `Restore ${scopeLabel} from Aesthetics`;
  uniformBtn.className =
    'flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-200/80 hover:bg-slate-300/80 text-slate-700 transition cursor-pointer';
  uniformBtn.addEventListener('click', () => onUniform?.());

  btnRow.appendChild(randomizeBtn);
  btnRow.appendChild(uniformBtn);
  section.appendChild(btnRow);
  return { section, randomizeBtn, uniformBtn };
}
