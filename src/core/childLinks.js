// DX-PARENT / DX-PARENTTREE, N-711: Transform.parent's entity trees, posed where their parents are.
//
// A child goes where its parent is: parent.xy + rotate(parent.rotation, local.xy), turned by parent.rotation +
// localRotation, its height its parent's plus localZ. Logic does it, at the end of each of its frames (the last logic
// worker to finish its ticks: LogicWorker._composeChildren), in every scene, with physics or without: logic is the one
// worker every scene has, the one that moves a body-less parent, and the one that makes and breaks the links. Physics
// composes nothing; it drives a kinematic child by velocity before its step (DX-KINEMATIC), from a list of its own built
// the same way (weedjsPost.js prepareChildLinks), as that is Box2D's, and only while logic's list has one (logic's rebuild
// writes how many in LINK_KINEMATIC). What is drawn is pre-render's (_composeChildren and
// _placeChildren: each child from where its parent is drawn in the same frame), never this pass's copy.
//
// The child list is rebuilt from Transform.parent only when logic moves the link version (links change rarely): every
// child, ordered by depth (the children of root parents, then theirs, ...), so one walk finds each parent written before
// its children read it. An entity without a parent costs nothing; with no link at all a frame reads one word.
// - A child whose parent's life moved (the parent despawned, maybe respawned in the same frame) is an orphan: no longer
//   written, it goes in the ring logic0 drains (logic0 despawns it), and so do its own children in the same walk: a
//   despawn takes its subtree within a frame. A parent that is not active with the same life is still spawning (or its
//   despawn is under way, which moves its life): its children wait.
// - A loop (two workers each linking the other's entity at once; logic refuses a loop it can see) is left out, with a
//   warning: its entities stay where they are.
// - A kinematic child (DX-KINEMATIC) is Box2D's: listed with its kind, its height written, its pose left to physics. A
//   child with any other body is left alone (logic refuses that link, and unlinks a child whose body stops being
//   kinematic).
//
// No allocation per frame: the arrays are made at the first rebuild (a link was made) and kept. Free of engine imports:
// the physics worker imports it with the layouts (CLAUDE.md, "Where things are").
//
// N-711: in a scene with the engine block, logic's walk is wasm/childCompose.c (childComposeClient.js), a third faster
// than walk and half the time when localRotations turn (childComposeMicrobench.mjs), over the list in the block's
// childWalk region (childWalkLayout.js), which every logic worker shares: walk is its fallback in JavaScript and its twin
// (tests/node/childComposeWasm.test.js holds them to the same poses), said once when it runs beside the engine block.

import {
  WALK_BUILT,
  WALK_COUNT,
  WALK_BODIED,
  WALK_KINEMATIC,
} from './childWalkLayout.js';

import {
  LINK_VERSION,
  LINK_LIST_SEQ,
  LINK_LIST_COUNT,
  LINK_ORPHAN_HEAD,
  LINK_ORPHAN_TAIL,
  LINK_KINEMATIC,
} from '../components/transformLayout.js';
import { memoryFence } from '../util/memoryFence.js';

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;

/** No walk kernel bound (ChildLinks.kernelWalk until bindKernel): a walk of nothing. */
function noKernel(table, from, n) {
  return n;
}

/** An entry's kind: a body-less child (its pose is written here), a kinematic body (Box2D's, driven), another body. */
export const CHILD_BODYLESS = 0;
export const CHILD_KINEMATIC = 1;
export const CHILD_OTHER_BODY = 2;

// The rebuild's depths: not known yet, on the walk up now, in a loop or under one.
const DEPTH_UNKNOWN = -1;
const DEPTH_WALKING = -2;
const DEPTH_LOOP = -3;

/**
 * One worker's view of the entity trees: the depth-ordered child list it builds from Transform's link columns, and the
 * walk that poses each body-less child. Logic composes with one (compose); physics lists with one (refresh) and drives
 * its kinematic children from it.
 */
