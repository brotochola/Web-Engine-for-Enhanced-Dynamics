// GameEngine.js - Lightweight scene orchestrator
// Manages canvas, scene lifecycle, input listeners, browser hardening, and debug UI

import { pageQuery, sceneParams, setSceneParams } from './sceneParams.js';
import { stampInput } from '../util/latencyStamp.js';
import { DebugUI } from './debug/debugUi.js';
import { HotReload } from './debug/hotReload.js';
import { Mouse } from './mouse.js';
import { SoundManager } from './soundManager.js';
import { Scene } from './scene.js';
import { printLogo, usableCanvasSize } from '../util/utils.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { DEBUG_DEFAULTS, ENGINE_DEFAULTS } from '../util/configDefaults.js';
import {
  defaultIsolationServiceWorker,
  ensureCrossOriginIsolation,
  showIsolationVeil,
} from '../util/crossOriginIsolation.js';
import {
  ensureResourceTimingBuffer,
  inferInlineSceneScript,
  inlineWorkerModule,
  inferSceneScriptUrl,
  isSceneClass,
  pickSceneClass,
  nativeImport,
  sceneClassesWithoutScript,
  toAbsoluteScriptUrl,
} from '../util/sceneScript.js';
import { isTypingTarget } from '../util/typingTarget.js';
import { loadMark } from '../util/loadMarks.js';
import { compileEngineWasm } from '../util/engineWasmPage.js';
import { WorkerPool } from './workerPool.js';
import { Network } from './network/network.js';
import { NetworkPage } from './network/networkPage.js';

// N-301: how long a lost WebGL context may take to come back, and how soon a second loss after a restart is fatal.
const GPU_RESTORE_WAIT_MS = 10000;
const GPU_LOSS_REPEAT_MS = 10000;

const PREVENT_DEFAULT_KEYS = new Set([
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'tab',
]);

class GameEngine {
  static states = {
    TRANSITIONING: 0,
    READY: 1,
  };

