/**
 * The child walk's bench cases (N-711), browser-safe: childComposeMicrobench.mjs runs them in Node, chrome/childCompose.mjs
 * in Chrome (chromeKernel.mjs). One world of root parents and their children in a shared wasm memory, its columns laid
 * as Transform's (`layout`), walked by the JavaScript walk the kernel replaced (tests/reference/childWalk.mjs, on a
 * ChildLinks' list) or by ChildLinks.compose on wasm/childCompose.c (the fixture module, the engine module's twin) through
 * childComposeClient.js connectChildKernel, its list in a childWalk region. One op = one frame: the root parents move (not timed), then the walk (timed).
 *
 * shape: pairs (one child per parent: a turret on its tank), fan (four per parent), chain (chains of four: a child of a
 * child...), mixed (pairs with every eighth child kinematic: the kernel's _mixed walk).
 * order: blocks (the roots' indices first, then the children's, as two entity classes' pools are: child c's parent is c
 * minus the roots' count), interleaved (each root followed by its children: a parent's children right after it).
 * layout: packed (each column right after the one before, as laySchema laid them before E-691: with an entity count that
 * is a multiple of 1024, every float column starts at the same address mod 4 KB, and a store to one aliases a later load
 * of another when the child-to-parent index distance is a multiple of 1024 too), staggered (each column 64 B further
 * along, mod 4 KB, than the one before), engine (E-691: as a scene without physics lays them, by the tree's own layouts:
 * Transform's block, its pose and RigidBody's block, so a tree's layout is what the walk times).
 * turning: every child's localRotation changes every frame (its cos and sin computed again), else the cached ones.
 * still (E-698): the root parents keep their first pose (every frame after the first composes the same children), else
 * they move every frame.
 * The walk marks for logic's capture (Transform._poseMoved and _poseTurned, E-692/E-699: the link region's with the
 * engine layout, two columns after the others without): they are cleared before every frame, as the capture clears
 * them, and the children marked after the last frame are counted (marked).
 */
import { mulberry32 } from './benchMath.js';
import { ChildLinks } from '../../src/core/childLinks.js';
import {
  LINK_ORPHAN_CAP, LINK_VERSION, LINK_WORDS, TRANSFORM_COLUMNS, bindLinkRegion, linkRegionLayout,
} from '../../src/components/transformLayout.js';
import { RIGID_BODY_COLUMNS } from '../../src/components/rigidBodyLayout.js';
import { createWeedPosePayload } from '../../src/box2d/box2dHotFields.js';
import { laySchema, schemaEntry } from '../../src/util/schemaLayout.js';
import { layoutRegions } from '../../src/util/wasmMemoryMap.js';
import { childWalkBytes, childWalkViews } from '../../src/core/childWalkLayout.js';
import { connectChildKernel } from '../../src/core/childComposeClient.js';
import { composeReference, walkAsShipped, walkInFloats } from '../reference/childWalk.mjs';

const NONE = 0xffff;
const TWO_PI = 6.283185307179586;

/** The parents and children of a shape in an order: parentOf[e] (-1 for a root), the roots' and the children's ids. */
export function treeShape(shape, children, order = 'blocks') {
  const perRoot = shape === 'fan' || shape === 'chain' ? 4 : 1;
  const roots = Math.ceil(children / perRoot);
  const total = roots + children;
  const parentOf = new Int32Array(total).fill(-1);
  const rootIds = new Int32Array(roots);
  const childIds = new Int32Array(children);
  const kinematic = new Uint8Array(total);
  for (let r = 0; r < roots; r++) rootIds[r] = order === 'interleaved' ? r * (perRoot + 1) : r;
  for (let k = 0; k < children; k++) {
    const r = Math.floor(k / perRoot);
    const c = order === 'interleaved' ? rootIds[r] + 1 + (k % perRoot) : roots + k;
    childIds[k] = c;
    // chain: the first of each four follows its root, each next one the one before it.
    parentOf[c] = shape === 'chain' && k % 4 !== 0 ? childIds[k - 1] : rootIds[r];
    if (shape === 'mixed' && k % 8 === 7) kinematic[c] = 1;
  }
  return { roots, children, total, parentOf, rootIds, childIds, kinematic };
}

