/**
 * NetworkTestScene — multiplayer connectivity test scene.
 *
 * A minimal scene (no entities, no physics) that renders a live status overlay
 * showing network role, room code, connected peer count, and round-trip ping.
 *
 * Usage (after network.host() / network.join()):
 *
 *   game.registerScene('NetworkTestScene', NetworkTestScene);
 *   await game.loadScene(NetworkTestScene);
 *
 * The overlay is an HTML <div> layered on top of the canvas so it does not
 * require any worker rendering.  It is removed automatically on scene destroy.
 *
 * Ping protocol (main-thread to main-thread over the reliable DataChannel):
 *   - Every 2 seconds the host/client sends [0x01, ...8-byte timestamp] to each peer.
 *   - On receipt the remote peer echoes the same message back (pong).
 *   - RTT = Date.now() - timestamp extracted from the pong.
 *
 * Note: [0x00] is reserved for engine control messages.  Ping uses [0x01].
 */

import { Ball } from '../gameObjects/ball.js';
import { Floor } from '../gameObjects/floor.js';
import WEED from '/src/index.js';
const { Scene, Camera, Mouse } = WEED;

const PING_INTERVAL_MS = 2000;
const PING_BYTE = 0x01;

export class NetworkTestScene extends Scene {
  static config = {
    worldWidth: 4000,
    worldHeight: 3000,
    seed: 123456,

    // Spatial hash grid configuration
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 100,
      maxNeighbors: 512,
      noLimitFPS: true,
      collisionCandidateSearchMargin: 0.5
    },

    // Logic configuration
    logic: {
      noLimitFPS: true,
    },

    particle: {
      noLimitFPS: true,
      maxParticles: 0,
      decals: false,
    },

    // Physics configuration
    physics: {
      subStepCount: 4, // Subdivide each 60fps frame into 4 constraint-solving passes
      noLimitFPS: true, // Run physics as fast as possible (uses fixed-timestep accumulator)
      maxCollisionPairs: 100000, //this is to trigger the collision callbacks, not the resolve collisions
      verletDamping: 0.9999,
      boundaryElasticity: 0,
      collisionResponseStrength: 0.66,
      gravity: { x: 0, y: 0.5 },
      sleepThreshold: 0.5,
      wakeUpThreshold: 0.5,
      sleepDuration: 10,
    },

    renderer: {
      noLimitFPS: false
    },