  constructor(config = {}) {
    // DX-SW. Before anything loads: a page the host did not isolate gets weed-sw.js and one
    // reload. loadScene waits for it. A black cover hides the page meanwhile, so what it draws
    // before the reload (a menu, the debug bar) does not flash; it comes off unless the page reloads.
    const serviceWorker = config.isolationServiceWorker ?? defaultIsolationServiceWorker();
    const unveil = typeof SharedArrayBuffer === 'undefined' && serviceWorker ? showIsolationVeil() : null;
    this._isolation = ensureCrossOriginIsolation({ serviceWorker }).then((result) => {
      if (unveil && result !== 'reloading') unveil();
      return result;
    });
    this.autoResize = config.autoResize ?? ENGINE_DEFAULTS.autoResize;
    this.preventContextMenu = config.preventContextMenu ?? ENGINE_DEFAULTS.preventContextMenu;
    this.preventDefaultKeys = config.preventDefaultKeys ?? ENGINE_DEFAULTS.preventDefaultKeys;
    this.presentWhenHidden = config.presentWhenHidden ?? ENGINE_DEFAULTS.presentWhenHidden;
    // SST-9: a scene change keeps the engine workers (their code, compiled modules and kernels) for the next scene,
    // which configures them again, instead of terminating them and starting new ones.
    this.keepWorkers = config.keepWorkers ?? ENGINE_DEFAULTS.keepWorkers;
    /** SST-9: the workers kept between two scenes (workerPool.js); empty while a scene runs. */
    this._workerPool = new WorkerPool();
    // The element the canvas fills (an element or a selector); null: the canvas covers the window.
    this.container =
      typeof config.container === 'string'
        ? document.querySelector(config.container)
        : config.container || null;
    if (typeof config.container === 'string' && !this.container) {
      throw new TypeError(`GameEngine: config.container '${config.container}' matches no element`);
    }
    // In a container the page is the host's: no full-window body styles unless asked.
    this.injectStyles = config.injectStyles ?? (this.container ? false : ENGINE_DEFAULTS.injectStyles);
    this._presenting = true;
    // Renderer reads this between GPU passes. postMessage cannot interrupt the current frame.
    // A plain buffer on a page without SharedArrayBuffer (not cross-origin isolated): the
    // constructor must not throw there, so Scene.init can say why the engine cannot start.
    const FlagBuffer = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer;
    this._presentingFlag = new Int32Array(new FlagBuffer(4));
    Atomics.store(this._presentingFlag, 0, 1);
    this._hidePresentingTimer = null;
    this._abandoned = false;

    const sizeW = this.container ? this.container.clientWidth : window.innerWidth;
    const sizeH = this.container ? this.container.clientHeight : window.innerHeight;
    if (this.autoResize) {
      this.canvasWidth = sizeW;
      this.canvasHeight = sizeH;
    } else {
      this.canvasWidth = config.canvasWidth || sizeW;
      this.canvasHeight = config.canvasHeight || sizeH;
    }

    this.canvas = null;
    this.currentScene = null;

    /** Network's room and scenes (config.network); null in a game without one. */
    this._network = config.network ? new NetworkPage(this, config.network) : null;

    // State management
    this.state = GameEngine.states.READY;
    this.transitionCooldown = config.transitionCooldown ?? ENGINE_DEFAULTS.transitionCooldown;

    // Debug UI (created if debug: true). Distinct from Scene.config.debug object.
    this.debugEnabled = config.debug ?? ENGINE_DEFAULTS.debug;
    this.debugUI = null;
    /**
     * SST-14: the debug overlay's load (debug: true), until it resolves into debugUI; null before the first loadScene,
     * with debug off, or destroyed.
     */
    this._debugUILoad = null;
    /** The overlay's options, kept for its load at the first loadScene. */
    this._debugUIOptions = {
      updateInterval: config.debugUpdateInterval ?? DEBUG_DEFAULTS.updateInterval,
      defaultOpen: config.debugDefaultOpen ?? DEBUG_DEFAULTS.defaultOpen,
    };
    /** The debug overlay's scene switcher entries (registerScenes): kept here, the overlay loads with the first scene. */
    this.registeredScenes = [];
    /**
     * N-301: a GPU loss being recovered: { scene, backend, save (the world's save, a promise), timer (WebGL: the wait
     * for the context's restore) }; null otherwise.
     */
    this._gpuLoss = null;
    /** N-301: when the last restart after a GPU loss ended (performance.now()), or -Infinity. */
    this._gpuRestartEnd = -Infinity;
    // N-458: a GPU lost while a scene loads ({ scene, backend, restored }), taken when the load ends.
    this._gpuLostInLoad = null;

    // The debug overlay loads with the first scene (_loadDebugUI from loadScene): a page that shows no scene yet, a
    // menu, has no debug bar over it and fetches none of the overlay's modules.
    // Opt-in (hotReload: true), for pages served by npm run dev: reload on a file
    // change, keeping the running scene's state. Other servers would 404 the endpoint.
    if (this.debugEnabled && config.hotReload === true) HotReload.start(this);

    // Browser environment hardening
    this._injectedStyle = null;
    if (this.injectStyles) this._injectBodyStyles();

    ensureResourceTimingBuffer();

    // Create canvas immediately
    this._createCanvas();

    // Input listeners (engine owns them). Keys go to the scene. Pointer and wheel write Mouse.
    this._setupWindowListeners();

    // Auto-resize: track the window's size, or the container's (which the page's layout may change without the window)
    this._containerObserver = null;
    if (this.autoResize) {
      this._resizeDebounceTimer = null;
      this._onWindowResize = () => {
        clearTimeout(this._resizeDebounceTimer);
        this._resizeDebounceTimer = setTimeout(() => {
          const w = this.container ? this.container.clientWidth : window.innerWidth;
          const h = this.container ? this.container.clientHeight : window.innerHeight;
          this.resize(w, h);
        }, ENGINE_DEFAULTS.resizeDebounceMs);
      };
      if (this.container && typeof ResizeObserver === 'function') {
        this._containerObserver = new ResizeObserver(this._onWindowResize);
        this._containerObserver.observe(this.container);
      } else {
        window.addEventListener('resize', this._onWindowResize);
      }
    }

    printLogo();
  }

  // ---------------------------------------------------------------------------
  // Browser environment hardening
  // ---------------------------------------------------------------------------

  _injectBodyStyles() {
    const style = document.createElement('style');
    style.textContent = `html, body { margin: 0; padding: 0; overflow: hidden; width: 100%; height: 100%; background: black; }`;
    document.head.appendChild(style);
    this._injectedStyle = style;
  }

  // ---------------------------------------------------------------------------
  // Canvas
  // ---------------------------------------------------------------------------

