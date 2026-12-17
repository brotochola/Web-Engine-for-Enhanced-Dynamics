/**
 * DX-GPUDECO (docs/internal/GPU_DECORATIONS_PLAN.md, design 3 and contract C2). The poses pre-render drew this frame's
 * parents at: the entities with an attached decoration whose place is near the view. The vertex shader places and turns
 * each attached decoration from its parent's row in the decorations' copy, which Pixi writes from this list. One list per
 * render-queue buffer, written by pre-render before it publishes that buffer's frame (so it holds the poses at which that
 * frame's parent sprites were collected) and read by Pixi when it takes the frame, before it hands the buffer back.
 *
 * Layout: Int32 count, 12 bytes of padding, Int32 entity[capacity], Float32 pose[capacity * PARENT_POSE_FLOATS]: the key
 * the parent's sprite sorts at in the keyed stream (N-110), its drawn x, y, rotC and rotS, its composed Transform.z, its
 * sort line (N-450: the foot its decorations' depth stands on) and its drawn scale (a flip is its sign; 1, 1 without a
 * sprite).
 */
export const PARENT_POSE_FLOATS = 9;
/** A parent's floats, by name. */
export const PARENT_POSE = Object.freeze({ KEY: 0, X: 1, Y: 2, ROT_C: 3, ROT_S: 4, Z: 5, FOOT: 6, SCALE_X: 7, SCALE_Y: 8 });
const HEADER_BYTES = 16;

function parentPoseListBytes(capacity) {
  const n = capacity | 0;
  return HEADER_BYTES + n * 4 + n * PARENT_POSE_FLOATS * 4;
}

/** Both buffers' lists, or null when no entity can be a parent (capacity 0). */
export function createParentPoseLists(capacity) {
  const n = capacity | 0;
  if (n <= 0) return null;
  return [new SharedArrayBuffer(parentPoseListBytes(n)), new SharedArrayBuffer(parentPoseListBytes(n))];
}

/**
 * A list's views. `bits` views the poses' words (the writer compares what it stores with what the buffer held) and
 * `scratch` holds one parent's doubles while the writer works it out.
 */
export function bindParentPoseList(buffer, capacity) {
  const n = capacity | 0;
  const at = HEADER_BYTES + n * 4;
  return {
    capacity: n,
    count: new Int32Array(buffer, 0, 1),
    entity: new Int32Array(buffer, HEADER_BYTES, n),
    pose: new Float32Array(buffer, at, n * PARENT_POSE_FLOATS),
    bits: new Uint32Array(buffer, at, n * PARENT_POSE_FLOATS),
    scratch: new Float64Array(PARENT_POSE_FLOATS),
  };
}

/** The capacity of a list: no more parents than entities, nor than decorations (each parent holds one at least). */
export function parentPoseCapacity(totalEntities, maxDecorations) {
  const e = totalEntities | 0;
  const d = maxDecorations | 0;
  const n = e < d ? e : d;
  return n > 0 ? n : 0;
}

/**
 * The entities whose attached count (DecorationPool._attachedDecorationCount, a byte an entity) is not 0, in entity
 * order, into `out`; returns how many (at most out.length). `words` views the same bytes four at a time (`words.length`
 * words from counts' first byte; an empty view reads every byte alone): a word of four zeros is passed in one read.
 * @param {Uint8Array} counts
 * @param {Uint32Array} words
 * @param {number} n entities
 * @param {Int32Array} out
 * @returns {number}
 */
export function listParents(counts, words, n, out) {
  const cap = out.length;
  const end = n < counts.length ? n : counts.length;
  const wordsIn = (end >> 2) < words.length ? end >> 2 : words.length;
  let k = 0;
  for (let w = 0; w < wordsIn; w++) {
    if (words[w] === 0) continue;
    const e = w << 2;
    if (counts[e] !== 0 && k < cap) out[k++] = e;
    if (counts[e + 1] !== 0 && k < cap) out[k++] = e + 1;
    if (counts[e + 2] !== 0 && k < cap) out[k++] = e + 2;
    if (counts[e + 3] !== 0 && k < cap) out[k++] = e + 3;
  }
  for (let e = wordsIn << 2; e < end; e++) {
    if (counts[e] !== 0 && k < cap) out[k++] = e;
  }
  return k;
}

