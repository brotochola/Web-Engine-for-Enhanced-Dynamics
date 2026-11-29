// Sparse lifecycle/config synchronization from Weed workers to nested Box2D.
// Writers coalesce per-entity flags, then publish one bit in the dirty-word set.
// During spawn defer, marks are saved here (pendingFlags). The outermost
// window publishes every saved slot. A bump still publishes that one slot
// immediately so a child spawn is not left shapeless.

export const BODY_DIRTY = Object.freeze({
  LIFECYCLE: 1,
  BODY_TYPE: 1 << 1,
  DAMPING: 1 << 2,
  MASS: 1 << 3,
  FILTER: 1 << 4,
  FRICTION: 1 << 5,
  GEOMETRY: 1 << 6,
});

let dirtyFlags = null;
let dirtyWords = null;
/**
 * The same bytes as dirtyWords, 16 bits a word (E-87). Chrome runs Atomics as builtins that return
 * a Number, so a word with bit 30 or 31 set came back as a new heap number on every mark; a 16-bit
 * word is always a Smi. Little-endian: entity i is bit i & 15 of half i >> 4, which is bit i & 31 of
 * word i >> 5, so physics and the scene's initial fill read the same layout.
 */
let dirtyHalves = null;
let generation = null;
let epoch = null;
let pendingFlags = null;
let pendingList = null;
let pendingListCount = 0;
let pendingOverflow = 0;
let dirtyDeferDepth = 0;
/** E-487: a batch is open (openBodyDirtyBatch): spawns' marks, their LIFECYCLE too, wait for its flush. */
let batchOpen = false;
let poseSlots = null;

/** Published pose uses a unit complex. Zeros mean this life has not been published. */
export function poseRotationLive(rotC, rotS) {
  return rotC * rotC + rotS * rotS > 0.25;
}

export function bindPoseSlotBuffers(pose) {
  if (!pose?.dataA || !pose?.dataB) {
    poseSlots = null;
    return;
  }
  const sabs = [pose.dataA, pose.dataB];
  const bytes = [pose.dataAByte | 0, pose.dataBByte | 0];
  const slots = [];
  for (let i = 0; i < 2; i++) {
    const sab = sabs[i];
    const at = bytes[i];
    // Each buffer names its own capacity. Production allocates both at
    // poseN * 16, so this matches the shared `pose.capacity`. A shorter first
    // buffer must not shrink the view of the second: that is the case where
    // `return` in invalidatePoseSlot skips a slot the longer buffer still holds.
    // A region of a larger memory (its byte given, Phase 4) holds `pose.capacity`.
    const fromBytes = at > 0 ? 0 : (sab.byteLength / 16) | 0;
    const n = fromBytes > 0 ? fromBytes : (pose.capacity | 0);
    if (!(n > 0)) {
      poseSlots = null;
      return;
    }
    slots.push({
      rotC: new Float32Array(sab, at + n * 8, n),
      rotS: new Float32Array(sab, at + n * 12, n),
    });
  }
  poseSlots = slots;
}

function invalidatePoseSlot(i) {
  const slots = poseSlots;
  if (!slots || i < 0) return;
  for (let b = 0; b < slots.length; b++) {
    const slot = slots[b];
    // continue, not return: the two pose buffers are allocated with the same
    // capacity today, but a return here would leave the second one holding the
    // previous life's rotation for this slot if they ever diverged.
    if (i >= slot.rotC.length) continue;
    slot.rotC[i] = 0;
    slot.rotS[i] = 0;
  }
}