export class ChildLinks {
  constructor() {
    // Transform's link words and columns (src/components/transformLayout.js: LINK_* and the region after the columns).
    // words.length 0: not bound (no links region), and nothing is done.
    this.words = new Int32Array(0);
    this.parent = new Uint16Array(0);
    this.none = 0xffff;
    this.localX = new Float32Array(0);
    this.localY = new Float32Array(0);
    this.localRot = new Float32Array(0);
    this.z = new Float32Array(0);
    this.localZ = new Float32Array(0);
    this.parentLife = new Int32Array(0);
    this.life = new Int32Array(0);
    this.published = new Int32Array(0);
    this.orphans = new Int32Array(0);
    // The pose columns (Transform's x, y, rotation, rotC, rotS and active), set again by bindPose when they move (logic
    // binds Transform.x on Box2D's memory once physics is up).
    this.x = new Float32Array(0);
    this.y = new Float32Array(0);
    this.rotation = new Float32Array(0);
    this.rotC = new Float32Array(0);
    this.rotS = new Float32Array(0);
    this.active = new Uint8Array(0);
    // A child's body, for its kind (RigidBody.active, Collider.active, RigidBody.static, RigidBody.kinematic): empty
    // columns in a scene without them.
    this.rbActive = new Uint8Array(0);
    this.colActive = new Uint8Array(0);
    this.rbStatic = new Uint8Array(0);
    this.rbKinematic = new Uint8Array(0);
    // The entities the links cover.
    this.entityCount = 0;
    // The child list in depth order, its length, and the link version it was built from (0: none was ever made).
    this.list = new Int32Array(0);
    this.count = 0;
    this.version = 0;
    // Per entry: its kind, and (physics' instance only, for its drive) the entry of its parent when that parent is a child
    // too (-1: a root parent).
    this.kind = new Uint8Array(0);
    this.up = new Int32Array(0);
    // Entries with a body (with none, the kernel takes its copy that writes every entry), and kinematic ones.
    this.bodied = 0;
    this.kinematic = 0;
    // Per entity: 1 for a child queued as an orphan since the list was built: neither written nor published.
    this.queued = new Uint8Array(0);
    // cos and sin of each entry's localRotation, as floats (the kernel's too), and the value they are of (NaN: not
    // computed yet).
    this.cos = new Float32Array(0);
    this.sin = new Float32Array(0);
    this.turn = new Float32Array(0);
    // The link version the list was built from and its counts (childWalkLayout.js WALK_*): this instance's own, or the
    // childWalk region's (shared: list, kind, turn, cos, sin and queued are that region's, and a list another logic
    // worker built for the current version is taken as it is).
    this.built = new Int32Array(4);
    this.shared = false;
    // The walk kernel (bindKernel): its two walks for this parent width, its table's byte; kernelOn false: walk's (the
    // JavaScript one).
    this.kernelWalk = noKernel;
    this.kernelWalkMixed = noKernel;
    this.kernelTable = 0;
    this.kernelOn = false;
    // The published list is behind this one (a rebuild, a new orphan).
    this.publishDue = false;
    // The rebuild's scratch: per entity its depth and its entry; the children gathered; the walk up; entries per depth.
    this.depth = new Int32Array(0);
    this.entryOf = new Int32Array(0);
    this.gathered = new Int32Array(0);
    this.walkUp = new Int32Array(0);
    this.depthStart = new Int32Array(8);
    this.loopWarned = false;
    // N-711: the JavaScript walk said to run beside the engine block (warnScriptWalk).
    this.scriptWarned = false;
    // N-711: true for physics' instance (weedjsPost.js sets it), which drives the kinematic children from its list: it
    // keeps each entry's parent entry (up), and leaves a loop in the links to logic's to say. Logic's (false) writes the
    // kinematic children it listed in LINK_KINEMATIC at each rebuild; physics builds no list while that word is 0.
    this.drives = false;
  }

