// Scenery layers (static, tiling, tilemap) under the camera: a layer's parallax and its tilemap's scale hold when the view
// is turned (Camera.setAngle, a shake with a turn). The turned view is the unturned one turned about the canvas's centre.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PixiScenery } from '../../src/render/pixi/scenery.js';
import { Container, Geometry, Matrix, Mesh, Shader, TextureSource } from '../../src/vendor/pixi.min.js';

const CANVAS_W = 800;
const CANVAS_H = 600;

/** A layer's picture: where the camera puts points of its own space on the screen. */
function onScreen(layer, camera, points) {
  const scenery = new PixiScenery({ canvasWidth: CANVAS_W, canvasHeight: CANVAS_H });
  const object = new Container();
  scenery.layers[3] = { displayObject: object, ...layer };
  scenery.applyCamera(camera.zoom, camera.x, camera.y, camera.rot);
  object.updateLocalTransform();
  const m = new Matrix().copyFrom(object.localTransform);
  return points.map(([x, y]) => [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty]);
}

test('a turned view shows each scenery layer as the unturned one does, turned about the screen\'s centre', () => {
  const points = [[0, 0], [500, 0], [0, 320], [731, 444]];
  const layers = {
    world: { kind: 'static', sx: 1, sy: 1, px: 1, py: 1 },
    'far (parallax)': { kind: 'tiling', sx: 1, sy: 1, px: 0.5, py: 0.25 },
    'tilemap with its own scale': { kind: 'tilemap', sx: 2, sy: 0.5, px: 1, py: 1 },
  };
  for (const [name, layer] of Object.entries(layers)) {
    for (const rot of [1e-6, 0.3, -2]) {
      const camera = { zoom: 1.5, x: 900, y: 400 };
      const flat = onScreen(layer, { ...camera, rot: 0 }, points);
      const turned = onScreen(layer, { ...camera, rot }, points);
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      flat.forEach(([x, y], i) => {
        const dx = x - CANVAS_W / 2;
        const dy = y - CANVAS_H / 2;
        const want = [CANVAS_W / 2 + dx * c - dy * s, CANVAS_H / 2 + dx * s + dy * c];
        for (const axis of [0, 1]) {
          assert.ok(Math.abs(turned[i][axis] - want[axis]) < 0.01,
            `${name}, turned ${rot}: point ${points[i]} at ${turned[i]}, not ${want}`);
        }
      });
    }
  }
});

test('a tilemap that goes takes its pages\' geometry, shaders and tile textures with it', () => {
  const scenery = new PixiScenery({ canvasWidth: CANVAS_W, canvasHeight: CANVAS_H });
  const gone = [];
  const told = (name, thing) => {
    thing.on('destroy', () => gone.push(name));
    return thing;
  };
  const page = () => {
    const geometry = told('geometry', new Geometry({ attributes: { aPosition: new Float32Array(8) }, indexBuffer: new Uint32Array(6) }));
    const shader = () => told('shader', new Shader({ glProgram: {}, resources: {} }));
    const mesh = new Mesh({ geometry, shader: shader() });
    const normalMesh = new Mesh({ geometry, shader: shader() });
    return { mesh, normalMesh, gidSource: told('gids', new TextureSource({ width: 1, height: 1 })), buffers: geometry.buffers.slice() };
  };
  const pages = [page(), page()];
  const container = new Container();
  for (const { mesh, normalMesh } of pages) container.addChild(mesh, normalMesh);
  const buffers = pages.flatMap((p) => p.buffers);
  for (const buffer of buffers) buffer.on('destroy', () => gone.push('buffer'));
  scenery._destroyTilemapPages({ pages, normalContainer: null });
  const count = (name) => gone.filter((g) => g === name).length;
  assert.deepEqual(
    { geometry: count('geometry'), shader: count('shader'), gids: count('gids'), buffer: count('buffer') },
    { geometry: 2, shader: 4, gids: 2, buffer: buffers.length },
  );
  assert.equal(container.children.length, 0);
  assert.equal(pages.length, 0);
});
