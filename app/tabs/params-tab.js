import { Config } from '../config.js';
import {
  PARAM_CATEGORIES,
  CONFIGURABLE_PARAMS,
  formatParamValue
} from '../params.js';

/**
 * Parameters tab: live online tuning workbench for all high-impact configurable parameters,
 * grouped by category, showing defaults, measurement units, and numeric ranges / categorical domains.
 */
export class ParamsTab {
  constructor({ sceneRenderer, paramRegistry }) {
    this.id = 'params';
    this.label = 'Parameters';
    this.fullWidth = true;
    this.capabilities = null;
    this.sceneRenderer = sceneRenderer;
    this.paramRegistry = paramRegistry;

    this.selectedCategory = 'all';
    this.searchQuery = '';
    this.rootEl = null;
    this.columnsEl = null;
    this.searchInputEl = null;
    this.searchClearBtn = null;
    this.emptyStateEl = null;
    this.summaryTextEl = null;
    this.resetAllBtn = null;
    this.filterButtons = new Map();
    this.categorySections = new Map();
    this.categoryResetButtons = new Map();
    this.paramWidgets = new Map();
    this.unsubscribe = null;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildUI(this.rootEl);
    }
    if (!this.unsubscribe && this.paramRegistry) {
      this.unsubscribe = this.paramRegistry.subscribe(() => this.syncAll());
    }

    container.innerHTML = '';
    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  onActivate() {
    this.syncAll();
  }

  onReset() {
    this.syncAll();
  }

  #buildUI(container) {
    // 1. Header summary + Reset All
    const headerCard = document.createElement('div');
    headerCard.className = 'p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2';

    const topRow = document.createElement('div');
    topRow.className = 'flex flex-wrap items-center justify-between gap-2';

    const leftMeta = document.createElement('div');
    leftMeta.className = 'flex items-center gap-2';

    this.summaryTextEl = document.createElement('span');
    this.summaryTextEl.className = 'text-[11px] font-medium text-slate-600';

    this.resetAllBtn = document.createElement('button');
    this.resetAllBtn.type = 'button';
    this.resetAllBtn.textContent = 'Reset All';
    this.resetAllBtn.className = 'px-2 py-0.5 text-[10px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition cursor-pointer';
    this.resetAllBtn.addEventListener('click', () => {
      this.paramRegistry?.resetAll();
    });

    leftMeta.appendChild(this.summaryTextEl);
    leftMeta.appendChild(this.resetAllBtn);

    // Live text search box
    const searchWrap = document.createElement('div');
    searchWrap.className = 'relative flex items-center w-64 max-w-full';

    this.searchInputEl = document.createElement('input');
    this.searchInputEl.type = 'text';
    this.searchInputEl.placeholder = 'Search parameters...';
    this.searchInputEl.setAttribute('aria-label', 'Search parameters');
    this.searchInputEl.className = 'w-full pl-2.5 pr-6 py-1 text-xs rounded-md border border-slate-300 bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-slate-500';
    this.searchInputEl.addEventListener('input', () => {
      this.searchQuery = this.searchInputEl.value;
      this.syncAll();
    });

    this.searchClearBtn = document.createElement('button');
    this.searchClearBtn.type = 'button';
    this.searchClearBtn.textContent = '×';
    this.searchClearBtn.title = 'Clear search';
    this.searchClearBtn.className = 'hidden absolute right-1.5 w-4 h-4 rounded text-xs font-bold text-slate-400 hover:text-slate-700 flex items-center justify-center cursor-pointer';
    this.searchClearBtn.addEventListener('click', () => {
      this.searchQuery = '';
      this.searchInputEl.value = '';
      this.searchInputEl.focus();
      this.syncAll();
    });

    searchWrap.appendChild(this.searchInputEl);
    searchWrap.appendChild(this.searchClearBtn);

    topRow.appendChild(leftMeta);
    topRow.appendChild(searchWrap);
    headerCard.appendChild(topRow);

    // Category filter pills
    const filterWrap = document.createElement('div');
    filterWrap.className = 'flex flex-wrap gap-1';

