// The debug UI's particles: the Performance and Pools tabs show how many were drawn this frame over the most the
// scene's layers hold, and the Pools tab paints them. The GPU works particles out, so there is nothing to pick: the block
// offers no eraser, no clear and no inspector. Painted ones go among the entities, so a scene without particles there
// gets no Paint button.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { DebugOverlay } from '../../src/core/debug/debugOverlay.js';
import { PerformancePanel } from '../../src/core/debug/panels/performancePanel.js';
import { PoolsPanel } from '../../src/core/debug/panels/poolsPanel.js';
import { StatsCollector, RENDERER_STATS } from '../../src/core/debug/stats/statsCollector.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

class El {
  constructor() {
    this.className = '';
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.style = {};
    this.children = [];
    this.textContent = '';
    this.title = '';
  }
  appendChild(node) {
    this.children.push(node);
    return node;
  }
}

/** The overlay's caps for a scene of `config`, with the two panels made and attached, and `drawn` particles on screen. */
function panels(config, drawn) {
  globalThis.document = { createElement: () => new El() };
  Layer.reset();
  Layer.initializeFromConfig(config.layers || {}, BUILT_INS);
  GpuParticles.initializeFromConfig(config, 2);
  const debugUI = {
    scene: { config, buffers: {}, totalEntityCount: 0 },
    stats: new StatsCollector(),
    tools: {},
    _applyNavTabCap() {},
  };
  DebugOverlay.prototype.refreshCaps.call(debugUI);
  const renderer = new Float32Array(Object.keys(RENDERER_STATS).length + 1);
  renderer[RENDERER_STATS.VISIBLE_PARTICLES] = drawn;
  debugUI.stats.workerStatViews = { renderer };
  const pools = new PoolsPanel(debugUI);
  pools.create();
  pools.attach();
  pools.update();
  const performance = new PerformancePanel(debugUI);
  performance.create();
  performance._createWorkerStatElements = () => {}; // the workers' rows: another part of the tab
  performance.attach();
  performance._updateSummary(debugUI.stats, debugUI.scene);
  return { block: pools.elements.particleBlock, chip: performance.elements.perfParticles };
}

test('the particles drawn over what every layer holds, and only a Paint button', () => {
  const { block, chip } = panels({
    particle: { maxParticles: 1000 },
    layers: { smoke: { kind: LAYER_KIND.PARTICLES, maxParticles: 4000 } },
  }, 321);
  try {
    // A thread's part of a layer rounds up to a power of two: 1 024 among the entities and 4 096 of smoke, for three threads.
    assert.equal(chip.textContent, 'Particles: 👁    321 / 15_360');
    assert.equal(chip.style.display, '');
    assert.equal(block.countEl.textContent, 'vis 321 / 15_360');
    assert.equal(block.wrap.style.display, '');
    assert.equal(block.paintBtn.style.display, '');
    assert.deepEqual([block.eraseBtn, block.clearBtn, block.inspectBtn], [null, null, null]);
  } finally {
    GpuParticles.reset();
    Layer.reset();
  }
});

test('a scene with particles in a layer of its own only: the count, and no Paint', () => {
  const { block, chip } = panels({ layers: { smoke: { kind: LAYER_KIND.PARTICLES, maxParticles: 4096 } } }, 0);
  try {
    assert.equal(chip.textContent, 'Particles: 👁      0 / 12_288');
    assert.equal(block.countEl.textContent, 'vis 0 / 12_288');
    assert.equal(block.paintBtn.style.display, 'none');
  } finally {
    GpuParticles.reset();
    Layer.reset();
  }
});

test('a scene without particles shows neither', () => {
  const { block, chip } = panels({}, 0);
  try {
    assert.equal(chip.style.display, 'none');
    assert.equal(block.wrap.style.display, 'none');
  } finally {
    GpuParticles.reset();
    Layer.reset();
  }
});
