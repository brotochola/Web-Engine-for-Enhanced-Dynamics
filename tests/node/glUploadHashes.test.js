import test from 'node:test';
import assert from 'node:assert/strict';

// glFrameRecorder.mjs --upload-hashes (BACKLOG_END_PLAN stage 2.0, question 3): the hash of an upload's bytes (the same
// bytes at any alignment hash the same, a texture's rows without the bytes between them), the region each call reads,
// the frame-to-frame tally (a ring that sends the same bytes to its other slot counts as sent again), the call site,
// the printed lines, and recordInWorker with the kit on a fake WebGL context and Pixi records.

import { formatUploadHashes, uploadHashKit } from '../bench/glUploadHashes.mjs';

// The kit as the worker gets it: rebuilt from its source text, so it may use no name from outside it.
const kit = (0, eval)(`(${uploadHashKit.toString()})`)();
const RGBA = 0x1908;
const UNSIGNED_BYTE = 0x1401;
const FLOAT = 0x1406;
const texelBytes = (format, type) => (format === RGBA ? 4 : 1) * (type === FLOAT ? 4 : 1);
const hashOf = (name, args, rowLength = 0) => kit.hashRegion(kit.uploadRegion(name, args, rowLength, texelBytes));

test('the same bytes hash the same at any alignment; one changed byte changes the hash', () => {
  const bytes = Uint8Array.from({ length: 23 }, (_, i) => (i * 37 + 11) & 255);
  const aligned = new Uint8Array(32);
  aligned.set(bytes, 0);
  const odd = new Uint8Array(32);
  odd.set(bytes, 3);
  const h0 = hashOf('bufferSubData', [0x8892, 0, aligned.subarray(0, 23)]);
  assert.equal(hashOf('bufferSubData', [0x8892, 0, odd.subarray(3, 26)]), h0);
  for (const at of [0, 5, 21, 22]) {
    const changed = aligned.slice(0, 23);
    changed[at] ^= 1;
    assert.notEqual(hashOf('bufferSubData', [0x8892, 0, changed]), h0, `byte ${at}`);
  }
  // A SharedArrayBuffer's view, as the engine's shared rows are.
  const shared = new Uint8Array(new SharedArrayBuffer(32));
  shared.set(bytes, 0);
  assert.equal(hashOf('bufferSubData', [0x8892, 0, shared.subarray(0, 23)]), h0);
});

test('a buffer upload reads its srcOffset and length in elements of the view; a size or null only allocates', () => {
  const rows = new Float32Array(10);
  const r = kit.uploadRegion('bufferSubData', [0x8892, 64, rows, 2, 3], 0, texelBytes);
  assert.deepEqual([r.offset, r.bytes, r.rows, r.dst], [8, 12, 1, 64]);
  const whole = kit.uploadRegion('bufferData', [0x8892, rows.subarray(4), 0x88e8], 0, texelBytes);
  assert.deepEqual([whole.offset, whole.bytes, whole.dst], [16, 24, 0]);
  assert.equal(kit.uploadRegion('bufferData', [0x8892, 4096, 0x88e8], 0, texelBytes).unhashed, 'alloc');
  assert.equal(kit.uploadRegion('bufferSubData', [0x8892, 0, new ArrayBuffer(8)], 0, texelBytes).bytes, 8);
});