    const filterItems = [{ id: 'all', label: 'All' }, ...PARAM_CATEGORIES];
    filterItems.forEach((cat) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.selectedCategory = cat.id;
        this.syncAll();
      });
      filterWrap.appendChild(btn);
      this.filterButtons.set(cat.id, { btn, baseLabel: cat.label });
    });

    headerCard.appendChild(filterWrap);
    container.appendChild(headerCard);

    // 2. Multi-column container for category cards
    this.columnsEl = document.createElement('div');
    this.columnsEl.className = 'columns-1 md:columns-2 xl:columns-3 2xl:columns-4 gap-3';
    container.appendChild(this.columnsEl);

    PARAM_CATEGORIES.forEach((cat) => {
      const params = CONFIGURABLE_PARAMS.filter((p) => p.category === cat.id);
      if (params.length === 0) return;

      const section = document.createElement('div');
      section.className = 'break-inside-avoid mb-3 p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2.5';

      const secHeader = document.createElement('div');
      secHeader.className = 'flex items-start justify-between gap-2';

      const titleCol = document.createElement('div');
      titleCol.className = 'min-w-0';
      const titleEl = document.createElement('h3');
      titleEl.className = 'text-[11px] font-semibold uppercase tracking-wider text-slate-500';
      titleEl.textContent = cat.label;
      const descEl = document.createElement('p');
      descEl.className = 'text-[10px] leading-snug text-slate-400';
      descEl.textContent = cat.description;
      titleCol.appendChild(titleEl);
      titleCol.appendChild(descEl);

      const catResetBtn = document.createElement('button');
      catResetBtn.type = 'button';
      catResetBtn.textContent = 'Reset';
      catResetBtn.className = 'shrink-0 px-1.5 py-0.5 text-[10px] font-medium rounded border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 transition cursor-pointer';
      catResetBtn.addEventListener('click', () => {
        this.paramRegistry?.resetCategory(cat.id);
      });
      this.categoryResetButtons.set(cat.id, catResetBtn);

      secHeader.appendChild(titleCol);
      secHeader.appendChild(catResetBtn);
      section.appendChild(secHeader);

      const listEl = document.createElement('div');
      listEl.className = 'space-y-2.5 pt-0.5';

      params.forEach((def) => {
        const widget = def.type === 'categorical'
          ? this.#buildCategoricalParam(def)
          : this.#buildNumericParam(def);
        listEl.appendChild(widget.el);
        const searchText = `${def.label} ${def.id} ${def.description || ''} ${def.unit || ''} ${cat.label}`.toLowerCase();
        this.paramWidgets.set(def.id, { def, searchText, ...widget });
      });

      section.appendChild(listEl);
      this.columnsEl.appendChild(section);
      this.categorySections.set(cat.id, section);
    });

    this.emptyStateEl = document.createElement('div');
    this.emptyStateEl.className = 'hidden p-6 text-center text-xs text-slate-500 rounded-lg border border-dashed border-slate-300 bg-slate-50';
    container.appendChild(this.emptyStateEl);
  }

  #buildNumericParam(def) {
    const el = document.createElement('div');
    el.className = 'space-y-1 pb-2 border-b border-slate-200/70 last:border-b-0 last:pb-0';
    el.title = def.description;

    const topRow = document.createElement('div');
    topRow.className = 'flex items-center justify-between gap-1.5';

    const labelEl = document.createElement('span');
    labelEl.className = 'text-[11px] font-medium text-slate-700 leading-tight';
    labelEl.textContent = def.label;

    const rightGroup = document.createElement('div');
    rightGroup.className = 'flex items-center gap-1 shrink-0';

    const valueEl = document.createElement('span');
    valueEl.className = 'text-[11px] font-mono font-semibold text-slate-900';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = '↺';
    resetBtn.title = `Reset to default (${formatParamValue(def, def.default)})`;
    resetBtn.className = 'w-4 h-4 rounded text-[10px] font-bold flex items-center justify-center bg-amber-100 text-amber-800 hover:bg-amber-200 transition cursor-pointer';
    resetBtn.addEventListener('click', () => {
      this.paramRegistry?.reset(def.id);
    });

    rightGroup.appendChild(valueEl);
    rightGroup.appendChild(resetBtn);
    topRow.appendChild(labelEl);
    topRow.appendChild(rightGroup);
    el.appendChild(topRow);

    // Slider with default marker tick
    const sliderWrap = document.createElement('div');
    sliderWrap.className = 'relative flex items-center';

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(def.min);
    input.max = String(def.max);
    input.step = String(def.step);
    input.className = 'w-full h-1.5 accent-slate-900 cursor-pointer';
    input.addEventListener('input', () => {
      this.paramRegistry?.set(def.id, Number(input.value));
    });

    sliderWrap.appendChild(input);
    el.appendChild(sliderWrap);

    // Range & Default readout
    const metaRow = document.createElement('div');
    metaRow.className = 'flex items-center justify-between text-[9px] font-mono text-slate-400';

    const minEl = document.createElement('span');
    minEl.textContent = formatParamValue(def, def.min);

    const defEl = document.createElement('span');
    defEl.className = 'text-slate-500';
    defEl.textContent = `def: ${formatParamValue(def, def.default)}`;

    const maxEl = document.createElement('span');
    maxEl.textContent = formatParamValue(def, def.max);

    metaRow.appendChild(minEl);
    metaRow.appendChild(defEl);
    metaRow.appendChild(maxEl);
    el.appendChild(metaRow);

    return { el, input, valueEl, defEl, resetBtn };
  }

  #buildCategoricalParam(def) {
    const el = document.createElement('div');
    el.className = 'space-y-1.5 pb-2 border-b border-slate-200/70 last:border-b-0 last:pb-0';
    el.title = def.description;

    const topRow = document.createElement('div');
    topRow.className = 'flex items-center justify-between gap-1.5';

    const labelEl = document.createElement('span');
    labelEl.className = 'text-[11px] font-medium text-slate-700 leading-tight';
    labelEl.textContent = def.label;

    const rightGroup = document.createElement('div');
    rightGroup.className = 'flex items-center gap-1 shrink-0';

    const defEl = document.createElement('span');
    defEl.className = 'text-[9px] font-mono text-slate-400';
    defEl.textContent = `def: ${formatParamValue(def, def.default)}`;

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = '↺';
    resetBtn.title = `Reset to default (${formatParamValue(def, def.default)})`;
    resetBtn.className = 'w-4 h-4 rounded text-[10px] font-bold flex items-center justify-center bg-amber-100 text-amber-800 hover:bg-amber-200 transition cursor-pointer';
    resetBtn.addEventListener('click', () => {
      this.paramRegistry?.reset(def.id);
    });

    rightGroup.appendChild(defEl);
    rightGroup.appendChild(resetBtn);
    topRow.appendChild(labelEl);
    topRow.appendChild(rightGroup);
    el.appendChild(topRow);

    const btnRow = document.createElement('div');
    btnRow.className = 'flex flex-wrap gap-1';

    const optionButtons = new Map();
    (def.options || []).forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isDefault = opt.value === def.default;
      btn.textContent = isDefault ? `${opt.label} ·` : opt.label;
      btn.title = isDefault ? `${opt.label} (default)` : opt.label;
      btn.addEventListener('click', () => {
        this.paramRegistry?.set(def.id, opt.value);
      });
      btnRow.appendChild(btn);
      optionButtons.set(opt.value, btn);
    });

    el.appendChild(btnRow);
    return { el, optionButtons, defEl, resetBtn };
  }

  syncAll() {
    if (!this.paramRegistry) return;

    const totalMod = this.paramRegistry.getModifiedCount();
    if (this.summaryTextEl) {
      this.summaryTextEl.textContent = totalMod > 0
        ? `${totalMod} modified · in-memory only`
        : `${CONFIGURABLE_PARAMS.length} params · all at defaults`;
      this.summaryTextEl.className = totalMod > 0
        ? 'text-[11px] font-semibold text-amber-700'
        : 'text-[11px] font-medium text-slate-600';
    }
    if (this.resetAllBtn) {
      this.resetAllBtn.disabled = totalMod === 0;
      this.resetAllBtn.className = totalMod > 0
        ? 'px-2 py-0.5 text-[10px] font-semibold rounded border border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100 transition cursor-pointer'
        : 'px-2 py-0.5 text-[10px] font-medium rounded border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed';
    }

    // Update category filter pills
    for (const [catId, { btn, baseLabel }] of this.filterButtons.entries()) {
      const active = this.selectedCategory === catId;
      const modCount = catId === 'all' ? totalMod : this.paramRegistry.getModifiedCount(catId);
      btn.textContent = modCount > 0 ? `${baseLabel} (${modCount})` : baseLabel;
      btn.className = active
        ? 'px-2 py-0.5 text-[10px] font-semibold rounded-md bg-slate-900 text-white border border-slate-900 transition cursor-pointer'
        : modCount > 0
          ? 'px-2 py-0.5 text-[10px] font-semibold rounded-md bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100 transition cursor-pointer'
          : 'px-2 py-0.5 text-[10px] font-medium rounded-md bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 transition cursor-pointer';
    }

    const tokens = this.searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (this.searchClearBtn) {
      this.searchClearBtn.classList.toggle('hidden', tokens.length === 0);
    }

    // Sync individual parameter widgets + track visible counts per category
    const visibleByCategory = new Map();
    let totalVisible = 0;

    for (const [id, w] of this.paramWidgets.entries()) {
      const inCat = this.selectedCategory === 'all' || w.def.category === this.selectedCategory;
      const matchesSearch = tokens.length === 0 || tokens.every((tok) => w.searchText.includes(tok));
      const isVisible = inCat && matchesSearch;
      w.el.classList.toggle('hidden', !isVisible);
      if (isVisible) {
        totalVisible++;
        visibleByCategory.set(w.def.category, (visibleByCategory.get(w.def.category) || 0) + 1);
      }

      const val = this.paramRegistry.get(id);
      const modified = this.paramRegistry.isModified(id);
      w.resetBtn.classList.toggle('hidden', !modified);

      if (w.def.type === 'number') {
        w.input.value = String(val);
        w.valueEl.textContent = formatParamValue(w.def, val);
        w.valueEl.className = modified
          ? 'text-[11px] font-mono font-bold text-amber-700'
          : 'text-[11px] font-mono font-semibold text-slate-900';
        w.defEl.className = modified ? 'text-amber-600 font-semibold' : 'text-slate-500';
      } else {
        w.defEl.className = modified
          ? 'text-[9px] font-mono font-semibold text-amber-600'
          : 'text-[9px] font-mono text-slate-400';
        for (const [optVal, btn] of w.optionButtons.entries()) {
          const selected = optVal === val;
          btn.className = selected
            ? 'flex-1 min-w-[54px] px-2 py-1 text-[10px] font-semibold rounded-md bg-slate-900 text-white border border-slate-900 transition cursor-pointer'
            : 'flex-1 min-w-[54px] px-2 py-1 text-[10px] font-medium rounded-md bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 transition cursor-pointer';
        }
      }
    }

    // Adjust columns layout: full multi-column masonry for 'all', focused single column when filtered
    if (this.columnsEl) {
      const visibleCategories = visibleByCategory.size;
      this.columnsEl.className = (this.selectedCategory === 'all' && visibleCategories > 1)
        ? 'columns-1 md:columns-2 xl:columns-3 2xl:columns-4 gap-3'
        : 'max-w-lg';
      this.columnsEl.classList.toggle('hidden', totalVisible === 0);
    }

    // Show/hide category sections & their reset buttons
    for (const [catId, sectionEl] of this.categorySections.entries()) {
      const visible = (visibleByCategory.get(catId) || 0) > 0;
      sectionEl.classList.toggle('hidden', !visible);
      const catMod = this.paramRegistry.getModifiedCount(catId);
      const resetBtn = this.categoryResetButtons.get(catId);
      if (resetBtn) {
        resetBtn.classList.toggle('hidden', catMod === 0);
      }
    }

    if (this.emptyStateEl) {
      this.emptyStateEl.classList.toggle('hidden', totalVisible > 0);
      if (totalVisible === 0) {
        this.emptyStateEl.textContent = `No parameters match "${this.searchQuery.trim()}".`;
      }
    }
  }
}
