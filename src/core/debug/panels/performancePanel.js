// PerformancePanel.js — Full-width worker rows (expandable details), pools, audio

import { createPanel, createStat, elem } from '../ui/debugDom.js';
import { SoundManager } from '../../soundManager.js';
import { formatNumber } from '../../../util/utils.js';
import { DecorationPool } from '../../decorationPool.js';
import { BulletPool } from '../../bulletPool.js';
import { GameObject } from '../../gameObject.js';
import { PoolSlotArray } from '../../../util/poolSlotWidth.js';
import { opaquePassOn } from '../../../render/opaquePass.js';
import { frameClockSlot } from '../../../util/frameClock.js';
import { bindFrameTotals, readStepTotals } from '../../../util/frameTotals.js';
import {
  RENDERER_STATS,
  PARTICLE_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  CUSTOM_STATS,
  LIGHTING_STATS,
  WORKER_DISPLAY_CONFIG,
  WORKER_ROW_ORDER,
  workerLoadPct,
  computeRestMs,
  displayHeadKeys,
  displayDetailStart,
} from '../../../util/workersUtils.js';
import { DebugPanel } from '../ui/debugPanel.js';

const COMMON_KEYS = ['STEP_MS', 'LOAD', 'FPS'];
const SCHEMA_BY_TYPE = {
  renderer: RENDERER_STATS,
  particle: PARTICLE_STATS,
  physics: PHYSICS_STATS,
  spatial: SPATIAL_STATS,
  logic: LOGIC_STATS,
  preRender: PRE_RENDER_STATS,
  lighting: LIGHTING_STATS,
  custom: CUSTOM_STATS,
};

/** The worker kinds with a row per worker (a stats view each). */
const MULTI_TYPES = new Set(['spatial', 'logic', 'preRender', 'custom']);


const GPU_ROW_TIP = 'The GPU the page got (scene.gpu), the backend, and whether E-448\'s opaque pass suits this GPU '
  + '(debug.opaquePass overrides it). A frame still draws without it with pixel depth or G-buffer words, '
  + 'entity chunks, SCREEN layers or a faded entities layer.';

/**
 * DBG-11: the GPU row's title: the GPU the page got, the backend, and the opaque pass's setting for that GPU
 * (opaquePassOn, as the renderer decides it at init, on either backend: E-569).
 */
export function gpuRowTitle(scene) {
  const gpu = scene?.gpu;
  if (!gpu) return 'GPU';
  const opaque = opaquePassOn(scene.config?.debug?.opaquePass, gpu.kind, gpu.vendor) ? 'on' : 'off';
  return `GPU ${gpu.name || 'unnamed'} · ${gpu.backend} · opaque pass ${opaque}`;
}

function fmtMs(v) {
  return v == null || Number.isNaN(v) ? '—' : v.toFixed(2) + ' ms';
}

function fmtFps(v) {
  return v == null || Number.isNaN(v) ? '—' : v.toFixed(1);
}

function fmtLoad(v) {
  return v == null || Number.isNaN(v) ? '—' : Math.round(v) + '%';
}

function padCount(n, width) {
  const s = formatNumber(n);
  return s.length >= width ? s : s.padStart(width, ' ');
}

/** readStepTotals' answer: [frames, STEP_MS sum]. */
const STEP_TOTALS = new Float64Array(2);

/** A worker row's frame-totals slot (frameClock.js), -1 for a second worker of a kind that has one slot. */
function totalsSlot(workerType, index) {
  if (workerType === 'logic' || workerType === 'spatial' || workerType === 'custom') return frameClockSlot(workerType, index);
  return index === 0 ? frameClockSlot(workerType) : -1;
}

/**
 * The step each worker row shows: the mean STEP_MS of the frames since the panel's last refresh, from the scene's frame
 * totals (frameTotals.js), not the last frame's. A worker whose frames alternate read the frame the refresh landed on:
 * the lighting worker at lighting.updateInterval 2 (a pack, then nothing) showed 0.01 ms and 0 % in Predator, where its
 * frames averaged 2.6 ms. With no frame since (a pause) the last mean stays; a row with no slot or no totals shows the
 * last frame's.
 */
export class StepWindows {
  constructor() {
    /** The scene's frame totals (bindFrameTotals), bound again when the scene's buffer changes. */
    this._totals = null;
    /** Per slot: [frames, STEP_MS sum, the window's mean (NaN before a frame)] at the last refresh. */
    this._rows = new Map();
  }

