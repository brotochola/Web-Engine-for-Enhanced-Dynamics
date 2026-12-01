import test from 'node:test';
import assert from 'node:assert/strict';

import { BATCH_SPACE, InstancedSpriteBatch, POSE_STATIC_FLOATS, SPLIT_POSE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { TextureSource } from '../../src/vendor/pixi.min.js';
import { bindGpuPack } from '../../src/render/gpuPackClient.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { FRAME_GLOW, FRAME_HALF, FRAME_SOFT, FRAME_UNSCANNED } from '../../src/render/frameBase.js';
import {
  OPAQUE_FRAGMENTS_KEPT, OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED, OPAQUE_FRAME_MASK, OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_KEYED_ROW_FLOATS,
  OPAQUE_MAX_ROWS, OPAQUE_POSE_TEXELS, OPAQUE_ROW_FLOATS, OPAQUE_ROW_PIXELS, buildOpaqueRows, opaqueFragment, opaqueFragmentsKept,
  opaqueInnerGlsl, opaquePassPays, opaquePoseTextureRows,
  opaqueRowVertex, opaqueVertex,
} from '../../src/render/opaquePass.js';
import { pixelSnapGlsl } from '../../src/render/pixelSnap.js';
import { GPU_DISCRETE, GPU_INTEGRATED, GPU_VENDOR_AMD, GPU_VENDOR_INTEL, GPU_VENDOR_NVIDIA } from '../../src/render/gpuClass.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { buildOpaqueKeyedRows } from '../reference/opaqueKeyedRowsJs.mjs';
import { spriteIndexedVertex } from '../../src/render/spriteIndexed.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// E-448: the opaque pass draws the instances of binary frames under an opaque tint first, nearest first, writing depth,
// so the batch's own blended pass (every instance, painter order, depth tested) is rejected early behind their solid
// pixels. Its rows are the eligible painter slots in reverse, each with the statics of its slot bit for bit (so its
// depth is the painter's) and the slot, whose pose its vertex shader reads from the batch's pose buffer copied into a
// texture on the GPU; its fragment shader keeps only alpha exactly 1.

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const read = readEngineShader;
const shaders = spriteGlslShaders();

test('the opaque fragment shader is the blend one discarding every alpha but 1', () => {
  const out = opaqueFragment(shaders.spriteFrag);
  assert.match(out, /float a = vColor\.a < 0\.0 \? 0\.0 : t\.a \* ia;\n {2}if \(a < 1\.0\) discard;\n {2}finalColor = vec4\(t\.rgb \* vColor\.rgb \* ia, a\);/);
  assert.equal(out.replace('  if (a < 1.0) discard;\n', ''), shaders.spriteFrag);
  assert.throws(() => opaqueFragment(shaders.spriteFragAdd), /blend fragment shader/);
});

test('the opaque rows are the binary frames under an opaque tint, the last painter slot first', () => {
  const F = POSE_STATIC_FLOATS;
  const n = 8;
  const statics = new Float32Array(n * F);
  const u32 = new Uint32Array(statics.buffer);
  // Slot s: texture s, tint alpha 255 except slot 2 (254) and slot 5 (0); its other words s * 100 + f.
  for (let s = 0; s < n; s++) {
    for (let f = 0; f < F; f++) statics[s * F + f] = s * 100 + f;
    statics[s * F + 6] = s;
    u32[s * F + 5] = ((s === 2 ? 254 : s === 5 ? 0 : 255) << 24 | 0x123456) >>> 0;
  }
  // Frames 1, 3, 4 have a soft, unscanned or glowing texel; frames 6 and 7 are past the table.
  const texels = new Uint8Array([0, FRAME_SOFT, 0, FRAME_UNSCANNED, FRAME_GLOW, 0]);
  // Slot 7's tint is a NaN pattern a float copy may quiet (bit 22): copied as words, it keeps its bits.
  u32[7 * F + 5] = 0xff812345;
  assert.equal(OPAQUE_ROW_FLOATS, F + 1);
  const out = new Float32Array(n * OPAQUE_ROW_FLOATS);
  const outU32 = new Uint32Array(out.buffer);
  const slotsOf = (m) => Array.from({ length: m }, (_, e) => out[e * OPAQUE_ROW_FLOATS + F]);
  // Eligible: 0 (binary, opaque); 2 is 254; 5 is transparent; 6 and 7 are past the table.
  const cover = new Float64Array(1);
  const area = Float32Array.from({ length: n }, (_, t) => 10 * (t + 1));
  assert.deepEqual(slotsOf(buildOpaqueRows(statics, u32, F, n, texels, area, out, outU32, cover)), [0]);
  // Its cover: frame 0's area (10) times its scale's (statics 0 and 1: 0 x 1 at slot 0).
  assert.equal(cover[0], 0);
  const m = buildOpaqueRows(statics, u32, F, n, new Uint8Array(n), area, out, outU32, cover);
  assert.deepEqual(slotsOf(m), [7, 6, 4, 3, 1, 0]);
  // Slot s: frame s's area 10 (s + 1) times scale (s * 100) x (s * 100 + 1).
  assert.equal(cover[0], [7, 6, 4, 3, 1, 0].reduce((sum, k) => sum + Math.fround(10 * (k + 1)) * (k * 100) * (k * 100 + 1), 0));
  for (let e = 0; e < m; e++) {
    const k = out[e * OPAQUE_ROW_FLOATS + F];
    const row = Array.from(outU32.subarray(e * OPAQUE_ROW_FLOATS, e * OPAQUE_ROW_FLOATS + F));
    assert.deepEqual(row, Array.from(u32.subarray(k * F, k * F + F)), `row ${e}`);
  }
  assert.equal(outU32[5], 0xff812345);
  assert.equal(OPAQUE_FRAME_MASK, FRAME_SOFT | FRAME_HALF | FRAME_GLOW | FRAME_UNSCANNED);
});

test('the opaque vertex shader reads its pose from the pose texture at its painter slot', () => {
  const out = opaqueVertex(shaders.spriteVert);
  for (const name of ['aInstXY', 'aInstRotCS']) {
    assert.doesNotMatch(out, new RegExp(`^in vec2 ${name};`, 'm'), `${name} is no attribute`);
    assert.match(out, new RegExp(`^vec2 ${name};`, 'm'));
  }
  assert.equal(out.split('in float aInstSlot;').length, 2);
  assert.equal(out.split('uniform highp usampler2D uOpPoses;').length, 2);
  // The rest is the batch's own: the statics, the position, the depth.
  assert.match(out, /vec2 world = \(isShear \? sheared : spun\) \+ aInstXY;/);
  assert.match(out, /gl_Position = vec4\(clip\.xy, aInstDepth, 1\.0\);/);
  assert.equal(opaquePoseTextureRows(1, 4), 1);
  assert.equal(opaquePoseTextureRows(OPAQUE_POSE_TEXELS, 4), 1);
  assert.equal(opaquePoseTextureRows(OPAQUE_POSE_TEXELS + 1, 4), 2);
  assert.equal(opaquePoseTextureRows(250000, 4), Math.ceil(250000 / OPAQUE_POSE_TEXELS));
  assert.throws(() => opaqueVertex('void main() {\n}\n'), /aInstXY/);
});

test('a keyed frame drawn by row takes the painter depth from its draw slot, the opaque twin from the slot it carries', () => {
  const row = spriteIndexedVertex(shaders.spriteVert, { poseBlock: 4096 });
  assert.match(row, /aInstDepth = 0\.0;/);
  const own = opaqueRowVertex(row, false);
  const twin = opaqueRowVertex(row, true);
  assert.match(own, /aInstDepth = 1\.0 - \(float\(gl_InstanceID\) \+ 1\.0\) \* uOpDepth;/);
  assert.match(twin, /aInstDepth = 1\.0 - \(aInstPainter \+ 1\.0\) \* uOpDepth;/);
  assert.equal(own.split('uniform float uOpDepth;').length, 2);
  assert.doesNotMatch(own, /aInstPainter/);
  assert.equal(twin.split('in float aInstPainter;').length, 2);
  // The same program otherwise.
  assert.equal(own.replace(/\/\/ E-448[^\n]*\nuniform float uOpDepth;\n/, '').replace('(float(gl_InstanceID) + 1.0) * uOpDepth', 'X'),
    row.replace('aInstDepth = 0.0;', 'aInstDepth = 1.0 - X;'));
});

test('a keyed frame\'s opaque rows: the slots of binary frames whose packed alpha is 255, nearest first', () => {
  const n = 6;
  // Draw slot k reads queue row 10 + k, key 100 + k (DX-GPUANIM phase 6: row words, a layer above slot 5's row).
  const rows = Uint32Array.from({ length: n }, (_, k) => 10 + k + (k === 5 ? 3 << 24 : 0));
  const keys = Float32Array.from({ length: n }, (_, k) => 100 + k);
  const alpha = new Float32Array(20).fill(1);
  const texture = new Uint16Array(20);
  alpha[11] = 254.4 / 255; // packs to 254
  alpha[12] = 254.6 / 255; // packs to 255
  alpha[13] = NaN; // packs to 0
  alpha[14] = 3; // clamped to 1
  texture[15] = 1; // a soft frame
  const texels = new Uint8Array([0, FRAME_SOFT]);
  const out = new Float32Array(n * OPAQUE_KEYED_ROW_FLOATS);
  const scaleX = new Float32Array(20).fill(2);
  const scaleY = new Float32Array(20).fill(-3);
  const cover = new Float64Array(1);
  const m = buildOpaqueKeyedRows(rows, keys, n, alpha, texture, scaleX, scaleY, texels, new Float32Array([50, 70]), out, cover);
  assert.equal(m, 3);
  // The row words' bits, the keys, the slots (slot 5's row has a soft frame: out).
  const got = Array.from(out.subarray(0, m * OPAQUE_KEYED_ROW_FLOATS));
  for (let e = 0; e < m; e++) got[e * OPAQUE_KEYED_ROW_FLOATS] = new Uint32Array(out.buffer)[e * OPAQUE_KEYED_ROW_FLOATS];
  assert.deepEqual(got, [14, 104, 4, 12, 102, 2, 10, 100, 0]);
  // Three rows of frame 0 (50 px) at |2 x -3|.
  assert.equal(cover[0], 3 * 50 * 6);
});

test('the opaque pass draws where its rows spare more fragments than their second vertex pass costs', () => {
  const screen = 1920 * 1080;
  // Solid texels on screen, as the probes counted them. bunnyMark: 250 000 bunnies of 1 278 px (568 at its zoom of 1.5)
  // over the screen 154 times: it pays.
  assert.equal(opaquePassPays(250000 * 1278, screen, 250000), true);
  // bunnyMarkStress: 20 000 bunnies of 568 px, 5.5 screens: it pays.
  assert.equal(opaquePassPays(20000 * 568, screen, 20000), true);
  // Predator at zoom 1: 10 574 people of 928 px, 4.7 screens: it pays (1.14 -> 0.86 ms of GPU).
  assert.equal(opaquePassPays(9817695, screen, 10574), true);
  // Predator at zoom 0.216: the same people, 38 359 of them at 43 px, 0.77 screens: it does not.
  assert.equal(opaquePassPays(38359 * 43, screen, 38359), false);
  // Rows that cover the screen, but each only a little past what the pass still shades: not.
  assert.equal(opaquePassPays(4 * screen, screen, 30000), false);
  // The line itself: what it spares, its rows times OPAQUE_ROW_PIXELS.
  const rows = 10000;
  const pays = (cover) => opaquePassPays(cover, screen, rows);
  const line = OPAQUE_FRAGMENTS_KEPT * screen + OPAQUE_ROW_PIXELS * rows;
  assert.equal(pays(line), true);
  assert.equal(pays(line - 1), false);
});

test('N-472: an AMD integrated GPU counts more fragments kept a covered pixel, so keyedPack at scale 1 goes without the pass', () => {
  const screen = 1920 * 1080;
  assert.equal(opaqueFragmentsKept(GPU_INTEGRATED, GPU_VENDOR_AMD), OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED);
  for (const [cls, vendor] of [[GPU_DISCRETE, GPU_VENDOR_NVIDIA], [GPU_DISCRETE, GPU_VENDOR_AMD], [GPU_INTEGRATED, GPU_VENDOR_INTEL], ['unknown', '']]) {
    assert.equal(opaqueFragmentsKept(cls, vendor), OPAQUE_FRAGMENTS_KEPT, `${cls} ${vendor}`);
  }
  const radeon = opaqueFragmentsKept(GPU_INTEGRATED, GPU_VENDOR_AMD);
  // keyedPackStressScene's 20 000 bunnies of 568 px: at scale 1 (5.5 screens) the Radeon drew 4.25 ms with the pass and 3.45
  // without; at 1.5 (12.4 screens) 4.0-4.25 against 6.4-6.6. The GTX pays at both.
  assert.equal(opaquePassPays(20000 * 568, screen, 20000, radeon), false);
  assert.equal(opaquePassPays(20000 * 568 * 2.25, screen, 20000, radeon), true);
  assert.equal(opaquePassPays(20000 * 568, screen, 20000), true);
  // bunnyMark (154 screens) and E-502's 100 000 (62) keep it there.
  assert.equal(opaquePassPays(250000 * 1278, screen, 250000, radeon), true);
  assert.equal(opaquePassPays(100000 * 1278, screen, 100000, radeon), true);
  // The batch takes the GPU's count (any but a positive number: the default).
  const batch = new InstancedSpriteBatch({ capacity: 16, label: 'n472', split: true, useWebGpu: false, shaders, opaquePass: recordTextures() });
  assert.equal(batch._opKept, OPAQUE_FRAGMENTS_KEPT);
  batch.setOpaqueKept(radeon);
  assert.equal(batch._opKept, radeon);
  batch.setOpaqueKept(NaN);
  assert.equal(batch._opKept, OPAQUE_FRAGMENTS_KEPT);
});

const N = 2000;
const FRAMES = 64;

/** The record texture helper as the batch calls it (pixiWorker._gpuRecordTexture's make and fromBuffer), recording. */
function recordTextures() {
  const made = [];
  const copies = [];
  return {
    made,
    copies,
    make: (bits, width, height, label) => {
      made.push({ bits, width, height, label });
      return new TextureSource({ width, height, label });
    },
    fromBuffer: (renderer, source, buffer, width, rows) => copies.push({ renderer, source, buffer, width, rows }),
  };
}

async function setup() {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 15) & ~15;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  let seed = 7;
  const rng = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), staticGen: new Uint32Array([3]),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = rng() * 1920;
    q.y[i] = rng() * 1080;
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = rng() < 0.2 ? 0.5 : 1;
    q.tint[i] = (rng() * 0xffffff) >>> 0;
    q.textureId[i] = (rng() * FRAMES) | 0;
    q.anchorX[i] = 0.5;
    q.anchorY[i] = 0.5;
  }
  const region = alloc(Float32Array, N * (SPLIT_POSE_FLOATS + POSE_STATIC_FLOATS));
  const tableByte = (top = (top + 15) & ~15);
  top += 4 * 18 * 4;
  const indexByte = (top = (top + 15) & ~15);
  top += N * 4;
  const particlesByte = (top = (top + 15) & ~15);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  // As Pixi makes it: the streams in a private arena (W30), the statics after the poses, not at its start.
  const arena = createPrivateArena(memory, (N * (SPLIT_POSE_FLOATS + POSE_STATIC_FLOATS) + OPAQUE_POSE_TEXELS * 4) * 4);
  assert.ok(arena, 'multi-memory');
  const textures = recordTextures();
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'e448', split: true, useWebGpu: false, shaders, data: region, gpuPack: pack, opaquePass: textures,
    depthTest: false, depthMask: false, arena,
  });
  assert.ok(batch.data.buffer === arena.buffer && batch.staticData.buffer === arena.buffer && batch.staticData.byteOffset > 0);
  const uploads = { pose: 0, opaque: 0, opaqueBytes: 0 };
  for (const b of batch._buffers) b.update = () => { uploads.pose++; };
  for (const b of batch._staticBuffers) b.update = () => {};
  for (const b of batch._opBuffers) b.update = (bytes) => { uploads.opaque++; uploads.opaqueBytes = bytes; };
  return { q, batch, uploads, textures };
}

