// The debug overlay GameEngine shows with debug: true: a thin orchestrator that wires panels, tools, stats and the canvas
// together; the heavy logic lives in src/core/debug/'s sub-modules. SST-14: loaded by DebugUI.load() (debugUi.js) only
// when a game shows it, so the engine's index does not pull it into every worker of a source build.

import { injectStyles, createTab, elem } from './ui/debugDom.js';
import { StatsCollector } from './stats/statsCollector.js';
import { DebugCanvas } from './rendering/debugCanvas.js';
import { ToolManager } from './tools/toolManager.js';
import { DEBUG_DEFAULTS } from '../../util/configDefaults.js';
import { GpuParticles } from '../gpuParticles.js';

// Panels
import { ScenePanel } from './panels/scenePanel.js';
import { PerformancePanel } from './panels/performancePanel.js';
import { AudioPanel } from './panels/audioPanel.js';
import { VisualAidsPanel } from './panels/visualAidsPanel.js';
import { EntitiesPanel } from './panels/entitiesPanel.js';
import { PoolsPanel } from './panels/poolsPanel.js';
import { LayersPanel } from './panels/layersPanel.js';
import { NavigationPanel } from './panels/navigationPanel.js';
import { NetworkPanel } from './panels/networkPanel.js';
import { LightPanel } from './panels/lightPanel.js';
import { MemoryPanel } from './panels/memoryPanel.js';
import { SavesPanel } from './panels/savesPanel.js';

/** The tabs in order: section id, icon, label and panel class (CR-23: the panels, their list and the tabs from one table). */
const PANEL_DEFS = [
  ['scene', '🎬', 'Scene', ScenePanel],
  ['performance', '⚡', 'Performance', PerformancePanel],
  ['audio', '🔊', 'Audio', AudioPanel],
  ['memory', '💾', 'Memory', MemoryPanel],
  ['saves', '💿', 'Saves', SavesPanel],
  ['visual', '👁', 'Visual', VisualAidsPanel],
  ['entities', '📦', 'Entities', EntitiesPanel],
  ['pools', '🌿', 'Pools', PoolsPanel],
  ['layers', '📚', 'Layers', LayersPanel],
  // The Light tab holds the render views too (DBG-5): each is a buffer of the light pass or what feeds it.
  ['light', '☀', 'Light', LightPanel],
  ['navigation', '🧭', 'Nav', NavigationPanel],
  ['network', '🌐', 'Network', NetworkPanel],
];

/** The most particles the scene's layers hold, 0 without any: every thread's ring of each. */
function particleCapacity() {
  let sum = 0;
  for (const layer of GpuParticles.layers) for (const ring of layer?.rings ?? []) sum += ring.capacity;
  return sum;
}

/**
 * The debug overlay managed by GameEngine (game.debugUI): orchestrates panels, tools, stats and a debug canvas.
 */
export class DebugOverlay {
  constructor(options = {}) {
    this.scene = null;
    this.debugFlags = null;
    this.gameEngine = null;
    this.caps = {
      physics: true,
      spatial: true,
      particles: 0,
      bullets: false,
      nav: false,
      lighting: false,
      joints: false,
    };

    this.updateInterval = options.updateInterval ?? DEBUG_DEFAULTS.updateInterval;
    this._rafId = null;
    this._lastTickTime = 0;

    // Section accordion state
    this.openSection = options.defaultOpen ?? DEBUG_DEFAULTS.defaultOpen;
    this.sections = {};

    // Registered scenes for the scene-switcher panel
    this.registeredScenes = [];

    // DOM root
    this.container = null;

    // Sub-systems
    this.stats = new StatsCollector();
    this.canvas = new DebugCanvas(this);
    this.tools = new ToolManager(this);

    // Panels (keyed by section id for the accordion), in the tabs' order.
    this.panels = {};
    this._panelList = [];
    for (const [id, , , Panel] of PANEL_DEFS) {
      const panel = new Panel(this);
      this.panels[id] = panel;
      this._panelList.push(panel);
    }

    // Build DOM. From source the stylesheet is a fetch: the bar stays hidden until it is in, or its
    // bare HTML shows for a frame or two.
    const styled = injectStyles();
    this._createUI();
    this.container.style.visibility = 'hidden';
    styled.finally(() => {
      if (this.container) this.container.style.visibility = '';
    });
    this.tools.init();
  }

  // ========================================
  // PUBLIC API (called by GameEngine)
  // ========================================

  /**
   * Scene switcher entries. `{ name, url }` preferred (workers import that module).
   * Also `{ name, class }` or `{ name, load }`.
   * @param {{ name: string, url?: string, export?: string, class?: Function, load?: () => Promise<Function>|Function }[]} scenes
   */
  registerScenes(scenes) {
    this.registeredScenes = scenes;
    this.panels.scene.updateSceneList();
  }

  attach(gameEngine, scene) {
    this.gameEngine = gameEngine;
    this.scene = scene;
    this.debugFlags = scene.debugFlags;
    this.refreshCaps();

    if (this.debugFlags) {
      this.debugFlags.disableAll();
      this.debugFlags.showDebugDraws(true);
    }

    this.stats.attach(scene);
    this.canvas.attach(scene);
    this.tools.attach();

    const list = this._panelList;
    for (let i = 0; i < list.length; i++) list[i].attach();

    this.canvas.syncLoop();
    this.start();
  }

