/**
 * NetworkWorkerProtocol — shared constants for the network worker binary protocol.
 *
 * Imported by NetworkWorkerBridge, network_host_worker, and network_client_worker.
 * Keep this file free of any browser or Node dependencies so it loads in both
 * main-thread and worker scopes.
 */

/**
 * Message type IDs posted from the main thread to the network workers.
 * @readonly
 * @enum {number}
 */
export const MSG = Object.freeze({
  /** Transfer wReliable + wFast RTCDataChannels for a new peer. */
  ADD_PEER:    0,
  /** Peer disconnected — worker should close its DCs and remove the peer. */
  REMOVE_PEER: 1,
});

/**
 * Engine-level control message types exchanged between peers over the main-thread
 * reliable DataChannel as JSON strings.
 *
 * These are distinct from the binary worker-to-worker messages (MSG above).
 * The GameEngine intercepts incoming strings and dispatches on this type field.
 *
 * Flow:
 *   host → client  LOAD_SCENE  { scene: 'BallsScene' }
 *   client → host  SCENE_READY {}
 *   host → client  SPAWN       { entityClass, index, x, y, … }
 *
 * @readonly
 * @enum {string}
 */
/**
 * Binary message type bytes sent over worker DataChannel ports.
 * Written into the first byte of every ArrayBuffer exchanged between
 * NetworkHostWorker and NetworkClientWorker.
 *
 * @readonly
 * @enum {number}
 */
export const NET_MSG = Object.freeze({
  /** Host → client: entity spawned. */
  SPAWN:    0x01,
  /** Host → client: entity despawned. */
  DESPAWN:  0x02,
  /** Host → client: full entity component snapshot (sent every frame). */
  SNAPSHOT: 0x03,
});

/**
 * Constants for the NetworkQueue ring buffer SAB.
 * Layout: 8-byte header [writeHead: Int32, readHead: Int32]
 *         followed by CAPACITY × ENTRY_BYTES payload.
 *
 * @readonly
 */
export const NET_QUEUE = Object.freeze({
  CAPACITY:    256,
  ENTRY_BYTES: 16,
  HEADER_INTS: 2,  // writeHead + readHead
});

export const NETWORK_CONTROL_MSG = Object.freeze({
  /** Host tells client(s) which scene to load. */
  LOAD_SCENE:  'LOAD_SCENE',
  /** Client tells host it has finished loading the scene and is ready for spawns. */
  SCENE_READY: 'SCENE_READY',
  /** Host sends initial entity state to a newly-ready client. */
  SPAWN:       'SPAWN',
});

// ---------------------------------------------------------------------------
// Binary frame layout — written into the pre-allocated _sendBuf each tick
//
// Offset  Bytes  TypedArray   Field
//   0       1    Uint8        message type  (see MSG above, or game-defined subtypes)
//   1       1    Uint8        reserved / flags
//   2       2    Uint16       payload byte length (bytes following the header)
//   4       …    —            payload (Float32s, Uint8s, etc. — game-defined)
// ---------------------------------------------------------------------------
export const HDR_BYTES         = 4;
export const MAX_PAYLOAD_BYTES = 1396; // HDR_BYTES + MAX_PAYLOAD_BYTES <= 1400 (typical MTU)
export const SEND_BUF_BYTES    = HDR_BYTES + MAX_PAYLOAD_BYTES;
