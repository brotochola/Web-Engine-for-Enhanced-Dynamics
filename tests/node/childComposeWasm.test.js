// N-711: logic's walk of the entity trees in WebAssembly (wasm/childCompose.c through childComposeClient.js), the only
// one, against its arithmetic in JavaScript (tests/reference/childWalk.mjs walkInFloats), on two copies of one world: the
// same poses to the bit, the same orphans queued, the same children left alone, whichever of its paths (four entries in
// SIMD, one at a time) takes a child. And two logic workers on the one list in the
// childWalk region: the one that did not build it takes it as it is, and builds it again when the links change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ChildLinks } from '../../src/core/childLinks.js';
import { childWalkBytes, childWalkViews, WALK_BUILT } from '../../src/core/childWalkLayout.js';
import { connectChildKernel } from '../../src/core/childComposeClient.js';
import { LINK_ORPHAN_CAP, LINK_ORPHAN_HEAD, LINK_VERSION, LINK_WORDS } from '../../src/components/transformLayout.js';
import { composeReference, sincosInFloats } from '../reference/childWalk.mjs';

const KERNEL = readFileSync(new URL('../fixtures/wasm/childCompose.wasm', import.meta.url));
const COLUMNS = ['x', 'y', 'rotation', 'rotC', 'rotS', 'z'];

/** A world of `n` slots in `memory` from byte `at`: Transform's columns and link words, as logic binds them. */
function world(memory, at, n, wide) {
  const buffer = memory.buffer;
  let next = at;
  const take = (Ctor, length) => {
    next = (next + 63) & ~63;
    const view = new Ctor(buffer, next, length);
    next += view.byteLength;
    return view;
  };
  const Ids = wide ? Uint32Array : Uint16Array;
  const w = {
    none: wide ? 0xffffffff : 0xffff,
    words: take(Int32Array, LINK_WORDS),
    orphans: take(Int32Array, LINK_ORPHAN_CAP),
    published: take(Int32Array, n),
    parent: take(Ids, n),
    active: take(Uint8Array, n),
    life: take(Int32Array, n),
    parentLife: take(Int32Array, n),
    x: take(Float32Array, n),
    y: take(Float32Array, n),
    rotation: take(Float32Array, n),
    rotC: take(Float32Array, n),
    rotS: take(Float32Array, n),
    localX: take(Float32Array, n),
    localY: take(Float32Array, n),
    localRot: take(Float32Array, n),
    z: take(Float32Array, n),
    localZ: take(Float32Array, n),
    rbActive: take(Uint8Array, n),
    rbKinematic: take(Uint8Array, n),
    end: 0,
  };
  w.parent.fill(w.none);
  w.active.fill(1);
  w.life.fill(1);
  w.rotC.fill(1);
  w.end = next;
  return w;
}

/** child c follows p, with its local pose. */
function link(w, c, p, lx, ly, lr, lz = 1) {
  w.parent[c] = p;
  w.parentLife[c] = w.life[p];
  w.localX[c] = lx;
  w.localY[c] = ly;
  w.localRot[c] = lr;
  w.localZ[c] = lz;
  w.words[LINK_VERSION]++;
}

function linksOn(w, n) {
  const links = new ChildLinks();
  links.bind({
    words: w.words,
    parent: w.parent,
    none: w.none,
    localX: w.localX,
    localY: w.localY,
    localRotation: w.localRot,
    z: w.z,
    localZ: w.localZ,
    parentLife: w.parentLife,
    life: w.life,
    list: w.published,
    orphans: w.orphans,
    entityCount: n,
  });
  links.bindPose(w.x, w.y, w.rotation, w.rotC, w.rotS, w.active);
  links.bindBodies(w.rbActive, new Uint8Array(n), new Uint8Array(n), w.rbKinematic);
  return links;
}

/** Two copies of one world (the reference's and the kernel's), the kernel's ChildLinks on the region. */
async function pair(n, { wide = false, build }) {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
  const a = world(memory, 64, n, wide);
  const b = world(memory, a.end, n, wide);
  const regionByte = (b.end + 63) & ~63;
  assert.ok(regionByte + childWalkBytes(n) <= memory.buffer.byteLength);
  const { instance } = await WebAssembly.instantiate(KERNEL, { env: { memory } });
  const e = instance.exports;
  const kernel = {
    buffer: memory.buffer,
    walk16: e.compose_children,
    walkMixed16: e.compose_children_mixed,
    walk32: e.compose_children_u32,
    walkMixed32: e.compose_children_mixed_u32,
    region: childWalkViews(memory.buffer, regionByte, n),
  };
  build(a);
  build(b);
  const js = linksOn(a, n);
  const wasm = linksOn(b, n);
  assert.equal(connectChildKernel(wasm, kernel), true, 'every column in the kernel\'s memory');
  return { a, b, js, wasm, kernel, memory };
}