  /**
   * @param {SharedArrayBuffer|null|undefined} sab the scene's frame totals (scene.buffers.frameTotals)
   * @param {string} workerType the row's kind (WORKER_ROW_ORDER)
   * @param {number} index the row's worker of that kind
   * @param {number} lastStepMs the worker's last frame's STEP_MS
   * @returns {number} the ms to show
   */
  stepMs(sab, workerType, index, lastStepMs) {
    if (!sab) return lastStepMs;
    if (this._totals === null || this._totals.sab !== sab) {
      this._totals = bindFrameTotals(sab);
      this._rows.clear();
      if (this._totals === null) return lastStepMs;
    }
    const slot = totalsSlot(workerType, index);
    if (slot < 0 || !readStepTotals(this._totals, slot, STEP_TOTALS)) return lastStepMs;
    let row = this._rows.get(slot);
    if (row === undefined) {
      row = Float64Array.of(0, 0, NaN);
      this._rows.set(slot, row);
    }
    const frames = STEP_TOTALS[0] - row[0];
    if (frames > 0) row[2] = (STEP_TOTALS[1] - row[1]) / frames;
    row[0] = STEP_TOTALS[0];
    row[1] = STEP_TOTALS[1];
    return row[2] === row[2] ? row[2] : lastStepMs;
  }
}

export class PerformancePanel extends DebugPanel {
  constructor(debugUI) {
    super(debugUI);
    /** @type {Map<string, boolean>} */
    this._expandedById = new Map();
    /** Each worker row's step over the window since the last refresh. */
    this._stepWindows = new StepWindows();
  }

  // ------- DOM creation -------

  create() {
    this.panel = createPanel();
    this.panel.classList.add('debug-ui-performance-panel');

    const container = elem('div', 'debug-ui-performance-body');

    const summary = elem('div', 'debug-ui-performance-summary');

    const poolRow = elem('div', 'debug-ui-row debug-ui-pool-row');

    const poolTitle = elem('span', 'debug-ui-stat debug-ui-pool-title', 'Pools');
    poolRow.appendChild(poolTitle);

    this.elements.perfGameObjects = this._poolChip('#4ade80', 'Game objects: -- / -- (👁 --)');
    poolRow.appendChild(this.elements.perfGameObjects);

    this.elements.perfParticles = this._poolChip('#fb923c', 'Particles: 👁 -- / --');
    this.elements.perfParticles.title = 'Drawn this frame / the most the scene\'s layers hold';
    poolRow.appendChild(this.elements.perfParticles);

    this.elements.perfDecorations = this._poolChip('#34d399', 'Decorations: -- / -- (👁 --)');
    poolRow.appendChild(this.elements.perfDecorations);

    this.elements.perfBullets = this._poolChip('#60a5fa', 'Bullets: -- / -- (👁 --)');
    poolRow.appendChild(this.elements.perfBullets);

    this.elements.perfFlash = this._poolChip('#fbbf24', 'Flash: --');
    poolRow.appendChild(this.elements.perfFlash);

    summary.appendChild(poolRow);
    container.appendChild(summary);

    this.elements.workerStatsContainer = elem('div', 'debug-ui-worker-list');
    container.appendChild(this.elements.workerStatsContainer);

    this.panel.appendChild(container);
    return this.panel;
  }

  // ------- lifecycle -------

  attach() {
    this._flashWidth = 5;
    this._createWorkerStatElements();
    this._bindPoolLists();
    const caps = this.debugUI.caps || {};
    if (this.elements.perfParticles) {
      this.elements.perfParticles.style.display = caps.particles ? '' : 'none';
    }
    if (this.elements.perfBullets) {
      this.elements.perfBullets.style.display = caps.bullets ? '' : 'none';
    }
    if (this.elements.perfFlash) {
      this.elements.perfFlash.style.display = caps.particles ? '' : 'none';
    }
  }

  update() {
    this._updatePerformanceSection();
  }

  // ------- worker DOM builder -------