const opts = (q) => ({ space: BATCH_SPACE.WORLD, includeType: -1, excludeType0: -1, excludeType1: -1, type: q.type, depthDenom: N });

/** Painter slot k's eligibility as the opaque pass reads it from the queue row it came from (row k: no index list). */
function eligible(q, texels, k) {
  return q.alpha[k] >= 1 && (texels[q.textureId[k]] & OPAQUE_FRAME_MASK) === 0;
}

test('a split batch draws the opaque pass over its binary frames, nearest first, at their painter depth', async () => {
  const { q, batch, uploads, textures } = await setup();
  assert.equal(batch.opaqueOn, true);
  // The pose texture holds the whole pose stream, and the pose array reaches its last row (the copy reads whole rows).
  const texRows = opaquePoseTextureRows(N, SPLIT_POSE_FLOATS);
  const poses = textures.made.filter((t) => t.label.endsWith('-opaque-poses'));
  assert.deepEqual(poses.map((t) => [t.width, t.height, t.bits.length]), [[OPAQUE_POSE_TEXELS, texRows, OPAQUE_POSE_TEXELS * 4 * texRows]]);
  assert.ok(batch.data.length >= texRows * OPAQUE_POSE_TEXELS * 4);
  assert.equal(batch._opShader.resources.uOpPoses, batch._opPoseSource);
  const texels = new Uint8Array(FRAMES);
  for (let t = 0; t < FRAMES; t++) texels[t] = t % 4 === 0 ? FRAME_SOFT : 0;
  batch.setFrameTexels(texels);
  assert.equal(batch.upload(q, opts(q)), N);
  const want = [];
  for (let k = N - 1; k >= 0; k--) if (eligible(q, texels, k)) want.push(k);
  assert.ok(want.length > N / 3 && want.length < N, `${want.length} eligible`);
  assert.equal(batch._opCount, want.length);
  const R = OPAQUE_ROW_FLOATS;
  assert.deepEqual(Array.from({ length: want.length }, (_, e) => batch._opRows[e * R + POSE_STATIC_FLOATS]), want);
  const stat = new Uint32Array(batch.staticData.buffer, batch.staticData.byteOffset, N * POSE_STATIC_FLOATS);
  for (let e = 0; e < want.length; e++) {
    const k = want[e];
    for (let f = 0; f < POSE_STATIC_FLOATS; f++) {
      assert.equal(batch._opRowsU32[e * R + f], stat[k * POSE_STATIC_FLOATS + f], `row ${e} static ${f}`);
    }
  }
  // Nearest first: the depth (statics float 4) rises along the rows.
  for (let e = 1; e < want.length; e++) assert.ok(batch._opRows[e * R + 4] > batch._opRows[(e - 1) * R + 4]);
  assert.equal(batch.opaqueHost.visible, true);
  assert.equal(batch.opaqueHost.children[1], batch.opaqueMesh, 'the pose step first, then the mesh');
  assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
  assert.equal(batch.opaqueMesh.state.blend, false);
  assert.equal(batch.opaqueMesh.state.depthTest, true);
  assert.equal(batch.opaqueMesh.state.depthMask, true);
  assert.equal(batch.mesh.state.depthTest, true, 'the blended pass tests the depth');
  assert.equal(batch.mesh.state.depthMask, false, 'and does not write it');
  assert.equal(batch.mesh.state.blend, true);
  assert.equal(uploads.opaque, 1);
  assert.equal(uploads.opaqueBytes, want.length * R * 4);
  // At render time the step copies this frame's pose buffer into the texture: the rows the N poses reach.
  const renderer = { tag: 'renderer' };
  batch.opaqueHost.children[0].render(renderer);
  assert.equal(textures.copies.length, 1);
  assert.deepEqual(textures.copies[0], {
    renderer, source: batch._opPoseSource, buffer: batch._buffers[batch._lastRing], width: OPAQUE_POSE_TEXELS, rows: texRows,
  });

  // Frames whose statics hold: the other ring slot takes the rows once, then neither does again; the poses are copied
  // each frame from that frame's buffer.
  for (let i = 0; i < N; i++) q.x[i] += 3;
  batch.upload(q, opts(q));
  assert.equal(uploads.opaque, 2);
  batch.upload(q, opts(q));
  assert.equal(uploads.opaque, 2);
  batch.opaqueHost.children[0].render(renderer);
  assert.equal(textures.copies[1].buffer, batch._buffers[batch._lastRing]);

  // A table that keeps every frame out: no opaque pass, the blended pass as without it, and no copy.
  batch.setFrameTexels(new Uint8Array(FRAMES).fill(FRAME_HALF));
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, false);
  assert.equal(batch.mesh.state.depthTest, false);
  batch.opaqueHost.children[0].render(renderer);
  assert.equal(textures.copies.length, 2);

  // The caller's veto, and back.
  batch.setFrameTexels(texels);
  batch.setOpaqueAllowed(false);
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, false);
  batch.setOpaqueAllowed(true);
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, true);
  assert.equal(batch._opCount, want.length);
  batch.dropOpaquePass();
  assert.equal(batch.opaqueHost.visible, false);
  assert.equal(batch.mesh.state.depthTest, false);
  batch.upload(q, opts(q));
  batch.hide();
  assert.equal(batch.opaqueHost.visible, false);

  // With each frame's solid texels (textureLutSolid): 100 a frame at scale 1, about 1 300 rows over a 1920 x 1080 screen
  // spare nothing at zoom 1; at zoom 400 they cover it many times over.
  batch.setFrameTexels(texels, new Float32Array(FRAMES).fill(100));
  batch.setOpaqueView(1, 1920 * 1080);
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, false, 'too little cover');
  assert.equal(batch.mesh.state.depthTest, false);
  batch.setOpaqueView(400, 1920 * 1080);
  batch.upload(q, opts(q));
  assert.equal(batch.opaqueHost.visible, true, 'zoomed in, it pays');
  assert.equal(batch._opCover[0], want.length * 100);
});

