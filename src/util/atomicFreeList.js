// atomicFreeList.js - Lock-free MPMC free list (Treiber stack with ABA tag)
//
// Two concrete APIs. Hot pop/push never branches on array type.
//
// Slots (decorations, bullets, joint/fixture pools): Uint16 links,
// head Int32 (tag << 16) | (local+1). SharedAtomicPool calls popU16 / pushU16.
// The tag is 15 bits (16..30) and bit 31 copies bit 30 (`(x << 1) >> 1`), so the head is always
// in the Smi range: Chrome runs Atomics as builtins, and a head outside it came back as a heap
// number from every load and exchange, ~14 ns per op (E-87). Tag window 32768 ops.
//
// Entities: popEntity / pushEntity / resetEntity, bound once in bindEntityIdWidth.
// Width 16 uses the same u16 Treiber. Width 32 uses FL4: one Int32 CAS, a 20-bit (local+1) and an 11-bit tag (bits
// 20..30) with bit 31 a copy of bit 30, as the u16 head does: the head is always a Smi (E-263). With a 12-bit tag over
// bit 31 half the heads were past 2^30, and in Chrome every Atomics.load and compareExchange of such a head returned a
// heap number (E-87). The 20-bit index holds 1 048 575 slots: the wide pools' MAX_POOL_SLOTS (poolSlotWidth.js) and
// the 32-bit entity ids' MAX_ENTITIES_U32 (entityIdWidth.js) stay within it. Tag window 2048 ops: a pop goes wrong only when its thread is held between its
// load and its exchange while other threads pop and push a multiple of 2048 times and leave the same slot on top
// (it was 4096 with the 12-bit tag, 8192 with 19 index bits and 13).
//
// top u16: Int32Array[2] over 8 bytes. [0]=packed head, [1]=free count.
// top u32: Int32Array[4] over 16 bytes. [0]=FL4 head, [2]=free count.
// links: next = (localIndex + 1), 0 = end. Values are LOCAL.

const FL4_INDEX_BITS = 20;
const FL4_INDEX_MASK = (1 << FL4_INDEX_BITS) - 1;
/** One step of FL4's tag. The head after a step is ((((head + FL4_TAG_ONE) << 1) >> 1) & ~FL4_INDEX_MASK) | next. */
const FL4_TAG_ONE = 1 << FL4_INDEX_BITS;

/**
 * A full list, of the slots from `first` to before `end`: each links to the one before it, so pops hand them out one
 * after another, from the last down (E-722). A pool is mostly larger than what lives in it, and every pass over the living
 * reads whole cache lines: slots handed out 8 apart, as they were, left 2 of a line's 16 in use until an eighth of the
 * pool was taken. Returns the head, as local + 1; 0 with no slot.
 */
function chainLinks(links, end, first) {
  if (first >= end) return 0;
  links[first] = 0;
  for (let i = first + 1; i < end; i++) links[i] = i;
  return end;
}

export function resetU16(top, links, end, first = 0) {
  const headPlusOne = chainLinks(links, end, first);
  Atomics.store(top, 1, Math.max(0, end - first));
  Atomics.store(top, 0, headPlusOne);
}

export function popU16(top, links, startIndex = 0) {
  for (;;) {
    const head = Atomics.load(top, 0);
    const plusOne = head & 0xffff;
    if (plusOne === 0) return -1;
    const local = plusOne - 1;
    const next = links[local];
    const newHead = ((((head + 0x10000) << 1) >> 1) & ~0xffff) | next;
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.sub(top, 1, 1);
      return startIndex + local;
    }
  }
}

export function popIndicesU16(top, links, maxToPop, outArray, outOffset = 0, startIndex = 0) {
  if (maxToPop <= 0) return 0;
  for (;;) {
    const head = Atomics.load(top, 0);
    let plusOne = head & 0xffff;
    if (plusOne === 0) return 0;
    let popped = 0;
    let cur = plusOne;
    while (cur !== 0 && popped < maxToPop) {
      outArray[outOffset + popped] = startIndex + (cur - 1);
      cur = links[cur - 1];
      popped++;
    }
    const newHead = ((((head + 0x10000) << 1) >> 1) & ~0xffff) | cur;
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.sub(top, 1, popped);
      return popped;
    }
  }
}

export function pushU16(top, links, index, startIndex = 0) {
  const local = index - startIndex;
  for (;;) {
    const head = Atomics.load(top, 0);
    links[local] = head & 0xffff;
    const newHead = ((((head + 0x10000) << 1) >> 1) & ~0xffff) | (local + 1);
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.add(top, 1, 1);
      return;
    }
  }
}

/**
 * The first `count` of `indices` linked, each to the one before it: as pushing them in order links them. The loop is the
 * last thing here: V8 would keep leaving its code at whatever followed it (E-668). Four links a turn keep the function
 * over 100 bytes of bytecode: V8 takes a smaller one into its caller, where a loop entered once a frame would run in its
 * middle tier for minutes (N-735).
 */
function linkIndices(links, indices, count, startIndex) {
  let below = indices[0] - startIndex;
  let k = 1;
  for (const odd = 1 + ((count - 1) & 3); k < odd; k++) {
    const local = indices[k] - startIndex;
    links[local] = below + 1;
    below = local;
  }
  for (; k < count; k += 4) {
    const a = indices[k] - startIndex;
    const b = indices[k + 1] - startIndex;
    const c = indices[k + 2] - startIndex;
    const d = indices[k + 3] - startIndex;
    links[a] = below + 1;
    links[b] = a + 1;
    links[c] = b + 1;
    links[d] = c + 1;
    below = d;
  }
}

