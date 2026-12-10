import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Tween, TWEEN_KIND_ZOOM, tweenBufferBytes } from '../../src/core/tween.js';

function setup() {
  Tween.bind(new SharedArrayBuffer(tweenBufferBytes(4, 2)), 4, 2);
  const data = new Float32Array(Camera.FLOAT_COUNT);
  data[Camera.IDX_ZOOM] = 1;
  data[Camera.IDX_TARGET_ZOOM] = 1;
  Camera.initialize(data, 800, 600);
  for (const key of ['alpha', 'scaleX', 'scaleY']) SpriteRenderer[key] = new Float32Array(2).fill(1);
  SpriteRenderer.active = new Uint8Array(2).fill(1);
  SpriteRenderer.tint = new Uint32Array(2).fill(0xffffff);
}

test('cancelling entity 0\'s tweens, or its despawn, leaves the camera\'s zoom tween', () => {
  for (const end of [() => Tween.cancel(0), () => Tween.cancelForDespawn(0)]) {
    setup();
    const fade = Tween.to(0, { alpha: 0 }, 100);
    const zoom = Tween.toZoom(2, 100);
    end();
    assert.equal(Tween.active[fade], 0, 'the fade is cancelled');
    assert.equal(Tween.active[zoom], 1, 'the zoom is not');
    Tween.tick(100);
    assert.equal(Camera.targetZoom, 2);
  }
  Tween.unbind();
});

test('Tween.cancel with the zoom kind cancels the zoom, whatever the entity', () => {
  setup();
  const fade = Tween.to(1, { alpha: 0 }, 100);
  const zoom = Tween.toZoom(2, 100);
  Tween.cancel(1, TWEEN_KIND_ZOOM);
  assert.equal(Tween.active[zoom], 0);
  assert.equal(Tween.active[fade], 1);
  Tween.unbind();
});

test('Tween.toZoom with 0 ms waits for its delay, as Tween.to does', () => {
  setup();
  const slot = Tween.toZoom(2, 0, undefined, { delay: 100 });
  assert.equal(Camera.targetZoom, 1, 'not before the delay');
  assert.ok(slot >= 0);
  Tween.tick(99);
  assert.equal(Camera.targetZoom, 1);
  Tween.tick(2);
  assert.equal(Camera.targetZoom, 2);
  // And with no delay at all it is applied at the call.
  assert.equal(Tween.toZoom(3, 0), -1);
  assert.equal(Camera.targetZoom, 3);
  Tween.unbind();
});