  _createWorkerStatElements() {
    const stats = this.debugUI.stats;
    if (!stats.workerStatViews) return;

    const list = this.elements.workerStatsContainer;
    list.innerHTML = '';
    this.elements.workerStats = {};

    list.appendChild(
      this._createFixedRow('main', 'Main', 'main', {
        STEP_MS: true,
        LOAD: true,
        FPS: true,
      }),
    );

    const caps = this.debugUI.caps || {};
    for (const type of WORKER_ROW_ORDER) {
      if (type === 'physics' && !caps.physics) continue;
      if (type === 'spatial' && !caps.spatial) continue;
      if (MULTI_TYPES.has(type)) {
        const views = stats.workerStatViews[type];
        if (!views || views.length === 0) continue;
        this.elements.workerStats[type] = [];
        for (let i = 0; i < views.length; i++) {
          const built = this._createWorkerStatRow(type, i);
          list.appendChild(built.row);
          this.elements.workerStats[type].push(built.elements);
        }
      } else if (stats.workerStatViews[type]) {
        const built = this._createWorkerStatRow(type, 0);
        list.appendChild(built.row);
        if (!this.elements.workerStats[type]) this.elements.workerStats[type] = [];
        this.elements.workerStats[type].push(built.elements);
      }
      if (type === 'renderer' && stats.workerStatViews.renderer) {
        const gpu = this._createWorkerStatRow('gpu', 0);
        list.appendChild(gpu.row);
        this.elements.workerStats.gpu = [gpu.elements];
      }
    }

    list.appendChild(this._createAudioRow());
  }

  _isExpanded(rowId, expandable) {
    if (!expandable) return false;
    if (this._expandedById.has(rowId)) return this._expandedById.get(rowId);
    return false;
  }

  _setExpanded(rowId, row, expanded) {
    this._expandedById.set(rowId, expanded);
    row.classList.toggle('expanded', expanded);
    row.classList.toggle('collapsed', !expanded);
    const chevron = row.querySelector('.debug-ui-worker-chevron');
    if (chevron) chevron.textContent = expanded ? '▾' : '▸';
    row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }

  _createRowShell(rowId, colorClass, title, { expandable = false } = {}) {
    const row = elem('div', `debug-ui-worker-row ${colorClass}`);
    row.dataset.rowId = rowId;

    const head = elem('div', 'debug-ui-worker-row-head');

    const chevron = elem('span', 'debug-ui-worker-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    if (!expandable) {
      chevron.classList.add('hidden');
      chevron.textContent = '';
    }
    head.appendChild(chevron);

    const label = elem('span', `debug-ui-worker-row-label debug-ui-stat ${colorClass}`, title);
    head.appendChild(label);

    const metrics = elem('div', 'debug-ui-worker-row-metrics');
    head.appendChild(metrics);

    const loadTrack = elem('div', 'debug-ui-worker-load-track');
    const loadFill = elem('div', 'debug-ui-worker-load-fill');
    loadTrack.appendChild(loadFill);
    head.appendChild(loadTrack);

    row.appendChild(head);

    const details = elem('div', 'debug-ui-worker-row-details');
    row.appendChild(details);

    if (expandable) {
      row.classList.add('expandable');
      const expanded = this._isExpanded(rowId, true);
      this._setExpanded(rowId, row, expanded);
      head.addEventListener('click', () => {
        this._setExpanded(rowId, row, !row.classList.contains('expanded'));
      });
      head.title = 'Click to expand / collapse details';
    } else {
      row.classList.add('collapsed');
      details.classList.add('empty');
    }

    return { row, metrics, loadFill, details, label };
  }

  _metricCell(colorClass, key, empty = false) {
    const cell = elem('span', `debug-ui-worker-metric debug-ui-stat ${colorClass}`);
    cell.dataset.key = key;
    if (empty) cell.classList.add('empty');
    cell.textContent = '—';
    return cell;
  }

  _setLoadBar(loadFill, loadPct) {
    if (!loadFill) return;
    const pct = Math.max(0, Number(loadPct) || 0);
    loadFill.style.width = `${Math.min(pct, 100)}%`;
    loadFill.classList.toggle('over', pct > 100);
  }

  _createFixedRow(id, label, colorClass, commonFlags) {
    const { row, metrics, loadFill, details } = this._createRowShell(id, colorClass, label, {
      expandable: false,
    });
    const elements = { _loadFill: loadFill, _extras: details };

    for (const key of COMMON_KEYS) {
      const cell = this._metricCell(colorClass, key, !commonFlags[key]);
      metrics.appendChild(cell);
      if (commonFlags[key]) elements[key] = cell;
    }

    if (id === 'main') {
      this.elements.mainStep = elements.STEP_MS;
      this.elements.mainLoad = elements.LOAD;
      this.elements.mainFPS = elements.FPS;
      this.elements.mainLoadFill = loadFill;
      this.elements.mainExtras = details;
    }

    return row;
  }