/** Both composed `frames` times, the roots moved and turned each frame by `move`; every pose compared bitwise. */
function composeBoth(p, frames, move = null) {
  for (let f = 0; f < frames; f++) {
    if (move) {
      move(p.a, f);
      move(p.b, f);
    }
    composeReference(p.js);
    p.wasm.compose();
    sameBits(p.b, p.a, `frame ${f}`);
  }
}

/** Every pose column of b the bits of a's (two NaNs alike: their payloads are V8's and wasm's own). */
function sameBits(b, a, where) {
  const bits = new Uint32Array(2);
  const f32 = new Float32Array(bits.buffer);
  for (const name of COLUMNS) {
    for (let i = 0; i < a[name].length; i++) {
      const u = a[name][i];
      const v = b[name][i];
      if (Number.isNaN(u) && Number.isNaN(v)) continue;
      f32[0] = u;
      f32[1] = v;
      assert.equal(bits[1], bits[0], `${name}[${i}], ${where}: ${v} (wasm) against ${u} (reference)`);
    }
  }
}

function turnRoots(w, f, roots) {
  for (const r of roots) {
    const angle = f * 0.37 + r;
    w.x[r] = 100 + f * 3.25 + r;
    w.y[r] = 50 - f * 1.5;
    w.rotation[r] = Math.atan2(Math.sin(angle), Math.cos(angle));
    w.rotC[r] = Math.cos(angle);
    w.rotS[r] = Math.sin(angle);
    w.z[r] = r * 0.5;
  }
}

test('the kernel poses pairs, fans and chains as the reference walk does, to the bit', async () => {
  const p = await pair(40, {
    build(w) {
      // 0..3 roots; 4..7 one child each (pairs); 8..15 four on root 0 (a fan); 16..19 a chain under root 1.
      for (let k = 0; k < 4; k++) link(w, 4 + k, k, 12 + k, -3, 0.25 * k);
      for (let k = 0; k < 8; k++) link(w, 8 + k, 0, 20, k * 2, -0.5 + k * 0.1);
      link(w, 16, 1, 8, 0, 0.3);
      for (let k = 17; k < 20; k++) link(w, k, k - 1, 6, 1, 0.2 * k);
    },
  });
  composeBoth(p, 6, (w, f) => turnRoots(w, f, [0, 1, 2, 3]));
  // localRotations that turn every frame: each entry's cos and sin made again.
  composeBoth(p, 6, (w, f) => {
    turnRoots(w, f, [0, 1, 2, 3]);
    for (let c = 4; c < 20; c++) w.localRot[c] = Math.fround(f * 0.11 - c * 0.07);
  });
});

test("the cos and sin kept per entry are floats: a child turns by its parent's turn and them", async () => {
  const p = await pair(8, {
    build(w) {
      link(w, 4, 0, 10, 0, 0.3);
      link(w, 5, 1, 10, 0, -2.2);
    },
  });
  turnRoots(p.a, 2, [0, 1]);
  turnRoots(p.b, 2, [0, 1]);
  composeReference(p.js);
  p.wasm.compose();
  const f = Math.fround;
  const cs = new Float32Array(2);
  for (const w of [p.a, p.b]) {
    for (const [c, r] of [[4, 0], [5, 1]]) {
      sincosInFloats(w.localRot[c], cs);
      const lc = cs[0];
      const ls = cs[1];
      assert.ok(Math.abs(lc - Math.cos(w.localRot[c])) < 2e-7 && Math.abs(ls - Math.sin(w.localRot[c])) < 2e-7, 'within an ulp or so');
      assert.equal(w.rotC[c], f(f(w.rotC[r] * lc) - f(w.rotS[r] * ls)), `rotC[${c}]`);
      assert.equal(w.rotS[c], f(f(w.rotS[r] * lc) + f(w.rotC[r] * ls)), `rotS[${c}]`);
    }
  }
  assert.equal(p.kernel.region.cos.BYTES_PER_ELEMENT, 4);
  assert.equal(childWalkBytes(4096) - childWalkBytes(0), 4096 * 18, '18 B an entity: cos, sin, list, turn, kind, queued');
});

test('a kinematic child gets its height and keeps its pose, as in the reference walk', async () => {
  const p = await pair(16, {
    build(w) {
      for (let k = 0; k < 4; k++) link(w, 4 + k, k, 10, 0, 0.5);
      w.rbActive[5] = 1;
      w.rbKinematic[5] = 1;
      w.x[5] = 777;
    },
  });
  composeBoth(p, 4, (w, f) => turnRoots(w, f, [0, 1, 2, 3]));
  assert.equal(p.wasm.bodied, 1);
  assert.equal(p.b.x[5], 777, 'Box2D\'s');
  assert.notEqual(p.b.z[5], 0, 'its height written');
});

