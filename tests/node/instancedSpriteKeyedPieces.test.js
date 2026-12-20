// DX-GPUANIM phase 6 (docs/internal/GPU_ANIMATION_PLAN.md, steps 2 and 8): a keyed batch drawn by queue row expands a
// piece root's row into its layers' instances (gpuPack.c pack_keyed's pieces form) when pre-render says its buffer's
// pieces column is written (the keyed header's ROOTS), and a frame with such roots is drawn keyed or not at all: a frame
// the batch cannot draw keyed (DX-ONEPATH step 2: with roots or without) keeps the frame before on screen and asks for a
// frame with every row marked (DRAWN 0), its roots still left to the GPU. Checked on a real batch and the real kernel: the row
// words and slots that go to the GPU, the updates, what is drawn and the header.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack,
} from '../../src/render/gpuPackClient.js';
import { ROW_LAYER_SHIFT } from '../../src/render/spriteIndexed.js';
import { ANIM_PIECE, ANIM_RECORD } from '../../src/render/animRecord.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import { spriteGlslVertexRun, spriteRowVertexRun, staticsRow } from '../helpers/spriteRun.mjs';
import { wgslEntry, wgslTexture } from '../helpers/wgslRun.mjs';

const near = (a, b, what) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6), `${what}: ${a} against ${b}`);

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const ENTITIES = 500;
const KEY_NONE = 0xffffffff;

async function setup({ capacity = 64, webgpu = false } = {}) {
  const N = capacity;
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 1024, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
    animStart: alloc(Uint32Array, N), animWord: alloc(Uint32Array, N), pieces: alloc(Uint8Array, N),
  };
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENTITIES,
    keyRows: gpuIndexedStaticRows(ENTITIES + N),
    recordKeys: ENTITIES,
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENTITIES + N) * 12).byteOffset,
    marksByte: alloc(Uint32Array, (N + 31) >>> 5).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  const statics = webgpu
    ? { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} }
    : {
        maxSize: 16384,
        make: (bits, width, height, label) => new TextureSource({ width, height, label }),
        upload() {},
        scatter() {},
      };
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'pieces', useWebGpu: webgpu,
    shaders: webgpu ? { sprite: readEngineShader('instancedSprite.wgsl') } : spriteGlslShaders(),
    gpuPack: pack, split: true, data: rows, statics, keyed,
  });
  for (const x of [...batch.ring.rows, ...batch.ring.slots]) x.update = () => {};
  if (webgpu) batch.keyedStatics.source.update = () => {};
  return { q, batch, header, keyed, N };
}

/**
 * `layout` a row each: a number L > 0 is a piece root of L layers (entity key, a piece record), 0 a sprite (entity key),
 * -1 a keyless row. Returns the instances each row takes.
 */
function writeQueue(s, layout) {
  const { q } = s;
  q.count = layout.length;
  for (let i = 0; i < layout.length; i++) {
    q.x[i] = 10 * i;
    q.y[i] = -3 * i;
    q.rotC[i] = 1;
    q.rotS[i] = 0;
    q.scaleX[i] = q.scaleY[i] = 1;
    q.alpha[i] = 1;
    q.tint[i] = 0xffffff;
    const L = layout[i];
    q.textureId[i] = L > 0 ? 0xffffff : 5 + i;
    q.key[i] = L < 0 ? KEY_NONE : ((7 * i + 1) | GPU_KEYED_CHANGED) >>> 0;
    q.animStart[i] = L > 0 ? (ANIM_PIECE | (100 + i)) >>> 0 : 0;
    q.animWord[i] = L > 0 ? (ANIM_RECORD | (i << 16) | 0x3c00) >>> 0 : 0;
    q.pieces[i] = L > 0 ? L : 0;
  }
  return layout.map((L) => (L > 0 ? L : 1));
}

function upload(s, frame, n) {
  s.batch.keyedFrame = frame;
  s.batch.keyedBuffer = (frame - 1) & 1;
  return s.batch.upload(s.q, { indices: null, indexCount: 0, depthDenom: s.N + 1, includeType: -1 });
}

