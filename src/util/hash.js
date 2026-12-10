// FNV-1a, 32 bits: what a thing's content is looked up or named by. Equal content, equal hash; the other way round is for
// the caller to compare.

const SEED = 0x811c9dc5 | 0;
const PRIME = 0x01000193;

/**
 * A string's, by its UTF-16 units: the saves' fingerprints (component classes, shared resources), a bake's declaration.
 * @param {string} s
 * @returns {number} unsigned 32-bit hash
 */
export function fnv1a32(s) {
  let h = SEED;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), PRIME);
  return h >>> 0;
}

/** @param {Uint8Array} bytes */
export function hashBytes(bytes) {
  let h = SEED;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], PRIME);
  return h;
}

/**
 * `n` 32-bit words from `at`; a shift a step takes the high bits down, which FNV leaves out of the low ones.
 * @param {ArrayLike<number>} words
 * @param {number} at
 * @param {number} n
 * @param {number} [seed] another hash, which this one goes on from
 */
export function hashWords(words, at, n, seed = SEED) {
  let h = seed;
  for (let i = at; i < at + n; i++) h = Math.imul(h ^ words[i], PRIME) ^ (h >>> 15);
  return h;
}