/**
 * The frame's list: each of `parents[0..n)` whose Transform is active and whose Transform.x, and y less its z lifted
 * (`view[4]`: the screen px a px of height lifts it, in world px), fall in [view[0], view[2]] × [view[1], view[3]] (the
 * view grown by the cull margin and the attached reach `view[5]`; a parent drawn larger than 1 grows it by reach · (its
 * larger |scale| − 1), as its decorations reach that much farther), with its drawn pose and key from
 * `source._storeParentPose(p, out)` (out[KEY], X, Y, ROT_C, ROT_S and FOOT; Z too, else its Transform.z), and its
 * drawn scale: the sprite's (cols.sActive), else a .lpc character's (cols.lpActive), else an Adobe Animate one's
 * (cols.aaActive), else 1, 1.
 * A parent without a sprite, or whose sprite is culled, hidden or on another layer, is listed all the same; an inactive
 * one is not. Every word is compared with what the buffer held (two queue frames ago): returns 1 when the list is the
 * same, word for word, else 0.
 * @param {ReturnType<typeof bindParentPoseList>} list
 * @param {Int32Array} parents
 * @param {number} n
 * @param {Float64Array} view minX, minY, maxX, maxY, lift, reach
 * @param {{ tActive: Uint8Array, tx: Float32Array, ty: Float32Array, tz: Float32Array,
 *   sActive: Uint8Array, sScaleX: Float32Array, sScaleY: Float32Array,
 *   lpActive: Uint8Array, lpScaleX: Float32Array, lpScaleY: Float32Array,
 *   aaActive: Uint8Array, aaScaleX: Float32Array, aaScaleY: Float32Array }} cols each sized to the entities
 * @param {{ _storeParentPose: (p: number, out: Float64Array) => void }} source
 * @returns {number}
 */
export function writeParentPoseList(list, parents, n, view, cols, source) {
  const cap = list.capacity;
  const entity = list.entity;
  const pose = list.pose;
  const bits = list.bits;
  const out = list.scratch;
  const tActive = cols.tActive;
  const tx = cols.tx;
  const ty = cols.ty;
  const tz = cols.tz;
  const sActive = cols.sActive;
  const lpActive = cols.lpActive;
  const aaActive = cols.aaActive;
  const minX = view[0];
  const minY = view[1];
  const maxX = view[2];
  const maxY = view[3];
  const lift = view[4];
  const reach = +view[5] || 0;
  let k = 0;
  let diff = 0;
  for (let j = 0; j < n; j++) {
    const p = parents[j];
    if (tActive[p] !== 1) continue;
    let sx = 1;
    let sy = 1;
    if (sActive[p] === 1) {
      sx = cols.sScaleX[p];
      sy = cols.sScaleY[p];
    } else if (lpActive[p] === 1) {
      sx = cols.lpScaleX[p];
      sy = cols.lpScaleY[p];
    } else if (aaActive[p] === 1) {
      sx = cols.aaScaleX[p];
      sy = cols.aaScaleY[p];
    }
    const ax = sx < 0 ? -sx : sx;
    const ay = sy < 0 ? -sy : sy;
    const m = ax > ay ? ax : ay;
    const g = m > 1 ? reach * (m - 1) : 0;
    const x = tx[p];
    const z = tz[p];
    const y = ty[p] - z * lift;
    if (!(x >= minX - g && x <= maxX + g && y >= minY - g && y <= maxY + g)) continue;
    if (k >= cap) break;
    diff |= entity[k] ^ p;
    entity[k] = p;
    // N-678: its Transform.z unless the source gives the z it was drawn at.
    out[5] = z;
    source._storeParentPose(p, out);
    out[7] = sx;
    out[8] = sy;
    const o = k * PARENT_POSE_FLOATS;
    for (let f = 0; f < PARENT_POSE_FLOATS; f++) {
      const was = bits[o + f];
      pose[o + f] = out[f];
      diff |= bits[o + f] ^ was;
    }
    k++;
  }
  diff |= list.count[0] ^ k;
  list.count[0] = k;
  return diff === 0 ? 1 : 0;
}

/** An empty list (the zoom hides the decorations, or nothing is drawn): returns 1 when it was empty already. */
export function clearParentPoseList(list) {
  const was = list.count[0];
  list.count[0] = 0;
  return was === 0 ? 1 : 0;
}