export function bindBodySyncBuffers(buffers) {
  if (
    !buffers?.bodyDirtyFlags ||
    !buffers?.bodyDirtyWords ||
    !buffers?.bodyGeneration
  ) {
    dirtyFlags = null;
    dirtyWords = null;
    dirtyHalves = null;
    generation = null;
    epoch = null;
    pendingFlags = null;
    pendingList = null;
    pendingListCount = 0;
    pendingOverflow = 0;
    batchOpen = false;
    poseSlots = null;
    return null;
  }

  dirtyFlags = new Int32Array(buffers.bodyDirtyFlags);
  dirtyWords = new Int32Array(buffers.bodyDirtyWords);
  dirtyHalves = new Uint16Array(buffers.bodyDirtyWords);
  generation = new Int32Array(buffers.bodyGeneration);
  epoch = buffers.bodyGenEpoch ? new Int32Array(buffers.bodyGenEpoch) : null;
  pendingFlags = new Int32Array(dirtyFlags.length);
  pendingList = new Int32Array(dirtyFlags.length);
  pendingListCount = 0;
  pendingOverflow = 0;
  batchOpen = false;
  poseSlots = null;
  if (buffers.poseDataA && buffers.poseDataB) {
    const n = buffers.poseDataAByte > 0 ? buffers.poseCapacity | 0 : (buffers.poseDataA.byteLength / 16) | 0;
    bindPoseSlotBuffers({
      dataA: buffers.poseDataA,
      dataB: buffers.poseDataB,
      dataAByte: buffers.poseDataAByte | 0,
      dataBByte: buffers.poseDataBByte | 0,
      capacity: n,
    });
  }
  return { dirtyFlags, dirtyWords, generation };
}

function rememberPending(i) {
  const list = pendingList;
  if (!list) return;
  const n = pendingListCount;
  if (n >= list.length) {
    pendingOverflow = 1;
    return;
  }
  list[n] = i;
  pendingListCount = n + 1;
}

/** `keep` (E-487): a slot whose marks stay saved, and listed, for its spawn's activation (endSpawnDirtyWindow). */
function flushPendingBodyDirty(keep = -1) {
  const pending = pendingFlags;
  if (!pending || !dirtyFlags) return;
  if (pendingOverflow) {
    pendingOverflow = 0;
    pendingListCount = 0;
    for (let i = 0; i < pending.length; i++) {
      if (!pending[i] || i === keep) continue;
      publishBodyDirty(i, 0);
    }
  } else {
    const list = pendingList;
    const n = pendingListCount;
    pendingListCount = 0;
    if (!list) return;
    // E-487: each slot's flags, then one Atomics.or for the bits of a run of slots in one half-word (the start's
    // spawns pop the free list in runs), after every flags word of the run, as publishBodyDirty orders the two.
    const flags = dirtyFlags;
    const halves = dirtyHalves;
    let half = -1;
    let bits = 0;
    for (let k = 0; k < n; k++) {
      const i = list[k];
      const f = pending[i];
      if (!f || i === keep) continue;
      pending[i] = 0;
      Atomics.or(flags, i, f);
      const h = i >>> 4;
      if (h !== half) {
        if (bits !== 0) Atomics.or(halves, half, bits);
        half = h;
        bits = 0;
      }
      bits |= 1 << (i & 15);
    }
    if (bits !== 0) Atomics.or(halves, half, bits);
  }
  if (keep >= 0 && keep < pending.length && pending[keep] !== 0) rememberPending(keep);
}

export function withBodyDirtyDeferred(fn) {
  beginBodyDirtyDeferred();
  try {
    return fn();
  } finally {
    endBodyDirtyDeferred();
  }
}

/**
 * The same window without a closure, for the per-spawn path (E-92: a closure per spawn was
 * 8.6 MB/s in spawnStormScene). Pair every call with endBodyDirtyDeferred in a `finally`.
 */
export function beginBodyDirtyDeferred() {
  dirtyDeferDepth++;
}

export function endBodyDirtyDeferred() {
  dirtyDeferDepth--;
  if (dirtyDeferDepth === 0 && !batchOpen) flushPendingBodyDirty();
}

/**
 * E-487: a spawn's window ends. The marks it saved go out as endBodyDirtyDeferred sends them, except the spawning
 * slot's own (`keep`, -1 for none: a spawn that threw): those wait for its activation, where publishSpawnLifecycle
 * sends them with LIFECYCLE in one publish (one Atomics.or on the flags word and one on the half-word, where the window
 * and the LIFECYCLE made two each). Physics sees them when it saw the LIFECYCLE before; until then the slot is
 * inactive, so a sync of it could only destroy the old life's body, which the despawn's mark (out at once) asks for.
 * A spawn that is called off or has no body publishes them with releaseSpawnMarks.
 * @param {number} keep
 */
