/**
 * The ids of a pool whose byte in a column says one value, going up: how a logic worker lists the entities it runs
 * (LogicWorker._listOwnEntities), from Transform.active (value 1) with one worker, from GameObject._liveOwner with more.
 *
 * Four bytes a step. A pool is mostly long stretches of slots that are all listed or all not (it hands out its slots from
 * the last one down), and each such word is one test; a mixed one is written without a branch a slot, since whether a slot
 * of a pool that churns is alive is anybody's guess, and a wrong guess of the processor costs more than the write.
 */

/** 0x01 and 0x80 in each byte of a word: with both, one expression tells whether any of its bytes is 0. */
const ONES = 0x01010101;
const HIGH_BITS = 0x80808080;

/**
 * The slots from..to (whole words' numbers: slot / 4) whose byte is `value`, after the `n` that `ids` has. A loop and
 * nothing after it (E-668).
 * @returns {number} how many `ids` has now
 */
function listWords(words, value, from, to, ids, n) {
  const all = Math.imul(value, ONES);
  for (let w = from; w < to; w++) {
    const x = words[w] ^ all; // a byte of 0: a slot to list
    const e = w << 2;
    if (x === 0) {
      ids[n + 1] = e;
      ids[n + 2] = e + 1;
      ids[n + 3] = e + 2;
      ids[n + 4] = e + 3;
      n += 4;
    } else if (((x - ONES) & ~x & HIGH_BITS) !== 0) {
      // Each id is written where the next listed one goes, and stays if it is one.
      ids[n + 1] = e;
      n += ((x & 0xff) - 1) >>> 31;
      ids[n + 1] = e + 1;
      n += (((x >>> 8) & 0xff) - 1) >>> 31;
      ids[n + 1] = e + 2;
      n += (((x >>> 16) & 0xff) - 1) >>> 31;
      ids[n + 1] = e + 3;
      n += ((x >>> 24) - 1) >>> 31;
    }
  }
  return n;
}

/** listWords' few slots before the first whole word and after the last one, one by one. */
function listBytes(bytes, value, from, to, ids, n) {
  for (let e = from; e < to; e++) {
    if (bytes[e] === value) ids[++n] = e;
  }
  return n;
}

/**
 * The slots in [from, to) whose byte in `bytes` is `value`, into `ids`: how many in its entry 0, then the ids.
 * @param {Uint8Array} bytes
 * @param {Int32Array} words the same memory, four slots a word (wordsOf)
 * @param {number} value
 * @param {number} from
 * @param {number} to
 * @param {Uint16Array|Uint32Array} ids room for 1 + (to - from)
 * @returns {number} how many
 */
export function listLive(bytes, words, value, from, to, ids) {
  const firstWord = Math.min((from + 3) >> 2, to >> 2);
  const lastWord = to >> 2;
  let n = listBytes(bytes, value, from, Math.min(firstWord << 2, to), ids, 0);
  n = listWords(words, value, firstWord, lastWord, ids, n);
  n = listBytes(bytes, value, Math.max(lastWord << 2, from), to, ids, n);
  ids[0] = n;
  return n;
}

/** A byte column four slots a word. A column starts on a cache line (nextColumnByte), so on a word. */
export function wordsOf(bytes) {
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
}
