/**
 * Kernel: logic's walk of the entity trees (N-711), both as shipped: ChildLinks.compose in JavaScript (src/core/childLinks.js
 * walk, or walkMixed with a kinematic child in the list), and on wasm/childCompose.c (tests/fixtures/wasm/childCompose.wasm,
 * the engine module's twin) through childComposeClient.js connectChildKernel, its list in a childWalk region, on a copy of
 * the same world in a shared wasm memory. One op = one frame: the root parents move (not timed), then the
 * walk (timed). Checksum: FNV-1a over every child's x, y, rotation, rotC, rotS and z after the last frame.
 *
 *   node tests/bench/childComposeMicrobench.mjs [--shape pairs|fan|chain|mixed] [--children 4096] [--turning]
 *     [--wasm] [--frames 4000] [--reps 7] [--check] [--output path]
 *
 * pairs: one child per parent (a turret on its tank). fan: four per parent. chain: chains of four (a child of a child...).
 * mixed: pairs with every eighth child kinematic (walkMixed and compose_children_mixed). --turning: every child's
 * localRotation changes every frame (its cos and sin computed again), else it stays and they are the cached ones.
 * --check: runs both walks on two copies and compares every pose (1 f32 ulp allowed: Math.cos against musl's cos).
 */
import { readFileSync } from 'node:fs';
import { isCli, mulberry32, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { ChildLinks } from '../../src/core/childLinks.js';
import { LINK_ORPHAN_CAP, LINK_VERSION, LINK_WORDS } from '../../src/components/transformLayout.js';
import { childWalkBytes, childWalkViews } from '../../src/core/childWalkLayout.js';
import { connectChildKernel } from '../../src/core/childComposeClient.js';

const KERNEL_URL = new URL('../fixtures/wasm/childCompose.wasm', import.meta.url);
const NONE = 0xffff;

/** The parents and children of a shape: parentOf[c] for each child, the roots first. */
export function treeShape(shape, children) {
  const perRoot = shape === 'fan' || shape === 'chain' ? 4 : 1;
  const roots = Math.ceil(children / perRoot);
  const total = roots + children;
  const parentOf = new Int32Array(total).fill(-1);
  for (let k = 0; k < children; k++) {
    const c = roots + k;
    const root = Math.floor(k / perRoot);
    // chain: the first of each four follows its root, each next one the one before it.
    parentOf[c] = shape === 'chain' && k % 4 !== 0 ? c - 1 : root;
  }
  const kinematic = new Uint8Array(total);
  if (shape === 'mixed') for (let k = 7; k < children; k += 8) kinematic[roots + k] = 1;
  return { roots, total, parentOf, kinematic };
}

/** One world's columns in `memory` from byte `at`: Transform's, as the walk reads and writes them. */
function worldIn(memory, at, total) {
  const buffer = memory.buffer;
  let next = at;
  const take = (Ctor, length) => {
    next = (next + 7) & ~7;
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

/** Frame f's pose of the root parents (and with `turning`, every child's localRotation). Not timed. */
function moveRoots(w, tree, f, turning) {
  const roots = tree.roots;
  for (let r = 0; r < roots; r++) {
    const a = (f * 0.013 + r * 0.7) % 6.283185307179586;
    w.x[r] = 100 + r + f * 0.5;
    w.y[r] = 200 + f * 0.25;
    w.rotation[r] = a > Math.PI ? a - 6.283185307179586 : a;
    w.rotC[r] = Math.cos(a);
    w.rotS[r] = Math.sin(a);
  }
  if (turning) for (let c = roots; c < tree.total; c++) w.localRot[c] = ((f * 0.021 + c * 0.003) % 2) - 1;
}

/** The JavaScript: a ChildLinks bound to `w`'s columns, as logic binds Transform's. */
function jsWalker(w, total) {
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
  links.bindPose(w.x, w.y, w.rotation, w.rotC, w.rotS, w.active);
  links.bindBodies(w.rbActive, new Uint8Array(total), new Uint8Array(total), w.rbKinematic);
  links.refresh();
  return links;
}

/** The kernel on `w`, as logic binds it: a ChildLinks on the same columns, its list in a childWalk region after w's. */
async function wasmWalker(memory, w, total) {
  const { instance } = await WebAssembly.instantiate(readFileSync(KERNEL_URL), { env: { memory } });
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
  const links = jsWalker(w, total);
  if (!connectChildKernel(links, kernel)) throw new Error('a column is not in the kernel\'s memory');
  links.refresh();
  return links;
}

function checksumOf(w, tree) {
  let h = 0x811c9dc5;
  const bits = new Uint32Array(1);
  const f = new Float32Array(bits.buffer);
  for (let c = tree.roots; c < tree.total; c++) {
    for (const col of [w.x, w.y, w.rotation, w.rotC, w.rotS, w.z]) {
      f[0] = col[c];
      h = Math.imul(h ^ bits[0], 0x01000193) >>> 0;
    }
  }
  return h;
}

/** The two walks on two copies of one world, every pose compared. */
async function check(tree, frames, turning) {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 32768, shared: true });
  const a = worldIn(memory, 1024, tree.total);
  const b = worldIn(memory, a.end, tree.total);
  fill(a, tree, 7);
  fill(b, tree, 7);
  const js = jsWalker(a, tree.total);
  const wasm = await wasmWalker(memory, b, tree.total);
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
    moveRoots(a, tree, f, turning);
    moveRoots(b, tree, f, turning);
    js.compose();
    wasm.compose();
    for (let c = tree.roots; c < tree.total; c++) {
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

async function bench(tree, frames, reps, turning, useWasm) {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 32768, shared: true });
  const w = worldIn(memory, 1024, tree.total);
  fill(w, tree, 7);
  const walker = useWasm ? await wasmWalker(memory, w, tree.total) : jsWalker(w, tree.total);
  // Warm up: normal compiles of the walk (and of the kernel's tier-up).
  for (let f = 0; f < 2000; f++) {
    moveRoots(w, tree, f, turning);
    walker.compose();
  }
  const perRep = [];
  for (let r = 0; r < reps; r++) {
    let ms = 0;
    for (let f = 0; f < frames; f++) {
      moveRoots(w, tree, f, turning);
      const t0 = performance.now();
      walker.compose();
      ms += performance.now() - t0;
    }
    perRep.push((ms / frames) * 1000);
  }
  perRep.sort((p, q) => p - q);
  return { usPerFrame: perRep[perRep.length >> 1], perRep, checksum: checksumOf(w, tree) };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const shape = args.shape ?? 'pairs';
  const tree = treeShape(shape, args.children ?? 4096);
  const turning = Boolean(args.turning);
  const label = `${shape}, ${tree.total - tree.roots} children, localRotation ${turning ? 'turning' : 'fixed'}`;
  if (args.check) {
    const r = await check(tree, args.frames ?? 200, turning);
    console.log(`${label}: ${r.entries} entries, worst ${r.worstUlp} f32 ulp${r.where ? ` (${r.where})` : ''}`);
    console.log(`checksum ${r.checksumJs} (JavaScript)  ${r.checksumWasm} (wasm)`);
    if (r.worstUlp > 1) process.exitCode = 1;
  } else {
    const r = await bench(tree, args.frames ?? 4000, args.reps ?? 7, turning, Boolean(args.wasm));
    console.log(`${label} (${args.wasm ? 'wasm' : 'JavaScript'}): ${r.usPerFrame.toFixed(2)} us a frame  checksum ${r.checksum}`);
    if (args.output) {
      writeReport(args.output, { kernel: 'childCompose', shape, turning, wasm: Boolean(args.wasm), children: tree.total - tree.roots, usPerFrame: r.usPerFrame, perRep: r.perRep, checksum: r.checksum });
    }
  }
}