export function endSpawnDirtyWindow(keep) {
  dirtyDeferDepth--;
  if (dirtyDeferDepth !== 0 || batchOpen) return;
  // The window marked its own slot only (a radius, a body type): it stays listed as it is, nothing to publish now.
  if (pendingListCount === 1 && pendingOverflow === 0 && keep >= 0 && pendingList[0] === keep) return;
  flushPendingBodyDirty(keep);
}

/**
 * E-487: publish slot i's marks kept by endSpawnDirtyWindow (a spawn called off, or with no body to make).
 * @param {number} entityIndex
 */
export function releaseSpawnMarks(entityIndex) {
  const i = entityIndex | 0;
  if (batchOpen || dirtyDeferDepth > 0 || !dirtyFlags || !pendingFlags || i < 0 || i >= pendingFlags.length) return;
  if (pendingFlags[i]) publishBodyDirty(i, 0);
  unlistPublished(i);
}

/**
 * E-487: slot i's marks went out with its spawn's publish; its list entry, the last one (endSpawnDirtyWindow listed it
 * last), goes too, so the next spawn's window finds a list of its own slot only (no walk over a spent entry).
 */
function unlistPublished(i) {
  const n = pendingListCount;
  if (n > 0 && pendingList[n - 1] === i && pendingFlags[i] === 0) pendingListCount = n - 1;
}

/**
 * E-487: the start's drain of the spawn ring (logic0's drainSpawnCommands message, before the physics and spatial
 * primes) keeps every spawn's marks, LIFECYCLE included, until flushBodyDirtyBatch, which publishes each slot's flags
 * once and each run of slots in a half-word with one Atomics.or: no physics step makes a body before the prime. A
 * frame does not batch: a physics step that runs while logic's frame does (its wait for logic timed out) would see
 * the spawns' bodies a step later, or remake the properties of one it made from a despawn's mark, and the battle that
 * follows changes (a Predator crowd 2.5 gate read a third more bodies moved, 4 pairs of 4). Other marks (a despawn's, a setter's outside a
 * spawn) go out at once in a batch too, with any the slot holds. A batch a throw left open is flushed by the next one.
 */
export function openBodyDirtyBatch() {
  if (batchOpen && dirtyDeferDepth === 0) flushPendingBodyDirty();
  batchOpen = true;
}

/** E-487: publish what the batch holds (openBodyDirtyBatch). */
export function flushBodyDirtyBatch() {
  batchOpen = false;
  if (dirtyDeferDepth === 0) flushPendingBodyDirty();
}

/**
 * E-487: a spawn's LIFECYCLE after its activation, with every mark the slot holds (its window's, kept by
 * endSpawnDirtyWindow): published now (even inside a parent's spawn window, so a child's body is made with its shape),
 * or kept for the batch's flush when one is open.
 * @param {number} entityIndex
 */
export function publishSpawnLifecycle(entityIndex) {
  const i = entityIndex | 0;
  if (!batchOpen) {
    const published = markBodyDirty(i, BODY_DIRTY.LIFECYCLE, true);
    if (published) unlistPublished(i);
    return published;
  }
  if (!dirtyFlags || !pendingFlags || i < 0 || i >= pendingFlags.length) return false;
  if (!pendingFlags[i]) rememberPending(i);
  pendingFlags[i] |= BODY_DIRTY.LIFECYCLE;
  return true;
}

function publishBodyDirty(i, flags) {
  let extra = 0;
  if (pendingFlags && i < pendingFlags.length) {
    extra = pendingFlags[i];
    pendingFlags[i] = 0;
  }
  Atomics.or(dirtyFlags, i, (flags | extra) | 0);
  Atomics.or(dirtyHalves, i >>> 4, 1 << (i & 15));
  return true;
}

/**
 * DX-GUARDS E3: the slot waits for the physics step to make (or remake) its body: LIFECYCLE published and not yet
 * taken, or held in a spawn window. True without physics (nothing to make, nothing too late).
 * @param {number} entityIndex
 */