  _createAudioRow() {
    const rowId = 'audio';
    const { row, metrics, loadFill, details } = this._createRowShell(rowId, 'audio', 'Audio', {
      expandable: true,
    });
    this.elements.audioStats = { _loadFill: loadFill, _extras: details };

    const step = this._metricCell('audio', 'STEP_MS');
    metrics.appendChild(step);
    this.elements.audioStats.STEP_MS = step;

    for (const key of ['LOAD', 'FPS']) {
      metrics.appendChild(this._metricCell('audio', key, true));
    }

    return row;
  }

  _collectDetailedStatsEnabled() {
    return !!this.debugUI.scene?.config?.debug?.collectDetailedStats;
  }

  _createWorkerStatRow(workerType, workerIndex) {
    const stats = this.debugUI.stats;
    const config = WORKER_DISPLAY_CONFIG[workerType];
    const count = MULTI_TYPES.has(workerType) ? stats.workerStatViews[workerType].length : 1;
    // DX-CUSTOMWORKER: a custom worker's row is titled with its class and copy.
    const title = workerType === 'custom'
      ? stats.customRowNames[workerIndex] || `${config.label} #${workerIndex}`
      : count > 1 ? `${config.label} #${workerIndex}` : config.label;
    const detailed = this._collectDetailedStatsEnabled();
    const hasClock = config.stats.some((s) => s.key === 'STEP_MS');
    const headKeys = hasClock ? displayHeadKeys(config, detailed) : [];
    const detailStart = hasClock ? displayDetailStart(config) : 0;
    const detailCount = hasClock ? Math.max(0, config.stats.length - detailStart) : 0;
    const rowId = `${workerType}:${workerIndex}`;
    const { row, metrics, loadFill, details, label } = this._createRowShell(rowId, config.color, title, {
      expandable: detailCount > 0,
    });

    const elements = { _loadFill: loadFill, _extras: details, _label: label };

    for (const key of headKeys) {
      const cell = this._metricCell(config.color, key);
      metrics.appendChild(cell);
      elements[key] = cell;
    }

    if (!hasClock) {
      // Its own layout (debugUi.css .no-clock): the title on a line of its own, the counters wrapped below it.
      row.classList.add('no-clock');
      for (let s = 0; s < config.stats.length; s++) {
        const stat = config.stats[s];
        const cell = this._metricCell(config.color, stat.key);
        cell.textContent = `${stat.label}: —`;
        metrics.appendChild(cell);
        elements[stat.key] = cell;
      }
    } else if (detailed) {
      for (let s = detailStart; s < config.stats.length; s++) {
        const stat = config.stats[s];
        const chip = elem('span', 'debug-ui-worker-detail');
        if (stat.kind) chip.classList.add(`kind-${stat.kind}`);
        if (workerType === 'preRender' || workerType === 'renderer') {
          const label = elem('span', '', `${stat.label}:`);
          const value = elem('span', 'debug-ui-worker-detail-value');
          value.classList.add(stat.kind === 'count' ? 'is-count' : 'is-ms');
          value.textContent = '—';
          chip.appendChild(label);
          chip.appendChild(value);
        } else {
          chip.textContent = `${stat.label}: —`;
        }
        details.appendChild(chip);
        elements[stat.key] = chip;
      }
    }

    return { row, elements };
  }

  // ------- tick updates -------

  _updatePerformanceSection() {
    const scene = this.debugUI.scene;
    const stats = this.debugUI.stats;
    if (!scene || !stats.workerStatViews) return;

    this._updateSummary(stats, scene);

    const mainStepRounded = (scene.mainStepMs * 100) | 0;
    if (this.elements.mainStep && mainStepRounded !== stats.prev.mainStepMs) {
      stats.prev.mainStepMs = mainStepRounded;
      const stepMs = mainStepRounded / 100;
      this.elements.mainStep.textContent = fmtMs(stepMs);
      const load = workerLoadPct(stepMs);
      if (this.elements.mainLoad) this.elements.mainLoad.textContent = fmtLoad(load);
      this._setLoadBar(this.elements.mainLoadFill, load);
    }
    const mainFPSRounded = (scene.mainFPS * 100) | 0;
    if (this.elements.mainFPS && mainFPSRounded !== stats.prev.mainFPS) {
      stats.prev.mainFPS = mainFPSRounded;
      this.elements.mainFPS.textContent = fmtFps(mainFPSRounded / 100);
    }

    // E-248: the scene no longer fills them each frame; the panel does while it is shown.
    if (scene.audioMetrics) SoundManager.getMetrics(scene.audioMetrics);
    this._updateAudioStats(scene.audioMetrics, stats);

    for (const type of WORKER_ROW_ORDER) {
      const schema = SCHEMA_BY_TYPE[type];
      if (!schema) continue;
      if (MULTI_TYPES.has(type)) {
        this._updateMultiWorkerStats(type, schema, stats);
      } else {
        this._updateSingleWorkerStats(type, schema, stats);
      }
    }
    this._updateGpuRow(stats);
  }