  /**
   * Transform's link region and columns. `cols`: { words, parent, none, localX, localY, localRotation, z, localZ,
   * parentLife, life, list, orphans, entityCount } (z and localZ may be missing: a caller without heights gets columns of
   * its own), or null: nothing to do. The list is made again at the next refresh.
   * @param {object|null} cols
   */
  bind(cols) {
    const n = cols && cols.words ? cols.entityCount | 0 : 0;
    this.words = cols && cols.words ? cols.words : new Int32Array(0);
    this.parent = n > 0 ? cols.parent : new Uint16Array(0);
    this.none = n > 0 ? cols.none : 0xffff;
    this.localX = n > 0 ? cols.localX : new Float32Array(0);
    this.localY = n > 0 ? cols.localY : new Float32Array(0);
    this.localRot = n > 0 ? cols.localRotation : new Float32Array(0);
    this.z = n > 0 && cols.z && cols.z.length >= n ? cols.z : new Float32Array(n);
    this.localZ = n > 0 && cols.localZ && cols.localZ.length >= n ? cols.localZ : new Float32Array(n);
    this.parentLife = n > 0 ? cols.parentLife : new Int32Array(0);
    this.life = n > 0 ? cols.life : new Int32Array(0);
    this.published = n > 0 ? cols.list : new Int32Array(0);
    this.orphans = n > 0 ? cols.orphans : new Int32Array(0);
    this.entityCount = n;
    this.list = new Int32Array(0);
    this.kind = new Uint8Array(0);
    this.up = new Int32Array(0);
    this.queued = new Uint8Array(0);
    this.cos = new Float32Array(0);
    this.sin = new Float32Array(0);
    this.turn = new Float32Array(0);
    this.built = new Int32Array(4);
    this.shared = false;
    this.kernelOn = false;
    this.depth = new Int32Array(0);
    this.entryOf = new Int32Array(0);
    this.gathered = new Int32Array(0);
    this.walkUp = new Int32Array(0);
    this.count = 0;
    this.version = 0;
    this.bodied = 0;
    this.kinematic = 0;
    this.publishDue = false;
    this.loopWarned = false;
    this.scriptWarned = false;
  }

  /** The pose columns the walk reads and writes, and active. */
  bindPose(x, y, rotation, rotC, rotS, active) {
    this.x = x;
    this.y = y;
    this.rotation = rotation;
    this.rotC = rotC;
    this.rotS = rotS;
    this.active = active;
  }

  /**
   * N-711: the list in the childWalk region (childWalkLayout.js childWalkViews, for this many entities), shared with the
   * other logic workers; made again from the links at the next refresh unless the region holds the current version's.
   * @param {{ built: Int32Array, list: Int32Array, kind: Uint8Array, turn: Float32Array, cos: Float32Array,
   *   sin: Float32Array, queued: Uint8Array }} region
   */
  bindWalk(region) {
    if (region.list.length !== this.entityCount) return;
    this.built = region.built;
    this.list = region.list;
    this.kind = region.kind;
    this.turn = region.turn;
    this.cos = region.cos;
    this.sin = region.sin;
    this.queued = region.queued;
    this.shared = true;
    this.version = 0;
  }

  /**
   * N-711: the walk kernel's two walks (compose_children and compose_children_mixed, of this parent column's width) and
   * its table's byte offset, written for these columns (childComposeClient.js connectChildKernel).
   * @param {(table: number, from: number, n: number) => number} walk
   * @param {(table: number, from: number, n: number) => number} walkMixed
   * @param {number} table
   */
  bindKernel(walk, walkMixed, table) {
    this.kernelWalk = walk;
    this.kernelWalkMixed = walkMixed;
    this.kernelTable = table;
    this.kernelOn = this.shared;
  }

  /** N-711: the walk in JavaScript again (a column moved out of the kernel's memory). */
  dropKernel() {
    this.kernelOn = false;
  }

  /** The body columns a child's kind is read from (each may be empty). */
  bindBodies(rbActive, colActive, rbStatic, rbKinematic) {
    this.rbActive = rbActive;
    this.colActive = colActive;
    this.rbStatic = rbStatic;
    this.rbKinematic = rbKinematic;
  }

  /** Children to place, or a link made or cleared since the last rebuild. */
  live() {
    return this.words.length !== 0 && (this.count > 0 || Atomics.load(this.words, LINK_VERSION) !== this.version);
  }

  /** The list again if a link changed since it was built. True when it was rebuilt. */
  refresh() {
    const words = this.words;
    if (words.length === 0) return false;
    const version = Atomics.load(words, LINK_VERSION);
    const built = this.built;
    if (version === this.version && built[WALK_BUILT] === version) return false;
    // N-711: another logic worker composed since and built this version's list in the shared region: taken as it is.
    if (this.shared && Atomics.load(built, WALK_BUILT) === version) {
      this.version = version;
      this.count = built[WALK_COUNT];
      this.bodied = built[WALK_BODIED];
      this.kinematic = built[WALK_KINEMATIC];
      return false;
    }
    this.rebuild(version);
    return true;
  }

