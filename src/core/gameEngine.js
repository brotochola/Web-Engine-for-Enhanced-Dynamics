// GameEngine.js - Lightweight scene orchestrator
// Manages canvas, scene lifecycle, input listeners, browser hardening, and debug UI

import { DebugUI } from './debug/DebugUI.js';
import { Mouse } from './Mouse.js';
import { printLogo } from './utils.js';
import { Network } from './network/Network.js';
import { NetworkWorkerBridge } from './network/NetworkWorkerBridge.js';
import { NETWORK_CHANNEL } from './ConfigDefaults.js';

const PREVENT_DEFAULT_KEYS = new Set([
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'tab',
]);

class GameEngine {
  static states = {
    TRANSITIONING: 0,
    READY: 1,
  };

  constructor(config = {}) {
    this.autoResize = config.autoResize || false;
    this.preventContextMenu = config.preventContextMenu !== false;
    this.preventDefaultKeys = config.preventDefaultKeys !== false;
    this.injectStyles = config.injectStyles !== false;

    if (this.autoResize) {
      this.canvasWidth = window.innerWidth;
      this.canvasHeight = window.innerHeight;
    } else {
      this.canvasWidth = config.canvasWidth || window.innerWidth;
      this.canvasHeight = config.canvasHeight || window.innerHeight;
    }

    this.canvas = null;
    this.currentScene = null;

    // State management
    this.state = GameEngine.states.READY;
    this.transitionCooldown = config.transitionCooldown || 100; // ms

    // Debug UI (created if debug: true)
    this.debugEnabled = config.debug || false;
    this.debugUI = null;

    if (this.debugEnabled) {
      this.debugUI = new DebugUI({
        updateInterval: config.debugUpdateInterval || 100,
        defaultOpen: config.debugDefaultOpen || null,
      });
    }

    // Networking (optional — requires config.network with Firebase config)
    this._network = config.network ? new Network(config.network) : null;
    this._networkBridge = null;

    // Scene registry — maps scene class name → SceneClass for client-side auto-loading.
    // Populated via game.registerScene(name, SceneClass) before calling network.join().
    this._sceneRegistry = new Map();
    this._onNetworkMessageHandler = null;

    // Browser environment hardening
    this._injectedStyle = null;
    if (this.injectStyles) this._injectBodyStyles();

    // Create canvas immediately
    this._createCanvas();

    // Input listeners (engine owns all listeners, forwards to currentScene)
    this._setupWindowListeners();

    // Auto-resize: track window size changes
    if (this.autoResize) {
      this._resizeDebounceTimer = null;
      this._onWindowResize = () => {
        clearTimeout(this._resizeDebounceTimer);
        this._resizeDebounceTimer = setTimeout(() => {
          this.resize(window.innerWidth, window.innerHeight);
        }, 150);
      };
      window.addEventListener('resize', this._onWindowResize);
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
    s.position = 'fixed';
    s.top = '0';
    s.left = '0';
    s.touchAction = 'none';
    s.userSelect = 'none';
    s.webkitUserSelect = 'none';
    s.webkitTouchCallout = 'none';

    document.body.appendChild(this.canvas);

    this._setupCanvasListeners();
  }

  // ---------------------------------------------------------------------------
  // Input — window-level listeners (registered once, survive scene transitions)
  // ---------------------------------------------------------------------------

  _setupWindowListeners() {
    this._keydownHandler = (e) => {
      if (this.preventDefaultKeys && PREVENT_DEFAULT_KEYS.has(e.key.toLowerCase())) {
        e.preventDefault();
      }
      this.currentScene?.onKeyDown(e.key.toLowerCase());
    };

    this._keyupHandler = (e) => {
      this.currentScene?.onKeyUp(e.key.toLowerCase());
    };

    this._wheelHandler = (e) => {
      e.preventDefault();
      this.currentScene?.onWheel(e.deltaY);
    };

    window.addEventListener('keydown', this._keydownHandler);
    window.addEventListener('keyup', this._keyupHandler);
    window.addEventListener('wheel', this._wheelHandler, { passive: false });

    if (this.preventContextMenu) {
      this._contextmenuHandler = (e) => e.preventDefault();
      window.addEventListener('contextmenu', this._contextmenuHandler);
    }

    this._fullscreenchangeHandler = () => {
      if (this.autoResize) {
        this.resize(window.innerWidth, window.innerHeight);
      }
    };
    document.addEventListener('fullscreenchange', this._fullscreenchangeHandler);
  }

  // ---------------------------------------------------------------------------
  // Input — canvas-level listeners (re-attached each time canvas is recreated)
  // ---------------------------------------------------------------------------

  _setupCanvasListeners() {
    this.canvas.addEventListener('mousedown', (e) => {
      if (Mouse.isDebugToolActive) return;
      this.currentScene?.onMouseDown(e.button);
    });

    this.canvas.addEventListener('mouseup', (e) => {
      this.currentScene?.onMouseUp(e.button);
    });

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.currentScene?.onMouseMove(e.clientX - rect.left, e.clientY - rect.top);
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.currentScene?.onMouseLeave();
    });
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