  _bindPoolLists() {
    const buffers = this.debugUI.scene?.buffers;
    const config = this.debugUI.scene?.config;
    const bullets = config?.bullet?.maxBullets;
    // The count of the active list, at the pool's slot width (E-129: u32 past 65 535).
    const active = buffers?.activeBulletsData;
    this._activeBullets = active ? new (PoolSlotArray(bullets | 0))(active, 0, 1) : null;
  }

  _listCount(list) {
    return list ? list[0] | 0 : 0;
  }

  _preRenderVisible(views) {
    if (!views) return 0;
    if (!Array.isArray(views)) return (views[PRE_RENDER_STATS.VISIBLE_ENTITIES] || 0) | 0;
    let n = 0;
    for (let i = 0; i < views.length; i++) {
      n += (views[i][PRE_RENDER_STATS.VISIBLE_ENTITIES] || 0) | 0;
    }
    return n;
  }

  _poolLine(label, active, total, visible) {
    const width = formatNumber(total).length;
    return (
      label +
      ': ' +
      padCount(active, width) +
      ' / ' +
      padCount(total, width) +
      ' (👁 ' +
      padCount(visible, width) +
      ')'
    );
  }

  _writePoolLine(el, pv, activeKey, totalKey, visibleKey, label, active, total, visible) {
    if (!el) return;
    if (active === pv[activeKey] && total === pv[totalKey] && visible === pv[visibleKey]) return;
    pv[activeKey] = active;
    pv[totalKey] = total;
    pv[visibleKey] = visible;
    el.textContent = this._poolLine(label, active, total, visible);
  }

  _updateSummary(stats, scene) {
    const pv = stats.prev;
    const particleView = stats.workerStatViews?.particle;
    const preRenderViews = stats.workerStatViews?.preRender;

    const activeEntities = GameObject.activeEntitiesData;
    this._writePoolLine(
      this.elements.perfGameObjects,
      pv,
      'activeGO',
      'totalGO',
      'visibleGO',
      'Game objects',
      activeEntities ? activeEntities[0] | 0 : 0,
      scene.totalEntityCount | 0,
      this._preRenderVisible(preRenderViews),
    );

    const drawn = (stats.workerStatViews?.renderer?.[RENDERER_STATS.VISIBLE_PARTICLES] || 0) | 0;
    const capacity = this.debugUI.caps.particles;
    if (this.elements.perfParticles && (drawn !== pv.drawnP || capacity !== pv.capacityP)) {
      pv.drawnP = drawn;
      pv.capacityP = capacity;
      const total = formatNumber(capacity);
      this.elements.perfParticles.textContent = 'Particles: 👁 ' + padCount(drawn, total.length) + ' / ' + total;
    }

    this._writePoolLine(
      this.elements.perfDecorations,
      pv,
      'activeD',
      'totalD',
      'visibleD',
      'Decorations',
      DecorationPool.getActiveCount() | 0,
      DecorationPool.maxCount | 0,
      // DX-GPUDECO: the decorations the renderer drew from their copy (every layer's).
      (stats.workerStatViews?.renderer?.[RENDERER_STATS.VISIBLE_DECORATIONS] || 0) | 0,
    );

    this._writePoolLine(
      this.elements.perfBullets,
      pv,
      'bulletActive',
      'bulletTotal',
      'bulletVisible',
      'Bullets',
      this._listCount(this._activeBullets),
      BulletPool.maxCount | 0,
      // DX-GPUBULLETS: no visible list; the GPU draws every live bullet.
      this._listCount(this._activeBullets),
    );

    if (particleView && this.elements.perfFlash) {
      const flash = (particleView[PARTICLE_STATS.FLASHES_UPDATED] || 0) | 0;
      if (flash !== pv.flashUpdated) {
        pv.flashUpdated = flash;
        const text = formatNumber(flash);
        const width = text.length > (this._flashWidth || 5) ? text.length : this._flashWidth || 5;
        this._flashWidth = width;
        this.elements.perfFlash.textContent = 'Flash: ' + text.padStart(width, ' ') + ' updated';
      }
    }
  }

