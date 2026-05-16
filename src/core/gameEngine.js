// GameEngine.js - Lightweight scene orchestrator
// Manages canvas, scene lifecycle, input listeners, browser hardening, and debug UI

import { DebugUI } from './debug/DebugUI.js';
import { Mouse } from './Mouse.js';
import { printLogo } from './utils.js';
import { Network } from './network/Network.js';
import { NetworkWorkerBridge } from './network/NetworkWorkerBridge.js';
import { NETWORK_CHANNEL } from './ConfigDefaults.js';
import { NETWORK_CONTROL_MSG } from './network/NetworkWorkerProtocol.js';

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
      this.debugUI.gameEngine = this;
    }

    // Networking (optional — requires config.network with Firebase config)
    this._network = config.network ? new Network(config.network) : null;
    this._networkBridge = null;
    this._networkConnUnsub = null;

    // Scene registry — maps scene class name → SceneClass for client-side auto-loading.
    // Populated via game.registerScene(name, SceneClass) before calling network.join().
    this._sceneRegistry = new Map();
    this._onNetworkMessageHandler = null;

    // Name of the scene currently loaded on the host, used to catch up late-joining clients.
    this._currentSceneName = null;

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
   * a LOAD_SCENE control message.  Call both host and client before connecting.
   * @param {string} name - The scene's class name (SceneClass.name)
   * @param {Function} SceneClass - The scene constructor
   */
  registerScene(name, SceneClass) {
    this._sceneRegistry.set(name, SceneClass);
  }

  /**
   * Sets the handler for application-level binary network messages.
   * Engine JSON control messages (strings) are intercepted internally and
   * never forwarded here.
   * @param {function(string, ArrayBuffer, 0|1): void} handler
   */
  set onNetworkMessage(handler) {
    this._onNetworkMessageHandler = handler;
    if (this._network) this._installNetworkMessageRouter();
  }

  /**
   * Installs the network message router on the Network instance.
   * - Incoming strings → _handleControlMessage (JSON engine control)
   * - Incoming ArrayBuffers → forwarded to user onNetworkMessage handler
   *
   * Safe to call multiple times (replaces the previous handler).
   * Call right after network.host() / network.join() so control messages
   * are handled even before the first scene loads.
   */
  _installNetworkMessageRouter() {
    if (!this._network) return;
    this._network.onMessage = (peerId, data, channel) => {
      if (typeof data === 'string') {
        console.log(`[GameEngine] ${this._network.isClient ? 'client' : 'host'} received control message from ${peerId}: ${data}`);
        this._handleControlMessage(peerId, data);
      } else {
        if (this._onNetworkMessageHandler) {
          this._onNetworkMessageHandler(peerId, data, channel);
        }
      }
    };
  }

  /**
   * Parses and dispatches an incoming JSON control message.
   * @param {string} peerId - Sender's peer ID
   * @param {string} raw    - Raw JSON string
   */
  _handleControlMessage(peerId, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case NETWORK_CONTROL_MSG.LOAD_SCENE:
        this._onLoadSceneMessage(msg.scene);
        break;
      case NETWORK_CONTROL_MSG.SCENE_READY:
        this._onSceneReadyMessage(peerId);
        break;
      case NETWORK_CONTROL_MSG.SPAWN:
        this._onSpawnMessage(msg);
        break;
      default:
        console.warn(`[GameEngine] unknown control message type: "${msg.type}"`);
    }
  }

  /**
   * Client received LOAD_SCENE from the host — look up the scene class and load it.
   * @param {string} sceneName
   */
  _onLoadSceneMessage(sceneName) {
    const SceneClass = this._sceneRegistry.get(sceneName);
    if (SceneClass) {
      console.log(`[GameEngine] client loading scene "${sceneName}" as instructed by host`);
      this.loadScene(SceneClass);
    } else {
      console.warn(`[GameEngine] LOAD_SCENE: unknown scene "${sceneName}". Did you call game.registerScene()?`);
    }
  }

  /**
   * Host received SCENE_READY from a client — send the current entity spawn batch.
   * @param {string} peerId - The client that is ready
   */
  _onSceneReadyMessage(peerId) {
    console.log(`[GameEngine] host: client ${peerId} is ready — sending spawn batch`);
    this._sendSpawnBatch(peerId);
  }

  /**
   * Client received a SPAWN message from the host — spawn the entity locally.
   * @param {{ entityClass: string, index: number, x: number, y: number }} msg
   */
  _onSpawnMessage(msg) {
    console.log(`[GameEngine] client: spawning ${msg.entityClass} at index ${msg.index} (${msg.x}, ${msg.y})`);
    if (this.currentScene) {
      this.currentScene.spawnEntity(msg.entityClass, msg);
    }
  }

  /**
   * Sends LOAD_SCENE to all currently connected peers (host only).
   * Called automatically in loadScene() and also on new peer connections.
   * @param {Function} SceneClass
   */
  _broadcastLoadScene(SceneClass) {
    if (!this._network?.isHost) return;
    this._currentSceneName = SceneClass.name;
    const peerCount = this._network.peers.size;
    if (peerCount === 0) return;
    const msg = JSON.stringify({ type: NETWORK_CONTROL_MSG.LOAD_SCENE, scene: SceneClass.name });
    this._network.broadcastText(msg);
    console.log(`[GameEngine] host → LOAD_SCENE "${SceneClass.name}" → ${peerCount} peer(s)`);
  }

  /**
   * Sends current scene load command to a single late-joining peer (host only).
   * @param {string} peerId
   */
  _sendLoadSceneToPeer(peerId) {
    if (!this._network?.isHost || !this._currentSceneName) return;
    const msg = JSON.stringify({ type: NETWORK_CONTROL_MSG.LOAD_SCENE, scene: this._currentSceneName });
    this._network.sendText(peerId, msg);
    console.log(`[GameEngine] host → LOAD_SCENE "${this._currentSceneName}" → late-joining peer ${peerId}`);
  }

  /**
   * Sends all currently active entities to a single client peer that just declared
   * SCENE_READY. Iterates the Transform active array to find live entity slots.
   * @param {string} peerId
   */
  _sendSpawnBatch(peerId) {
    if (!this.currentScene) return;
    const scene = this.currentScene;
    let sent = 0;
    for (const { class: EntityClass } of scene.registeredClasses) {
      const { startIndex, endIndex } = EntityClass;
      const Transform = scene.views?.transform ?? globalThis.Transform;
      if (!Transform?.active) continue;
      for (let i = startIndex; i < endIndex; i++) {
        if (!Transform.active[i]) continue;
        const msg = JSON.stringify({
          type:        NETWORK_CONTROL_MSG.SPAWN,
          entityClass: EntityClass.name,
          index:       i,
          x:           Transform.x[i],
          y:           Transform.y[i],
        });
        this._network.sendText(peerId, msg);
        sent++;
      }
    }
    console.log(`[GameEngine] host: sent ${sent} spawn message(s) to client ${peerId}`);
  }

  // ---------------------------------------------------------------------------
  // Network worker lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Creates a NetworkWorkerBridge for the current scene's network worker and
   * wires MessageChannel proxies.  Called after scene.init() so the worker is
   * fully initialized and has received all SharedArrayBuffers.
   * No-op when there is no active network session or no network worker.
   */
  _initNetworkWorker() {
    if (!this._network?.role) return;
    const worker = this.currentScene?.workers?.networkWorker;
    if (!worker) return;

    // Store unsub so we can clean it up when the scene is destroyed.
    // Without this, every scene change accumulates a new callback and LOAD_SCENE
    // gets sent multiple times for each new peer connection.
    this._networkConnUnsub = this._network.onPeerConnected(peerId => {
      this._networkBridge?.removePeer(peerId); // defensive no-op
      this._networkBridge?._transferPeer(peerId);
      this._sendLoadSceneToPeer(peerId);
    });

    this._networkBridge = new NetworkWorkerBridge(this._network, worker);
    this._networkBridge.wire();

    // Transfer worker channels for peers that were already connected before this
    // scene loaded. bridge.wire() only subscribes to future onPeerConnected events,
    // so existing peers would never get their binary data channels wired otherwise.
    if (this._network.isHost) {
      for (const [peerId] of this._network.peers) {
        this._networkBridge._transferPeer(peerId);
      }
    }
  }

  /**
   * Tears down the NetworkWorkerBridge and cleans up the onPeerConnected subscription
   * registered in _initNetworkWorker.
   * The underlying Worker is terminated by the scene's own destroy() path.
   */
  _destroyNetworkWorker() {
    if (this._networkConnUnsub) {
      this._networkConnUnsub();
      this._networkConnUnsub = null;
    }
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

      // Client mode: disable simulation workers so only preRender + renderer + networkWorker run.
      // Physics, spatial, and logic are authoritative on the host only.
      if (this._network?.isClient) {
        this.currentScene.config.spatial.numberOfSpatialWorkers = 0;
        this.currentScene.config.logic.numberOfLogicWorkers     = 0;
        this.currentScene.config.physics.enabled                = false;
      }

      // Tell all currently connected clients to load the same scene before we init locally.
      // This gives clients a head-start on their own scene initialization.
      this._broadcastLoadScene(SceneClass);

      await this.currentScene.init();

      // Wire DataChannel proxies into the network worker (if multiplayer is active).
      // Must run after scene.init() so the worker has processed its 'init' message
      // and all SharedArrayBuffer views are ready.
      this._initNetworkWorker();

      // Client: notify the host that our scene is ready so it can send the spawn batch.
      if (this._network?.isClient) {
        const readyMsg = JSON.stringify({ type: NETWORK_CONTROL_MSG.SCENE_READY });
        console.log('[GameEngine] client → SCENE_READY → host');
        this._network.sendToHostText(readyMsg);
      }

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