test('a texture upload hashes its rows (UNPACK_ROW_LENGTH apart), not the bytes between them; other sources are not read', () => {
  // A 4 x 2 region of a texture whose source rows are 8 texels wide (UNPACK_ROW_LENGTH 8), from texel 1 on.
  const texels = new Uint8Array(8 * 4 * 3);
  texels.forEach((_, i) => { texels[i] = i; });
  const args = [0x0de1, 0, 16, 32, 4, 2, RGBA, UNSIGNED_BYTE, texels, 4];
  const r = kit.uploadRegion('texSubImage2D', args, 8, texelBytes);
  assert.deepEqual([r.offset, r.rowBytes, r.stride, r.rows, r.bytes], [4, 16, 32, 2, 32]);
  const h0 = kit.hashRegion(r);
  texels[30] = 255; // between the rows
  texels[0] = 255; // before the region
  assert.equal(hashOf('texSubImage2D', args, 8), h0);
  texels[40] = 255; // in the second row
  assert.notEqual(hashOf('texSubImage2D', args, 8), h0);
  // Where it writes is part of the upload: the same bytes at another place are told apart.
  assert.notEqual(kit.uploadRegion('texSubImage2D', [0x0de1, 0, 0, 33, 4, 2, RGBA, UNSIGNED_BYTE, texels, 4], 8, texelBytes).dst, r.dst);
  // 3D: height x depth rows; a view too short for the region hashes the rows it holds.
  const r3 = kit.uploadRegion('texSubImage3D', [0x806f, 0, 0, 0, 0, 2, 2, 3, RGBA, FLOAT, new Float32Array(2 * 2 * 3 * 4)], 0, texelBytes);
  assert.deepEqual([r3.rowBytes, r3.rows], [32, 6]);
  const short = kit.uploadRegion('texImage2D', [0x0de1, 0, RGBA, 4, 4, 0, RGBA, UNSIGNED_BYTE, new Uint8Array(40)], 0, texelBytes);
  assert.deepEqual([short.rows, short.bytes], [2, 32]);
  assert.equal(kit.uploadRegion('texImage2D', [0x0de1, 0, RGBA, 4, 4, 0, RGBA, UNSIGNED_BYTE, null], 0, texelBytes).unhashed, 'alloc');
  assert.equal(kit.uploadRegion('texSubImage2D', [0x0de1, 0, 0, 0, 4, 4, RGBA, UNSIGNED_BYTE, 256], 0, texelBytes).unhashed, 'pbo');
  assert.equal(kit.uploadRegion('texImage2D', [0x0de1, 0, RGBA, RGBA, UNSIGNED_BYTE, { width: 4, height: 4 }], 0, texelBytes).unhashed, 'image');
});

test('the tally: a ring sending the same bytes to its other slot is sent again; the first and the open frame are left out', () => {
  const t = kit.createUploadTally(10);
  const same = 12345;
  t.add('A', 10, 100, same, 0); // the frame the window opened in: left out
  for (let f = 11; f <= 16; f++) {
    t.add(f % 2 ? 'A' : 'B', f, 100, same, 0); // the ring: one slot a frame, the same bytes
    t.add('moving', f, 50, f, 0); // new bytes every frame
    t.add('twice', f, 10, 7, 0); // two calls a frame, the same pair each frame
    t.add('twice', f, 10, 8, 64);
    t.add('image', f, 64, NaN, 0); // not read
  }
  t.add('A', 17, 100, 999, 0); // the frame the window closed in: left out
  const { frames, rows } = t.finish();
  assert.equal(frames, 6);
  const row = (key) => rows.find((r) => r.key === key);
  assert.deepEqual([row('A').frames, row('A').samePrev, row('A').sameOwn, row('A').bytes], [3, 2, 2, 300]);
  assert.deepEqual([row('B').frames, row('B').samePrev, row('B').sameOwn], [3, 3, 2]);
  assert.deepEqual([row('moving').samePrev, row('moving').sameOwn], [0, 0]);
  assert.deepEqual([row('twice').frames, row('twice').calls, row('twice').bytes, row('twice').samePrev, row('twice').sameOwn], [6, 12, 120, 5, 5]);
  assert.deepEqual([row('image').unknown, row('image').samePrev, row('image').sameOwn], [6, 0, 0]);
  // A frame with no upload between two breaks "the frame before".
  const gap = kit.createUploadTally(0);
  gap.add('A', 1, 4, 5, 0);
  gap.add('A', 3, 4, 5, 0);
  gap.add('A', 4, 4, 5, 0);
  const g = gap.finish().rows[0];
  assert.deepEqual([g.frames, g.samePrev, g.sameOwn], [2, 0, 1]);
});