  _createCanvas() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvasWidth;
    this.canvas.height = this.canvasHeight;

    const s = this.canvas.style;
    s.display = 'block';
    if (this.container) {
      s.position = 'absolute';
      s.top = '0';
      s.left = '0';
      s.width = '100%';
      s.height = '100%';
      if (getComputedStyle(this.container).position === 'static') {
        this.container.style.position = 'relative';
      }
      this.container.appendChild(this.canvas);
    } else {
      s.position = 'fixed';
      s.top = '0';
      s.left = '0';
      // DX-AUTOQUALITY: shown at the canvas's size whatever its pixels (renderer.renderScale draws fewer, the page stretches).
      s.width = this.canvasWidth + 'px';
      s.height = this.canvasHeight + 'px';
      document.body.appendChild(this.canvas);
    }
    s.touchAction = 'none';
    s.userSelect = 'none';
    s.webkitUserSelect = 'none';
    s.webkitTouchCallout = 'none';

    this._setupCanvasListeners();
  }

  // ---------------------------------------------------------------------------
  // Input — window-level listeners (registered once, survive scene transitions)
  // ---------------------------------------------------------------------------

  _setupWindowListeners() {
    // The keys held: the physical key (code) to the name it went down with. Let go under another Shift, 1 is called !.
    // The next scene starts with them (loadScene).
    const held = (this._heldKeys = new Map());
    this._keydownHandler = (e) => {
      if (e.key === undefined) return; // the one Chrome sends when it fills in a form
      stampInput();
      const key = (e.repeat && held.get(e.code)) || e.key.toLowerCase();
      // Not in a field: a space, an arrow or Tab typed there is the field's.
      if (this.preventDefaultKeys && PREVENT_DEFAULT_KEYS.has(key) && !isTypingTarget(e.target)) {
        e.preventDefault();
      }
      if (this.debugEnabled && e.shiftKey && (key === 'h' || key === 'i' || key === 'k' || key === 'o' || key === 's')) {
        return;
      }
      if (e.code) held.set(e.code, key);
      this.currentScene?.onKeyDown(key);
    };

    this._keyupHandler = (e) => {
      if (e.key === undefined) return;
      stampInput();
      const key = held.get(e.code) || e.key.toLowerCase();
      // Every key of that name: Windows sends one keyup for the two Shifts.
      for (const [code, name] of held) if (name === key) held.delete(code);
      this.currentScene?.onKeyUp(key);
    };

    // A key let go in another window (Alt+Tab), or in an iframe, sends its keyup there.
    this._blurHandler = () => {
      for (const key of held.values()) this.currentScene?.onKeyUp(key);
      held.clear();
    };

    window.addEventListener('keydown', this._keydownHandler);
    window.addEventListener('keyup', this._keyupHandler);
    window.addEventListener('blur', this._blurHandler);

    if (this.preventContextMenu) {
      this._contextmenuHandler = (e) => e.preventDefault();
      window.addEventListener('contextmenu', this._contextmenuHandler);
    }

    this._fullscreenchangeHandler = () => {
      if (this.autoResize) {
        const w = this.container ? this.container.clientWidth : window.innerWidth;
        const h = this.container ? this.container.clientHeight : window.innerHeight;
        this.resize(w, h);
      }
    };
    document.addEventListener('fullscreenchange', this._fullscreenchangeHandler);

    this._onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') this._armHidePresenting();
      else this._onDocumentVisible();
      if (this._network) this._network._seen(document.visibilityState !== 'hidden');
    };
    this._onPageHide = (e) => this._handlePageHide(e);
    this._onPageShow = () => this._onDocumentVisible();
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('pageshow', this._onPageShow);
  }

  _armHidePresenting() {
    if (this.presentWhenHidden || this._abandoned) return;
    // Drop the SAB now so pixi can skip remaining submits. Do not post
    // presenting:false yet — F5 fires pagehide in this same turn, and
    // unconfigure() on a hot WebGPU queue hangs Chrome.
    if (this._presentingFlag) Atomics.store(this._presentingFlag, 0, 0);
    this._presenting = false;
    if (this._hidePresentingTimer != null) return;
    this._hidePresentingTimer = setTimeout(() => {
      this._hidePresentingTimer = null;
      if (this._abandoned) return;
      this._onDocumentHidden();
    }, 0);
  }

  _disarmHidePresenting() {
    if (this._hidePresentingTimer == null) return;
    clearTimeout(this._hidePresentingTimer);
    this._hidePresentingTimer = null;
  }

  _handlePageHide(event) {
    if (event && event.persisted) {
      this._disarmHidePresenting();
      this._onDocumentHidden();
      return;
    }
    this._abandonDocument();
  }

  _abandonDocument() {
    if (this._abandoned) return;
    this._abandoned = true;
    this._disarmHidePresenting();
    if (this._presentingFlag) Atomics.store(this._presentingFlag, 0, 0);
    this._presenting = false;
    const scene = this.currentScene;
    this.currentScene = null;
    scene?.killWorkers();
    this._workerPool.terminateAll();
  }

  _onDocumentHidden() {
    if (this.presentWhenHidden || this._abandoned) return;
    this.setPresenting(false);
  }

  _onDocumentVisible() {
    if (this._abandoned) return;
    this._disarmHidePresenting();
    this.setPresenting(true);
  }

  get presenting() {
    return this._presenting;
  }

  setPresenting(on) {
    const next = !!on;
    if (this._presentingFlag) Atomics.store(this._presentingFlag, 0, next ? 1 : 0);
    if (next) this.rebindSurface();
    this._presenting = next;
    this.currentScene?.setPresenting(next);
  }

  rebindSurface() {
    this.currentScene?.rebindSurface();
  }

  // ---------------------------------------------------------------------------
  // Input — canvas-level listeners (re-attached each time canvas is recreated)
  // ---------------------------------------------------------------------------

  _setupCanvasListeners() {
    const camera = () => this.currentScene?.camera;
    // E-197: each input stamped for the latency meter.
    this.canvas.addEventListener('pointerdown', (e) => { stampInput(); Mouse.pointerDown(e, camera()); });
    this.canvas.addEventListener('pointermove', (e) => { stampInput(); Mouse.pointerMove(e, camera()); });
    this.canvas.addEventListener('pointerup', (e) => { stampInput(); Mouse.pointerUp(e, camera()); });
    this.canvas.addEventListener('pointercancel', (e) => Mouse.pointerCancel(e, camera()));
    this.canvas.addEventListener('pointerleave', (e) => Mouse.pointerLeave(e));
    // Over the game only: a list or a chat in the page's own HTML scrolls with it.
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault(); Mouse.addWheel(e.deltaY); }, { passive: false });
  }

  // ---------------------------------------------------------------------------
  // Fullscreen API
  // ---------------------------------------------------------------------------

  async requestFullscreen() {
    if (!document.fullscreenElement) {
      await document.body.requestFullscreen();
    }
  }

  exitFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    }
  }

  get isFullscreen() {
    return !!document.fullscreenElement;
  }

  /**
   * The debug overlay's load (debug: true), started once, by the first loadScene: it imports while the scene loads and
   * loadScene waits for it before attaching. Null with debug off or once destroyed.
   * @returns {Promise<void>|null}
   */
  _loadDebugUI() {
    if (!this.debugEnabled || this._abandoned || this._debugUILoad !== null) return this._debugUILoad;
    const load = DebugUI.load(this._debugUIOptions)
      .then((overlay) => {
        // Destroyed meanwhile: nothing to show it in.
        if (this._debugUILoad !== load) {
          overlay.destroy();
          return;
        }
        this.debugUI = overlay;
        overlay.registerScenes(this.registeredScenes);
      })
      .catch((error) => console.warn('[GameEngine] the debug UI did not load:', error));
    this._debugUILoad = load;
    return load;
  }

  /**
   * The scenes the debug overlay's Scene tab offers, one button each. `{ name, url, export? }` (workers import that
   * module), or `{ name, class }` / `{ name, load }`. Call it any time: the overlay loads with the first scene
   * (SST-14) and takes the list when it is in.
   * @param {{ name: string, url?: string, export?: string, class?: Function, load?: () => Promise<Function>|Function }[]} scenes
   */
  registerScenes(scenes) {
    this.registeredScenes = scenes;
    if (this.debugUI) this.debugUI.registerScenes(scenes);
  }

  /**
   * Load and initialize a new scene.
   * String: module URL (`/demos/predatorScene/predatorScene.js`). Engine import()s it
   * and workers load that same file (entity graph, no per-entity scriptUrl).
   * Class: same as today; engine infers the file from loaded JS when it can.
   * @param {string|Function} source
   * @param {{ data?: unknown, params?: string|URLSearchParams|Record<string, string>, onProgress?: (done: number, total: number, stage: string) => void, restorePayload?: object, restoreSlot?: string, export?: string, scriptUrl?: string }} [options]
   *   data: handed to the scene as scene.data and as the argument of preload / create /
   *   createNewGame (level number, a menu choice, …).
   *   params: what WEED.params reads on every thread, instead of the page's query.
   *   onProgress(done, total, stage): the same calls as Scene.onLoadProgress, for a
   *   loading screen the caller owns.
   * @returns {Promise<boolean>} true once the scene runs, false if another load was under way; rejects when the scene or one
   *   of its workers fails before that
   */
  async loadScene(source, options = {}) {
    // The page is about to reload into an isolated one: nothing after this call should run.
    // 'failed' goes on, so Scene.init shows why the engine cannot start.
    if ((await this._isolation) === 'reloading') return new Promise(() => {});
    const label = typeof source === 'string' ? source : source && source.name;
    if (this.state === GameEngine.states.TRANSITIONING) {
      console.warn(
        `⚠️ Scene transition already in progress. Ignoring request to load ${label}`
      );
      return false;
    }

    this.state = GameEngine.states.TRANSITIONING;
    // SST-0: the load waterfall starts here.
    loadMark('loadScene');
    // SST-2: engine.wasm compiled on the page while the scene module loads (once a page; the workers get the module).
    compileEngineWasm();
    // The debug overlay imports meanwhile too (the first scene only); the attach below waits for it.
    this._loadDebugUI();

    try {
      // Before the import: a scene module may read WEED.params at its top level.
      setSceneParams(options.params !== undefined ? options.params : pageQuery());
      // The host's: the other page loads this scene too, side by side.
      if (this._network) this._network._loadBegins(source, options, sceneParams().toString());
      const origin = typeof location !== 'undefined' ? location.origin : '';
      let SceneClass;
      let sceneScriptUrl = null;

      if (typeof source === 'string') {
        sceneScriptUrl = toAbsoluteScriptUrl(source, origin);
        const ns = await nativeImport(sceneScriptUrl);
        loadMark('scene module');
        SceneClass = pickSceneClass(ns, options.export, Scene);
      } else if (typeof source === 'function') {
        SceneClass = source;
        if (options.scriptUrl) {
          sceneScriptUrl = toAbsoluteScriptUrl(options.scriptUrl, origin);
        } else if (SceneClass.scriptUrl) {
          sceneScriptUrl = toAbsoluteScriptUrl(SceneClass.scriptUrl, origin);
        } else {
          sceneScriptUrl = await inferSceneScriptUrl(SceneClass);
        }
      } else {
        throw new TypeError('loadScene expects a Scene class or module URL');
      }

      if (!isSceneClass(SceneClass, Scene) && SceneClass !== Scene) {
        throw new TypeError(`loadScene: ${SceneClass && SceneClass.name} is not a Scene`);
      }

      // Single-file/no-build DX: a scene declared in an inline <script>, with classes no file of their own brings to the
      // workers, sends that script's text to them. When every entity has a script URL the workers need nothing more.
      let inlineScript = null;
      if (!sceneScriptUrl && sceneClassesWithoutScript(SceneClass).length > 0) {
        inlineScript = inferInlineSceneScript(SceneClass);
        if (inlineScript) {
          sceneScriptUrl = inlineScript.url;
        }
      }
      if (sceneScriptUrl && !SceneClass.scriptUrl) {
        SceneClass.scriptUrl = sceneScriptUrl;
      }

      // A hot reload of this very scene: restore what was running (once).
      let hotRestore = false;
      if (this.debugEnabled && !options.restorePayload && !options.restoreSlot) {
        const hot = HotReload.takeRestore(sceneScriptUrl);
        if (hot) {
          options = { ...options, data: options.data ?? hot.data };
          hotRestore = true;
        }
      }

      let restorePayload = options.restorePayload || null;
      if (hotRestore) {
        // null (gone, unreadable, another scene): start fresh, never fail the load
        restorePayload = await HotReload.readSlot(SceneClass.name);
        // onLoadGame sees it: every entity is back already, do not spawn them again.
        if (restorePayload) {
          restorePayload.allEntitiesRestored = true;
          restorePayload.restartReason = 'hotReload';
        }
      } else if (!restorePayload && options.restoreSlot) {
        const { SaveStore, decodeSave } = await import('./save/saveGame.js');
        const blob = await SaveStore.get(options.restoreSlot);
        if (!blob) throw new Error(`Save slot not found: ${options.restoreSlot}`);
        restorePayload = await decodeSave(blob);
      }

      // Detach debug UI from current scene
      if (this.debugUI && this.currentScene) {
        this.debugUI.detach();
      }

      // Destroy current scene
      if (this.currentScene) {
        debugWorkerLog(`📤 Unloading scene: ${this.currentScene.constructor.name}`);
        if (this.keepWorkers) this.currentScene._workerPoolOnDestroy = this._workerPool;
        await this.currentScene.destroy();
        this.currentScene = null;

        // Remove and recreate canvas (required because transferControlToOffscreen can only be called once)
        if (this.canvas && this.canvas.parentNode) {
          this.canvas.parentNode.removeChild(this.canvas);
        }
        this._createCanvas();
      }

      // What a scene that failed left on the page (Scene._showFatalErrorMessage).
      document.getElementById('fatal-error-overlay')?.remove();

      // Create and initialize new scene
      debugWorkerLog(`📥 Loading scene: ${SceneClass.name}`);
      Network._sceneBegins();
      this.currentScene = new SceneClass(this);
      if (this._network) await this._network._sceneMade(this.currentScene);
      this._gpuLostInLoad = null;
      // Not onKeyDown: a key held since the last scene is down, not pressed.
      for (const key of this._heldKeys.values()) this.currentScene.keyboard[key] = true;
      this.currentScene.sceneScriptUrl = sceneScriptUrl;
      // N-657: the workers import the inline script as a module of their own, which names the classes they need.
      this.currentScene._inlineScriptTexts = inlineScript
        ? { [inlineScript.url]: inlineWorkerModule(inlineScript.text, sceneClassesWithoutScript(SceneClass).map((C) => C.name)) }
        : null;
      this.currentScene.data = options.data === undefined ? null : options.data;
      if (typeof options.onProgress === 'function') this.currentScene._onProgressOption = options.onProgress;
      if (restorePayload) {
        this.currentScene._restorePayload = restorePayload;
        // A hot reload's or a GPU loss's save holds every entity
        this.currentScene._restoreAllTypes = restorePayload.allEntitiesRestored === true;
      }

      // Engine owns canvas dimensions — inject into scene config before init
      // so workers receive the correct values during initialization
      this.currentScene.config.canvasWidth = this.canvasWidth;
      this.currentScene.config.canvasHeight = this.canvasHeight;

      await this.currentScene.init();
      if (!this._presenting) this.currentScene.setPresenting(false);

      // Attach debug UI to new scene (its module is usually in by now: it started loading with this call)
      if (this._debugUILoad) await this._debugUILoad;
      if (this.debugUI) {
        this.debugUI.attach(this, this.currentScene);
      }

      // Add cooldown period before allowing next transition
      await new Promise((resolve) => setTimeout(resolve, this.transitionCooldown));
      loadMark('loadScene end');
      this.currentScene._takeMainLoadMarks?.();

      // Scene loaded successfully
      this.state = GameEngine.states.READY;
      if (hotRestore) HotReload.discardSlot();
      this._takeGpuLostInLoad();
      if (this._network) this._network._loadEnded();
      return true;
    } catch (error) {
      console.error('❌ Error loading scene:', error);
      this.state = GameEngine.states.READY; // Reset state on error
      throw error;
    }
  }

  /**
   * N-301: the renderer lost its GPU (a driver reset, a GPU switch, too many contexts). The world is saved now, every
   * entity as a hot reload keeps it, and the scene restarts from that save: on WebGPU at once (its renderer asks for a
   * new device), on WebGL when the browser restores the context (10 s at most). A second loss within 10 s of a restart,
   * or a restart that fails, shows the fatal error instead.
   * @param {object} scene
   * @param {'webgl'|'webgpu'} backend
   */
  _onGpuLost(scene, backend) {
    if (scene !== this.currentScene) return;
    if (this.state !== GameEngine.states.READY) {
      // N-458: while it loads (its workers' GPU side is half made, its world not begun): when the load ends.
      this._gpuLostInLoad = { scene, backend, restored: false };
      return;
    }
    if (this._gpuLoss) return;
    if (performance.now() - this._gpuRestartEnd < GPU_LOSS_REPEAT_MS) {
      scene._showFatalErrorMessage('renderer', 'GPU lost again', 'The GPU was lost again right after the game restarted.');
      return;
    }
    loadMark('gpu lost');
    const save = this._captureGpuLossSave(scene);
    save.catch(() => {}); // a failed capture is reported by the restart that awaits it, or by nobody if none comes
    this._gpuLoss = { scene, backend, save, timer: 0, resumed: false };
    if (backend === 'webgpu') {
      this._restartAfterGpuLoss();
      return;
    }
    this._gpuLoss.timer = setTimeout(() => {
      if (this._gpuLoss?.scene !== scene) return;
      this._gpuLoss = null;
      scene._showFatalErrorMessage('renderer', 'WebGL context lost', 'The browser did not restore the GPU context.');
    }, GPU_RESTORE_WAIT_MS);
  }

  /**
   * Whether this scene's GPU is lost now, from the loss until its restart (or the end of its load): what its pages held
   * is gone, so a save made meanwhile leaves the decals out (saveGame.js).
   * @param {object} scene
   * @returns {boolean}
   */
  _isGpuLost(scene) {
    return this._gpuLoss?.scene === scene || this._gpuLostInLoad?.scene === scene;
  }

  /**
   * N-301: the running world's save, every entity as a hot reload keeps it, the world left paused. N-314: kept as
   * built, not passed through the codec (1.2 s in Predator): for the entities the codec only normalizes values (NaN
   * and strings to null, booleans to numbers) and groups them by type, which a restore at exact indices does not
   * depend on. The scene's own data and the instance fields, JSON in a stored save, go through JSON as there.
   * DX-GPUDECALS: no decals. The floor's tiles live on the GPU only, and the lost context took them before anything
   * could read them back: the restart comes back with a clean floor.
   * @param {object} scene
   * @returns {Promise<object>}
   */
  async _captureGpuLossSave(scene) {
    const m = await import('./save/saveGame.js');
    const payload = await m.captureSavePayload(scene, {
      allEntities: true,
      instanceFields: true,
      staysPaused: true,
      leaveDecalsOut: true,
    });
    if (payload.custom !== undefined) payload.custom = JSON.parse(JSON.stringify(payload.custom));
    if (payload.instanceFields) payload.instanceFields = JSON.parse(JSON.stringify(payload.instanceFields));
    loadMark('save copied');
    return payload;
  }

  /** N-301: the browser restored the WebGL context: restart the scene from the save taken at the loss. */
  _onGpuRestored(scene) {
    if (this._gpuLostInLoad?.scene === scene) {
      this._gpuLostInLoad.restored = true;
      return;
    }
    if (this._gpuLoss?.scene !== scene) return;
    clearTimeout(this._gpuLoss.timer);
    this._restartAfterGpuLoss();
  }

  async _restartAfterGpuLoss() {
    const { scene, save } = this._gpuLoss;
    try {
      const t0 = performance.now();
      const payload = await save;
      const t1 = performance.now();
      payload.allEntitiesRestored = true;
      payload.restartReason = 'gpuLost';
      await this.loadScene(scene.constructor, {
        scriptUrl: scene.sceneScriptUrl || undefined,
        data: scene.data,
        params: sceneParams().toString(),
        restorePayload: payload,
      });
      if (payload.wasPaused && !this._gpuLoss.resumed) this.pause(); // after its first frames: the world stands behind the pause menu
      console.info(
        `[WeedJS] the game restarted after a GPU loss: ${(payload.entities || []).reduce((n, t) => n + t.indices.length, 0)} entities, the save ready ` +
          `${Math.round(t1 - t0)} ms after the restart began, the scene back ${Math.round(performance.now() - t1)} ms later` +
          (scene.config?.particle?.decals ? '; the floor\'s decals are not kept (they lived on the lost GPU)' : '')
      );
    } catch (error) {
      console.error('[WeedJS] the restart after a GPU loss failed', error);
      if (this.currentScene) {
        this.currentScene._showFatalErrorMessage('renderer', 'GPU lost', String(error?.message || error));
      }
    } finally {
      this._gpuLoss = null;
      this._gpuRestartEnd = performance.now();
      this._takeGpuLostInLoad();
    }
  }

  /**
   * N-458: the GPU was lost while the scene loaded: what the scene made on it is gone (a black canvas, without a word), so
   * it restarts now as after any loss. While a restart runs (its own load lost the GPU) the restart's end takes it: a second
   * loss that soon is the fatal error.
   */
  _takeGpuLostInLoad() {
    const lost = this._gpuLostInLoad;
    if (lost === null || this._gpuLoss || this.state !== GameEngine.states.READY) return;
    this._gpuLostInLoad = null;
    this._onGpuLost(lost.scene, lost.backend);
    if (lost.restored) this._onGpuRestored(lost.scene);
  }

  // Convenience methods that delegate to current scene
  pause() {
    if (this.currentScene) {
      this.currentScene.pause();
    }
  }

  resume() {
    if (this._gpuLoss) this._gpuLoss.resumed = true;
    if (this.currentScene) {
      this.currentScene.resume();
    }
  }

  getPoolStats(EntityClass) {
    if (this.currentScene) {
      return this.currentScene.getPoolStats(EntityClass);
    }
    return { total: 0, active: 0, available: 0 };
  }

  // Getters for common scene properties
  get debug() {
    return this.currentScene?.debugFlags;
  }

  get debugFlags() {
    return this.currentScene?.debugFlags;
  }

  /** The static Mouse API while a scene is active. It read a scene.mouse that never existed, so it was always undefined (review D7). */
  get mouse() {
    return this.currentScene ? Mouse : undefined;
  }

  get camera() {
    return this.currentScene?.camera;
  }

  get config() {
    return this.currentScene?.config;
  }

  get rng() {
    return this.currentScene?.rng;
  }

  get workers() {
    return this.currentScene?.workers;
  }

  get numberOfLogicWorkers() {
    return this.currentScene?.numberOfLogicWorkers;
  }

  // State getters
  get isReady() {
    return this.state === GameEngine.states.READY;
  }

  get isTransitioning() {
    return this.state === GameEngine.states.TRANSITIONING;
  }

  /**
   * Resize the canvas and propagate to the active scene + all workers
   * @param {number} width - New canvas width in pixels
   * @param {number} height - New canvas height in pixels
   */
  resize(width, height) {
    if (!usableCanvasSize(width, height)) return;
    this.canvasWidth = width;
    this.canvasHeight = height;

    // Update the CSS display size (the actual pixel buffer is owned by the OffscreenCanvas in the worker)
    if (this.canvas) {
      this.canvas.style.width = width + 'px';
      this.canvas.style.height = height + 'px';
    }

    if (this.currentScene) {
      this.currentScene.resize(width, height);
    }
  }

  // Cleanup
  async destroy() {
    this._abandoned = true;
    this._disarmHidePresenting();
    this.state = GameEngine.states.TRANSITIONING;

    if (this._onWindowResize) {
      window.removeEventListener('resize', this._onWindowResize);
      clearTimeout(this._resizeDebounceTimer);
    }
    if (this._containerObserver) {
      this._containerObserver.disconnect();
      this._containerObserver = null;
    }

    // Remove window-level input listeners
    window.removeEventListener('keydown', this._keydownHandler);
    window.removeEventListener('keyup', this._keyupHandler);
    window.removeEventListener('blur', this._blurHandler);
    if (this._contextmenuHandler) {
      window.removeEventListener('contextmenu', this._contextmenuHandler);
    }
    document.removeEventListener('fullscreenchange', this._fullscreenchangeHandler);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    window.removeEventListener('pagehide', this._onPageHide);
    window.removeEventListener('pageshow', this._onPageShow);

    // Remove injected styles
    if (this._injectedStyle && this._injectedStyle.parentNode) {
      this._injectedStyle.parentNode.removeChild(this._injectedStyle);
      this._injectedStyle = null;
    }

    // Destroy debug UI
    this._debugUILoad = null;
    if (this.debugUI) {
      this.debugUI.destroy();
      this.debugUI = null;
    }

    if (this._network) await this._network._destroy();
    if (this.currentScene) {
      await this.currentScene.destroy();
      this.currentScene = null;
    }
    // SST-9: workers kept for a scene that will not come (a load that failed after the last scene ended).
    this._workerPool.terminateAll();

    // Full audio teardown (scene switches keep the AudioContext alive on purpose;
    // engine destruction is the only place it should be closed)
    await SoundManager.dispose();

    // Canvas-level listeners die with the element
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }

    this.state = GameEngine.states.READY;
    debugWorkerLog('🔴 GameEngine destroyed');
  }
}

// ES6 module export
export { GameEngine };