  _updateAudioStats(audioMetrics, stats) {
    const els = this.elements.audioStats;
    if (!els || !audioMetrics) return;
    const pv = stats.prev;

    const processMs = audioMetrics.processMs || 0;
    const processRounded = (processMs * 100) | 0;
    if (processRounded !== pv.audioProcessMs) {
      pv.audioProcessMs = processRounded;
      if (els.STEP_MS) els.STEP_MS.textContent = fmtMs(processRounded / 100);
      this._setLoadBar(els._loadFill, workerLoadPct(processRounded / 100));
    }

    const active = (audioMetrics.activeSlots || 0) | 0;
    const max = (audioMetrics.maxSlots || 0) | 0;
    const loaded = (audioMetrics.loadedSounds || 0) | 0;
    const dropped = (audioMetrics.dropped || 0) | 0;
    const masterVolR = ((audioMetrics.masterVolume || 0) * 100 + 0.5) | 0;
    const muted = audioMetrics.muted;
    const baseLat = audioMetrics.baseLatency || 0;
    const outLat = audioMetrics.outputLatency || 0;
    const latencyMs = ((baseLat + outLat) * 100000 + 0.5) | 0;
    const rate = (audioMetrics.sampleRate || 0) | 0;

    if (
      active !== pv.audioActive ||
      max !== pv.audioMax ||
      loaded !== pv.audioLoaded ||
      dropped !== pv.audioDropped ||
      masterVolR !== pv.audioMasterVol ||
      muted !== pv.audioMuted ||
      rate !== pv.audioRate ||
      latencyMs !== pv.audioLatency
    ) {
      pv.audioActive = active;
      pv.audioMax = max;
      pv.audioLoaded = loaded;
      pv.audioDropped = dropped;
      pv.audioMasterVol = masterVolR;
      pv.audioMuted = muted;
      pv.audioRate = rate;
      pv.audioLatency = latencyMs;

      const rateStr = rate >= 1000 ? rate / 1000 + ' kHz' : rate ? rate + ' Hz' : '—';
      const parts = [
        `Slots ${active}/${max}`,
        `Loaded ${loaded}`,
        `Dropped ${dropped}`,
        `Vol ${masterVolR}%${muted ? ' (muted)' : ''}`,
        `Lat ${(latencyMs / 100).toFixed(2)} ms`,
        rateStr,
      ];
      if (els._extras) {
        els._extras.textContent = '';
        for (const part of parts) {
          const chip = elem('span', 'debug-ui-worker-detail', part);
          els._extras.appendChild(chip);
        }
      }
    }
  }

  _updateSingleWorkerStats(workerType, statsSchema, stats) {
    const view = stats.workerStatViews[workerType];
    if (!view) return;
    const ws = this.elements.workerStats;
    if (!ws || !ws[workerType] || !ws[workerType][0]) return;
    this._writeWorkerCells(workerType, 0, view, statsSchema, stats, ws[workerType][0]);
  }

  _updateMultiWorkerStats(workerType, statsSchema, stats) {
    const views = stats.workerStatViews[workerType];
    if (!views || views.length === 0) return;
    const ws = this.elements.workerStats;
    if (!ws || !ws[workerType]) return;

    for (let i = 0; i < views.length; i++) {
      const elements = ws[workerType][i];
      if (!elements) continue;
      this._writeWorkerCells(workerType, i, views[i], statsSchema, stats, elements);
    }
  }