  /**
   * Logic, at the end of its frame: the list again if a link changed, every body-less child where its parent is (and
   * every child's height), the orphans queued for logic0, and the list published for pre-render when it changed.
   */
  compose() {
    if (this.words.length === 0) return;
    this.refresh();
    const n = this.count;
    if (n > 0) {
      if (this.kernelOn) {
        this.walkKernel(n);
      } else {
        if (this.shared && !this.scriptWarned) this.warnScriptWalk();
        this.walk(n);
      }
    }
    if (this.publishDue) this.publish();
  }

  /**
   * The rebuild's arrays for n entities, made once (the first rebuild: a link was made); a shared list's are the region's,
   * and only physics' instance keeps the parent entries.
   */
  size(n) {
    if (!this.shared) {
      this.list = new Int32Array(n);
      this.kind = new Uint8Array(n);
      this.queued = new Uint8Array(n);
      this.cos = new Float32Array(n);
      this.sin = new Float32Array(n);
      this.turn = new Float32Array(n);
    }
    if (this.drives) this.up = new Int32Array(n);
    this.depth = new Int32Array(n);
    this.entryOf = new Int32Array(n);
    this.gathered = new Int32Array(n);
    this.walkUp = new Int32Array(n);
  }

  /**
   * The child list from Transform.parent: every slot with a parent (a spawning child too; the walk skips it), parents
   * before children, each entry's kind and its parent's entry.
   */
  rebuild(version) {
    this.version = version;
    const parent = this.parent;
    const none = this.none;
    const n = parent.length < this.entityCount ? parent.length : this.entityCount;
    if (this.depth.length !== n) this.size(n);
    this.queued.fill(0);
    const gathered = this.gathered;
    const depth = this.depth;
    let count = 0;
    for (let c = 0; c < n; c++) {
      if (parent[c] === none) continue;
      depth[c] = DEPTH_UNKNOWN;
      gathered[count++] = c;
    }
    let maxDepth = -1;
    let looped = 0;
    for (let k = 0; k < count; k++) {
      const d = this.depthOf(gathered[k], n);
      if (d > maxDepth) maxDepth = d;
      else if (d === DEPTH_LOOP) looped++;
    }
    if (looped > 0) this.warnLoop(gathered, count);
    // Parents before children: a counting sort by depth, stable in index order.
    if (this.depthStart.length < maxDepth + 2) this.depthStart = new Int32Array((maxDepth + 2) * 2);
    const start = this.depthStart;
    start.fill(0, 0, maxDepth + 2);
    for (let k = 0; k < count; k++) {
      const d = depth[gathered[k]];
      if (d >= 0) start[d + 1]++;
    }
    for (let d = 1; d <= maxDepth + 1; d++) start[d] += start[d - 1];
    const list = this.list;
    const entryOf = this.entryOf;
    for (let k = 0; k < count; k++) {
      const c = gathered[k];
      const d = depth[c];
      if (d < 0) continue;
      const e = start[d]++;
      list[e] = c;
      entryOf[c] = e;
    }
    const listed = count - looped;
    // Each entry's kind. A body column out of range (a scene without that component) reads 0.
    const kind = this.kind;
    const turn = this.turn;
    const rbActive = this.rbActive;
    const colActive = this.colActive;
    const rbStatic = this.rbStatic;
    const rbKinematic = this.rbKinematic;
    let bodied = 0;
    let kinematic = 0;
    for (let e = 0; e < listed; e++) {
      const c = list[e];
      turn[e] = NaN;
      const rb = (rbActive[c] | 0) !== 0;
      if (!rb && (colActive[c] | 0) === 0) {
        kind[e] = CHILD_BODYLESS;
        continue;
      }
      bodied++;
      if (rb && (rbKinematic[c] | 0) !== 0 && (rbStatic[c] | 0) === 0) {
        kind[e] = CHILD_KINEMATIC;
        kinematic++;
      } else {
        kind[e] = CHILD_OTHER_BODY;
      }
    }
    if (this.drives) this.linkUp(listed, n);
    else Atomics.store(this.words, LINK_KINEMATIC, kinematic);
    this.count = listed;
    this.bodied = bodied;
    this.kinematic = kinematic;
    this.publishDue = true;
    const built = this.built;
    built[WALK_COUNT] = listed;
    built[WALK_BODIED] = bodied;
    built[WALK_KINEMATIC] = kinematic;
    Atomics.store(built, WALK_BUILT, version);
  }

