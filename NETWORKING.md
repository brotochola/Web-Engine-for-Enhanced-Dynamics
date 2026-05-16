# WeedJS Networking

Browser-only multiplayer using WebRTC peer-to-peer data channels.
No dedicated game server is required — Firebase Realtime Database is used only for the initial handshake (signaling), after which all game data flows directly between browsers.

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Roles: Host and Client](#roles-host-and-client)
- [Quick Start](#quick-start)
- [Connection Lifecycle](#connection-lifecycle)
- [Scene Synchronization](#scene-synchronization)
- [Worker-Layer Networking](#worker-layer-networking)
  - [NetworkWorkerBridge](#networkworkerbridge)
  - [NetworkHostWorker](#networkhostworker)
  - [NetworkClientWorker](#networkclientworker)
  - [NetworkQueue — Spawn/Despawn Ring Buffer](#networkqueue--spawndespawn-ring-buffer)
- [Binary Protocol](#binary-protocol)
  - [SPAWN (0x01)](#spawn-0x01)
  - [DESPAWN (0x02)](#despawn-0x02)
  - [SNAPSHOT (0x03) — Full State Mirror](#snapshot-0x03--full-state-mirror)
- [Signaling: How Peers Find Each Other](#signaling-how-peers-find-each-other)
- [Security: Encrypted Signaling](#security-encrypted-signaling)
- [Data Channels: reliable vs fast](#data-channels-reliable-vs-fast)
- [The Network API](#the-network-api)
- [Debug UI — Network Panel](#debug-ui--network-panel)
- [Firebase Database Structure](#firebase-database-structure)
- [ICE and NAT Traversal](#ice-and-nat-traversal)
- [What is NOT implemented yet](#what-is-not-implemented-yet)

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────┐
│                    Firebase RTDB                         │
│   (signaling only — used once per connection, then idle) │
└────────────────────┬─────────────────────────────────────┘
                     │ SDP offer/answer + ICE candidates
          ┌──────────┴──────────┐
          │                     │
   ┌──────▼──────────────────────────────────────┐
   │                    HOST                     │
   │  main thread      physics_worker            │
   │  logic_worker_0   spatial_worker            │
   │  pre_render       render_worker             │
   │  network_host_worker ◄── NetworkWorkerBridge│
   └─────────────────────────────────────────────┘
                ▲ MessagePort proxies (fast + reliable per peer)
                │
   ┌────────────▼─────────────────────────────────┐
   │                   CLIENT                     │
   │  main thread      pre_render_worker          │
   │  render_worker    network_client_worker      │
   │  (no physics, no logic, no spatial)          │
   └──────────────────────────────────────────────┘
```

The topology is a **star**: every client connects directly to the host. Clients do not connect to each other.

Firebase is only involved during the initial handshake. Once WebRTC data channels are open, Firebase is completely idle — no game data ever touches it.

---

## Roles: Host and Client

### Host

- Runs the full simulation: physics worker, logic workers, spatial workers
- Is the **authoritative source of truth** for all game state
- Sends full component snapshots to clients every frame
- Sends reliable spawn/despawn events to clients
- Sends `LOAD_SCENE` control messages when the host loads a scene
- Receives commands from clients (reserved — not yet implemented)
- Creates one `RTCPeerConnection` per client

### Client

- Does **not** run gameplay simulation, physics, or logic
- Has no `logic_worker` — entity instances are never created on the client
- Receives the full component SAB mirror from the host every frame and renders from it
- Receives spawn/despawn events and maintains `activeEntitiesData` accordingly
- Sends player input to the host (reserved — not yet implemented)
- Runs only: `render_worker`, `pre_render_worker`, `network_client_worker`

All cheating is impossible because clients never simulate — they only observe what the host sends.

---

## Quick Start

```js
const game = new GameEngine({
  network: {
    firebase: {
      apiKey:            '...',
      authDomain:        '...',
      databaseURL:       'https://your-project-rtdb.firebaseio.com',
      projectId:         '...',
      storageBucket:     '...',
      messagingSenderId: '...',
      appId:             '...',
    },
    // Optional: override ICE servers (defaults to 5 Google STUN servers)
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  },
});

// --- Host flow ---
await game.network.host();          // returns the room code
const roomId = game.network.roomId; // e.g. "k7f2q"
console.log('Share this code:', roomId);

// Load the scene — clients that are already connected will be told to load it too
await game.loadScene(MyScene);

// --- Client flow ---
await game.network.join('k7f2q');   // resolves when data channel is open
// The client's scene is loaded automatically when the host sends LOAD_SCENE
```

---

## Connection Lifecycle

```
HOST calls host()                   CLIENT calls join(roomId)
│                                   │
├─ enterRoom()                      ├─ enterRoom()
│   writes presence to Firebase     │   writes presence to Firebase
│   derives AES key from roomId     │   derives same AES key from roomId
│                                   │
├─ claimHost() ──── Firebase tx ────► wins → becomes host
│   wins transaction                │   loses transaction → proceeds as client
│   host() resolves with roomId     │
│                                   ├─ creates RTCPeerConnection
├─ watchPresenceAdded()             │   watches Firebase for host's offer
│   fires when client joins         │
│                                   │
├─ _connectToClient(clientId)       │
│   creates RTCPeerConnection       │
│   creates 'reliable' data channel │
│   creates 'fast' data channel     │
│                                   │
├─ onPeerConnected fires            │
│   NetworkWorkerBridge transfers   │
│   MessagePort proxies to workers  │
│   host sends LOAD_SCENE ──────────► client receives LOAD_SCENE
│                                   │   client calls loadScene()
│                                   │   client responds SCENE_READY
│                                   │   join() resolves
│                                   │
│  ◄── reliable: SPAWN / DESPAWN ──►│  (per entity, via network_host_worker)
│  ◄── fast:     SNAPSHOT ─────────►│  (full component mirror, every frame)
```

---

## Scene Synchronization

When the host calls `game.loadScene(SceneClass)`, a `LOAD_SCENE` control message is broadcast to all connected clients over the main-thread reliable channel:

```json
{ "type": "LOAD_SCENE", "scene": "BallsScene" }
```

The client receives this, calls its own `loadScene()`, and — once the scene is ready — responds with:

```json
{ "type": "SCENE_READY" }
```

After the client's scene is loaded, the network workers are initialised and the full state mirror begins streaming automatically. No manual synchronisation step is required in game code.

If the client connects **after** the host has already loaded a scene, `gameEngine.js` sends `LOAD_SCENE` immediately upon the peer connecting.

---

## Worker-Layer Networking

All per-frame network traffic is handled off the main thread in dedicated Web Workers. The main thread only participates in signaling and scene control messages.

### NetworkWorkerBridge

`src/core/network/NetworkWorkerBridge.js`

Lives on the **main thread**. When a peer connects, it:

1. Creates a `MessageChannel` for the reliable channel and another for the fast channel.
2. Sends one port of each pair to the `network_host_worker` or `network_client_worker` via `postMessage`.
3. Wires the other port to the actual `RTCDataChannel` so messages flow transparently between the worker and the peer's browser — without the main thread ever touching game packets.

```
RTCDataChannel.reliable ──► main-thread port ──► MessagePort ──► network_host_worker
RTCDataChannel.fast     ──► main-thread port ──► MessagePort ──► network_host_worker
```

### NetworkHostWorker

`src/workers/network_host_worker.js`

Runs on the host's dedicated worker thread. Shares all scene `SharedArrayBuffer`s with the other workers.

Each frame `update()` does two things:

1. **`_drainSpawnQueue()`** — reads spawn/despawn events from the `NetworkQueue` ring buffer (written by logic workers via `NetworkQueue.registerSpawn` / `registerDespawn`) and sends each as a compact binary `ArrayBuffer` to every peer over their reliable `MessagePort`.

2. **`_sendSnapshot()`** — iterates **all** entity slots (active and inactive) and packs every field of every component in schema order into 1400-byte packets, broadcasting them to all peers over their fast `MessagePort`. This gives clients a complete memory mirror of the host's component SABs.

### NetworkClientWorker

`src/workers/network_client_worker.js`

Runs on the client's dedicated worker thread. Shares all scene `SharedArrayBuffer`s.

- **`_onReliable`** — handles `SPAWN` and `DESPAWN` messages:
  - `SPAWN`: activates the `active` flag of every component the entity type uses (using the `registeredClasses` data via `_typeIdComponents` map), sets initial `Transform.x/y`, and calls `addToActiveEntities` so `pre_render_worker` starts iterating the slot.
  - `DESPAWN`: clears `Transform.active` and calls `removeFromActiveEntities`.

- **`_onFast`** — decodes full SNAPSHOT packets and writes every field directly to the component typed arrays. The client's SABs become a live mirror of the host's.

No entity instances are created on the client. No `setup()` is called. No `logic_worker` is started.

### NetworkQueue — Spawn/Despawn Ring Buffer

`src/core/network/NetworkQueue.js`

A worker-safe static class (same pattern as `Camera`) backed by a `SharedArrayBuffer`. Logic workers call:

```js
NetworkQueue.registerSpawn(entityIndex, entityTypeId, x, y);
NetworkQueue.registerDespawn(entityIndex);
```

These writes are atomic — `Atomics.add` advances the write head without coordination. The `network_host_worker` is the sole reader; it advances the read head non-atomically once per frame in `_drainSpawnQueue()`.

Ring buffer layout (`8 + 256 × 16 = 4104 bytes`):

```
Bytes 0–3:   Int32 writeHead   (Atomics-managed, wraps at 256)
Bytes 4–7:   Int32 readHead    (written only by network_host_worker)
Bytes 8+:    256 × 16-byte entry slots
  Each entry:
    [0–1]   Uint16  type        (NET_MSG.SPAWN = 1 or NET_MSG.DESPAWN = 2)
    [2–3]   Uint16  entityTypeId
    [4–5]   Uint16  entityIndex
    [6–7]   Uint16  (pad)
    [8–11]  Float32 x
    [12–15] Float32 y
```

`gameObject.spawn()` calls `NetworkQueue.registerSpawn` after `instance.setup()`. `gameObject.despawn()` calls `NetworkQueue.registerDespawn` after deactivating the entity.

---

## Binary Protocol

Constants defined in `src/core/network/NetworkWorkerProtocol.js`.

```js
NET_MSG.SPAWN    = 0x01
NET_MSG.DESPAWN  = 0x02
NET_MSG.SNAPSHOT = 0x03
```

All multi-byte values are **little-endian**. All packets use `DataView` for alignment-safe packing.

### SPAWN (0x01)

Sent over the **reliable** channel. 16 bytes.

```
[0]     Uint8   type = 0x01
[1]     Uint8   (pad)
[2–3]   Uint16  entityTypeId
[4–5]   Uint16  entityIndex
[6–7]   Uint16  (pad)
[8–11]  Float32 x
[12–15] Float32 y
```

### DESPAWN (0x02)

Sent over the **reliable** channel. 4 bytes.

```
[0]     Uint8   type = 0x02
[1]     Uint8   (pad)
[2–3]   Uint16  entityIndex
```

### SNAPSHOT (0x03) — Full State Mirror

Sent over the **fast** channel every frame. One or more packets per frame depending on entity count.

```
Header (4 bytes):
[0]     Uint8   type = 0x03
[1]     Uint8   packetIdx   (0-based; client computes entityStart = packetIdx × maxPerPacket)
[2–3]   Uint16  bodyByteLen (number of body bytes in this packet)

Body: N × bytesPerEntity bytes
  For each entity slot in order:
    All fields of Transform, then RigidBody, then SpriteRenderer, then Collider,
    then LightEmitter, then ShadowCaster, then FlashComponent, then LightOccluder —
    in ARRAY_SCHEMA insertion order for each component.
```

The schema (field list, types, byte offsets) is built identically on both host and client via `_buildSchema()` after component SABs are initialized. No per-entity index is stored in the body — the position within the stream implies the entity slot. Inactive slots are included as zeros, giving the client a complete SAB mirror.

**Packet budget** (approximate, depends on scene components):

| Entities | Bytes/frame | KB/s @ 60fps |
|----------|-------------|--------------|
| 20       | ~5.4 KB     | ~320 KB/s    |
| 100      | ~26 KB      | ~1.6 MB/s    |

This is intentionally unoptimized — full mirror is used during development. Delta encoding, active-only, and quantization are deferred.

---

## Signaling: How Peers Find Each Other

WebRTC requires an out-of-band mechanism for peers to exchange connection metadata before they can talk directly. This is called **signaling**. WeedJS uses Firebase Realtime Database for this.

### Why Firebase?

- No server to run or maintain
- Real-time push updates (no polling)
- Automatic presence cleanup via `onDisconnect()`
- Free tier is more than enough for signaling traffic

### What gets exchanged

**SDP (Session Description Protocol)** — a text description of what codecs, formats, and network capabilities each peer supports. The host creates an "offer" SDP; the client creates an "answer" SDP.

**ICE candidates** — a list of possible network paths to reach each peer (local IP, public IP via STUN, relay address via TURN). Both peers gather their candidates and exchange them through Firebase.

Once both peers have each other's SDP and a matching ICE candidate pair, the direct P2P connection is established and Firebase is no longer needed.

### Host election

When multiple peers enter the same room, exactly one must become host. This is decided with a **Firebase transaction** on `rooms/{roomId}/callerClaimed`:

```
First peer:  read callerClaimed → null → write myId  → commits → IS HOST
Second peer: read callerClaimed → myId → abort        → aborts  → IS CLIENT
```

The transaction is atomic — two peers cannot both win simultaneously. If the host leaves and the lock becomes stale (their presence is gone but the lock remains), the next peer to call `claimHost()` automatically clears the stale state and takes over.

---

## Security: Encrypted Signaling

The Firebase API key is public by design (it only identifies the project, it is not a secret). However, the signaling payloads — SDP and ICE candidates — are encrypted before being written to Firebase.

### How it works

Both peers independently derive the same AES-GCM-256 key from the room name using PBKDF2:

```
roomName  ──PBKDF2-SHA256 (100k iterations)──►  AES-GCM-256 key
```

Since both peers type the same room name, they get the same key — with zero key exchange over the network. Every SDP and ICE payload written to Firebase is encrypted with this key and a random IV:

```
Firebase stores: { iv: "base64...", ct: "base64..." }
```

A third party reading Firebase sees only opaque ciphertext, even with the API key. The room name is the shared secret.

**Note:** This does not protect the game data channel itself (WebRTC data channels use DTLS-SRTP which is always encrypted end-to-end by the browser).

---

## Data Channels: reliable vs fast

Each peer-to-peer connection has two data channels open simultaneously.

### `RELIABLE` — ordered, guaranteed delivery

Standard TCP-like semantics. Every message arrives, in order.

Use for anything that **must not be lost**:
- Spawn and despawn events (`NET_MSG.SPAWN`, `NET_MSG.DESPAWN`)
- HP changes, inventory, game state transitions
- Commands from client to host
- Scene load/unload signals (`LOAD_SCENE`, `SCENE_READY`)

If a reliable message is dropped, the WebRTC stack retransmits it automatically.

### `FAST` — unordered, no retransmits

Created with `{ ordered: false, maxRetransmits: 0 }`. If a packet is lost, it is gone.

Use for anything that will **be overwritten by the next frame** anyway:
- Full component state snapshot (`NET_MSG.SNAPSHOT`)
- Entity positions, velocities, rotations, animation frame state

At 60 snapshots per second, a dropped packet doesn't matter — a fresh one arrives 16ms later.

| | `RELIABLE` | `FAST` |
|---|---|---|
| Delivery | Guaranteed | Best-effort |
| Order | In-order | Any order |
| Latency | Higher (waits for retransmit) | Minimal |
| Protocol | SCTP with retransmission | SCTP, 0 retransmits |
| Engine use | SPAWN, DESPAWN, LOAD_SCENE | SNAPSHOT |

---

## The Network API

### Setup

```js
const game = new GameEngine({ network: { firebase: {...}, iceServers: [...] } });

game.network   // → Network | null
```

### Room management

```js
const roomId = await game.network.host();   // auto-generates a 5-char room code
await game.network.join(roomId);            // throws if room has no host
```

### State

```js
game.network.role       // 'host' | 'client' | null
game.network.roomId     // current room ID string
game.network.isHost     // boolean
game.network.isClient   // boolean
game.network.peers      // Map<peerId, { pc, reliableDc, fastDc }>
```

### Events

```js
game.network.onPeerConnected(peerId    => { ... });  // returns unsubscribe fn
game.network.onPeerDisconnected(peerId => { ... });  // returns unsubscribe fn
```

### Teardown

```js
await game.network.destroy();   // also called by game.destroy()
```

---

## Debug UI — Network Panel

The engine's debug overlay (toggle with `~`) includes a **Network** tab that shows:

- Current role (Host / Client / Disconnected)
- Room ID
- Number of connected peers
- Per-peer connection state and data channel states

The tab also provides **Host**, **Join**, and **Disconnect** buttons that replace the old `index.html` network controls. No external UI is required to test multiplayer.

---

## Firebase Database Structure

```
rooms/
  {roomId}/
    meta/
      date_created: 1700000000000   ← rounded to 5-min boundary
      last_use:     1700000300000
    callerClaimed: "{hostPeerId}"   ← host election lock
    presence/
      {hostPeerId}: true
      {clientPeerId}: true
    connections/
      {clientPeerId}/
        offer:    { iv, ct }        ← encrypted SDP offer from host
        answer:   { iv, ct }        ← encrypted SDP answer from client
        candidates/
          {pushKey}: { iv, ct }     ← encrypted ICE candidates (both directions)
```

On disconnect, Firebase automatically removes each peer's presence entry via `onDisconnect().remove()`. The host's `callerClaimed` lock and `connections` tree are also removed on host disconnect, allowing a new host to claim the room.

---

## ICE and NAT Traversal

Most peers are behind NAT (home routers, 4G, etc.) and don't have a public IP. ICE (Interactive Connectivity Establishment) solves this by collecting multiple candidate addresses and trying them in priority order.

### STUN

STUN servers let a peer discover its public IP/port as seen from the internet. WeedJS uses five Google STUN servers grouped into a single object (tested in parallel by the browser):

```js
[{
  urls: [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun2.l.google.com:19302',
    'stun:stun3.l.google.com:19302',
    'stun:stun4.l.google.com:19302',
  ]
}]
```

STUN works for ~80–85% of connections. The failure case is **symmetric NAT**, where both peers are behind routers that assign a different public port for every destination.

### TURN (not yet configured)

TURN servers act as a relay when direct P2P fails. For production internet play, add a TURN server to `config.network.iceServers`:

```js
iceServers: [
  { urls: ['stun:stun.l.google.com:19302', /* ... */] },
  {
    urls: 'turn:your-turn-server.com:3478',
    username: 'user',
    credential: 'password',
  },
]
```

Free TURN options: Metered.ca (500 MB/month free), Xirsys free tier.

---

## What is NOT implemented yet

| Feature | Status | Notes |
|---------|--------|-------|
| Client → host input | Future | `network_client_worker.update()` is reserved for this |
| Dead-reckoning / interpolation | Future | `vx`/`vy` are already mirrored; apply extrapolation here |
| Delta compression | Future | Currently sends all entity slots every frame |
| Quantized positions | Future | Integer positions instead of floats |
| Active-entity-only snapshots | Future | Currently sends inactive slots as zeros too |
| Chunk/spatial replication | Future | Only replicate entities near each client |
| Reconnection | Future | Auto-reconnect on transient disconnects |
| TURN relay | Future | Required for symmetric NAT environments |
| Multi-host / authority handoff | Future | Host migration when host disconnects |