  // ---------------------------------------------------------------------------
  // Network — scene registry + messaging
  // ---------------------------------------------------------------------------

  /**
   * Registers a scene class so clients can auto-load it when the host sends
   * a LOAD_SCENE control message.  Call this before network.join().
   * @param {string} name - The scene's class name (SceneClass.name)
   * @param {Function} SceneClass - The scene constructor
   */
  registerScene(name, SceneClass) {
    this._sceneRegistry.set(name, SceneClass);
  }

  /**
   * Sets the handler for application-level network messages.
   * Engine control messages (first byte === 0x00) are intercepted internally
   * and never forwarded here.
   * @param {function(string, ArrayBuffer, 0|1): void} handler
   */
  set onNetworkMessage(handler) {
    this._onNetworkMessageHandler = handler;
    // Keep the Network router up to date if it is already installed.
    if (this._network) this._installNetworkMessageRouter();
  }

  /**
   * Installs an `onMessage` handler on the Network instance that routes
   * incoming messages: engine control messages (byte 0 === 0x00) are handled
   * internally; all others are forwarded to the user-provided handler.
   * Safe to call multiple times — replaces the previous handler.
   */
  _installNetworkMessageRouter() {
    if (!this._network) return;
    this._network.onMessage = (peerId, data, channel) => {
      const view = new Uint8Array(data);
      const channelLabel = channel === NETWORK_CHANNEL.RELIABLE ? 'reliable' : 'fast';

      if (this._network.isClient) {
        const kind = view[0] === 0x00 ? 'control' : 'app';
        console.log(
          `[GameEngine] client received ${kind} message from ${peerId} (${view.byteLength} bytes, ${channelLabel})`
        );
      }

      if (view[0] === 0x00) {
        this._handleControlMessage(view);
      } else if (this._onNetworkMessageHandler) {
        this._onNetworkMessageHandler(peerId, data, channel);
      }
    };
  }

  /**
   * Handles an engine-level control message received from the host.
   * Currently handles: LOAD_SCENE (0x00 + scene name bytes).
   * @param {Uint8Array} view - The full message including the 0x00 prefix byte.
   */
  _handleControlMessage(view) {
    const sceneName = new TextDecoder().decode(view.subarray(1));
    const SceneClass = this._sceneRegistry.get(sceneName);
    if (SceneClass) {
      console.log(`[GameEngine] received LOAD_SCENE from host: "${sceneName}"`);
      this.loadScene(SceneClass);
    } else {
      console.warn(`[GameEngine] LOAD_SCENE: unknown scene "${sceneName}". Did you call game.registerScene()?`);
    }
  }

  /**
   * Broadcasts a LOAD_SCENE control message to all connected clients.
   * Only sent when this peer is the host.
   * Message format: [0x00, ...UTF-8 scene name bytes]
   * @param {Function} SceneClass
   */
  _broadcastLoadScene(SceneClass) {
    if (!this._network?.isHost) return;
    const nameBytes = new TextEncoder().encode(SceneClass.name);
    const msg = new Uint8Array(1 + nameBytes.length);
    msg[0] = 0x00;
    msg.set(nameBytes, 1);
    const peerCount = this._network.peers.size;
    console.log(
      `[GameEngine] host broadcasting LOAD_SCENE: "${SceneClass.name}" (${msg.byteLength} bytes, reliable) → ${peerCount} peer(s)`
    );
    this._network.broadcast(msg.buffer, NETWORK_CHANNEL.RELIABLE);
  }

  // ---------------------------------------------------------------------------
  // Network worker lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Creates a NetworkWorkerBridge for the current scene's network worker and
   * wires MessageChannel proxies.  Called after scene.init() so the worker is
   * fully initialized and has received all SharedArrayBuffers.
   * Also installs the network message router for control message interception.
   * No-op when there is no active network session or no network worker.
   */
  _initNetworkWorker() {
    if (!this._network?.role) return;
    const worker = this.currentScene?.workers?.networkWorker;
    if (!worker) return;
    this._networkBridge = new NetworkWorkerBridge(this._network, worker);
    this._networkBridge.wire();
    this._installNetworkMessageRouter();
  }

  /**
   * Tears down the NetworkWorkerBridge, removing any onPeerConnected subscription.
   * The underlying Worker is terminated by the scene's own destroy() path.
   */
  _destroyNetworkWorker() {
    if (!this._networkBridge) return;
    this._networkBridge.destroy();
    this._networkBridge = null;
  }