  /** Physics' (its drive): each entry's parent entry, -1 under a root parent. */
  linkUp(listed, n) {
    const list = this.list;
    const parent = this.parent;
    const none = this.none;
    const entryOf = this.entryOf;
    const up = this.up;
    for (let e = 0; e < listed; e++) {
      const p = parent[list[e]];
      up[e] = p < n && parent[p] !== none ? entryOf[p] : -1;
    }
  }

  /**
   * Child c's depth (0 under a root parent, one that follows nobody), set for every child on its way up as well; or
   * DEPTH_LOOP for a child in a loop or under one. A walk up to the first child whose depth is known, then back down.
   */
  depthOf(c, n) {
    const parent = this.parent;
    const none = this.none;
    const depth = this.depth;
    const walk = this.walkUp;
    let top = 0;
    let q = c;
    let base = -1;
    for (;;) {
      const known = depth[q];
      if (known >= 0 || known === DEPTH_LOOP) {
        base = known;
        break;
      }
      if (known === DEPTH_WALKING) {
        base = DEPTH_LOOP;
        break;
      }
      depth[q] = DEPTH_WALKING;
      walk[top++] = q;
      const p = parent[q];
      // A parent out of range, or one that follows nobody, is a root: q is at depth 0.
      if (!(p < n) || parent[p] === none) {
        base = -1;
        break;
      }
      q = p;
    }
    let d = base;
    for (let k = top - 1; k >= 0; k--) {
      if (base !== DEPTH_LOOP) d++;
      depth[walk[k]] = d;
    }
    return depth[c];
  }

  /**
   * N-711: the engine block is there (the list is in its childWalk region) but a column the kernel reads is not in its
   * memory, so the walk is JavaScript's: said once, so a scene that should walk in wasm can be checked. Without the
   * block (plain node tests, lockstep harnesses) the JavaScript walk is the only one, and nothing is said.
   */
  warnScriptWalk() {
    this.scriptWarned = true;
    console.warn(
      '[weedjs] Transform.parent: the child walk runs in JavaScript although the scene has the engine block (a ' +
        "Transform column it reads is not in the block's memory), not in its wasm kernel.",
    );
  }

  /** A loop in the links: said once, with the entities in it (or under it). */
  warnLoop(gathered, count) {
    if (this.loopWarned || this.drives) return;
    this.loopWarned = true;
    const names = [];
    for (let k = 0; k < count && names.length < 8; k++) {
      if (this.depth[gathered[k]] === DEPTH_LOOP) names.push(gathered[k]);
    }
    console.warn(
      `[weedjs] Transform.parent: entities ${names.join(', ')} are in a loop of parents (or under one); they no ` +
        'longer follow anyone until a link changes.',
    );
  }

