// Who is alive, type by type, as each thread lists it for itself (E-726).
//
// A spawn and a despawn write one byte (Transform.active) and move their type's version (GameObject.typeListVersions).
// No list of the living is shared: a thread that wants the entities of some types keeps a LivingList of them, looks at it
// once a frame, and lists them again, by a scan of their slots' bytes (util/liveList.js), when one of their versions
// moved. A thread that never asks pays nothing, and nobody waits for another one's lists.
//
// A list does not change in the thread's frame, whoever is born or dies meanwhile, so a loop over it may spawn and
// despawn; Transform.active says of each whether it lives still. (despawnAll() alone takes those it ended out of their
// class's own list there and then: a class asked how many it has right after it says none.) A thread with frames says when one begins
// (newLivingFrame); on the page and in a custom worker without update() the turn of the event loop does.
import { Transform } from '../components/transform.js';
import { getFreeListCount } from '../util/atomicFreeList.js';
import { EntityIdArray, entityIdBytes } from '../util/entityIdWidth.js';
import { listLive, wordsOf } from '../util/liveList.js';
import { memoryFence } from '../util/memoryFence.js';
import { onSceneReset } from '../util/sceneReset.js';
import { GameObject } from './gameObject.js';
import { lineUp } from './liveListLayout.js';

const NO_BYTES = new Uint8Array(0);

/** A column with a byte a slot, and the value it has where the entity is one to list. */
export class LivingSource {
  constructor(bytes, value) {
    this.value = value;
    this.bytes = bytes;
    this.words = wordsOf(bytes);
  }

  use(bytes) {
    if (bytes === this.bytes) return;
    this.bytes = bytes;
    this.words = wordsOf(bytes);
  }
}

/** Every living entity: Transform.active's live column (pre-render points Transform.active at a captured one in its frame). */
const EVERYONE = new LivingSource(NO_BYTES, 1);

/** The frame this thread is in: a list looked at in it is not looked at again. */
let frame = 0;
/** This thread says when its frames begin; else each turn of the event loop is one, and `turnNoted` once a list was asked for in it. */
let framed = false;
let turnNoted = false;

function advance() {
  frame++;
  EVERYONE.use(Transform.active || NO_BYTES);
}

function turnOver() {
  turnNoted = false;
  advance();
}

/** This thread's frame begins: the first look at each list may make it again. */
export function newLivingFrame() {
  framed = true;
  advance();
}

/**
 * Where this thread's lists take their ids' room, `at` the next one's, up to `to` of `buffer` (its slice of the engine
 * block: liveListClient.js); none: arrays of their own. And the scan in WebAssembly on that memory, once loaded.
 */
let room = null;
let kernel = null;

export function useLivingRoom(buffer, from, to) {
  room = { buffer, to, at: from };
}

export function useLivingKernel(loaded) {
  kernel = loaded;
}

/** An empty list with room for `length` numbers, in the thread's slice while they fit. */
function newIds(length) {
  const Ids = EntityIdArray();
  if (room === null || room.at + length * Ids.BYTES_PER_ELEMENT > room.to) return new Ids(length);
  const ids = new Ids(room.buffer, room.at, length);
  room.at = lineUp(room.at + ids.byteLength);
  ids[0] = 0;
  return ids;
}

export class LivingList {
  /** With one logic worker, on it: a list of several types is put together from theirs, which are of its frame's start. */
  static together = false;

  /**
   * @param {Array<{ entityType: number, startIndex: number, poolSize: number }>} types ascending
   * @param {LivingSource} [source]
   */
  constructor(types, source = EVERYONE) {
    this.types = Int32Array.from(types, (type) => type.entityType);
    /** The types' slots, [from, to) each; those of types that follow one another are one stretch. */
    this.ranges = new Int32Array(0);
    /** How many slots: the most ids it has. */
    this.slots = 0;
    const ranges = [];
    for (const { startIndex, poolSize } of types) {
      if (ranges.length > 0 && ranges[ranges.length - 1] === startIndex) ranges[ranges.length - 1] += poolSize;
      else ranges.push(startIndex, startIndex + poolSize);
      this.slots += poolSize;
    }
    this.ranges = Int32Array.from(ranges);
    this.source = source;
    /** Its types' own lists, when it is put together from them. @type {LivingList[]} */
    this.parts = LivingList.together && source === EVERYONE && types.length > 1 ? types.map((type) => livingOf(type.entityType)) : [];
    /** By type, the version (or its part's `made`) this list is of. */
    this.seen = new Int32Array(types.length);
    /** [count, id, id, ...], going up; empty until it is first made (or reserve()). */
    this.ids = new (EntityIdArray())(0);
    /** How many times it was made, and the thread's frame it was made in last. */
    this.made = 0;
    this.madeIn = 0;
    this._frame = -1;
    this._view = this.ids;
    this._viewOf = 0;
  }