test('a split batch whose opaque pass does not pay builds its rows once in sixteen frames, though its statics move', async () => {
  const { q, batch } = await setup();
  batch.setFrameTexels(new Uint8Array(FRAMES), new Float32Array(FRAMES).fill(100));
  batch.setOpaqueView(1, 1920 * 1080);
  const built = [];
  const frame = () => {
    // Boids: rows enter and leave the view, so the statics move every frame.
    q.staticGen[0]++;
    q.textureId[0] = (q.textureId[0] + 1) % FRAMES;
    const before = batch._opVersion;
    assert.equal(batch.upload(q, opts(q)), N);
    built.push(batch._opVersion - before);
    return batch.opaqueHost.visible;
  };
  for (let f = 0; f < 33; f++) assert.equal(frame(), false, `frame ${f}`);
  assert.deepEqual(built.map((b, f) => (b > 0 ? f : -1)).filter((f) => f >= 0), [0, 16, 32]);
  // A zoom where it pays is taken at once, and then the rows follow the statics every frame.
  batch.setOpaqueView(400, 1920 * 1080);
  built.length = 0;
  for (let f = 0; f < 4; f++) assert.equal(frame(), true);
  assert.deepEqual(built, [1, 1, 1, 1]);
  // Back out, then the frames' texels change (another atlas): looked at again at once.
  batch.setOpaqueView(1, 1920 * 1080);
  built.length = 0;
  frame();
  frame();
  batch.setFrameTexels(new Uint8Array(FRAMES), new Float32Array(FRAMES).fill(4096 * 4096));
  assert.equal(frame(), true);
  assert.deepEqual(built, [1, 0, 1]);
});

