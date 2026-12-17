// The view the particle layers give each batch every frame (src/render/pixi/particleLayers.js, src/render/viewBox.js): the
// world the camera shows as a box, turned with the camera, scaled by its zoom, and a margin of screen px round it. A batch
// draws the particles whose calls reach into the box, so a particle in any corner of the view has to be inside it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PixiParticleLayers } from '../../src/render/pixi/particleLayers.js';

/** Screen px round the view in which particles are drawn too. */
const MARGIN = 32;
const WIDTH = 1280;
const HEIGHT = 720;

/** The layers of a renderer whose camera is `camera`, with two batches that keep the view they were given. */
function layersOf(camera = {}) {
  const worker = {
    canvasWidth: WIDTH, canvasHeight: HEIGHT, _renderZoom: 1, _renderCameraX: 0, _renderCameraY: 0, _renderCameraRot: 0,
    _queueParticleClock: NaN, ...camera,
  };
  const layers = new PixiParticleLayers(worker);
  const views = [];
  for (const drawnParticles of [3, 4]) layers.batches.push({ drawnParticles, update: (clock, view) => views.push(Array.from(view)) });
  return { layers, views };
}

/** The view of one frame: min x, min y, max x, max y. */
function viewOf(camera) {
  const { layers, views } = layersOf(camera);
  layers.update();
  assert.equal(views.length, 2, 'both batches are given the view');
  assert.deepEqual(views[0], views[1]);
  return views[0];
}

const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-2, `${what}: ${actual}, not ${expected}`);
function assertBox(view, expected, what) {
  expected.forEach((value, k) => near(view[k], value, `${what}, edge ${k}`));
}

/** The four corners of the camera's view, turned by `rotation` about its middle, in world px. */
function cornersOf({ x = 0, y = 0, zoom = 1, rotation }) {
  const halfX = WIDTH / zoom / 2;
  const halfY = HEIGHT / zoom / 2;
  const [middleX, middleY] = [x + halfX, y + halfY];
  const [c, s] = [Math.cos(rotation), Math.sin(rotation)];
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => [middleX + sx * halfX * c - sy * halfY * s, middleY + sx * halfX * s + sy * halfY * c]);
}

test('at rotation 0 the view is the screen with a margin of 32 px, from the camera\'s corner', () => {
  assertBox(viewOf({}), [-MARGIN, -MARGIN, WIDTH + MARGIN, HEIGHT + MARGIN], 'camera at the origin');
  assertBox(viewOf({ _renderCameraX: 100, _renderCameraY: -50 }), [100 - MARGIN, -50 - MARGIN, 100 + WIDTH + MARGIN, -50 + HEIGHT + MARGIN], 'camera moved');
});

test('a turned camera\'s view holds every corner of the turned screen, whichever way it turns', () => {
  for (const rotation of [Math.PI / 4, -Math.PI / 4, 0.3, -1, Math.PI / 2, 2.5]) {
    for (const camera of [{ x: 0, y: 0 }, { x: 300, y: -200 }]) {
      const view = viewOf({ _renderCameraX: camera.x, _renderCameraY: camera.y, _renderCameraRot: rotation });
      for (const [cornerX, cornerY] of cornersOf({ ...camera, rotation })) {
        assert.ok(cornerX >= view[0] && cornerX <= view[2] && cornerY >= view[1] && cornerY <= view[3],
          `a corner (${cornerX.toFixed(1)}, ${cornerY.toFixed(1)}) of a view turned ${rotation} is outside ${view.map((v) => v.toFixed(1))}`);
      }
    }
  }
});

test('turned 45 degrees the view is the box round the turned screen, and a quarter turn swaps its sides', () => {
  const half = ((WIDTH + HEIGHT) / 2) * Math.SQRT1_2;
  const [middleX, middleY] = [WIDTH / 2, HEIGHT / 2];
  const turned = [middleX - half - MARGIN, middleY - half - MARGIN, middleX + half + MARGIN, middleY + half + MARGIN];
  assertBox(viewOf({ _renderCameraRot: Math.PI / 4 }), turned, 'turned 45 degrees');
  assertBox(viewOf({ _renderCameraRot: -Math.PI / 4 }), turned, 'turned the other way');
  const sideways = [middleX - HEIGHT / 2 - MARGIN, middleY - WIDTH / 2 - MARGIN, middleX + HEIGHT / 2 + MARGIN, middleY + WIDTH / 2 + MARGIN];
  assertBox(viewOf({ _renderCameraRot: Math.PI / 2 }), sideways, 'a quarter turn');
  const view = viewOf({ _renderCameraRot: Math.PI / 4 });
  assert.ok(view[1] < -300, 'a particle above the unturned screen, in the corner of the turned one, is inside');
});

test('zoom scales the view: the screen is that much less of the world, and the margin that many screen px', () => {
  assertBox(viewOf({ _renderZoom: 2 }), [-MARGIN, -MARGIN, WIDTH / 2 + MARGIN, HEIGHT / 2 + MARGIN], 'zoomed in to 2');
  assertBox(viewOf({ _renderZoom: 4, _renderCameraX: 10, _renderCameraY: 20 }), [10 - MARGIN, 20 - MARGIN, 10 + WIDTH / 4 + MARGIN, 20 + HEIGHT / 4 + MARGIN], 'zoomed in to 4');
  assertBox(viewOf({ _renderZoom: 0.5 }), [-2 * MARGIN, -2 * MARGIN, 2 * WIDTH + 2 * MARGIN, 2 * HEIGHT + 2 * MARGIN], 'zoomed out to 0.5: the margin is as many world px as it takes to be 32 screen px');
  assertBox(viewOf({ _renderZoom: 0 }), [-MARGIN, -MARGIN, WIDTH + MARGIN, HEIGHT + MARGIN], 'no zoom is the same as 1');
  // Turned and zoomed together.
  const view = viewOf({ _renderZoom: 2, _renderCameraRot: Math.PI / 4 });
  const half = ((WIDTH / 2 + HEIGHT / 2) / 2) * Math.SQRT1_2;
  assertBox(view, [WIDTH / 4 - half - MARGIN, HEIGHT / 4 - half - MARGIN, WIDTH / 4 + half + MARGIN, HEIGHT / 4 + half + MARGIN], 'turned and zoomed in');
  for (const [cornerX, cornerY] of cornersOf({ zoom: 2, rotation: Math.PI / 4 })) {
    assert.ok(cornerX >= view[0] && cornerX <= view[2] && cornerY >= view[1] && cornerY <= view[3]);
  }
});

test('the particles drawn are the sum of what the batches drew, counted again every frame', () => {
  const { layers } = layersOf();
  layers.update();
  assert.equal(layers.drawn, 7);
  layers.batches[0].drawnParticles = 0;
  layers.update();
  assert.equal(layers.drawn, 4);
  layers.batches.length = 0;
  layers.update();
  assert.equal(layers.drawn, 0);
});