  _writeWorkerCells(workerType, workerIndex, view, statsSchema, stats, elements) {
    const config = WORKER_DISPLAY_CONFIG[workerType];
    if (!stats.prevWorker[workerType]) stats.prevWorker[workerType] = {};
    if (!stats.prevWorker[workerType][workerIndex]) stats.prevWorker[workerType][workerIndex] = {};
    const prevCache = stats.prevWorker[workerType][workerIndex];

    const smoother = MULTI_TYPES.has(workerType)
      ? stats.fpsSmoothing[workerType][workerIndex]
      : stats.fpsSmoothing[workerType];
    const frameTotals = this.debugUI.scene?.buffers?.frameTotals;
    const stepMs = this._stepWindows.stepMs(frameTotals, workerType, workerIndex, view[statsSchema.STEP_MS] || 0);

    for (let s = 0; s < config.stats.length; s++) {
      const stat = config.stats[s];
      const el = elements[stat.key];
      if (!el) continue;

      let rawValue;
      if (stat.key === 'LOAD') {
        rawValue = workerLoadPct(stepMs);
      } else if (stat.key === 'STEP_MS') {
        rawValue = stepMs;
      } else if (stat.kind === 'rest') {
        rawValue = computeRestMs(config, view, statsSchema);
      } else {
        rawValue = view[statsSchema[stat.key]];
        if (stat.key === 'FPS' && smoother) {
          rawValue = stats.smoothFPS(rawValue, smoother);
        }
      }
      const rounded = (rawValue * 100) | 0;
      if (prevCache[stat.key] === rounded) continue;
      prevCache[stat.key] = rounded;

      const formatted = stat.format(rawValue);
      if (COMMON_KEYS.includes(stat.key)) {
        el.textContent = formatted;
        if (stat.key === 'LOAD') this._setLoadBar(elements._loadFill, rawValue);
      } else {
        const valueEl = el.firstElementChild ? el.lastElementChild : null;
        if (valueEl && valueEl.classList.contains('debug-ui-worker-detail-value')) {
          valueEl.textContent = formatted;
        } else {
          el.textContent = `${stat.label}: ${formatted}`;
        }
      }
    }
  }

  _updateGpuRow(stats) {
    const view = stats.workerStatViews?.renderer;
    const elements = this.elements.workerStats?.gpu?.[0];
    if (!view || !elements) return;
    const config = WORKER_DISPLAY_CONFIG.gpu;
    if (!stats.prevWorker.gpu) stats.prevWorker.gpu = {};
    if (!stats.prevWorker.gpu[0]) stats.prevWorker.gpu[0] = {};
    const prevCache = stats.prevWorker.gpu[0];
    const smoother = stats.fpsSmoothing.gpu;
    const timerOn = (view[RENDERER_STATS.GPU_TIMER] || 0) > 0;
    const title = gpuRowTitle(this.debugUI.scene);
    if (elements._label.textContent !== title) {
      elements._label.textContent = title;
      elements._label.title = GPU_ROW_TIP;
    }

    for (let s = 0; s < config.stats.length; s++) {
      const stat = config.stats[s];
      const el = elements[stat.key];
      if (!el) continue;

      const hideTime = !timerOn && (stat.key === 'STEP_MS' || stat.key === 'LOAD' || stat.kind === 'time' || stat.kind === 'rest');
      let rawValue;
      if (hideTime) {
        rawValue = NaN;
      } else if (stat.key === 'LOAD') {
        rawValue = workerLoadPct(view[RENDERER_STATS.GPU_STEP_MS] || 0);
      } else if (stat.kind === 'rest') {
        rawValue = computeRestMs(config, view, RENDERER_STATS);
      } else if (stat.src === null) {
        rawValue = NaN;
      } else {
        const srcKey = stat.src || stat.key;
        const idx = RENDERER_STATS[srcKey];
        rawValue = idx == null ? NaN : view[idx];
        if (stat.key === 'FPS' && smoother) {
          rawValue = stats.smoothFPS(rawValue || 0, smoother);
        }
      }
      const rounded = Number.isNaN(rawValue) ? -1 : (rawValue * 100) | 0;
      if (prevCache[stat.key] === rounded) continue;
      prevCache[stat.key] = rounded;

      const formatted = Number.isNaN(rawValue) ? '—' : stat.format(rawValue);
      if (COMMON_KEYS.includes(stat.key)) {
        el.textContent = formatted;
        if (stat.key === 'LOAD') this._setLoadBar(elements._loadFill, rawValue);
      } else {
        el.textContent = `${stat.label}: ${formatted}`;
      }
    }
  }

  // ------- util -------

  _colorStat(color, text) {
    const el = createStat(text);
    el.style.color = color;
    return el;
  }

  _poolChip(color, text) {
    const el = this._colorStat(color, text);
    el.classList.add('debug-ui-pool-chip');
    return el;
  }
}