/**
 * E-691: the world as a scene without physics lays it, by the engine's layouts: Transform's block (its columns by
 * laySchema, its link region after them: life, parentLife), Transform's pose (createWeedPosePayload's channels: x, y,
 * rotation, rotC, rotS) and RigidBody's block, three regions of layoutRegions in the render-queue memory's order, from
 * the line at or after `at`.
 */
function engineWorldIn(memory, at, total) {
  const buffer = memory.buffer;
  const columnBytes = laySchema(TRANSFORM_COLUMNS, schemaEntry, total, 0, null, null);
  const probe = createWeedPosePayload(total, buffer, 0).channelOffsets;
  const map = layoutRegions([
    { name: 'transform', owner: 'bench', bytes: ((columnBytes + 7) & ~7) + linkRegionLayout(total).bytes },
    { name: 'transformPose', owner: 'bench', bytes: (Math.max(...probe) + total) * 4 },
    { name: 'rigidBody', owner: 'bench', bytes: laySchema(RIGID_BODY_COLUMNS, schemaEntry, total, 0, null, null) },
  ]);
  const base = (at + 63) & ~63;
  const transformByte = base + map.regions.transform.byte;
  const t = {};
  laySchema(TRANSFORM_COLUMNS, schemaEntry, total, transformByte, buffer, (name, view) => { t[name] = view; });
  const links = bindLinkRegion(buffer, total, transformByte, columnBytes);
  const off = createWeedPosePayload(total, buffer, base + map.regions.transformPose.byte).channelOffsets;
  const channel = (c) => new Float32Array(buffer, off[c] << 2, total);
  const rb = {};
  laySchema(RIGID_BODY_COLUMNS, schemaEntry, total, base + map.regions.rigidBody.byte, buffer, (name, view) => { rb[name] = view; });
  return {
    parent: t.parent,
    active: t.active,
    life: links.life,
    parentLife: links.parentLife,
    x: channel(0),
    y: channel(1),
    rotation: channel(2),
    rotC: channel(3),
    rotS: channel(4),
    localX: t.localX,
    localY: t.localY,
    localRot: t.localRotation,
    z: t.z,
    localZ: t.localZ,
    rbActive: rb.active,
    rbKinematic: rb.kinematic,
    moved: links.moved,
    turned: links.turned,
    end: base + map.bytes,
  };
}

/** One world's columns in `memory` from byte `at`, laid out by `layout`: Transform's, as the walk reads and writes them. */
function worldIn(memory, at, total, layout) {
  if (layout === 'engine') return engineWorldIn(memory, at, total);
  const buffer = memory.buffer;
  let next = at;
  let column = 0;
  const take = (Ctor, length) => {
    next = (next + 7) & ~7;
    if (layout === 'staggered') {
      next = (next + 63) & ~63;
      next += (((column * 64) & 4095) - (next & 4095) + 4096) & 4095;
    }
    column++;
    const view = new Ctor(buffer, next, length);
    next += view.byteLength;
    return view;
  };
  const w = {
    parent: take(Uint16Array, total),
    active: take(Uint8Array, total),
    life: take(Int32Array, total),
    parentLife: take(Int32Array, total),
    x: take(Float32Array, total),
    y: take(Float32Array, total),
    rotation: take(Float32Array, total),
    rotC: take(Float32Array, total),
    rotS: take(Float32Array, total),
    localX: take(Float32Array, total),
    localY: take(Float32Array, total),
    localRot: take(Float32Array, total),
    z: take(Float32Array, total),
    localZ: take(Float32Array, total),
    rbActive: take(Uint8Array, total),
    rbKinematic: take(Uint8Array, total),
    // E-698: after the others, so their layout is the one the earlier records timed.
    moved: take(Uint8Array, total),
    turned: take(Uint8Array, total),
    end: 0,
  };
  w.end = next;
  return w;
}

