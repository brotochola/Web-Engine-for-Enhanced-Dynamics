// netProtocol.js: message framing on the control channel, and the room codes. Pure functions: the page and Node tests
// run the same.
//
// Every control message starts with one byte, its type (NET_MSG). The state channel's packets are statePacket.js's.

/** First byte of every control message. */
export const NET_MSG = Object.freeze({
  /** u8 nameLength, name (UTF-8), JSON body (UTF-8). */
  JSON: 0,
  /** f64 sender time (netNow). */
  PING: 1,
  /** f64 echoed time. */
  PONG: 2,
  /** One of the game's: u8 which load of a scene, 6 of padding, and messageCodec.js's bytes. */
  GAME: 3,
});

/** Bumped when a message or a state packet changes: two pages with different ones say so instead of playing wrong. */
export const NET_PROTOCOL_VERSION = 4;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Frame a named JSON message: [NET_MSG.JSON][nameLength][name][json].
 * @param {string} name 1 to 255 bytes of UTF-8
 * @param {unknown} data anything JSON.stringify accepts (undefined becomes null)
 * @returns {Uint8Array}
 */
export function encodeJsonMessage(name, data) {
  const nameBytes = encoder.encode(String(name));
  if (nameBytes.length === 0 || nameBytes.length > 255) {
    throw new RangeError(`network message name: 1 to 255 bytes, not "${name}"`);
  }
  const body = encoder.encode(JSON.stringify(data === undefined ? null : data));
  const out = new Uint8Array(2 + nameBytes.length + body.length);
  out[0] = NET_MSG.JSON;
  out[1] = nameBytes.length;
  out.set(nameBytes, 2);
  out.set(body, 2 + nameBytes.length);
  return out;
}

/**
 * Read a frame written by encodeJsonMessage.
 * @param {Uint8Array} bytes
 * @returns {{ name: string, data: unknown } | null} null when the frame is malformed
 */
export function decodeJsonMessage(bytes) {
  if (bytes.length < 2 || bytes[0] !== NET_MSG.JSON) return null;
  const nameLength = bytes[1];
  if (nameLength === 0 || 2 + nameLength > bytes.length) return null;
  const name = decoder.decode(bytes.subarray(2, 2 + nameLength));
  try {
    return { name, data: JSON.parse(decoder.decode(bytes.subarray(2 + nameLength))) };
  } catch {
    return null;
  }
}

/** A ping or a pong: [type][f64 time]. */
export function encodeTimeMessage(type, timeMs) {
  const buf = new ArrayBuffer(9);
  const view = new DataView(buf);
  view.setUint8(0, type);
  view.setFloat64(1, timeMs, true);
  return new Uint8Array(buf);
}

/** Epoch milliseconds, comparable between the page and its workers. */
export function netNow() {
  return performance.timeOrigin + performance.now();
}

// --- Room codes ---

/** No 0 or O, no 1, I or L: a code read aloud or from a phone survives. 31 symbols. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** 8 symbols: about 2^39.6 codes. Shown as XXXX-XXXX. */
export const ROOM_CODE_LENGTH = 8;

/**
 * A new random room code, as XXXX-XXXX.
 * @param {(bytes: Uint8Array) => Uint8Array} [fillRandom] crypto.getRandomValues by default
 */
export function generateRoomCode(fillRandom) {
  const fill = fillRandom || ((b) => crypto.getRandomValues(b));
  const n = ROOM_CODE_ALPHABET.length;
  // Bytes of 248 and up are dropped (256 is no multiple of 31): else the first symbols came out more often.
  const limit = 256 - (256 % n);
  let code = '';
  const bytes = new Uint8Array(16);
  while (code.length < ROOM_CODE_LENGTH) {
    fill(bytes);
    for (let i = 0; i < bytes.length && code.length < ROOM_CODE_LENGTH; i++) {
      if (bytes[i] < limit) code += ROOM_CODE_ALPHABET[bytes[i] % n];
    }
  }
  return formatRoomCode(code);
}

/**
 * What a person typed or pasted, as the room's code: upper case, no separators or spaces. Look-alikes are not guessed:
 * a code with an O, a 0, an I, a 1 or an L is not one. '' when it is not a code.
 * @param {unknown} input
 */
export function normalizeRoomCode(input) {
  if (typeof input !== 'string') return '';
  const raw = input.toUpperCase().replace(/[\s\-_.]/g, '');
  if (raw.length !== ROOM_CODE_LENGTH) return '';
  for (let i = 0; i < raw.length; i++) {
    if (ROOM_CODE_ALPHABET.indexOf(raw[i]) < 0) return '';
  }
  return raw;
}

/** XXXXXXXX as XXXX-XXXX ('' when it is not a code). */
export function formatRoomCode(input) {
  const raw = normalizeRoomCode(input);
  return raw ? `${raw.slice(0, 4)}-${raw.slice(4)}` : '';
}