    lighting: {
      enabled: false,
    },
  };
  static assets = {
    textures: {
      ball: '/demos/img/bola.png',
    },
  };
  static entities = [
    [Ball, 10], // Pre-allocate pool for 10000 balls
    [Floor, 10], // Pre-allocate pool for floor and walls
  ];

  // ---------------------------------------------------------------------------
  // Instance state
  // ---------------------------------------------------------------------------
  constructor(game) {
    super(game);
    this._overlay = null;
    this._pingMap = new Map(); // peerId → { lastRtt: number }
    this._pingTimers = [];
    this._unsubConnected = null;
    this._unsubDisconnected = null;
    this._msgUnsub = null;
    document.getElementById('scene_list').style.display = 'none';

    this.cameraPanSpeed = 10;
    this.cameraFollowX = 0;
    this.cameraFollowY = 0;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  create() {
    console.log("#create NetworkTestScene");
    this.spawnFloorAndWalls();
    this.spawnBalls(3);
    this.cameraFollowX = this.config.worldWidth / 2;
    this.cameraFollowY = this.config.worldHeight / 2;
    Camera.centerOn(this.cameraFollowX, this.cameraFollowY);
    this._createOverlay();
    this._wireNetwork();
    this._render();
  }

  spawnBalls(count) {
    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        this.spawnEntity(Ball, {
          x: 0.2 * this.config.worldWidth + this.rng() * this.config.worldWidth * 0.6,
          y: 0.2 * this.config.worldHeight + this.rng() * this.config.worldHeight * 0.6,
          vx: 0,
          vy: 0,
          // radius:20
        });
      }, i * 0.01)

    }
  }
  update() {
    const panSpeed = this.cameraPanSpeed / Camera.zoom;
    const kb = this.keyboard;

    if (kb.w || kb.arrowup)    this.cameraFollowY -= panSpeed;
    if (kb.s || kb.arrowdown)  this.cameraFollowY += panSpeed;
    if (kb.a || kb.arrowleft)  this.cameraFollowX -= panSpeed;
    if (kb.d || kb.arrowright) this.cameraFollowX += panSpeed;

    this.cameraFollowX = Math.max(0, Math.min(this.cameraFollowX, this.config.worldWidth));
    this.cameraFollowY = Math.max(0, Math.min(this.cameraFollowY, this.config.worldHeight));

    Camera.follow(this.cameraFollowX, this.cameraFollowY, 0.15);
    Camera.setZoom(Camera.zoom * (1 - Mouse.wheel * 0.1));

    this._render();
  }

  destroy() {
    this._teardownNetwork();
    this._removeOverlay();
    super.destroy?.();
  }

  spawnFloorAndWalls() {
    const wallThickness = 1000; // Thickness of walls and floor
    const worldWidth = this.config.worldWidth;
    const worldHeight = this.config.worldHeight;

    // Floor - at the bottom
    this.spawnEntity(Floor, {
      x: worldWidth / 2,
      y: worldHeight + wallThickness * 0.5 - 50,
      width: worldWidth,
      height: wallThickness,
    });

    // Top wall
    this.spawnEntity(Floor, {
      x: worldWidth / 2,
      y: -wallThickness / 2,
      width: worldWidth,
      height: wallThickness,
    });

    // Left wall
    this.spawnEntity(Floor, {
      x: -wallThickness / 2 + 50,
      y: worldHeight / 2,
      width: wallThickness,
      height: worldHeight,
    });

    // Right wall
    this.spawnEntity(Floor, {
      x: worldWidth + wallThickness / 2 - 50,
      y: worldHeight / 2,
      width: wallThickness,
      height: worldHeight,
    });
  }

  // ---------------------------------------------------------------------------
  // Overlay
  // ---------------------------------------------------------------------------

  _createOverlay() {
    const el = document.createElement('div');
    el.id = 'net-test-overlay';
    Object.assign(el.style, {
      position: 'fixed',
      top: '20px',
      left: '20px',
      zIndex: '9999',
      background: 'rgba(0, 0, 0, 0.75)',
      color: '#00ff88',
      fontFamily: 'monospace',
      fontSize: '14px',
      lineHeight: '1.6',
      padding: '16px 20px',
      borderRadius: '8px',
      border: '1px solid #00ff8866',
      pointerEvents: 'none',
      whiteSpace: 'pre',
      minWidth: '280px',
    });
    document.body.appendChild(el);
    this._overlay = el;
  }

  _removeOverlay() {
    if (this._overlay && this._overlay.parentNode) {
      this._overlay.parentNode.removeChild(this._overlay);
    }
    this._overlay = null;
  }

  _render() {
    if (!this._overlay) return;
    const net = this.game._network;
    if (!net) {
      this._overlay.textContent = '⚠  No network session active.\nCreate a GameEngine with config.network and call\ngame.network.host() or game.network.join(roomId).';
      return;
    }

    const role = net.isHost ? '🟢 HOST' : '🔵 CLIENT';
    const roomId = net.roomId ?? '—';
    const myId = net.myId ?? '—';
    const peers = [...net.peers.keys()];
    const count = peers.length;

    let peerLines = count === 0
      ? '  (none yet)'
      : peers.map(id => {
        const info = this._pingMap.get(id);
        const rtt = info ? `${info.lastRtt} ms` : 'measuring…';
        return `  ${id}  ping: ${rtt}`;
      }).join('\n');

    this._overlay.textContent =
      `─── WeedJS Network Test Scene ───\n` +
      `Role:     ${role}\n` +
      `Room:     ${roomId}\n` +
      `My ID:    ${myId}\n` +
      `Peers:    ${count}\n` +
      peerLines + '\n' +
      `─────────────────────────────────\n`
  }

  // ---------------------------------------------------------------------------
  // Network wiring — ping/pong measurement
  // ---------------------------------------------------------------------------

  _wireNetwork() {
    const net = this.game._network;
    if (!net) return;

    // Listen for peer connect / disconnect to start/stop ping timers.
    this._unsubConnected = net.onPeerConnected(id => this._onConnect(id));
    this._unsubDisconnected = net.onPeerDisconnected(id => this._onDisconnect(id));

    // Route application-level messages (byte 0 !== 0x00) through our ping handler.
    this.game.onNetworkMessage = (peerId, data) => this._onMessage(peerId, data);

    // If already connected (client just joined), start ping immediately.
    for (const id of net.peers.keys()) {
      this._startPing(id);
    }
  }

  _teardownNetwork() {
    if (this._unsubConnected) { this._unsubConnected(); this._unsubConnected = null; }
    if (this._unsubDisconnected) { this._unsubDisconnected(); this._unsubDisconnected = null; }
    for (const t of this._pingTimers) clearInterval(t);
    this._pingTimers = [];
    this._pingMap.clear();
    // Remove the message handler we installed (null = no-op after scene change).
    if (this.game._onNetworkMessageHandler === this._boundMsgHandler) {
      this.game._onNetworkMessageHandler = null;
    }
  }

  _onConnect(peerId) {
    this._startPing(peerId);
    this._render();
  }

  _onDisconnect(peerId) {
    this._pingMap.delete(peerId);
    this._render();
  }

  _startPing(peerId) {
    const timer = setInterval(() => this._sendPing(peerId), PING_INTERVAL_MS);
    this._pingTimers.push(timer);
    // Send immediately for a fast first reading.
    this._sendPing(peerId);
  }

  _sendPing(peerId) {
    const net = this.game._network;
    if (!net) return;

    // Message: [PING_BYTE, 8 bytes for timestamp as Float64]
    const buf = new ArrayBuffer(9);
    const view = new DataView(buf);
    view.setUint8(0, PING_BYTE);
    view.setFloat64(1, performance.now(), true);
    net.send(peerId, buf);
  }

  _onMessage(peerId, data) {
    if (!data || data.byteLength < 9) return;
    const view = new DataView(data);
    const msgType = view.getUint8(0);
    if (msgType !== PING_BYTE) return;

    if (this.game._network?.isHost) {
      // Echo back immediately — this is a ping from the client.
      this.game._network.send(peerId, data);
    } else {
      // This is a pong from the host — compute RTT.
      const sentAt = view.getFloat64(1, true);
      const rtt = Math.round(performance.now() - sentAt);
      const info = this._pingMap.get(peerId) ?? { lastRtt: 0 };
      info.lastRtt = rtt;
      this._pingMap.set(peerId, info);
    }
  }

}