/** The same world in `w`'s columns, from one seed. */
function fill(w, tree, seed) {
  const rand = mulberry32(seed);
  for (let e = 0; e < tree.total; e++) {
    const p = tree.parentOf[e];
    w.parent[e] = p < 0 ? NONE : p;
    w.active[e] = 1;
    w.life[e] = 1;
    w.parentLife[e] = 1;
    w.localX[e] = p < 0 ? 0 : 4 + rand() * 20;
    w.localY[e] = p < 0 ? 0 : rand() * 8 - 4;
    w.localRot[e] = p < 0 ? 0 : rand() * 2 - 1;
    w.localZ[e] = p < 0 ? 0 : 1;
    w.rbActive[e] = tree.kinematic[e];
    w.rbKinematic[e] = tree.kinematic[e];
  }
}

/**
 * Frame f's pose of the root parents (frame 0's with `still`; and with `turning`, every child's localRotation), the
 * marks cleared, as logic's capture clears them. Not timed.
 */
function moveRoots(w, tree, f, turning, still = false) {
  w.moved.fill(0);
  w.turned.fill(0);
  if (still) f = 0;
  const ids = tree.rootIds;
  for (let r = 0; r < ids.length; r++) {
    const e = ids[r];
    const a = (f * 0.013 + r * 0.7) % TWO_PI;
    w.x[e] = 100 + r + f * 0.5;
    w.y[e] = 200 + f * 0.25;
    w.rotation[e] = a > Math.PI ? a - TWO_PI : a;
    w.rotC[e] = Math.cos(a);
    w.rotS[e] = Math.sin(a);
  }
  if (!turning) return;
  const kids = tree.childIds;
  for (let k = 0; k < kids.length; k++) w.localRot[kids[k]] = ((f * 0.021 + kids[k] * 0.003) % 2) - 1;
}

/** A ChildLinks bound to `w`'s columns, as logic binds Transform's. */
function linksOn(w, total) {
  const words = new Int32Array(new SharedArrayBuffer(LINK_WORDS * 4));
  words[LINK_VERSION] = 1;
  const links = new ChildLinks();
  links.bind({
    words,
    parent: w.parent,
    none: NONE,
    localX: w.localX,
    localY: w.localY,
    localRotation: w.localRot,
    z: w.z,
    localZ: w.localZ,
    parentLife: w.parentLife,
    life: w.life,
    list: new Int32Array(total),
    orphans: new Int32Array(LINK_ORPHAN_CAP),
    entityCount: total,
  });
  links.bindPose(w.x, w.y, w.rotation, w.rotC, w.rotS, w.active, w.moved, w.turned);
  links.bindBodies(w.rbActive, new Uint8Array(total), new Uint8Array(total), w.rbKinematic);
  links.refresh();
  return links;
}

/** A JavaScript walk on a ChildLinks' list (its compose): the one the kernel replaced, or the kernel's arithmetic. */
function jsWalker(w, total, walk = walkAsShipped) {
  const links = linksOn(w, total);
  return { links, count: links.count, compose: () => composeReference(links, walk) };
}

/** The kernel on `w`, as logic binds it: a ChildLinks on the same columns, its list in a childWalk region after w's. */
async function wasmWalker(memory, wasmBytes, w, total) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, { env: { memory } });
  const e = instance.exports;
  const regionByte = (w.end + 63) & ~63;
  if (regionByte + childWalkBytes(total) > memory.buffer.byteLength) throw new Error('the bench memory is too small');
  const kernel = {
    buffer: memory.buffer,
    walk16: e.compose_children,
    walkMixed16: e.compose_children_mixed,
    walk32: e.compose_children_u32,
    walkMixed32: e.compose_children_mixed_u32,
    region: childWalkViews(memory.buffer, regionByte, total),
  };
  const links = linksOn(w, total);
  if (!connectChildKernel(links, kernel)) throw new Error('a column is not in the kernel\'s memory');
  links.refresh();
  return links;
}

/** A memory big enough for two worlds of `total` and a region, whatever the layout (engine: RigidBody's whole block). */
function benchMemory(total) {
  const bytes = 2 * (total * 256 + 64 * 4096) + childWalkBytes(total) + 65536;
  const pages = Math.ceil(bytes / 65536) + 1;
  return new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
}

export function checksumOf(w, tree) {
  let h = 0x811c9dc5;
  const bits = new Uint32Array(1);
  const f = new Float32Array(bits.buffer);
  for (const c of tree.childIds) {
    for (const col of [w.x, w.y, w.rotation, w.rotC, w.rotS, w.z]) {
      f[0] = col[c];
      h = Math.imul(h ^ bits[0], 0x01000193) >>> 0;
    }
  }
  return h;
}

