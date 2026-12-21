// logicCaptureMicrobench.mjs's scenes, browser-safe (no node: imports): the Node bench and tests/bench/chrome/logicCapture.mjs
// time the same captures.
import * as LogicCapture from '../../src/util/logicCapture.js';
import * as TransformLayout from '../../src/components/transformLayout.js';
import { TRANSFORM_COLUMNS, bindLinkRegion, linkRegionLayout } from '../../src/components/transformLayout.js';
import { laySchema, schemaEntry } from '../../src/util/schemaLayout.js';
import { mulberry32 } from './benchMath.js';

const { CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, bindCapture, captureSlotBytes, captureSources, writeCapture } = LogicCapture;
const { LINK_LIST_COUNT, LINK_WORDS } = TransformLayout;
export { LogicCapture };

/** Predator crowd 1 (logic0, 15 s into the battle): [class, range, live]. */
const PREDATOR_CLASSES = [
  ['Flash', 1024, 0], ['House', 2000, 24], ['TallLight', 300, 100], ['Civilian', 15000, 9437], ['Tree', 5000, 1764],
  ['Barrel', 1000, 100], ['Rock', 5000, 151], ['Fire', 100, 0], ['Explosion', 100, 0], ['MySoldier', 10000, 5902],
  ['Destination', 1, 1], ['DropMoney', 1000, 1], ['DropAk47', 1000, 0], ['DropPistol', 1000, 0], ['DropShotgun', 1000, 0],
  ['Trash', 100, 97],
];
/** Predator's classes with a RigidBody: logic copies them whole (physics moves them; E-692). */
const BODY_CLASSES = new Set(['Barrel', 'Civilian', 'MySoldier']);
export const CASES = {
  predator: PREDATOR_CLASSES,
  bunny: [['Bunny', 100000, 100000]],
};

/** E-699: what a mover writes before each capture (captureOnce). */
export const MOTIONS = ['move', 'turn', 'both'];

/**
 * A memory like the render-queue one with Transform's columns of `classes`' entities, live ones set, and the ring.
 * opts.moved (E-692): the fraction of each body-less class's live entities that moves before every capture, at random
 * or (opts.layout 'clustered') the top run of them. opts.motion (E-699): what each mover writes, 'move' (x and y, as
 * setPosition: the default), 'turn' (rotC and rotS, as setRotationCS) or 'both'.
 * opts.children (N-714): that many body-less children, entities 0, 1, ..., four under each parent with a body (the
 * entities after them), in the published child list with a local pose each, as parentStressScene links them: a tree
 * whose capture takes the children (bindCaptureChildren) copies the local pose of each child under a body.
 * opts.childMarks (E-698): every child marked moved and turned before every capture, as ChildLinks.compose marked them
 * after its walk before E-698 (markChildren: a byte each, both groups, over the child list), whether or not its pose
 * changed (since E-698 the walk marks a child only when its pose changes); the marks are bound without opts.moved
 * too (no movers then).
 * opts.localWrites (N-714): a local pose is written before every capture (the word LINK_LOCAL_WRITES set, as
 * Transform's local setters set it), so a tree that copies the children's local poses only after such a write copies
 * them at every capture; without it, only in the first captures (the spawn's writes). A tree without the word: no-op.
 */