test('the opaque pass stays off where it cannot draw the same picture', async () => {
  const base = { capacity: 16, label: 'e448-off', split: true, shaders, opaquePass: recordTextures() };
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false }).opaqueOn, true);
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false, blendMode: 'add' }).opaqueOn, false);
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false, premultiplyAlpha: false }).opaqueOn, false);
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false, opaquePass: null }).opaqueOn, false);
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false, gbuf: true }).opaqueOn, false);
  // Without the pass, the pose array is the stream's own length.
  assert.equal(new InstancedSpriteBatch({ ...base, useWebGpu: false, opaquePass: null }).data.length, 16 * SPLIT_POSE_FLOATS);
});

test('a keyed batch draws its frames by queue row with the opaque pass, at the painter depth of each draw slot', async () => {
  const K = 500;
  const ENT = 800;
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, K);
  const q = {
    count: K, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, K), textureId: alloc(Uint16Array, K), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, K), repeatY: alloc(Uint16Array, K), tileMode: alloc(Uint8Array, K),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, K), tileOffsetV: alloc(Uint32Array, K),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, K), key: alloc(Uint32Array, K),
  };
  for (let i = 0; i < K; i++) {
    q.x[i] = i * 3;
    q.y[i] = i * 2;
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = i % 5 === 0 ? 0.5 : 1;
    q.textureId[i] = i % 7;
    q.key[i] = (i * 13) % ENT | 0x80000000;
  }
  const rows = alloc(Float32Array, K * 17);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENT,
    keyRows: gpuIndexedStaticRows(ENT + K),
    updatesByte: alloc(Uint32Array, K * 16).byteOffset,
    // E-492: the words the statics hold (12 u32 a key).
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENT + K) * 12).byteOffset,
    // E-193: the pack's marks, a bit a queue row.
    marksByte: alloc(Uint32Array, (K + 31) >>> 5).byteOffset,
    markRows: K,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, K * 2).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += K * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 160;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: K, particlesByte, inverseByte: 0 });
  const textures = recordTextures();
  textures.maxSize = 16384;
  textures.upload = () => {};
  textures.scatter = () => {};
  const batch = new InstancedSpriteBatch({
    capacity: K, label: 'e448-keyed', useWebGpu: false, shaders, gpuPack: pack, split: true, data: rows, statics: textures,
    keyed, posesByRow: true, opaquePass: textures, depthTest: false, depthMask: false,
  });
  assert.ok(batch.keyed && batch.posesByRow && batch.opaqueOn && batch._opRowShader !== null);
  for (const x of [...batch._buffers, ...batch._staticBuffers, ...batch._slotBuffers, ...batch._opKeyedBuffers]) x.update = () => {};
  // The by-row program at the painter's depth of its draw slot, the opaque twin at the slot each row carries.
  assert.match(batch._rowShader.glProgram.vertex, /aInstDepth = 1\.0 - \(float\(gl_InstanceID\) \+ 1\.0\) \* uOpDepth;/);
  assert.match(batch._opRowShader.glProgram.vertex, /aInstDepth = 1\.0 - \(aInstPainter \+ 1\.0\) \* uOpDepth;/);
  const texels = new Uint8Array(7);
  texels[3] = FRAME_SOFT;
  batch.setFrameTexels(texels);
  batch.keyedFrame = 1;
  batch.keyedBuffer = 0;
  assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
  assert.equal(batch.mesh.shader, batch._rowShader, 'drawn by row');
  assert.equal(batch.opaqueHost.visible, true);
  assert.equal(batch.opaqueMesh.shader, batch._opRowShader);
  assert.equal(batch.mesh.state.depthTest, true);
  // Draw slot k is queue row k here (no index list): the eligible ones, nearest first, each with its row, key and slot.
  const want = [];
  for (let k = K - 1; k >= 0; k--) if (q.alpha[k] === 1 && q.textureId[k] !== 3) want.push(k);
  const R = OPAQUE_KEYED_ROW_FLOATS;
  assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
  for (let e = 0; e < want.length; e++) {
    const k = want[e];
    // DX-GPUANIM phase 6: the row word's bits (row | layer << 24, the layer 0 here), then the key and the slot.
    const at = e * R;
    assert.deepEqual([new Uint32Array(batch._opKeyedRows.buffer, batch._opKeyedRows.byteOffset)[at], batch._opKeyedRows[at + 1],
      batch._opKeyedRows[at + 2]], [k, batch._slotData[k], k], `row ${e}`);
  }
  assert.equal(batch.shader.resources.uniforms.uniforms.uOpDepth, 1 / (K + 1));
  // No pose copy for a frame drawn by row: its poses are the queue's.
  batch.opaqueHost.children[0].render({});
  assert.equal(textures.copies.length, 0);
  // E-577: with the frames' solid rectangles, the inner rows' program draws the same rows, the rectangles in their texture.
  assert.ok(batch._opInnerRowShader !== null);
  assert.equal(batch._opInnerRowShader.resources.uStatics, batch._opRowShader.resources.uStatics);
  assert.equal(batch._opInnerRowShader.resources.uPoses, batch._opRowShader.resources.uPoses);
  const rects = new Float32Array(7 * 4);
  for (let t = 0; t < 7; t++) rects.set([0.25, 0.25, 0.5, 0.5], t * 4);
  batch.setFrameTexels(texels, new Float32Array(7).fill(4096 * 4096), { rects, area: new Float32Array(7).fill(100) });
  batch.keyedFrame = 2;
  assert.equal(batch.upload(q, { ...opts(q), depthDenom: K }), K);
  assert.equal(batch.opaqueMesh.shader, batch._opInnerRowShader);
  assert.equal(batch.opaqueMesh.geometry.instanceCount, want.length);
  assert.equal(batch._opInnerRowShader.resources.uOpRects, batch._opRectSource);
});