/** E-698: the children marked (moved or turned) since the marks were last cleared. */
export function markedOf(w, tree) {
  let marked = 0;
  for (const c of tree.childIds) if ((w.moved[c] | w.turned[c]) !== 0) marked++;
  return marked;
}

/** The kernel and its arithmetic in JavaScript (walkInFloats) on two copies of one world, every pose compared: the worst
 * gap in f32 ulps (0: the same bits), and where. */
export async function checkWalks(wasmBytes, {
  shape = 'pairs', children = 4096, order = 'blocks', layout = 'packed', frames = 200, turning = false, still = false,
} = {}) {
  const tree = treeShape(shape, children, order);
  const memory = benchMemory(tree.total);
  const a = worldIn(memory, 1024, tree.total, layout);
  const b = worldIn(memory, a.end, tree.total, layout);
  fill(a, tree, 7);
  fill(b, tree, 7);
  const js = jsWalker(a, tree.total, walkInFloats);
  const wasm = await wasmWalker(memory, wasmBytes, b, tree.total);
  let worstUlp = 0;
  let where = '';
  const ia = new Int32Array(1);
  const fa = new Float32Array(ia.buffer);
  const ulpBetween = (u, v) => {
    fa[0] = u;
    const iu = ia[0];
    fa[0] = v;
    return Math.abs(iu - ia[0]);
  };
  for (let f = 0; f < frames; f++) {
    moveRoots(a, tree, f, turning, still);
    moveRoots(b, tree, f, turning, still);
    js.compose();
    wasm.compose();
    for (const c of tree.childIds) {
      for (const name of ['x', 'y', 'rotation', 'rotC', 'rotS', 'z']) {
        const d = ulpBetween(a[name][c], b[name][c]);
        if (d > worstUlp) {
          worstUlp = d;
          where = `frame ${f}, child ${c}, ${name}: ${a[name][c]} (JavaScript) against ${b[name][c]} (wasm)`;
        }
      }
    }
  }
  return { worstUlp, where, checksumJs: checksumOf(a, tree), checksumWasm: checksumOf(b, tree), entries: js.count };
}

/**
 * The walks of `sides` ('js', 'wasm'), each on a world of its own in one memory, their reps taken in turn (A B A B), so
 * both see the same machine: per side the median µs a frame, ns a child, every rep's µs and the checksum.
 */
export async function benchWalks(wasmBytes, {
  shape = 'pairs', children = 4096, order = 'blocks', layout = 'packed', frames = 4000, reps = 7, turning = false,
  still = false, sides = ['js', 'wasm'],
} = {}) {
  const tree = treeShape(shape, children, order);
  const walkers = [];
  for (const side of sides) {
    const memory = benchMemory(tree.total);
    const w = worldIn(memory, 1024, tree.total, layout);
    fill(w, tree, 7);
    const walker = side === 'wasm' ? await wasmWalker(memory, wasmBytes, w, tree.total) : jsWalker(w, tree.total);
    // Warm up: the walk's optimized code (and the kernel's tier-up).
    for (let f = 0; f < 2000; f++) {
      moveRoots(w, tree, f, turning, still);
      walker.compose();
    }
    walkers.push({ side, w, walker, perRep: [] });
  }
  for (let r = 0; r < reps; r++) {
    for (const s of walkers) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        moveRoots(s.w, tree, f, turning, still);
        const t0 = performance.now();
        s.walker.compose();
        ms += performance.now() - t0;
      }
      s.perRep.push((ms / frames) * 1000);
    }
  }
  const out = { shape, children: tree.children, order, layout, turning, still, frames, reps };
  for (const s of walkers) {
    const sorted = s.perRep.slice().sort((p, q) => p - q);
    const us = sorted[sorted.length >> 1];
    out[s.side] = {
      usPerFrame: us, nsPerChild: (us * 1000) / tree.children, perRep: s.perRep, checksum: checksumOf(s.w, tree),
      marked: markedOf(s.w, tree),
    };
  }
  return out;
}
