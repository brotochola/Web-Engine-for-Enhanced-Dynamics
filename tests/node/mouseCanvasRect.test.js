import test from 'node:test';
import assert from 'node:assert/strict';

import { Mouse } from '../../src/core/mouse.js';

// Review G7. pointerup read the canvas box twice, once for the position and
// once for the inside test. It reads it once now and uses it for both.

function canvas(rect) {
  return {
    reads: 0,
    getBoundingClientRect() {
      this.reads++;
      return rect;
    },
  };
}

test('positions are canvas-relative and pointerup reads the canvas box once', () => {
  Mouse.initialize(new SharedArrayBuffer(Mouse.BUFFER_SIZE));
  Mouse.reset();
  Mouse.isDebugToolActive = false;
  const el = canvas({ left: 100, top: 50, right: 740, bottom: 530 });
  const ev = (clientX, clientY, buttons) => ({
    pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX, clientY, currentTarget: el,
  });

  Mouse.pointerDown(ev(130, 80, 1));
  assert.equal(Mouse.canvasXAt(0), 30);
  assert.equal(Mouse.canvasYAt(0), 30);

  el.reads = 0;
  Mouse.pointerUp(ev(140, 95, 0));
  assert.equal(el.reads, 1, 'one box read for the position and the inside test');
  assert.equal(Mouse.canvasXAt(0), 40);
  assert.equal(Mouse.canvasYAt(0), 45);
  assert.equal(Mouse.isPresent, true, 'released inside: the cursor stays');

  Mouse.pointerDown(ev(130, 80, 1));
  el.reads = 0;
  Mouse.pointerUp(ev(900, 80, 0));
  assert.equal(el.reads, 1);
  assert.equal(Mouse.isPresent, false, 'released outside: the cursor leaves');
});

// A canvas drawn at 640 x 360 and shown larger (GameEngine's container with autoResize: false: the canvas fills it; or a
// game's own CSS). The pointer was read in the page's pixels, so a click landed off what it pointed at.
test('a canvas shown at another size than it draws: the pointer is in canvas pixels, and in the world under it', () => {
  Mouse.initialize(new SharedArrayBuffer(Mouse.BUFFER_SIZE));
  Mouse.reset();
  Mouse.isDebugToolActive = false;
  const el = canvas({ left: 100, top: 50, right: 1380, bottom: 770, width: 1280, height: 720 });
  const camera = { x: 1000, y: 2000, zoom: 2, rotation: 0, canvasWidth: 640, canvasHeight: 360 };
  Mouse.pointerDown({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 100 + 1280, clientY: 50 + 360, currentTarget: el }, camera);
  assert.deepEqual([Mouse.canvasXAt(0), Mouse.canvasYAt(0)], [640, 180], 'its right edge, half way down');
  assert.deepEqual([Mouse.x, Mouse.y], [1000 + 320, 2000 + 90]);

  // Two fingers: the same scale for each slot.
  Mouse.reset();
  Mouse.pointerDown({ pointerId: 2, pointerType: 'touch', button: 0, buttons: 1, clientX: 100, clientY: 50, currentTarget: el }, camera);
  Mouse.pointerDown({ pointerId: 3, pointerType: 'touch', button: 0, buttons: 1, clientX: 740, clientY: 410, currentTarget: el }, camera);
  assert.deepEqual([Mouse.canvasXAt(1), Mouse.canvasYAt(1)], [320, 180]);
  Mouse.reset();
});