const LAYOUT = [3, 0, -1, 5, 0, 2, -1, 1];

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';
  test(`a piece root's row is its layers' instances: the row word, the root's key on each, keyless keys by row (${backend})`, async () => {
    const s = await setup({ webgpu });
    const widths = writeQueue(s, LAYOUT);
    s.header[PIXI_KEYED_HEADER.ROOTS0] = 11;
    const drawn = upload(s, 1, LAYOUT.length);
    const total = widths.reduce((a, b) => a + b, 0);
    assert.equal(drawn, total);
    assert.equal(s.batch.mesh.shader, s.batch._rowShader, 'drawn by queue row');
    let m = 0;
    for (let i = 0; i < LAYOUT.length; i++) {
      const key = LAYOUT[i] < 0 ? ENTITIES + i : 7 * i + 1;
      for (let j = 0; j < widths[i]; j++, m++) {
        assert.equal(s.batch.dataU32[m], (i | (j << ROW_LAYER_SHIFT)) >>> 0, `instance ${m}: row ${i}, layer ${j}`);
        assert.equal(s.batch._slotData[m], key, `instance ${m}: the key`);
      }
    }
    // Each root's statics once, with its record: word 4 its start with ANIM_PIECE, word 6 the record.
    const U = s.batch.keyedStatics._updates;
    const sent = new Map();
    for (let u = 0; u < s.batch.keyedStatics.pack.updates; u++) sent.set(U[u * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD], u * GPU_KEYED_ROW_WORDS);
    for (let i = 0; i < LAYOUT.length; i++) {
      if (!(LAYOUT[i] > 0)) continue;
      const at = sent.get(7 * i + 1);
      assert.ok(at !== undefined, `root ${i}: its statics went up`);
      assert.equal(U[at + 4], s.q.animStart[i], `root ${i}: word 4`);
      assert.equal(U[at + 6], s.q.animWord[i], `root ${i}: word 6`);
    }
    assert.equal(s.batch.keyedStatics.pack.updates, sent.size, 'a key\'s statics once');
  });
}

test('a pieces column not written this frame (ROOTS 0) is not read: a row an instance', async () => {
  const s = await setup();
  writeQueue(s, LAYOUT);
  s.header[PIXI_KEYED_HEADER.ROOTS0] = 0;
  assert.equal(upload(s, 1, LAYOUT.length), LAYOUT.length);
  for (let k = 0; k < LAYOUT.length; k++) assert.equal(s.batch.dataU32[k], k, `instance ${k}: its row, no layer`);
});

test('a root whose layers pass the capacity is not drawn, the rows after it are, and it is said once', async () => {
  const s = await setup({ capacity: 8 });
  // 1 + 4 + 1, then a root of 5 that does not fit in the 2 left, then two sprites that do.
  const layout = [0, 4, 0, 5, 0, -1];
  writeQueue(s, layout);
  s.header[PIXI_KEYED_HEADER.ROOTS0] = 9;
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  try {
    assert.equal(upload(s, 1, layout.length), 8);
    assert.equal(s.batch.keyedStatics.pack.piecesDropped, true);
    const words = Array.from(s.batch.dataU32.subarray(0, 8));
    assert.deepEqual(words, [0, 1, 1 | (1 << 24), 1 | (2 << 24), 1 | (3 << 24), 2, 4, 5].map((w) => w >>> 0));
    // The keyless row after the dropped root keeps its row ordinal's key.
    assert.equal(s.batch._slotData[7], ENTITIES + 5);
    // The dropped root's statics went up all the same.
    const U = s.batch.keyedStatics._updates;
    let found = false;
    for (let u = 0; u < s.batch.keyedStatics.pack.updates; u++) found ||= U[u * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD] === 7 * 3 + 1;
    assert.ok(found, 'the dropped root\'s key was sent');
    upload(s, 2, layout.length);
    assert.equal(warned.length, 1, 'said once');
    assert.match(warned[0], /maxVisibleRenderables/);
  } finally {
    console.warn = warn;
  }
});

// Step 6: a frame whose roots went as their layers says how many rows it packed (pieceFrameRows); another frame says none.
test('step 6: a frame of roots as their layers says its rows, a frame of a row an instance says none', async () => {
  const s = await setup({ capacity: 8 });
  const layout = [0, 4, 0, 5, 0, -1];
  writeQueue(s, layout);
  s.header[PIXI_KEYED_HEADER.ROOTS0] = 9;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(upload(s, 1, layout.length), 8);
  } finally {
    console.warn = warn;
  }
  assert.equal(s.batch.pieceFrameRows, layout.length, 'a frame of roots as their layers: its rows');
  s.header[PIXI_KEYED_HEADER.ROOTS0] = 0;
  writeQueue(s, [0, 0, -1]);
  upload(s, 2, 3);
  assert.equal(s.batch.pieceFrameRows, 0);
});