test('callSite names the engine frames of a stack, Pixi bundle and wrappers left out', () => {
  const stack = [
    'Error',
    '    at gl.<computed> [as bufferSubData] (eval at evaluate (:3:12), <anonymous>:40:9)',
    '    at GlBufferSystem.updateBuffer (http://127.0.0.1:5000/src/vendor/pixi.min.js:1:2345)',
    '    at InstancedSpriteBatch._commitOpaqueRows (http://127.0.0.1:5000/src/render/instancedSpriteBatch.js:2295:35)',
    '    at async PixiRenderer.render (http://127.0.0.1:5000/src/workers/pixiWorker.js:812:7)',
    '    at http://127.0.0.1:5000/src/workers/pixiWorker.js:900:3',
  ].join('\n');
  assert.equal(kit.callSite(stack), 'InstancedSpriteBatch._commitOpaqueRows (instancedSpriteBatch.js:2295) < PixiRenderer.render (pixiWorker.js:812)');
  assert.equal(kit.callSite(stack, 3).split(' < ')[2], '(pixiWorker.js:900)');
  assert.equal(kit.callSite('Error\n    at x (http://h/tests/bench/a.js:1:1)'), '');
});

test('formatUploadHashes prints KB a frame, the frames, both comparisons and what the object is', () => {
  const lines = formatUploadHashes({
    framesCompared: 120,
    rows: [{
      label: 'buffer#41', name: 'bunnies-opaque-rows', sizeBytes: 14 * 1048576, dims: '', attributes: 'aRow,aSlot',
      site: 'PixiRenderer.render (pixiWorker.js:812)', framesUploaded: 60, calls: 60, bytes: 0, kbPerFrame: 6874.12,
      sameAsFrameBefore: 59, sameAsOwnLast: 59, unread: 0,
    }, {
      label: 'texture#7', name: 'poses', sizeBytes: 0, dims: '2048x1024', attributes: '', site: '', framesUploaded: 120,
      calls: 240, bytes: 0, kbPerFrame: 9300, sameAsFrameBefore: 0, sameAsOwnLast: 0, unread: 0,
    }],
  });
  assert.match(lines[0], /120 frames with uploads.*not a measurement/);
  assert.match(lines[2], /^ +6874\.1 +60\/120 +59 +59 +0 +buffer#41 \(bunnies-opaque-rows\) 14\.0 MB \[aRow,aSlot\] at PixiRenderer\.render/);
  assert.match(lines[3], /texture#7 \(poses\) 2048x1024$/);
});

// recordInWorker on a fake context: every frame, a ring of two buffers gets the same rows, a third buffer new bytes,
// a texture the same region (the bytes beside it change) with UNPACK_ROW_LENGTH set, a texture an image (not read),
// and a buffer an allocation (no row).
const params = new Map();
class FakeGL {
  createQuery() { return {}; }
  beginQuery() {}
  endQuery() {}
  getQueryParameter() { return 0; }
  getParameter(p) { return params.has(p) ? params.get(p) : null; }
  getProgramParameter() { return 0; }
  getActiveUniform() { return null; }
  getExtension() { return null; }
  enable() {}
  disable() {}
  isEnabled() { return false; }
  scissor() {}
  pixelStorei() {}
  activeTexture() {}
  bindBuffer(target, b) { params.set(target === 0x8892 ? 0x8894 : 0x8895, b); }
  bindTexture(target, t) { params.set(0x8069, t); }
  bufferData() {}
  bufferSubData() {}
  texImage2D() {}
  texSubImage2D() {}
  drawArrays() {}
}
const gl = new FakeGL();
const [ringA, ringB, moving, alloc, poses, image] = [{}, {}, {}, {}, {}, {}];
const pixiRows = { descriptor: { label: 'bunnies-opaque-rows' }, _gpuData: { 7: { buffer: ringA, byteLength: 4096 } } };
const px = {
  frameNumber: 100,
  pixiApp: {
    renderer: {
      gl,
      uid: 7,
      buffer: { _managedBuffers: { items: { rows: pixiRows, ring: { descriptor: { label: 'bunnies-opaque-rows-ring' }, _gpuData: { 7: { buffer: ringB, byteLength: 4096 } } } } } },
      geometry: { _managedGeometries: { items: { g: { attributes: { aRow: { buffer: pixiRows } }, buffers: [pixiRows], _gpuData: {} } } } },
      texture: { managedTextures: [{ label: 'textures/poses', pixelWidth: 8, pixelHeight: 2, _gpuData: { 7: { texture: poses } } }] },
    },
  },
};
globalThis.self = globalThis;
globalThis.pixiRenderer = px;
const { recordInWorker } = await import('../bench/glFrameRecorder.mjs');

const rows = new Float32Array(64).fill(1.5);
const movingBytes = new Float32Array(16);
const texels = new Uint8Array(8 * 4 * 2);
function frame() {
  const f = px.frameNumber;
  gl.bindBuffer(0x8892, f % 2 ? ringA : ringB);
  gl.bufferSubData(0x8892, 0, rows, 0, rows.length);
  movingBytes[0] = f;
  gl.bindBuffer(0x8892, moving);
  gl.bufferSubData(0x8892, 0, movingBytes);
  texels[16] = f & 255; // between the region's rows
  gl.activeTexture(0x84c0);
  gl.bindTexture(0x0de1, poses);
  gl.pixelStorei(0x0cf2, 8);
  gl.texSubImage2D(0x0de1, 0, 0, 0, 4, 2, RGBA, UNSIGNED_BYTE, texels, 0);
  gl.pixelStorei(0x0cf2, 0);
  gl.bindTexture(0x0de1, image);
  gl.texImage2D(0x0de1, 0, RGBA, RGBA, UNSIGNED_BYTE, { width: 2, height: 2 });
  gl.bindBuffer(0x8892, alloc);
  gl.bufferData(0x8892, 1024, 0x88e8);
  gl.drawArrays(4, 0, 6);
  px.frameNumber++;
}

async function record(uploadKit) {
  const loop = setInterval(frame, 3);
  try {
    return await recordInWorker({ ms: 150, uploadKit });
  } finally {
    clearInterval(loop);
  }
}

test('recordInWorker --upload-hashes: per buffer and texture, the frames that sent the bytes of the frame before again', async () => {
  const before = FakeGL.prototype.bufferSubData;
  const r = await record(uploadHashKit.toString());
  assert.equal(Object.hasOwn(gl, 'bufferSubData'), false, 'the wrapper was not taken off');
  assert.equal(FakeGL.prototype.bufferSubData, before);
  const uh = r.uploadHashes;
  const n = uh.framesCompared;
  assert.ok(n >= 4, `${n} frames compared`);
  const row = (name) => {
    const found = uh.rows.filter((x) => x.name === name);
    assert.equal(found.length, 1, `rows named ${name}: ${JSON.stringify(uh.rows.map((x) => x.name))}`);
    return found[0];
  };
  const a = row('bunnies-opaque-rows');
  const b = row('bunnies-opaque-rows-ring');
  assert.match(a.label, /^buffer#\d+$/);
  assert.deepEqual([a.sizeBytes, a.attributes], [4096, 'aRow']);
  assert.equal(a.framesUploaded + b.framesUploaded, n);
  assert.equal(a.sameAsFrameBefore + b.sameAsFrameBefore, n - 1, 'every frame but the first sent the frame before\'s rows');
  assert.equal(a.sameAsOwnLast, a.framesUploaded - 1);
  assert.equal(a.bytes, a.framesUploaded * rows.byteLength);
  const changing = uh.rows.find((x) => x.name === '' && x.label.startsWith('buffer#'));
  assert.deepEqual([changing.framesUploaded, changing.sameAsFrameBefore, changing.sameAsOwnLast], [n, 0, 0]);
  const tex = row('poses');
  assert.match(tex.label, /^texture#\d+$/);
  assert.deepEqual([tex.dims, tex.framesUploaded, tex.sameAsFrameBefore, tex.sameAsOwnLast, tex.bytes], [
    '8x2', n, n - 1, n - 1, n * 32,
  ]);
  const unread = uh.rows.find((x) => x.unread > 0);
  assert.deepEqual([unread.label.startsWith('texture#'), unread.unread, unread.sameAsFrameBefore], [true, n, 0]);
  assert.equal(uh.rows.length, 5, 'the allocation is no upload');
  assert.ok(uh.rows.every((x) => x.kbPerFrame > 0 && Number.isFinite(x.kbPerFrame)));
});

test('recordInWorker without the kit hashes nothing and names the buffer it uploads to', async () => {
  const r = await record(null);
  assert.equal(r.uploadHashes, null);
  assert.ok(r.detail.some((d) => /^bufferSubData buffer#\d+ \(bunnies-opaque-rows\)/.test(d.key)), JSON.stringify(r.detail.map((d) => d.key)));
  assert.ok(r.frames >= 4);
});