export function setupCapture(classes, seed = 0x0701, opts = {}) {
  const rng = mulberry32(seed);
  const n = classes.reduce((sum, c) => sum + c[1], 0);
  const f = (n * 4 + 7) & ~7;
  let at = 64;
  const take = (bytes) => {
    const b = at;
    at += (bytes + 7) & ~7;
    return b;
  };
  const cols = { x: take(f), y: take(f), rotC: take(f), rotS: take(f), z: take(f), life: take(f), active: take(n) };
  const header = take(CAPTURE_HEADER_BYTES);
  const slots = [];
  for (let s = 0; s < CAPTURE_SLOTS; s++) slots.push(take(captureSlotBytes(n)));
  // E-692's marks, where the engine lays them (E-700): Transform's link region (transformLayout.js bindLinkRegion), after
  // Transform's columns (16-bit ids), the block on a cache line as the render-queue memory lays its regions: the moved
  // byte of each entity, the slots' pending bits, E-699's turned byte (rotation and z), E-701's byte a chunk of entities
  // (the slots any of its entities is pending in) on a tree that lays it. Last, so a change of the
  // region's padding moves nothing else; 128 bytes more than the columns and the region for that padding.
  const transformByte = (at + 63) & ~63;
  const transformColumnBytes = laySchema(TRANSFORM_COLUMNS, schemaEntry, n, 0, null, null);
  at = transformByte + transformColumnBytes + linkRegionLayout(n).bytes + 128;
  const pages = Math.ceil(((at + 7) & ~7) / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const buffer = memory.buffer;
  const T = {
    x: new Float32Array(buffer, cols.x, n),
    y: new Float32Array(buffer, cols.y, n),
    rotC: new Float32Array(buffer, cols.rotC, n),
    rotS: new Float32Array(buffer, cols.rotS, n),
    z: new Float32Array(buffer, cols.z, n),
    life: new Int32Array(buffer, cols.life, n),
    active: new Uint8Array(buffer, cols.active, n),
    // Without --moved, no marks: captureSources is handed empty ones (a tree with marks then copies every live entity).
    _poseMoved: new Uint8Array(0),
    _posePending: new Uint8Array(0),
    _poseTurned: new Uint8Array(0),
    _posePendingChunks: new Uint8Array(0),
  };
  const ranges = [];
  let start = 0;
  let live = 0;
  const movable = [];
  for (const [name, size, alive] of classes) {
    ranges.push({ startIndex: start, endIndex: start + size, copyWhole: BODY_CLASSES.has(name) });
    // Live at the top of the range, a tenth more of it holes (despawned since), below them never spawned: the lowest
    // of the used slots live, the holes among the others.
    const used = Math.min(size, alive + Math.ceil(alive / 10));
    const low = start + size - used;
    for (let i = low; i < start + size; i++) T.active[i] = 1;
    for (let holes = used - alive; holes > 0;) {
      const i = low + 1 + Math.floor(rng() * (used - 1));
      if (T.active[i] !== 0) {
        T.active[i] = 0;
        holes--;
      }
    }
    live += Math.min(alive, used);
    if (!BODY_CLASSES.has(name)) {
      const liveOnes = [];
      for (let i = low; i < start + size; i++) if (T.active[i] !== 0) liveOnes.push(i);
      movable.push(liveOnes);
    }
    start += size;
  }
  for (let i = 0; i < n; i++) {
    T.x[i] = rng() * 4000;
    T.y[i] = rng() * 4000;
    T.rotC[i] = 1;
  }
  const capture = bindCapture(buffer, header, slots, n);
  if (typeof LogicCapture.setCaptureRanges === 'function') LogicCapture.setCaptureRanges(capture, ranges);
  let movers = new Int32Array(0);
  if (opts.moved !== undefined || opts.childMarks === true) {
    const fraction = Math.max(0, Math.min(1, Number(opts.moved ?? 0)));
    const list = [];
    for (const liveOnes of movable) {
      if (opts.layout === 'clustered') {
        const k = Math.round(liveOnes.length * fraction);
        for (let j = liveOnes.length - k; j < liveOnes.length; j++) list.push(liveOnes[j]);
      } else {
        for (const i of liveOnes) if (rng() < fraction) list.push(i);
      }
    }
    movers = Int32Array.from(list.sort((a, b) => a - b));
    // opts.marks false: the movers move and the capture copies every live entity (the whole copy's cost with them).
    if (opts.marks !== false) {
      const links = bindLinkRegion(buffer, n, transformByte, transformColumnBytes);
      T._poseMoved = links.moved;
      T._posePending = links.pending;
      T._poseTurned = links.turned;
      // E-701: the slots pending a chunk of entities, on a tree whose link region lays it.
      if (links.pendingChunks !== undefined) T._posePendingChunks = links.pendingChunks;
    }
  }
  const sources = captureSources(capture, T);
  const children = bindChildren(capture, T, n, opts.children, rng, opts.localWrites === true);
  const marks = sources !== null && sources.length > 14;
  // E-699: a tree whose sources take the turned marks too (three mark columns); before it, a turn marks moved.
  const turned = marks && sources.length > 18 ? T._poseTurned : T._poseMoved;
  const motion = MOTIONS.includes(opts.motion) ? opts.motion : 'move';
  // E-698: the child list markChildren walks (children 0..c-1, as bindChildren lists them), or none.
  const childMarks = marks && opts.childMarks === true ? children.list : new Int32Array(0);
  return { n, live, T, capture, sources, ranges, movers, moved: T._poseMoved, turned, motion, marks, memory, childMarks,
    ...children };
}

/**
 * N-714, opts.children: `count` body-less children (entities 0..count-1), four under each parent with a body (count,
 * count + 1, ...), every one live, in the published list (Transform.childList, LINK_LIST_COUNT) with a random local pose.
 * Handed to bindCaptureChildren when the tree has it. Returns { children, childLocals, localWrites, list } (childLocals:
 * it had it; localWrites: the link words, whose LINK_LOCAL_WRITES captureOnce sets before each capture, or null; list:
 * the children, E-698's opts.childMarks).
 */
function bindChildren(capture, T, n, count, rng, writes) {
  const want = Math.floor(Number(count) || 0);
  const c = Math.max(0, Math.min(want, Math.floor((n * 4) / 5)));
  if (c === 0) return { children: 0, childLocals: false, localWrites: null, list: new Int32Array(0) };
  const parent = n > 65535 ? new Uint32Array(n).fill(0xffffffff) : new Uint16Array(n).fill(0xffff);
  const body = new Uint8Array(n);
  const list = new Int32Array(n);
  const local = () => new Float32Array(n);
  const cols = {
    childList: list, links: new Int32Array(LINK_WORDS), parent,
    localX: local(), localY: local(), localRotation: local(), localZ: local(),
  };
  for (let k = 0; k < c; k++) {
    const p = c + (k >> 2);
    parent[k] = p;
    body[p] = 1;
    list[k] = k;
    T.active[k] = 1;
    T.active[p] = 1;
    cols.localX[k] = rng() * 40 - 20;
    cols.localY[k] = rng() * 40 - 20;
    cols.localRotation[k] = rng() * 6;
    cols.localZ[k] = rng() * 4;
  }
  cols.links[LINK_LIST_COUNT] = c;
  // A tree that keeps them in a buffer of their own (the scene's buffers.captureLocals): one for the ring.
  if (typeof LogicCapture.bindCaptureLocals === 'function') {
    LogicCapture.bindCaptureLocals(capture, new SharedArrayBuffer(LogicCapture.captureLocalBytes(n)));
  }
  const bound = typeof LogicCapture.bindCaptureChildren === 'function';
  if (bound) LogicCapture.bindCaptureChildren(capture, cols, body);
  const word = TransformLayout.LINK_LOCAL_WRITES;
  // The spawn's writes (the spawn keys localX, ...), as a scene's children are linked.
  if (word !== undefined) cols.links[word] = TransformLayout.LOCAL_WRITE_CAPTURES;
  return { children: c, childLocals: bound, localWrites: writes && word !== undefined ? cols.links : null,
    list: list.subarray(0, c) };
}

const clock = Float64Array.of(0);

/**
 * One capture (the slot pre-render holds never in the way: it holds none), the movers moved first, as Transform's pose
 * methods move them: 'move' x and y one more and the moved mark (setPosition), 'turn' rotC and rotS and the turned mark
 * (setRotationCS; the moved mark in a tree without it), 'both' all four and both marks (a tree without marks only
 * writes the columns).
 */
export function captureOnce(s) {
  const movers = s.movers;
  const { x, y, rotC, rotS } = s.T;
  const moved = s.moved;
  const turned = s.turned;
  const move = s.motion !== 'turn';
  const turn = s.motion !== 'move';
  if (s.marks) {
    if (move && !turn) {
      for (let k = 0; k < movers.length; k++) {
        const i = movers[k];
        x[i] += 1;
        y[i] += 1;
        moved[i] = 1;
      }
    } else if (turn && !move) {
      for (let k = 0; k < movers.length; k++) {
        const i = movers[k];
        rotC[i] -= 1;
        rotS[i] += 1;
        turned[i] = 1;
      }
    } else {
      for (let k = 0; k < movers.length; k++) {
        const i = movers[k];
        x[i] += 1;
        y[i] += 1;
        moved[i] = 1;
        rotC[i] -= 1;
        rotS[i] += 1;
        turned[i] = 1;
      }
    }
  } else {
    for (let k = 0; k < movers.length; k++) {
      const i = movers[k];
      if (move) {
        x[i] += 1;
        y[i] += 1;
      }
      if (turn) {
        rotC[i] -= 1;
        rotS[i] += 1;
      }
    }
  }
  // E-698: every child marked, both groups, as ChildLinks.compose's markChildren marked them after the walk before E-698.
  const childMarks = s.childMarks;
  for (let k = 0; k < childMarks.length; k++) {
    const c = childMarks[k];
    moved[c] = 1;
    turned[c] = 1;
  }
  // N-714: a local pose written in the frame (Transform's local setters set the word).
  if (s.localWrites !== null) s.localWrites[TransformLayout.LINK_LOCAL_WRITES] = TransformLayout.LOCAL_WRITE_CAPTURES;
  writeCapture(s.capture, s.sources, 0, clock, null, null, 0, null, 0, 0, 0, false);
}

/**
 * E-697: bind engine.wasm's capture_marked_span to setup `s`'s capture (a tree that has it); false when it has not.
 * @param {ReturnType<typeof setupCapture>} s
 * @param {URL | string} [url] the module's URL (Chrome: the served engine.wasm)
 */
export async function bindWasm(s, url) {
  let client = null;
  try {
    client = await import('../../src/util/captureMarksClient.js');
  } catch {
    return false;
  }
  if (typeof LogicCapture.bindCaptureKernel !== 'function') return false;
  LogicCapture.bindCaptureKernel(s.capture, await client.loadCaptureMarksKernel(s.memory, url));
  return true;
}
