// What a game sets on an entity reaches its mesh on the screen the next frame, with nothing else moving: Pixi packs a
// MESH layer again only when an epoch or a pose says so, and the entity's own setters (entity.tint, entity.alpha,
// setTileWorld, setLayer) wrote the mesh's columns without saying it. A flash on a wall's mesh never showed, and the
// next meshRenderer.tint of that frame did not either.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { Layer } from '../../src/core/layer.js';
import { buildMeshLayerScene } from '../helpers/meshLayerScene.mjs';

async function quietly(fn) {
  const saved = { log: console.log, warn: console.warn, info: console.info, debug: console.debug };
  console.log = console.warn = console.info = console.debug = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

const scene = await quietly(() => buildMeshLayerScene({ count: 3, layers: ['ground', 'roof'] }));
const [a, b] = scene.entities;
for (const e of scene.entities) Collider.setSize(e.index, 40, 20);

const rowsOf = (layer, e) => scene.rows(layer).filter((row) => row.entity === e.index);

/** `write`, then Pixi's frame: entity e's rows on `layer`. */
function after(write, e = a, layer = 'ground') {
  write();
  scene.frame();
  return rowsOf(layer, e);
}

scene.frame();

test('entity.tint and entity.alpha recolour its mesh', () => {
  assert.equal(rowsOf('ground', a).length, 2, 'a box is two triangles');
  for (const row of after(() => (a.tint = 0xff0000))) assert.equal((row.tint & 0xffffff) >>> 0, 0xff0000);
  for (const row of after(() => (a.alpha = 0))) assert.equal(row.tint >>> 24, 0);
  for (const row of after(() => (a.alpha = 1))) assert.equal(row.tint >>> 24, 255);
  // The entity's setter, then the component's, in one frame.
  const both = after(() => {
    b.tint = 0x00ff00;
    MeshRenderer.setTint(b.index, 0x0000ff);
  }, b);
  for (const row of both) assert.equal((row.tint & 0xffffff) >>> 0, 0x0000ff);
});

test('entity.setTileWorld and clearTile retile its mesh', () => {
  // Only a textured mesh tiles.
  const stretched = after(() => MeshRenderer.setTextureId(a.index, 1))[0].tile;
  const tiled = after(() => a.setTileWorld(32))[0].tile;
  assert.notDeepEqual(tiled, stretched);
  assert.deepEqual(after(() => a.clearTile())[0].tile, stretched);
});

test('entity.setLayer takes its mesh to the other layer', () => {
  assert.equal(after(() => a.setLayer('roof'), a, 'roof').length, 2);
  assert.equal(rowsOf('ground', a).length, 0);
  assert.equal(after(() => a.setLayer('ground')).length, 2);
  assert.equal(rowsOf('roof', a).length, 0);
});

test('a write that lands while Pixi packs the layer is drawn the next frame', () => {
  const batch = scene.px.customLayers.byId[Layer.get('ground').id].fillBatch;
  const upload = batch.upload;
  // A logic worker's last write of a flash, after Pixi read the rows and before its frame ends.
  batch.upload = function (count) {
    delete batch.upload;
    const sent = upload.call(this, count);
    a.tint = 0xffffff;
    return sent;
  };
  for (const row of after(() => (a.tint = 0x123456))) assert.equal((row.tint & 0xffffff) >>> 0, 0x123456);
  for (const row of after(() => {})) assert.equal((row.tint & 0xffffff) >>> 0, 0xffffff);
});

test('a mesh that fills its collider takes the new shape', () => {
  const widthOf = (rows) => {
    const x = rows.flatMap((row) => [row.corners[0], row.corners[2], row.corners[4]]);
    return Math.max(...x) - Math.min(...x);
  };
  assert.equal(widthOf(after(() => Collider.setSize(a.index, 60, 20))), 60);
  assert.equal(widthOf(after(() => (a.width = 80))), 80);
  assert.equal(after(() => (a.radius = 12)).length, 6, 'a circle is drawn as an octagon');
  assert.equal(after(() => Collider.makePolygon(a.index, [0, 0, 10, 0, 0, 10])).length, 1);
  assert.equal(Math.min(...after(() => Collider.setOffset(a.index, 5, 0))[0].corners), 0);
});

test('a mesh that fills an offset collider is drawn on the collider', () => {
  const at = { x: 300, y: 200 };
  after(() => {
    Collider.setSize(b.index, 40, 20);
    Collider.setOffset(b.index, 30, -50);
    Transform.x[b.index] = at.x;
    Transform.y[b.index] = at.y;
    // A quarter turn: the offset turns with the entity, as its body's shape does.
    Transform.rotC[b.index] = 0;
    Transform.rotS[b.index] = 1;
  }, b);
  const box = scene.drawnBox('ground', b.index);
  assert.deepEqual(box, { minX: at.x + 50 - 10, maxX: at.x + 50 + 10, minY: at.y + 30 - 20, maxY: at.y + 30 + 20 });
  // A mesh of its own is drawn from the entity's position, whatever its collider.
  after(() => MeshRenderer.setMesh(b.index, [0, 0, 8, 0, 0, 8]), b);
  assert.deepEqual(scene.drawnBox('ground', b.index), { minX: at.x - 8, maxX: at.x, minY: at.y, maxY: at.y + 8 });
});
