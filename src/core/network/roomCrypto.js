// roomCrypto.js: from a room code, where the room is in the signaling store and the key its messages (SDP, ICE) are
// encrypted with (AES-GCM-256). Anyone may read the store (a Firebase web config is public), so it holds neither the code
// nor anything in the clear.
//
// PBKDF2 stretches the code into a secret, and HKDF takes two independent values from it: the room's id (public, a path
// of the store) and the key. The first version used the code itself as the path: whoever could list the rooms had the
// codes, and with a code its key. From an id, the way back is to try codes, 200 000 rounds each, 2^39.6 of them.
// The data channels are encrypted by the browser (DTLS) whatever this does.

const SALT = new TextEncoder().encode('weedjs-room-v2');
const ITERATIONS = 200_000;
const ID_INFO = new TextEncoder().encode('id');
const KEY_INFO = new TextEncoder().encode('key');

/**
 * @param {string} roomCode the normalized code (normalizeRoomCode)
 * @returns {Promise<{ id: string, key: CryptoKey }>} id: 32 hex digits
 */
export async function deriveRoom(roomCode) {
  const subtle = crypto.subtle;
  const code = await subtle.importKey('raw', new TextEncoder().encode(roomCode), 'PBKDF2', false, ['deriveBits']);
  const secret = await subtle.deriveBits({ name: 'PBKDF2', salt: SALT, iterations: ITERATIONS, hash: 'SHA-256' }, code, 256);
  const master = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hkdf = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info });
  const [idBits, key] = await Promise.all([
    subtle.deriveBits(hkdf(ID_INFO), master, 128),
    subtle.deriveKey(hkdf(KEY_INFO), master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  ]);
  let id = '';
  for (const byte of new Uint8Array(idBits)) id += byte.toString(16).padStart(2, '0');
  return { id, key };
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * @param {CryptoKey} key
 * @param {unknown} value what JSON can hold
 * @returns {Promise<{ iv: string, ct: string }>}
 */
export async function encryptValue(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
}

/**
 * @param {CryptoKey} key
 * @param {{ iv: string, ct: string }} payload
 * @returns {Promise<unknown>} rejects with another room's key, or a payload that was changed
 */
export async function decryptValue(key, payload) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(payload.iv) }, key, fromBase64(payload.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}