  /** This frame's list: made again, at the frame's first look, if one of its types had a birth or a death since. */
  look() {
    if (this._frame === frame) return this;
    if (!framed && !turnNoted) {
      turnNoted = true;
      queueMicrotask(turnOver);
    }
    this._frame = frame;
    if (this._moved()) this._make();
    return this;
  }

  /** The ids without their count: another object each time the list is made, so a copy of it is told by that object. */
  get view() {
    if (this._viewOf !== this.made) {
      this._viewOf = this.made;
      this._view = this.ids.subarray(1, 1 + this.ids[0]);
    }
    return this._view;
  }

  /** `ids`, with its room taken before the list is made: for who keeps the array. */
  reserve() {
    if (this.ids.length === 0) this.ids = newIds(1 + this.slots);
    return this.ids;
  }

  /** The versions are read before the slots: a birth the scan misses moves one again, for the next frame. */
  _moved() {
    const { types, parts, seen } = this;
    const versions = GameObject.typeListVersions;
    let moved = this.made === 0;
    for (let t = 0; t < types.length; t++) {
      let version = seen[t] + 1; // no versions (a hand-made scene): made at every frame
      if (parts.length > 0) version = parts[t].look().made;
      else if (versions !== null) version = Atomics.load(versions, types[t]);
      if (version === seen[t]) continue;
      seen[t] = version;
      moved = true;
    }
    return moved;
  }

  _make() {
    const ids = this.reserve();
    const { parts, ranges } = this;
    let n = 0;
    for (let t = 0; t < parts.length; t++) {
      ids.set(parts[t].view, 1 + n);
      n += parts[t].ids[0];
    }
    if (parts.length === 0) {
      const { bytes, words, value } = this.source;
      if (kernel !== null && ids.buffer === kernel.buffer && bytes.buffer === kernel.buffer) {
        const list = entityIdBytes() === 4 ? kernel.wide : kernel.narrow;
        for (let r = 0; r < ranges.length; r += 2) {
          n = list(bytes.byteOffset, value, ranges[r], ranges[r + 1], ids.byteOffset, n, kernel.offsets);
        }
      } else {
        for (let r = 0; r < ranges.length; r += 2) n = listLive(bytes, words, value, ranges[r], ranges[r + 1], ids, n);
        // Another thread may have ended a spawn while this one looked: its byte was seen, so what the spawn wrote before it
        // is seen from here on too (GameObject._entityBorn). The kernel has its fence.
        memoryFence();
      }
    }
    ids[0] = n;
    this.made++;
    this.madeIn = frame;
  }

  /** despawnAll() ended these, of this list's one class. A list of several classes shows it in the next frame. */
  takeOut(ended) {
    if (this.made === 0) return;
    const { ids } = this;
    const count = ids[0];
    let n = 0;
    for (let k = 1; k <= count; k++) {
      const id = ids[k];
      if (!ended.has(id)) ids[++n] = id;
    }
    ids[0] = n;
    this.made++;
    this.madeIn = frame;
  }
}

/** The list of a class the scene does not have. */
export const NOBODY = { ids: Uint16Array.of(0), view: new Uint16Array(0), look: () => NOBODY };

/** The types of the scene, this thread's list of each, by entityType, and its list of everyone, once it is asked. */
let sceneTypes = [];
let byType = [];
let everyone = null;

/**
 * The scene's types, for this thread to list.
 * @param {Array<{ entityType: number, startIndex: number, poolSize: number }>} types
 * @param {boolean} [together] LivingList.together
 */
export function bindLivingLists(types, together = false) {
  LivingList.together = together;
  sceneTypes = types.filter((type) => type.poolSize > 0).sort((a, b) => a.startIndex - b.startIndex);
  byType = [];
  everyone = null;
  for (const type of types) byType[type.entityType] = new LivingList([type]);
  advance();
}

/** This thread's list of a type. */
export function livingOf(entityType) {
  return byType[entityType];
}

/** A list of the scene's types that `wanted` takes: of one, that type's own. @param {(type: object) => boolean} wanted */
export function livingOfTypes(wanted) {
  const types = sceneTypes.filter(wanted);
  return types.length === 1 ? livingOf(types[0].entityType) : new LivingList(types);
}

/** This thread's list of every living entity. */
export function livingEntities() {
  return (everyone ??= livingOfTypes(() => true));
}

/** How many entities of these classes are out of their pools, those being set up too: a number to show, with no list made. */
export function countOutOfPools(classes) {
  let count = 0;
  for (const { freeList, freeListTop } of classes) if (freeListTop) count += freeList.length - getFreeListCount(freeListTop);
  return count;
}

onSceneReset(() => {
  room = null;
  kernel = null;
  bindLivingLists([]);
  EVERYONE.use(NO_BYTES);
  frame = 0;
  framed = false;
  turnNoted = false;
});