  /**
   * The walk in JavaScript, the kernel's fallback: orphans found, every child's height, each body-less child written (a
   * kinematic child is Box2D's).
   */
  walk(n) {
    const list = this.list;
    const kind = this.kind;
    const parent = this.parent;
    const none = this.none;
    const active = this.active;
    const life = this.life;
    const parentLife = this.parentLife;
    const queued = this.queued;
    const x = this.x;
    const y = this.y;
    const rotation = this.rotation;
    const rotC = this.rotC;
    const rotS = this.rotS;
    const localX = this.localX;
    const localY = this.localY;
    const localRot = this.localRot;
    const z = this.z;
    const localZ = this.localZ;
    const cosT = this.cos;
    const sinT = this.sin;
    const turn = this.turn;
    let orphans = 0;
    for (let k = 0; k < n; k++) {
      const c = list[k];
      // A child spawning (0) or despawning (2) is left alone, as is one already queued.
      if (active[c] !== 1 || queued[c] !== 0) continue;
      const p = parent[c];
      // Unlinked since the list was built: the version moved, the next frame rebuilds.
      if (p === none) continue;
      // Its parent's life moved (it despawned), or its parent is an orphan this walk queued: the subtree goes.
      if (life[p] !== parentLife[c] || queued[p] !== 0) {
        this.queueOrphan(c);
        orphans++;
        continue;
      }
      // Not active in the same life: still spawning (on a logic worker), or its despawn is under way.
      if (active[p] !== 1) continue;
      // DX-WORLD3D: every child's height, a kinematic one's too (Box2D has none).
      z[c] = z[p] + localZ[c];
      if (kind[k] !== CHILD_BODYLESS) continue;
      const lr = localRot[c];
      if (lr !== turn[k]) {
        turn[k] = lr;
        cosT[k] = Math.cos(lr);
        sinT[k] = Math.sin(lr);
      }
      const pc = rotC[p];
      const ps = rotS[p];
      const lx = localX[c];
      const ly = localY[c];
      x[c] = x[p] + pc * lx - ps * ly;
      y[c] = y[p] + ps * lx + pc * ly;
      const lc = cosT[k];
      const ls = sinT[k];
      rotC[c] = pc * lc - ps * ls;
      rotS[c] = ps * lc + pc * ls;
      let r = rotation[p] + lr;
      if (r > PI) r -= TWO_PI;
      else if (r <= -PI) r += TWO_PI;
      rotation[c] = r;
    }
    return orphans;
  }

  /**
   * N-711: the walk in WebAssembly (wasm/childCompose.c, walk's twin). It hands back the entry of an orphan
   * and of a localRotation too large for its cos and sin (2^20 * pi/2 rad and up), and is called again from where the
   * case it handed back leaves it.
   */
  walkKernel(n) {
    const kernel = this.bodied === 0 ? this.kernelWalk : this.kernelWalkMixed;
    const table = this.kernelTable;
    let k = kernel(table, 0, n);
    while (k < n) k = kernel(table, this.handBack(k), n);
  }

  /** walkKernel's rare case at entry k; the entry to go on from. */
  handBack(k) {
    const c = this.list[k];
    const p = this.parent[c];
    if (this.life[p] !== this.parentLife[c] || this.queued[p] !== 0) {
      this.queueOrphan(c);
      return k + 1;
    }
    // The large reduction: Math.cos and Math.sin, kept for the kernel, which goes on at this entry.
    const lr = this.localRot[c];
    this.turn[k] = lr;
    this.cos[k] = Math.cos(lr);
    this.sin[k] = Math.sin(lr);
    return k;
  }

  /**
   * Child c lost its parent: into the ring for logic0 (which checks it again and despawns it). Full: next frame. The
   * head is the composing logic worker's (one at a time: the last to finish a frame's ticks), the tail logic0's.
   */
  queueOrphan(c) {
    const words = this.words;
    const ring = this.orphans;
    const head = Atomics.load(words, LINK_ORPHAN_HEAD);
    if (((head - Atomics.load(words, LINK_ORPHAN_TAIL)) | 0) >= ring.length) return;
    ring[head & (ring.length - 1)] = c;
    Atomics.store(words, LINK_ORPHAN_HEAD, (head + 1) | 0);
    this.queued[c] = 1;
    this.publishDue = true;
  }

  /**
   * The body-less children, in depth order, for pre-render (which composes them from their parent's drawn pose,
   * parents first), under a seqlock. A kinematic child is drawn at its body's pose.
   */
  publish() {
    this.publishDue = false;
    const words = this.words;
    const out = this.published;
    const list = this.list;
    const kind = this.kind;
    const queued = this.queued;
    const n = this.count;
    const seq = words[LINK_LIST_SEQ];
    Atomics.store(words, LINK_LIST_SEQ, (seq + 1) | 0);
    // N-452: the odd mark before the list on a weakly ordered CPU.
    memoryFence();
    let m = 0;
    for (let k = 0; k < n; k++) {
      const c = list[k];
      if (queued[c] === 0 && kind[k] === CHILD_BODYLESS) out[m++] = c;
    }
    Atomics.store(words, LINK_LIST_COUNT, m);
    Atomics.store(words, LINK_LIST_SEQ, (seq + 2) | 0);
  }
}
