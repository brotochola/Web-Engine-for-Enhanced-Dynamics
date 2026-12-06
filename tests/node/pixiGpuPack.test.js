import test from 'node:test';
import assert from 'node:assert/strict';

import { InstancedSpriteBatch, INSTANCED_SPRITE_FLOATS, BATCH_SPACE } from '../../src/render/instancedSpriteBatch.js';
import { bindGpuPack, packInstancedRowsWasm } from '../../src/render/gpuPackClient.js';
import { makePackContext } from '../../src/render/gpuQueueLayout.js';
import { packInstancedRows } from '../reference/gpuPackJs.mjs';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// W9d. The plain rows' kernel (gpuPack.wasm's pack_sprites*), from a pack call's setup (makePackContext, as pre-render's
// packs make it), into rows of the render-queue memory: the rows must be the bits the JS pack
// (tests/reference/gpuPackJs.mjs) writes, a type filter's through the kernel's general entry. DX-ONEPATH step 3: no
// sprite batch packs plain rows any more (Pixi's plain upload went; a plain batch commits rows), so the kernel is driven
// here as pre-render drives it.

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();

const N = 2000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function setup(seed) {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 15) & ~15;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const rng = mulberry32(seed);
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.scaleX[i] = rng() * 3;
    q.scaleY[i] = rng() * 3;
    q.rotC[i] = rng() * 2 - 1;
    q.rotS[i] = rng() * 2 - 1;
    q.alpha[i] = rng();
    q.tint[i] = (rng() * 0xffffff) >>> 0;
    q.textureId[i] = (rng() * 400) | 0;
    q.anchorX[i] = rng();
    q.anchorY[i] = rng();
    q.tileMulX[i] = rng() < 0.5 ? 0 : rng() * 4;
    q.tileMulY[i] = rng() < 0.5 ? 0 : rng() * 4;
    q.tileOffsetU[i] = (rng() * 65535) | 0;
    q.tileOffsetV[i] = (rng() * 65535) | 0;
    q.type[i] = rng() < 0.1 ? 3 : 0;
  }
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const tableByte = (top = (top + 15) & ~15);
  top += 4 * 18 * 4;
  const indexByte = (top = (top + 15) & ~15);
  top += N * 4;
  const particlesByte = top;
  top += 16;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  let kernelCalls = 0;
  let generalCalls = 0;
  const sprites = pack.sprites;
  pack.sprites = (...a) => {
    kernelCalls++;
    return sprites(...a);
  };
  const general = pack.spritesGeneral;
  pack.spritesGeneral = (...a) => {
    generalCalls++;
    return general(...a);
  };
  const order = Uint32Array.from({ length: N }, (_, i) => i).sort(() => rng() - 0.5);
  return { q, rows, pack, order, calls: () => kernelCalls, generalCalls: () => generalCalls };
}

/** The kernel's rows (into the shared rows) and the JS pack's (into rows of its own) for one call's options. */
function pack(s, opts) {
  const ctx = makePackContext(s.q, opts, N, {});
  const n = packInstancedRowsWasm(s.pack, s.q, ctx, s.rows, INSTANCED_SPRITE_FLOATS, N, false);
  const ref = new Float32Array(N * INSTANCED_SPRITE_FLOATS);
  const want = packInstancedRows(s.q, makePackContext(s.q, { ...opts }, N, {}), ref, new Uint32Array(ref.buffer),
    INSTANCED_SPRITE_FLOATS, N, false);
  return { n, want, ref };
}

function sameRows(rows, ref, n, label) {
  const wa = new Uint32Array(rows.buffer, rows.byteOffset, n * INSTANCED_SPRITE_FLOATS);
  const wb = new Uint32Array(ref.buffer, ref.byteOffset, n * INSTANCED_SPRITE_FLOATS);
  for (let k = 0; k < wa.length; k++) {
    if (wa[k] !== wb[k]) assert.fail(`${label}: word ${k} (row ${(k / INSTANCED_SPRITE_FLOATS) | 0}) ${wa[k]} vs ${wb[k]}`);
  }
}

test('a painter-ordered world pack goes through the kernel, with the JS rows', async () => {
  const s = await setup(5);
  const { n, want, ref } = pack(s, { space: BATCH_SPACE.WORLD, type: s.q.type, indices: s.order, indexCount: N, depthDenom: N });
  assert.equal(n, want);
  assert.ok(s.calls() > 0, 'the kernel packed it');
  sameRows(s.rows, ref, n, 'indexed');
});

test('a type-filtered pack goes through the kernel\'s general entry, with the JS rows', async () => {
  const s = await setup(6);
  const { n, want, ref } = pack(s, { space: BATCH_SPACE.WORLD, type: s.q.type, excludeType0: 3, depthDenom: N });
  assert.equal(n, want);
  assert.equal(s.calls(), 0, 'not the plain entry');
  assert.equal(s.generalCalls(), 1, 'the general entry packed it');
  sameRows(s.rows, ref, n, 'filtered');
});

test('a caster batch keeps its own rows, and a plain batch packs no frame: it commits rows', async () => {
  const s = await setup(7);
  const casters = new InstancedSpriteBatch({ capacity: N, label: 'c', useWebGpu: false, shaders, shadowCast: true, data: s.rows, gpuPack: s.pack });
  assert.notEqual(casters.data, s.rows);
  assert.equal(casters._gpuPack, null);
  assert.throws(() => casters.upload(s.q, { space: BATCH_SPACE.WORLD, depthDenom: N }), /commits rows \(commitInstances\)/);
  for (const b of casters._buffers) b.update = () => {};
  assert.equal(casters.commitInstances(3), 3, 'its rows, written into data, drawn');
  assert.equal(casters.mesh.geometry.instanceCount, 3);
});

test('N-102: a pack whose options leave out the type filter packs every row, as the documented -1 says', async () => {
  const s = await setup(11);
  const opts = { space: BATCH_SPACE.WORLD, type: s.q.type, depthDenom: N };
  assert.ok(s.q.type.some((t) => t !== 0), 'the queue has rows of other types');
  assert.equal(pack(s, opts).n, N, 'not only the type 0 rows');
  assert.equal(pack(s, { ...opts, includeType: 0 }).n, s.q.type.filter((t) => t === 0).length, 'an include filter still filters');
});