  // ---------------------------------------------------------------------------
  // Scene lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Load and initialize a new scene
   * Destroys the current scene if one exists
   * @param {Class} SceneClass - Scene class to instantiate
   * @returns {boolean} - true if scene change accepted, false if busy
   */
  async loadScene(SceneClass) {
    // Reject if already transitioning
    if (this.state === GameEngine.states.TRANSITIONING) {
      console.warn(
        `⚠️ Scene transition already in progress. Ignoring request to load ${SceneClass.name}`
      );
      return false;
    }

    // Set state to transitioning
    this.state = GameEngine.states.TRANSITIONING;

    try {
      // Detach debug UI from current scene
      if (this.debugUI && this.currentScene) {
        this.debugUI.detach();
      }

      // Destroy current scene (and its network bridge first)
      if (this.currentScene) {
        this._destroyNetworkWorker();
        console.log(`📤 Unloading scene: ${this.currentScene.constructor.name}`);
        await this.currentScene.destroy();
        this.currentScene = null;

        // Remove and recreate canvas (required because transferControlToOffscreen can only be called once)
        if (this.canvas && this.canvas.parentNode) {
          this.canvas.parentNode.removeChild(this.canvas);
        }
        this._createCanvas();
      }

      // Create and initialize new scene
      console.log(`📥 Loading scene: ${SceneClass.name}`);
      this.currentScene = new SceneClass(this);

      // Engine owns canvas dimensions — inject into scene config before init
      // so workers receive the correct values during initialization
      this.currentScene.config.canvasWidth = this.canvasWidth;
      this.currentScene.config.canvasHeight = this.canvasHeight;

      // Tell all connected clients to load the same scene before we init locally.
      // This gives clients a head-start on their own scene initialization.
      this._broadcastLoadScene(SceneClass);

      await this.currentScene.init();

      // Wire DataChannel transfers into the network worker (if multiplayer is active).
      // Must run after scene.init() so the worker has processed its 'init' message
      // and all SharedArrayBuffer views are ready.
      this._initNetworkWorker();

      // Attach debug UI to new scene
      if (this.debugUI) {
        this.debugUI.attach(this, this.currentScene);
      }

      // Add cooldown period before allowing next transition
      await new Promise((resolve) => setTimeout(resolve, this.transitionCooldown));

      // Scene loaded successfully
      this.state = GameEngine.states.READY;
      return true;
    } catch (error) {
      console.error('❌ Error loading scene:', error);
      this.state = GameEngine.states.READY; // Reset state on error
      throw error;
    }
  }

  // Convenience methods that delegate to current scene
  pause() {
    if (this.currentScene) {
      this.currentScene.pause();
    }
  }

  resume() {
    if (this.currentScene) {
      this.currentScene.resume();
    }
  }

  spawnEntity(EntityClassOrName, data) {
    if (this.currentScene) {
      this.currentScene.spawnEntity(EntityClassOrName, data);
    }
  }

  despawnAllEntities(className) {
    if (this.currentScene) {
      this.currentScene.despawnAllEntities(className);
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

  get mouse() {
    return this.currentScene?.mouse;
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

  /**
   * The Network instance for multiplayer rooms.
   * Available only when config.network was provided to the constructor.
   * @returns {Network|null}
   */
  get network() {
    return this._network;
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
    this.state = GameEngine.states.TRANSITIONING;

    if (this._onWindowResize) {
      window.removeEventListener('resize', this._onWindowResize);
      clearTimeout(this._resizeDebounceTimer);
    }

    // Remove window-level input listeners
    window.removeEventListener('keydown', this._keydownHandler);
    window.removeEventListener('keyup', this._keyupHandler);
    window.removeEventListener('wheel', this._wheelHandler);
    if (this._contextmenuHandler) {
      window.removeEventListener('contextmenu', this._contextmenuHandler);
    }
    document.removeEventListener('fullscreenchange', this._fullscreenchangeHandler);

    // Remove injected styles
    if (this._injectedStyle && this._injectedStyle.parentNode) {
      this._injectedStyle.parentNode.removeChild(this._injectedStyle);
      this._injectedStyle = null;
    }

    // Destroy debug UI
    if (this.debugUI) {
      this.debugUI.destroy();
      this.debugUI = null;
    }

    this._destroyNetworkWorker();

    if (this.currentScene) {
      await this.currentScene.destroy();
      this.currentScene = null;
    }

    if (this._network) {
      await this._network.destroy();
      this._network = null;
    }

    // Canvas-level listeners die with the element
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }

    this.state = GameEngine.states.READY;
    console.log('🔴 GameEngine destroyed');
  }
}

// ES6 module export
export { GameEngine };