// DX-ONEPATH step 2: a frame the batch cannot draw keyed keeps the frame before whether it has roots or not (never split),
// and asks for every row (DRAWN 0); the frame asked for (its marks from 0) is drawn keyed, its roots expanded.
for (const roots of [11, 0]) {
  test(`step 8: a frame the batch cannot draw keyed keeps the frame before and asks for every row (${roots ? 'roots' : 'no roots'})`, async () => {
    const s = await setup();
    const H = s.header;
    const widths = writeQueue(s, LAYOUT);
    const total = widths.reduce((a, b) => a + b, 0);
    H[PIXI_KEYED_HEADER.ROOTS0] = 11;
    H[PIXI_KEYED_HEADER.ROOTS1] = 11;
    assert.equal(upload(s, 1, LAYOUT.length), total);
    const geometry = s.batch.mesh.geometry;
    const words = Array.from(s.batch.dataU32.subarray(0, total));
    assert.equal(upload(s, 5, LAYOUT.length), total);
    assert.equal(s.batch.mesh.shader, s.batch._rowShader);
    const keptGeometry = s.batch.mesh.geometry;
    assert.notEqual(keptGeometry, geometry, 'the ring moved on');
    assert.equal(H[PIXI_KEYED_HEADER.DRAWN], 5);

    // A miss (the marks count from past the frame the statics hold): nothing goes up, the frame before stays.
    H[PIXI_KEYED_HEADER.ROOTS1] = roots;
    H[PIXI_KEYED_HEADER.SINCE1] = 99;
    s.batch.dataU32.fill(0xdead, 0, total);
    assert.equal(upload(s, 6, LAYOUT.length), total, 'the frame before\'s instances');
    assert.equal(s.batch.mesh.geometry, keptGeometry, 'its geometry');
    assert.equal(s.batch.mesh.shader, s.batch._rowShader, 'its program: not split');
    assert.equal(s.batch.pieceFrameRows, -1, 'no row of this frame maps to them');
    assert.ok(Array.from(s.batch.dataU32.subarray(0, total)).every((w) => w === 0xdead), 'nothing packed');
    assert.equal(H[PIXI_KEYED_HEADER.DRAWN], 0, 'every row asked for');
    // A frame in flight (marks since frame 5) is kept too; the one asked for (marks from 0) is drawn, roots expanded.
    H[PIXI_KEYED_HEADER.SINCE0] = 5;
    assert.equal(upload(s, 7, LAYOUT.length), total);
    assert.equal(s.batch.pieceFrameRows, -1, 'kept');
    assert.equal(H[PIXI_KEYED_HEADER.DRAWN], 0);
    H[PIXI_KEYED_HEADER.SINCE1] = 0;
    H[PIXI_KEYED_HEADER.ROOTS1] = 11;
    assert.equal(upload(s, 8, LAYOUT.length), total);
    assert.equal(s.batch.pieceFrameRows, LAYOUT.length, 'drawn, its roots as their layers');
    assert.deepEqual(Array.from(s.batch.dataU32.subarray(0, total)), words, 'the row words');
    assert.equal(H[PIXI_KEYED_HEADER.DRAWN], 8, 'DRAWN moves on');
    assert.deepEqual([s.batch.keyedCounts.framesHeld, s.batch.keyedCounts.allMarkedAsks], [2, 1]);
  });
}

test('the batch tells pre-render its piece clips while it draws by queue row, and only when they change', async () => {
  const s = await setup();
  const H = s.header;
  s.batch.setPieceClips(12);
  assert.equal(H[PIXI_KEYED_HEADER.PIECES], 12);
  H[PIXI_KEYED_HEADER.PIECES] = 77;
  s.batch.setPieceClips(12);
  assert.equal(H[PIXI_KEYED_HEADER.PIECES], 77, 'unchanged: not stored again');
  s.batch.setPieceClips(0);
  assert.equal(H[PIXI_KEYED_HEADER.PIECES], 0);
});

