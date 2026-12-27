// N-718: the debug overlay draws an entity without a body where the logic frame Pixi shows has it (the capture slot the
// drawn queue slot was built from, logicCapture.js), not where logic's newest frame has it: the selected APC's box,
// drawn from the live columns a frame or two ahead of its sprite, shook on the screen around it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DebugCanvas } from '../../src/core/debug/rendering/debugCanvas.js';
import { DEBUG_FLAGS } from '../../src/core/debug/debugFlags.js';
import { Transform, LINK_LIVES_ENDED } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Collider } from '../../src/components/collider.js';
import { RENDER_QUEUE_CAMERA_BYTES, createRenderQueueCameraViews } from '../../src/render/renderQueueLayout.js';
import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, CAPTURE_SYNC, bindCapture, captureSlotBytes,
} from '../../src/util/logicCapture.js';

const ctx = new Proxy({}, {
  get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => {}),
  set: () => true,
});

/** One entity at (liveX, 50) in logic's newest frame; the queue slot Pixi draws was built from capture frame 1. */
function setup(liveX) {
  const n = 1;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(n)), n);
  // The pose columns live in the render-queue memory in a scene; here arrays of their own.
  Transform.x = new Float32Array([liveX]);
  Transform.y = new Float32Array([50]);
  Transform.rotC = new Float32Array([1]);
  Transform.rotS = new Float32Array([0]);
  Transform.z = new Float32Array(n);
  Transform.active[0] = 1;
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(n)), n);
  SpriteRenderer.active[0] = 1;
  SpriteRenderer.anchorX[0] = 0.5;
  SpriteRenderer.anchorY[0] = 0.5;
  SpriteRenderer.scaleX[0] = 1;
  SpriteRenderer.scaleY[0] = 1;
  SpriteRenderer.inheritTransformRotation[0] = 1;
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(n)), n);

  // The render-queue memory's capture: its header, then its slots.
  const headerByte = 8;
  const slotBytes = [];
  let at = headerByte + CAPTURE_HEADER_BYTES;
  for (let s = 0; s < CAPTURE_SLOTS; s++) {
    at = (at + 7) & ~7;
    slotBytes.push(at);
    at += captureSlotBytes(n);
  }
  const buffer = new SharedArrayBuffer((at + 7) & ~7);
  const capture = bindCapture(buffer, headerByte, slotBytes, n);
  // Logic's frame 1: the entity at (100, 50).
  const slot = capture.slots[0];
  slot.x[0] = 100;
  slot.y[0] = 50;
  slot.rotC[0] = 1;
  slot.rotS[0] = 0;
  slot.active[0] = 1;
  slot.life[0] = Transform.life[0];
  Atomics.store(capture.sync, CAPTURE_SYNC.LIVES_0, Atomics.load(Transform.links, LINK_LIVES_ENDED));
  Atomics.store(capture.sync, CAPTURE_SYNC.READY, 1);

  // Queue frame 1 (slot A) published and drawn: camera at the origin, built from capture frame 1.
  const cameraA = new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES);
  const cameraB = new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES);
  const a = createRenderQueueCameraViews(cameraA);
  a.camera[0] = 1;
  a.captureFrame[0] = 1;
  const sync = new SharedArrayBuffer(16);
  new Int32Array(sync)[0] = 1;

  const scene = {
    buffers: { renderQueueSync: sync, renderQueueCameraA: cameraA, renderQueueCameraB: cameraB },
    renderQueueMemory: { buffer, layout: { collect: { logicPoseHeaderByte: headerByte, logicPoseBytes: slotBytes, entities: n } } },
  };
  const flags = { isEnabled: (f) => f === DEBUG_FLAGS.SHOW_SELECTED_ENTITY, getSelectedEntity: () => 0 };
  const dc = new DebugCanvas({ scene, debugFlags: flags, tools: null });
  dc._canvas = { width: 800, height: 600 };
  dc._ctx = ctx;
  dc.hasActiveVisualization = () => true;
  dc._drawHud = () => {};
  return { dc, capture, slot };
}

/** The selection box's left edge (the 20 px fallback box, anchored at its middle). */
function boxLeft(dc) {
  const q = dc.physics._quad;
  return Math.min(q[0], q[2], q[4], q[6]);
}

test('the selection box of an entity without a body is where the drawn logic frame has it', () => {
  const { dc } = setup(140);
  dc.render();
  assert.equal(boxLeft(dc), 90);
  // Transform's live columns are back after the draw.
  assert.equal(Transform.x[0], 140);
});

test('a logic frame whose slot logic rewrote is not drawn: the live columns are', () => {
  const { dc, capture } = setup(140);
  Atomics.store(capture.sync, CAPTURE_SYNC.READY, 1 + CAPTURE_SLOTS);
  dc.render();
  assert.equal(boxLeft(dc), 130);
});

test('an entity whose life ended since the drawn frame is not drawn', () => {
  const { dc, capture, slot } = setup(140);
  slot.life[0] = Transform.life[0];
  Atomics.store(capture.sync, CAPTURE_SYNC.LIVES_0, Atomics.load(Transform.links, LINK_LIVES_ENDED));
  Transform.endLife(0);
  Transform.beginLife(0); // another entity in the slot
  dc.physics._quad.fill(-1);
  dc.render();
  assert.equal(boxLeft(dc), -1);
  assert.equal(Transform.active[0], 1);
});
