import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InstancedSpriteBatch, SPLIT_ROW_FLOATS, SPLIT_SHARED_FLOATS,
} from '../../src/render/instancedSpriteBatch.js';
import { GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { OPAQUE_KEYED_ROW_FLOATS } from '../../src/render/opaquePass.js';
import { TextureSource } from '../../src/vendor/pixi.min.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// E-82b: a split batch's rows of the render-queue memory are the GPU queue's: a 4-float pose stream, then the room of
// E-82's static stream, where the keyed pack writes the slots. DX-ONEPATH step 3: it draws keyed frames alone, with the
// programs that read the statics (no plain program, no static stream), so its uploads are the keyed tests' (gpuPackKeyed,
// instancedSpriteKeyed and the rest).

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();

const N = 500;

/** WebGL's statics helper (PixiGpuRecording.textureOps's shape). */
const STATICS = {
  maxSize: 16384,
  make: (bits, width, height, label) => new TextureSource({ width, height, label }),
  upload() {},
  scatter() {},
};

const makeBatch = (opts) => new InstancedSpriteBatch({ capacity: N, label: 'split-test', useWebGpu: false, shaders, ...opts });

test('N-719: the shared rows, an instance: its row word, its slot, then its opaque row or its G-buffer words in one place', () => {
  assert.equal(SPLIT_ROW_FLOATS, 1);
  assert.equal(SPLIT_SHARED_FLOATS, SPLIT_ROW_FLOATS + GPU_INDEXED_SLOT_FLOATS + Math.max(OPAQUE_KEYED_ROW_FLOATS, GPU_GBUF_FLOATS));
  assert.equal(SPLIT_SHARED_FLOATS, 5);
});

test('a split batch draws keyed frames alone: the by-row program over the row and slot streams, no plain program', () => {
  assert.throws(() => makeBatch({ split: true }), /split sprite batch draws keyed frames, which need the statics helper/);
  const batch = makeBatch({ split: true, statics: STATICS });
  assert.equal(batch.shader, null, 'no plain program');
  assert.deepEqual(batch.ring.geometries, [], 'no plain geometry');
  assert.equal(batch.mesh.shader, batch._rowShader);
  assert.equal(batch.geometry, batch.ring.rowGeometries[0]);
  const attrs = batch.geometry.attributes;
  assert.equal(attrs.aInstRow.offset, 0);
  assert.equal(attrs.aInstRow.stride, 4, 'a queue row an instance');
  assert.ok(attrs.aInstSlot, 'the slot stream');
  assert.equal(attrs.aInstXY, undefined, 'no pose stream');
  assert.equal(attrs.aInstScale, undefined, 'no static stream');
  // N-713's row stream follower: the row stream a word an instance (its queue row), in the CPU copy and both ring buffers.
  assert.equal(SPLIT_ROW_FLOATS, 1);
  assert.equal(batch.data.length, N * SPLIT_ROW_FLOATS);
  for (const buf of batch.ring.rows) assert.equal(buf.data.byteLength, N * 4, 'a ring buffer of a word an instance');
  assert.deepEqual(batch.drawVariants().map((v) => v.shader), [batch._rowShader]);
  assert.throws(() => batch.commitInstances(1), /draws keyed frames, not rows/);

  // A plain batch: its rows (15 floats) with the plain program, and nothing a split batch alone takes.
  const plain = makeBatch({ split: false, pixelDepth: { maps: new TextureSource({ width: 1, height: 1 }) }, stencilMark: true });
  assert.equal(plain.split, false);
  assert.equal(plain.geometry.attributes.aInstXY.stride, 60);
  assert.equal(plain.mesh.shader, plain.shader);
  assert.deepEqual(plain.drawVariants().map((v) => v.shader), [plain.shader]);
  assert.equal(plain.pixelDepthOn, false, 'pixel depth is a split batch\'s');
  assert.equal(plain.stencilMarkOn, false, 'so is the mark');
  assert.equal(plain.enablePixelDepth(new TextureSource({ width: 1, height: 1 })), false);
  assert.equal(plain.faceMesh(1, 1, new TextureSource({ width: 1, height: 1 })), null, 'no pass for the light');
});