// N-699: a character of one piece whose one layer is drawn at half alpha; its clip table (WebGL's texture, WebGPU's buffer).
const ONE_PIECE = lpcPieceAsset('onePiece', {
  format: 'lpc-extended',
  version: 4,
  pieces: { body: { rect: [0, 0, 16, 32], at: [21, 30], pivot: [8, 16] } },
  frames: { stand: { layers: [{ p: 'body', a: 0.5 }] } },
  actions: { idle: { loop: true, directions: { down: [{ f: 'stand', t: 100 }] } } },
});
const CLIPS = packAnimClips([], [], null, [null, ONE_PIECE]).data;
const CLIP_ROWS = Math.ceil(CLIPS.length / 4 / 1024);
const CLIPS_TEXTURE = wgslTexture(1024, CLIP_ROWS, (() => {
  const words = new Uint32Array(1024 * CLIP_ROWS * 4);
  words.set(CLIPS);
  return words;
})());

test('the by-row programs carry the piece branch; the opaque pass reads the row alone', async () => {
  // N-699: the programs run for queue row 7: a sprite's row draws its frame whatever layer its word names; a piece root's
  // (its statics' high bit, clip 0 in word 6) draws the layer its word names, with that layer's alpha, and none past its
  // step's layers. The programs take the row's word as aInstRow (at location 1 on WebGPU).
  const instance = { aInstXY: [100, 50], aInstScale: [1.5, 1.25], aInstAnchor: [0.3, 0.8], tint: 0xff4080c0 };
  const statics = (root) => {
    const words = staticsRow(instance, root ? 0x80000000 : 0);
    if (root) words[6] = 0;
    return words;
  };
  const gl = await setup();
  const glsl = gl.batch._rowShader.glProgram.vertex;
  const gpu = await setup({ webgpu: true });
  const wgsl = gpu.batch._rowShader.gpuProgram.vertex.source;
  assert.deepEqual(wgslEntry(wgsl, 'mainVert').inputs.aInstRow, { at: 1, type: 'u32' });
  const runs = {
    GLSL: (root, layer, aQuad) => spriteGlslVertexRun(glsl, { ...instance, aQuad }, {
      statics: statics(root), row: 7, poseBlock: gl.batch.poses.block, inputs: { aInstRow: 7 | (layer << ROW_LAYER_SHIFT) },
      resources: { uAnimClips: CLIPS_TEXTURE, uAnimNowMs: 0 },
    }),
    WGSL: (root, layer, aQuad) => spriteRowVertexRun(wgsl, { ...instance, aQuad }, {
      statics: statics(root), row: 7, word: 7 | (layer << ROW_LAYER_SHIFT), poseBlock: gpu.batch.poses.block, resources: { uAnimClips: CLIPS },
    }),
  };
  const place = (out) => (out.gl_Position ?? out.position).slice(0, 2);
  const rgb = [0x40 / 255, 0x80 / 255, 0xc0 / 255];
  const layers = {};
  for (const [lang, run] of Object.entries(runs)) {
    // A sprite: its frame (10 x 20) scaled from its anchor, its tint; the layer byte of its word changes nothing.
    for (const layer of [0, 1]) {
      const sprite = run(false, layer, [1, 1]);
      assert.deepEqual(place(sprite), [100 + 0.7 * 15, 50 + 0.2 * 25], `${lang}: a sprite, layer ${layer}`);
      near(sprite.vColor, [...rgb, 1], `${lang}: a sprite's tint`);
    }
    // A piece root's layer 0: its own quad, moved off the sprite's, at the layer's half alpha (128 of the tint's 255).
    const layer = run(true, 0, [1, 1]);
    near(layer.vColor, [...rgb, 128 / 255], `${lang}: the layer's alpha`);
    assert.notDeepEqual(place(layer), place(run(false, 0, [1, 1])), `${lang}: the layer's place`);
    assert.notDeepEqual(place(run(true, 0, [0, 0])), place(layer), `${lang}: the layer's quad`);
    layers[lang] = place(layer);
    // Past the step's one layer: no quad.
    assert.deepEqual(place(run(true, 1, [0, 0])), place(run(true, 1, [1, 1])), `${lang}: no layer 1`);
  }
  near(layers.GLSL, layers.WGSL, 'the same place in both languages');
});
