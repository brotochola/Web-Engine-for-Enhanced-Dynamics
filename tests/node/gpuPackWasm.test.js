import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_KEYED_CASTER_FLOATS, frameWordFloat } from '../../src/render/gpuQueueLayout.js';
import { keyedFrameWord } from '../reference/gpuPackJs.mjs';
import { bindGpuPack, packKeyedCastersScanWasm } from '../../src/render/gpuPackClient.js';
import { GPU_PACK_COLUMNS } from '../../src/wasm/kernelTables.js';

// E-76 W9: the kernel reads the queue through a column table the client writes once per set of columns (tableFor), and
// the client declines (-1) a call whose columns or destination are outside the memory. On the keyed caster scan:
// DX-ONEPATH 4b took out the full rows' packs these tests drove before.

const N = 3000;
const KEY_BASE = N;
/** The glow rows' type, which casts no shadow (gpuPack.c casters_keyed_scan). */
const GLOW = 3;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A queue whose columns are views on `memory`, plus the scratch the client needs. */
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
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.scaleX[i] = (rng() < 0.3 ? -1 : 1) * rng() * 3;
    q.textureId[i] = (rng() * 400) | 0;
    q.shadowH[i] = rng() < 0.3 ? 0 : rng() * 2;
    q.shadowOffX[i] = rng() * 10;
    q.shadowOffY[i] = rng() * 10;
    q.type[i] = (rng() * 7) | 0;
    q.key[i] = i;
    // DX-WORLD3D 1c: the caster's height, which its row carries last.
    q.z[i] = rng() < 0.5 ? 0 : rng() * 300;
  }
  const dst = alloc(Float32Array, N * GPU_KEYED_CASTER_FLOATS);
  const tableByte = (top = (top + 15) & ~15);
  top += 4 * GPU_PACK_COLUMNS.length * 4;
  const indexByte = (top = (top + 15) & ~15);
  top += N * 4;
  const resultsByte = top;
  top += 144;
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  return { q, b, dst, rng };
}

/** The keyed caster rows of q's casters (no glow, shadowH above 0): x, y, key, its own frame, the shadow terms, z. */
function casterRows(q) {
  const want = [];
  for (let i = 0; i < N; i++) {
    if (q.type[i] === GLOW || !(q.shadowH[i] > 0)) continue;
    const frame = frameWordFloat(keyedFrameWord((q.textureId[i] + 1) * (q.scaleX[i] < 0 ? -1 : 1), 0));
    want.push([q.x[i], q.y[i], q.key[i], frame, q.shadowH[i], q.shadowOffX[i], q.shadowOffY[i], q.z[i]]);
  }
  return want;
}

function compare(s, label) {
  const { q, b, dst } = s;
  const want = casterRows(q);
  dst.fill(-7);
  const got = packKeyedCastersScanWasm(b, q, N, dst, KEY_BASE, N);
  assert.equal(got, want.length, `${label}: rows`);
  for (let k = 0; k < got; k++) {
    for (let f = 0; f < GPU_KEYED_CASTER_FLOATS; f++) {
      const w = Math.fround(want[k][f]);
      const g = dst[k * GPU_KEYED_CASTER_FLOATS + f];
      if (!Object.is(g, w)) assert.fail(`${label}: row ${k}, float ${f}: ${g} vs ${w}`);
    }
  }
}

test('the kernel declines what it does not pack', async () => {
  const s = await setup(3);
  const { q, b, dst } = s;
  assert.equal(packKeyedCastersScanWasm(b, q, N, new Float32Array(N * GPU_KEYED_CASTER_FLOATS), KEY_BASE, N), -1,
    'dst outside');
  assert.equal(packKeyedCastersScanWasm(b, { ...q, x: new Float32Array(N) }, N, dst, KEY_BASE, N), -1, 'a column outside');
  assert.equal(packKeyedCastersScanWasm(b, { ...q, key: new Uint32Array(N) }, N, dst, KEY_BASE, N), -1, 'the keys outside');
  compare(s, 'the memory\'s own columns');
});

test('one q object pointed at another queue each frame packs that queue', async () => {
  // Pre-render reuses one q object and points its columns at queue A or B each frame.
  const a = await setup(4);
  const b2 = await setup(5);
  // Queue B's columns on queue A's memory, so one binding sees both.
  const buf = a.b.buffer;
  let top = a.b.resultsByte + 144; // past the client's scratch
  const qB = { count: N };
  for (const [name, v] of Object.entries(b2.q)) {
    if (!ArrayBuffer.isView(v)) continue;
    top = (top + 15) & ~15;
    const w = new v.constructor(buf, top, v.length);
    w.set(v);
    top += v.byteLength;
    qB[name] = w;
  }
  const qA = { ...a.q };
  const shared = {};
  for (const [label, src] of [['A', qA], ['B', qB], ['A again', qA]]) {
    Object.assign(shared, src);
    compare({ ...a, q: shared }, `frame on queue ${label}`);
  }
});