  detach() {
    this.stop();
    this.canvas.detach();
    this.tools.attach(); // resets tool state
    this.stats.detach();
    this.scene = null;
    this.debugFlags = null;
    this.refreshCaps();
  }

  start() {
    if (this._rafId) return;
    this._lastTickTime = 0;

    const loop = (time) => {
      if (!this._needsTick()) {
        this._rafId = null;
        return;
      }
      if (time - this._lastTickTime >= this.updateInterval) {
        this._lastTickTime = time;
        this._tick();
      }
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  /** True while panel/tool updates are needed (overlay visible or active tools). */
  _needsTick() {
    if (!this.scene) return false;
    if (!this.container?.classList.contains('hidden')) return true;
    const tools = this.tools;
    return !!(
      tools.inspectorActive ||
      tools.activeSpawnerType ||
      tools.eraserActive ||
      tools.poolPaintKind ||
      tools.poolEraserKind
    );
  }

  /** Restart the RAF loop after hide/toggle if work resumed. */
  _ensureTickLoop() {
    if (this._needsTick() && !this._rafId) {
      this.start();
    }
  }

  stop() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  toggle() {
    this.container.classList.toggle('hidden');
    this._ensureTickLoop();
  }
  show() {
    this.container.classList.remove('hidden');
    this._ensureTickLoop();
  }
  hide() {
    this.container.classList.add('hidden');
  }

  destroy() {
    this.stop();
    this.canvas.destroy();
    this.tools.destroy();

    if (this.container?.parentNode) this.container.parentNode.removeChild(this.container);

    const styles = document.getElementById('debug-ui-styles');
    if (styles?.parentNode) styles.parentNode.removeChild(styles);
  }

  // ========================================
  // TICK
  // ========================================

  _tick() {
    if (!this.scene) return;

    if (this.openSection && !this.container?.classList.contains('hidden')) {
      this.panels[this.openSection].update();
    }

    this.tools.update();
  }

  // ========================================
  // UI SHELL (header tabs + section accordion)
  // ========================================

  _createUI() {
    this.container = elem('div', 'debug-ui');

    const header = elem('div', 'debug-ui-header');

    for (const [id, icon, label] of PANEL_DEFS) {
      const tab = createTab(icon, label, id, (sid) => this._toggleSection(sid));
      header.appendChild(tab);
      this.sections[id] = { tab };
    }

    // Spacer
    const spacer = elem('div', 'debug-ui-spacer');
    header.appendChild(spacer);

    // Toggle hint
    const toggleHint = elem('div', 'debug-ui-toggle', 'Hide');
    toggleHint.onclick = () => this.toggle();
    header.appendChild(toggleHint);

    this.container.appendChild(header);

    // Create & attach each panel's DOM
    for (const [id, panel] of Object.entries(this.panels)) {
      const panelEl = panel.create();
      this.container.appendChild(panelEl);
      this.sections[id].panel = panelEl;
    }

    document.body.appendChild(this.container);
  }

  refreshCaps() {
    const s = this.scene;
    const cfg = s?.config;
    const physics = !!(s && s._physicsEnabled);
    this.caps = {
      physics,
      spatial: !!(s && (s.numberOfSpatialWorkers | 0) > 0),
      particles: s ? particleCapacity() : 0,
      bullets: (cfg?.bullet?.maxBullets | 0) > 0,
      nav: !!cfg?.navigation?.enabled,
      lighting: cfg?.lighting?.enabled === true,
      joints: physics && (cfg?.physics?.maxJoints | 0) > 0,
      network: Boolean(this.gameEngine?._network),
    };
    this._applyNavTabCap();
    // Only in a game with GameEngine's network: any other has no use for it.
    if (this.sections?.network?.tab) this.sections.network.tab.style.display = this.caps.network ? '' : 'none';
  }

  _applyNavTabCap() {
    const tab = this.sections?.navigation?.tab;
    if (!tab) return;
    const on = this.caps.nav;
    tab.classList.toggle('disabled', !on);
    tab.title = on ? '' : 'Requires config.navigation.enabled';
    if (!on && this.openSection === 'navigation') {
      this.openSection = null;
      tab.classList.remove('active');
      if (this.sections.navigation.panel) this.sections.navigation.panel.classList.remove('open');
      this.panels.navigation.onClose?.();
    }
  }

  _toggleSection(sectionId) {
    if (sectionId === 'navigation' && !this.caps.nav) return;
    const wasOpen = this.openSection === sectionId;

    // Close all
    for (const [, section] of Object.entries(this.sections)) {
      section.tab.classList.remove('active');
      if (section.panel) section.panel.classList.remove('open');
    }

    if (!wasOpen) {
      this.openSection = sectionId;
      this.sections[sectionId].tab.classList.add('active');
      if (this.sections[sectionId].panel) this.sections[sectionId].panel.classList.add('open');

      if (sectionId === 'navigation') this.panels.navigation.onOpen();
      this.panels[sectionId].update();
    } else {
      this.openSection = null;
      if (sectionId === 'navigation') this.panels.navigation.onClose();
    }
  }

}