test('E-577: WebGL\'s inner draw, the opaque programs without a discard over the frames\' solid rectangles', () => {
  const vertex = { split: opaqueVertex(shaders.spriteVert), rows: opaqueRowVertex(spriteIndexedVertex(shaders.spriteVert, { poseBlock: 1024 }), true) };
  for (const [name, source] of Object.entries(vertex)) {
    const inner = opaqueInnerGlsl(source, shaders.spriteFrag);
    assert.match(inner, /uniform highp usampler2D uOpRects;\nuniform sampler2D uTexture;\nuniform vec2 uResolution;\nvoid main\(\) \{/, name);
    assert.match(inner, /vec2 weedQ = weedRect\.xy \+ weedInset \+ aQuad \* max\(weedSize, vec2\(0\.0\)\);\n {2}vec2 content = aInstTrim\.xy \+ weedQ \* aInstTrim\.zw;/);
    assert.match(inner, /weedRect = uintBitsToFloat\(texelFetch\(uOpRects, ivec2\(tid % weedRects\.x, tid \/ weedRects\.x\), 0\)\);/);
    assert.match(inner, /vLocal = weedQ;/);
    assert.ok(!/aQuad \* aInstTrim/.test(inner), `${name}: no corner on the whole quad`);
    // The depth past the row's and the guard come last, after everything main writes.
    const depth = inner.indexOf('gl_Position.z += 2.3841858e-7;');
    assert.ok(depth > inner.indexOf('vTileOff = aInstTileOff;'), name);
    const collapse = inner.indexOf('  if (!weedInner) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);');
    assert.ok(collapse > depth && inner.indexOf('}', collapse) === inner.lastIndexOf('}'), `${name}: main ends after it`);
    assert.match(inner, /aInstTileInv == vec2\(0\.0\) && vColor\.a >= 1\.0 && weedLevel0;/);
    // The read's bias from the fragment shader: none, 4^-0.5; -1 (a level up), 4^0.5.
    assert.match(inner, /<= 0\.500000 \* weedDet \* weedDet;/);
    assert.match(opaqueInnerGlsl(source, mipmapBiasSource(shaders.spriteFrag, -1)), /<= 2\.000000 \* weedDet \* weedDet;/);
  }
  assert.equal(opaqueInnerGlsl(opaqueVertex(pixelSnapGlsl(shaders.spriteVert)), shaders.spriteFrag), null, 'on the pixel grid: none');
  // WebGL's rows are two 24-bit steps apart over window depth 0.5 to 1: the inner draw's two steps past need half as many.
  assert.equal(OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_MAX_ROWS / 2);

  // The batch: the inner programs over the opaque ones' resources, the rectangles going up in a record texture.
  const textures = recordTextures();
  const uploads = [];
  textures.upload = (source, bits, width, height, y0, rows) => uploads.push({ source, bits: bits.slice(), width, height, y0, rows });
  const batch = new InstancedSpriteBatch({ capacity: 16, label: 'e577', split: true, useWebGpu: false, shaders, opaquePass: textures });
  assert.ok(batch.opaqueOn && batch._opInnerShader !== null);
  assert.ok(!batch._opInnerShader.glProgram.fragment.includes('discard'), 'the blending fragment shader: no discard');
  assert.ok(batch._opShader.glProgram.fragment.includes('discard'));
  assert.equal(batch._opInnerShader.resources.uOpPoses, batch._opPoseSource);
  assert.equal(batch._opInnerShader.resources.uOpRects, batch._opRectSource);
  assert.equal(textures.made.at(-1).label, 'e577-opaque-rects');
  const texels = new Uint8Array(4);
  const solid = new Float32Array([40, 30, 0, 9]);
  const rects = new Float32Array(16);
  rects.set([0.25, 0.25, 0.5, 0.75], 0);
  const area = new Float32Array([6, 0, 0, 0]);
  batch.setFrameTexels(texels, solid, { rects, area });
  assert.equal(batch._opInner, true);
  assert.deepEqual(Array.from(batch._opArea), [40, 0, 0, 0]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(Array.from(new Float32Array(uploads[0].bits.buffer, 0, 16)), Array.from(rects));
  assert.deepEqual([uploads[0].width, uploads[0].height, uploads[0].y0, uploads[0].rows], [OPAQUE_POSE_TEXELS, 1, 0, 1]);
  // More frames than a row holds: a texture of two rows, both programs reading it.
  const many = new Float32Array((OPAQUE_POSE_TEXELS + 5) * 4);
  many.set([0, 0, 1, 1], OPAQUE_POSE_TEXELS * 4);
  const manyArea = new Float32Array(OPAQUE_POSE_TEXELS + 5);
  manyArea[OPAQUE_POSE_TEXELS] = 9;
  const made = textures.made.length;
  batch.setFrameTexels(new Uint8Array(OPAQUE_POSE_TEXELS + 5), null, { rects: many, area: manyArea });
  assert.equal(textures.made.length, made + 1);
  assert.deepEqual([textures.made.at(-1).width, textures.made.at(-1).height], [OPAQUE_POSE_TEXELS, 2]);
  assert.equal(batch._opInnerShader.resources.uOpRects, batch._opRectSource);
  assert.equal(batch._opArea.length, 0, 'solid texels unknown: always drawn');
  // Without rectangles, or on the pixel grid: the opaque program.
  batch.setFrameTexels(texels, solid, { rects: new Float32Array(16), area: new Float32Array(4) });
  assert.equal(batch._opInner, false);
  const snapped = new InstancedSpriteBatch({
    capacity: 16, label: 'e577-snap', split: true, useWebGpu: false, shaders: { ...shaders, spriteVert: pixelSnapGlsl(shaders.spriteVert) },
    opaquePass: recordTextures(),
  });
  assert.equal(snapped.opaqueOn, true);
  assert.equal(snapped._opInnerShader, null);
  snapped.setFrameTexels(texels, solid, { rects, area });
  assert.equal(snapped._opInner, false);
  assert.equal(snapped._opArea, solid);
});