export function bodyLifecyclePending(entityIndex) {
  const i = entityIndex | 0;
  if (!dirtyFlags || i < 0 || i >= dirtyFlags.length) return true;
  if (pendingFlags && i < pendingFlags.length && (pendingFlags[i] & BODY_DIRTY.LIFECYCLE) !== 0) return true;
  return (Atomics.load(dirtyFlags, i) & BODY_DIRTY.LIFECYCLE) !== 0;
}

/**
 * `force` publishes even inside `withBodyDirtyDeferred` (child bump while
 * the parent spawn window is still open). Game code does not pass `force`.
 */
export function markBodyDirty(entityIndex, flags = BODY_DIRTY.LIFECYCLE, force = false) {
  if (!dirtyFlags || !dirtyWords) return false;
  const i = entityIndex | 0;
  if (i < 0 || i >= dirtyFlags.length) return false;
  if (dirtyDeferDepth > 0 && !force) {
    if (!pendingFlags || i >= pendingFlags.length) return false;
    // Listed once per window: a slot that already has pending flags is already
    // on the list (E-50). Duplicates only filled it toward the full-scan fallback.
    if (!pendingFlags[i]) rememberPending(i);
    pendingFlags[i] |= flags | 0;
    return true;
  }
  return publishBodyDirty(i, flags);
}

/**
 * Start a new body life for a slot without publishing it: advance the
 * generation, tell pose publishing a slot respawned, drop the slot's stale
 * pose. Spawn calls this before it activates the entity and publishes
 * LIFECYCLE after, so physics that sees the slot active already sees the new
 * generation. Activating first let a physics step create the body under the
 * old generation, then destroy and recreate it the next step.
 */
export function advanceBodyGeneration(entityIndex) {
  if (!generation) return 0;
  const i = entityIndex | 0;
  if (i < 0 || i >= generation.length) return 0;
  const next = (Atomics.add(generation, i, 1) + 1) >>> 0;
  if (epoch) Atomics.add(epoch, 0, 1);
  // Reused slot still holds the previous body's published pose. Drop it so
  // the first frames draw Transform until physics publishes this life.
  invalidatePoseSlot(i);
  return next;
}

/** DX-PARENT: what remakeBody calls after it moved a live entity's generation (the entity did not despawn). */
let bodyRemadeHook = null;

/**
 * DX-PARENT: `fn(entityIndex)` runs after remakeBody gives a live entity a new generation, so the children that keep
 * its generation (Transform.parentGen) take the new one: a parent whose sensor flag changes is still their parent.
 * @param {((entityIndex: number) => void) | null} fn
 */
export function setBodyRemadeHook(fn) {
  bodyRemadeHook = typeof fn === 'function' ? fn : null;
}

/**
 * DX-PARENT: slot i's body generation (Atomics.load; 0 when unbound or out of range): what a child keeps of its parent.
 * @param {number} entityIndex
 */
export function bodyGenerationOf(entityIndex) {
  const i = entityIndex | 0;
  if (!generation || i < 0 || i >= generation.length) return 0;
  return Atomics.load(generation, i) | 0;
}

/**
 * A property Box2D reads only when it makes the body (a shape's sensor flag, its hit events) changed. LIFECYCLE alone
 * does nothing to a body that exists (syncBodySlot remakes one only for a new generation), so a live slot gets a new
 * generation and the next step makes its body again, with its velocity; before the entity is live, the creation reads
 * the property anyway (N-131).
 * @param {number} entityIndex
 * @param {boolean} live the entity is active (Transform.active)
 */
export function remakeBody(entityIndex, live) {
  if (live) {
    bumpBodyGeneration(entityIndex);
    if (bodyRemadeHook !== null) bodyRemadeHook(entityIndex | 0);
  } else markBodyDirty(entityIndex, BODY_DIRTY.LIFECYCLE);
}

export function bumpBodyGeneration(entityIndex) {
  const i = entityIndex | 0;
  if (!generation || i < 0 || i >= generation.length) return 0;
  const next = advanceBodyGeneration(i);
  // Parent onSpawned may still be deferred. Publish this entity's saved
  // marks plus LIFECYCLE so the child body is created with the real shape.
  markBodyDirty(i, BODY_DIRTY.LIFECYCLE, true);
  return next;
}