/** Pushes the first `count` of `indices` in one exchange, and leaves the list as pushing them in order does. */
export function pushIndicesU16(top, links, indices, count, startIndex = 0) {
  linkIndices(links, indices, count, startIndex);
  const bottom = indices[0] - startIndex;
  const plusOne = indices[count - 1] - startIndex + 1;
  for (;;) {
    const head = Atomics.load(top, 0);
    links[bottom] = head & 0xffff;
    const newHead = ((((head + 0x10000) << 1) >> 1) & ~0xffff) | plusOne;
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.add(top, 1, count);
      return;
    }
  }
}

export function resetFl4(top, links, end, first = 0) {
  const headPlusOne = chainLinks(links, end, first);
  Atomics.store(top, 2, Math.max(0, end - first));
  Atomics.store(top, 0, headPlusOne & FL4_INDEX_MASK);
}

export function popFl4(top, links, startIndex = 0) {
  for (;;) {
    const head = Atomics.load(top, 0);
    const plusOne = head & FL4_INDEX_MASK;
    if (plusOne === 0) return -1;
    const local = plusOne - 1;
    const next = links[local] >>> 0;
    const newHead = ((((head + FL4_TAG_ONE) << 1) >> 1) & ~FL4_INDEX_MASK) | (next & FL4_INDEX_MASK);
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.sub(top, 2, 1);
      return startIndex + local;
    }
  }
}

export function popIndicesFl4(top, links, maxToPop, outArray, outOffset = 0, startIndex = 0) {
  if (maxToPop <= 0) return 0;
  for (;;) {
    const head = Atomics.load(top, 0);
    let plusOne = head & FL4_INDEX_MASK;
    if (plusOne === 0) return 0;
    let popped = 0;
    let cur = plusOne;
    while (cur !== 0 && popped < maxToPop) {
      outArray[outOffset + popped] = startIndex + (cur - 1);
      cur = links[cur - 1] >>> 0;
      popped++;
    }
    const newHead = ((((head + FL4_TAG_ONE) << 1) >> 1) & ~FL4_INDEX_MASK) | (cur & FL4_INDEX_MASK);
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.sub(top, 2, popped);
      return popped;
    }
  }
}

export function pushFl4(top, links, index, startIndex = 0) {
  const local = index - startIndex;
  for (;;) {
    const head = Atomics.load(top, 0);
    links[local] = head & FL4_INDEX_MASK;
    const newHead = ((((head + FL4_TAG_ONE) << 1) >> 1) & ~FL4_INDEX_MASK) | ((local + 1) & FL4_INDEX_MASK);
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.add(top, 2, 1);
      return;
    }
  }
}

export function pushIndicesFl4(top, links, indices, count, startIndex = 0) {
  linkIndices(links, indices, count, startIndex);
  const bottom = indices[0] - startIndex;
  const plusOne = indices[count - 1] - startIndex + 1;
  for (;;) {
    const head = Atomics.load(top, 0);
    links[bottom] = head & FL4_INDEX_MASK;
    const newHead = ((((head + FL4_TAG_ONE) << 1) >> 1) & ~FL4_INDEX_MASK) | plusOne;
    if (Atomics.compareExchange(top, 0, head, newHead) === head) {
      Atomics.add(top, 2, count);
      return;
    }
  }
}

/** Entity pools. Rebound by bindEntityFreeList. Default matches width 16. */
export let popEntity = popU16;
export let pushEntity = pushU16;
let popEntities = popIndicesU16;
export let resetEntity = resetU16;

export function bindEntityFreeList(width32) {
  if (width32) {
    popEntity = popFl4;
    pushEntity = pushFl4;
    popEntities = popIndicesFl4;
    resetEntity = resetFl4;
  } else {
    popEntity = popU16;
    pushEntity = pushU16;
    popEntities = popIndicesU16;
    resetEntity = resetU16;
  }
}

/** Init: branches once on element size, then the concrete Treiber. */
export function resetFreeList(top, links, count) {
  if (links.BYTES_PER_ELEMENT === 4) resetFl4(top, links, count);
  else resetU16(top, links, count);
}

/**
 * Give many slots back in one exchange (despawnAll): those of `slots` from `from` to before `end`, chained among
 * themselves in a fresh list's order (chainLinks), on top of what is free now. Other threads pop and push meanwhile: what
 * they took stays taken.
 * @param {Int32Array} top
 * @param {Uint16Array|Uint32Array} links
 * @param {Set<number>} slots indices from startIndex, none of them free
 * @param {number} end
 * @param {number} startIndex
 * @param {number} [from]
 */
export function pushFreeSet(top, links, slots, end, startIndex, from = 0) {
  const mask = links.BYTES_PER_ELEMENT === 4 ? FL4_INDEX_MASK : 0xffff;
  let first = 0; // local + 1, as a head; `last` is the chain's end, which will link to what is free
  let last = -1;
  let count = 0;
  for (let i = from; i < end; i++) {
    if (!slots.has(startIndex + i)) continue;
    if (last < 0) last = i;
    links[i] = first;
    first = i + 1;
    count++;
  }
  if (count === 0) return;
  for (;;) {
    const head = Atomics.load(top, 0);
    links[last] = head & mask;
    const newHead = ((((head + mask + 1) << 1) >> 1) & ~mask) | first;
    if (Atomics.compareExchange(top, 0, head, newHead) === head) break;
  }
  Atomics.add(top, top.length >= 3 ? 2 : 1, count);
}

export function getFreeListCount(top) {
  return Atomics.load(top, top.length >= 3 ? 2 : 1);
}

/** The same count read plainly, to choose a list by: it may be a moment old. (An Atomics call is 7 to 10 ns in Chrome.) */
export function freeListCountHint(top) {
  return top[top.length >= 3 ? 2 : 1];
}
