import test from 'node:test';
import assert from 'node:assert/strict';

import { InstancedSpriteBatch, INSTANCED_SPRITE_FLOATS, BATCH_SPACE } from '../../src/render/instancedSpriteBatch.js';
import { bindGpuPack } from '../../src/render/gpuPackClient.js';
import { makePackContext } from '../../src/render/gpuQueueLayout.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// W9d. A caster batch on the render-queue memory keeps rows of its own and packs no frame, and a pack call's setup
// (makePackContext) filters types only when asked. DX-ONEPATH step 3: no sprite batch packs plain rows any more (Pixi's
// plain upload went; a plain batch commits rows); DX-ONEPATH 4b took out the plain rows' kernel these tests drove.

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
  return { q, rows, pack };
}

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

test('N-102: a pack whose options leave out the type filter filters no row, as the documented -1 says', async () => {
  const s = await setup(11);
  const opts = { space: BATCH_SPACE.WORLD, type: s.q.type, depthDenom: N };
  assert.ok(s.q.type.some((t) => t !== 0), 'the queue has rows of other types');
  const all = makePackContext(s.q, opts, N, {});
  assert.equal(all.filterTypes, false, 'not only the type 0 rows');
  assert.equal(all.includeType, -1);
  const only = makePackContext(s.q, { ...opts, includeType: 0 }, N, {});
  assert.equal(only.filterTypes, true, 'an include filter still filters');
  assert.equal(only.hasInclude, true);
  assert.equal(only.includeType, 0);
});