test('an orphan and its subtree are queued once, as the reference walk queues them, and left where they were', async () => {
  const p = await pair(16, {
    build(w) {
      link(w, 4, 0, 10, 0, 0);
      link(w, 5, 4, 10, 0, 0); // under the orphan-to-be
      link(w, 6, 5, 10, 0, 0);
      link(w, 7, 1, 10, 0, 0); // another tree
    },
  });
  composeBoth(p, 2, (w, f) => turnRoots(w, f, [0, 1]));
  // Root 0 despawns: its life moves.
  p.a.life[0]++;
  p.b.life[0]++;
  composeBoth(p, 3, (w, f) => turnRoots(w, f, [0, 1]));
  for (const w of [p.a, p.b]) {
    assert.equal(w.words[LINK_ORPHAN_HEAD], 3, 'the orphan and the two under it, once');
    assert.deepEqual(Array.from(w.orphans.subarray(0, 3)), [4, 5, 6]);
  }
});

test('a localRotation too large for the kernel\'s reduction, and a NaN one, come out as the reference\'s', async () => {
  const p = await pair(8, {
    build(w) {
      link(w, 4, 0, 10, 2, 2 ** 22); // the large reduction: the caller's Math.cos and Math.sin
      link(w, 5, 1, 10, 2, NaN);
      link(w, 6, 4, 5, 0, -(2 ** 25)); // and under it
      link(w, 7, 2, 4, 1, 10000); // past the float sincos (SINCOS_F_MAX): musl's, one entry at a time
    },
  });
  composeBoth(p, 3, (w, f) => turnRoots(w, f, [0, 1]));
  assert.ok(Number.isNaN(p.b.rotC[5]) && Number.isNaN(p.a.rotC[5]), 'NaN, as JavaScript gives it');
  assert.ok(!Number.isNaN(p.b.x[5]), 'its place is its parent\'s turn of its local one');
});

test('with 32-bit entity ids, the kernel walks the u32 parent column', async () => {
  const p = await pair(12, {
    wide: true,
    build(w) {
      for (let k = 0; k < 4; k++) link(w, 4 + k, k, 9, -1, 0.4 * k);
      link(w, 8, 4, 3, 3, 1.1);
    },
  });
  composeBoth(p, 4, (w, f) => turnRoots(w, f, [0, 1, 2, 3]));
});

test('two logic workers on the one list: the one that did not build it takes it, and builds it when a link changes', async () => {
  const p = await pair(16, {
    build(w) {
      for (let k = 0; k < 4; k++) link(w, 4 + k, k, 10, 0, 0.3 * k);
    },
  });
  // A second logic worker's ChildLinks over the same world and region.
  const other = linksOn(p.b, 16);
  assert.equal(connectChildKernel(other, p.kernel), true);
  turnRoots(p.a, 0, [0, 1, 2, 3]);
  turnRoots(p.b, 0, [0, 1, 2, 3]);
  composeReference(p.js);
  p.wasm.compose();
  assert.equal(p.kernel.region.built[WALK_BUILT], p.b.words[LINK_VERSION], 'built here');
  // The other worker composes the next frame: it takes the list.
  turnRoots(p.a, 1, [0, 1, 2, 3]);
  turnRoots(p.b, 1, [0, 1, 2, 3]);
  composeReference(p.js);
  assert.equal(other.refresh(), false, 'taken, not built');
  assert.equal(other.count, 4);
  other.compose();
  sameBits(p.b, p.a, 'the other worker');
  // A link made: the next to compose builds the list again, and the first takes that one.
  link(p.a, 8, 4, 2, 2, 0.1);
  link(p.b, 8, 4, 2, 2, 0.1);
  composeReference(p.js);
  other.compose();
  assert.equal(other.count, 5);
  assert.equal(p.wasm.refresh(), false, 'taken');
  assert.equal(p.wasm.count, 5);
  sameBits(p.b, p.a, 'after the link');
});

/** What console.warn said while `run` ran. */
function warningsOf(run) {
  const said = [];
  const warn = console.warn;
  console.warn = (...a) => said.push(a.join(' '));
  try {
    run();
  } finally {
    console.warn = warn;
  }
  return said;
}

test('a column outside the kernel\'s memory: no walk, said once (logic has no other)', async () => {
  const p = await pair(8, {
    build(w) {
      link(w, 4, 0, 10, 0, 0);
    },
  });
  const x = new Float32Array(8);
  p.wasm.bindPose(x, p.b.y, p.b.rotation, p.b.rotC, p.b.rotS, p.b.active);
  assert.equal(connectChildKernel(p.wasm, p.kernel), false);
  assert.equal(p.wasm.kernelOn, false);
  turnRoots(p.b, 0, [0, 1]);
  x.set(p.b.x);
  const said = warningsOf(() => {
    p.wasm.compose();
    p.wasm.compose();
  });
  assert.equal(said.length, 1, 'once');
  assert.match(said[0], /logic's child walk has no kernel/);
  assert.equal(x[4], p.b.x[4], 'the child not written');
  assert.equal(p.wasm.count, 1, 'its list built all the same (and published: pre-render draws it on its parent)');
  // Its columns back in the kernel's memory: the kernel walks.
  p.wasm.bindPose(p.b.x, p.b.y, p.b.rotation, p.b.rotC, p.b.rotS, p.b.active);
  assert.equal(connectChildKernel(p.wasm, p.kernel), true);
  p.wasm.compose();
  assert.equal(p.b.x[4], p.b.x[0] + 10);
});
