// DX-VOLUME on real code: what a ShadowCaster's volume (the internal VolumeShadowCaster) writes to its mesh slot, the layer it
// joins and keeps, its floor scale down to the row, the row it turns on for a class without a MeshRenderer, the mesh it refuses,
// and what a scene gets for lighting.maxVolumes.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { Transform } from '../../src/components/transform.js';
import { VolumeShadowCaster, holdsVolume, resetVolumeShadowCasterWarns } from '../../src/components/volumeShadowCaster.js';
import { Layer } from '../../src/core/layer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { MESH_UV_FILL_FLOATS, FILL_ROW } from '../../src/render/colliderFillBatch.js';
import { packMeshUvFill } from '../reference/meshUvFill.mjs';
import { collectComponents } from '../../src/util/utils.js';
import { DEFAULT_LAYERS, LAYER_KIND, LIGHTING_DEFAULTS, VOLUME_LAYER, VOLUME_LAYER_Z } from '../../src/util/configDefaults.js';
import { resolveGroundScaleY } from '../../src/util/lightRadius.js';

const ENTITIES = 6;

function setup({ verts = 256, indices = 1024 } = {}) {
  MeshGeometry.reset();
  MeshGeometry.initializeArrays(new SharedArrayBuffer(MeshGeometry.getBufferSize(verts, indices, ENTITIES)), verts, indices, ENTITIES);
  MeshRenderer.initializeArrays(new SharedArrayBuffer(MeshRenderer.getBufferSize(ENTITIES)), ENTITIES);
  VolumeShadowCaster.initializeArrays(new SharedArrayBuffer(VolumeShadowCaster.getBufferSize(ENTITIES)), ENTITIES);
  VolumeShadowCaster.defaultFloorScaleY = 1;
  Layer.initializeFromConfig({ [VOLUME_LAYER]: { kind: LAYER_KIND.MESH, zIndex: VOLUME_LAYER_Z, sunProjected: true, volumeFloor: true } }, DEFAULT_LAYERS);
  resetVolumeShadowCasterWarns();
}

/**
 * Entity `index`'s volume as a ShadowCaster drives it (E-533: VolumeShadowCaster's statics, by index): `ownMesh` when the
 * entity's class lists MeshRenderer. Its setters chain, as the tests below write them.
 */
function volume(index, ownMesh = true) {
  const v = {
    get floorScaleY() {
      return VolumeShadowCaster.floorScaleY[index];
    },
    setBox(...args) {
      VolumeShadowCaster.setBox(index, ownMesh, ...args);
      return v;
    },
    addLevel(...args) {
      VolumeShadowCaster.addLevel(index, ownMesh, ...args);
      return v;
    },
    addBox(...args) {
      VolumeShadowCaster.addBox(index, ownMesh, ...args);
      return v;
    },
    setHull(...args) {
      VolumeShadowCaster.setHull(index, ownMesh, ...args);
      return v;
    },
    clear() {
      VolumeShadowCaster.clear(index, ownMesh);
      return v;
    },
  };
  return v;
}

function renderer(index) {
  const r = Object.create(MeshRenderer.prototype);
  Object.defineProperty(r, 'index', { value: index });
  return r;
}

function mesh(i) {
  const at = MeshGeometry.vertOffset[i];
  const n = MeshGeometry.vertCount[i];
  const xy = [];
  const heights = [];
  for (let v = 0; v < n; v++) {
    xy.push(MeshGeometry.vertexX[at + v], MeshGeometry.vertexY[at + v]);
    heights.push(MeshGeometry.uvU[at + v]);
  }
  const ixAt = MeshGeometry.indexOffset[i];
  const indices = Array.from(MeshGeometry.indices.subarray(ixAt, ixAt + MeshGeometry.indexCount[i]));
  return { n, xy, heights, indices };
}

function warnings(run) {
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    run();
  } finally {
    console.warn = warn;
  }
  return seen;
}

beforeEach(() => setup());
afterEach(() => {
  VolumeShadowCaster.clearArrays();
  MeshRenderer.clearArrays();
  MeshGeometry.reset();
  Layer.reset();
});

test('setBox: the floor ring, the roof ring, the roof and four sides; no floor face', () => {
  volume(1).setBox(100, 40, 30);
  const { n, xy, heights, indices } = mesh(1);
  assert.equal(n, 8);
  assert.deepEqual(xy.slice(0, 8), [-50, -20, 50, -20, 50, 20, -50, 20]);
  assert.deepEqual(xy.slice(8), [-50, -20, 50, -20, 50, 20, -50, 20]);
  assert.deepEqual(heights, [0, 0, 0, 0, 30, 30, 30, 30]);
  assert.equal(indices.length, 30);
  for (let t = 0; t < 6; t++) assert.ok(indices[t] >= 4, 'the roof is made of roof corners');
  assert.equal(MeshGeometry.hasUv[1], 1);
});

test('setBox: its centre and a smaller roof', () => {
  volume(1).setBox(100, 40, 30, { offsetX: 5, offsetY: -20, topScale: 0.5 });
  const { xy } = mesh(1);
  assert.deepEqual(xy.slice(0, 2), [-45, -40]);
  assert.deepEqual(xy.slice(4, 6), [55, 0]);
  assert.deepEqual(xy.slice(8, 10), [-20, -30]);
  assert.deepEqual(xy.slice(12, 14), [30, -10]);
});

test('addLevel stacks: each level after what the volume has, its indices on its own corners', () => {
  const v = volume(2);
  v.addLevel([-10, -5, 10, -5, 10, 5, -10, 5], 0, 13);
  v.addLevel([-8, -4, 8, -4, 8, 4, -8, 4], 13, 27, [-5, -3, 5, -3, 5, 3, -5, 3]);
  const { n, xy, heights, indices } = mesh(2);
  assert.equal(n, 16);
  assert.deepEqual(heights, [0, 0, 0, 0, 13, 13, 13, 13, 13, 13, 13, 13, 27, 27, 27, 27]);
  assert.deepEqual(xy.slice(24, 26), [-5, -3]);
  assert.equal(indices.length, 60);
  assert.ok(indices.slice(30).every((c) => c >= 8), 'the second level uses its own corners');
  assert.ok(indices.slice(0, 30).every((c) => c < 8));
});

test('addLevel takes objects, and an outline that is not convex', () => {
  const v = volume(2);
  v.addLevel([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 20 }, { x: 0, y: 20 }], 0, 9);
  const { n, indices } = mesh(2);
  assert.equal(n, 12);
  assert.equal(indices.length, 12 + 36, 'four roof triangles, twelve on the sides');
});

test('levels leave no holes: an arena with room for the volumes exactly holds them', () => {
  setup({ verts: 5 * 20, indices: 5 * 78 });
  const seen = warnings(() => {
    for (let i = 0; i < 5; i++) {
      const v = volume(i);
      v.setBox(10, 10, 10);
      v.addLevel([-1, -1, 1, -1, 1, 1, 0, 2, -1, 1, -2, 0], 10, 20);
    }
  });
  assert.deepEqual(seen, []);
  for (let i = 0; i < 5; i++) assert.equal(MeshGeometry.vertCount[i], 20);
});

test('setBox replaces the volume; addLevel on nothing starts one; clear leaves none', () => {
  const v = volume(1);
  v.setBox(10, 10, 10);
  v.addLevel([-1, -1, 1, -1, 1, 1], 10, 20);
  assert.equal(mesh(1).n, 14);
  v.setBox(10, 10, 10);
  assert.equal(mesh(1).n, 8);
  v.clear();
  assert.equal(MeshGeometry.vertOffset[1], -1);
});

test('DX-ADDBOX: addBox adds setBox\'s box from its bottom to its top, as the same addLevel would', () => {
  volume(1).setBox(100, 40, 30).addBox(20, 10, 30, 50, { offsetX: 25, offsetY: -5, topScale: 0.5 });
  const byBox = mesh(1);
  volume(2).setBox(100, 40, 30).addLevel([15, -10, 35, -10, 35, 0, 15, 0], 30, 50, [20, -7.5, 30, -7.5, 30, -2.5, 20, -2.5]);
  assert.deepEqual(byBox, mesh(2));
  assert.equal(byBox.n, 16, 'the house\'s 8 corners kept, the tower\'s 8 after them');
  assert.deepEqual(byBox.heights.slice(8), [30, 30, 30, 30, 50, 50, 50, 50]);
  assert.ok(byBox.indices.slice(30).every((c) => c >= 8), 'the tower uses its own corners');
});

test('DX-ADDBOX: addBox on nothing starts a volume; two boxes side by side; setBox after replaces them', () => {
  const v = volume(3, false);
  v.addBox(10, 10, 0, 20);
  assert.equal(holdsVolume(3), true);
  assert.equal(MeshRenderer.active[3], 0, 'the row comes on once the entity is live');
  v.addBox(10, 10, 0, 40, { offsetX: 10 });
  const { n, heights, xy } = mesh(3);
  assert.equal(n, 16);
  assert.deepEqual(heights.slice(12), [40, 40, 40, 40]);
  assert.deepEqual(xy.slice(16, 18), [5, -5]);
  v.setBox(10, 10, 10);
  assert.equal(mesh(3).n, 8);
});

test('DX-ADDBOX: addBox refuses a box with no size, a top at or under its bottom, or a NaN, and keeps the volume', () => {
  const v = volume(1).setBox(10, 10, 10);
  const seen = warnings(() => {
    v.addBox(0, 10, 10, 20);
    v.addBox(10, 10, 20, 20);
    v.addBox(10, 10, NaN, 20);
    v.addBox(10, 10, 0, 20, { topScale: -1 });
  });
  assert.equal(mesh(1).n, 8, 'the box it had');
  assert.equal(seen.length, 3, 'a size, a NaN and a topScale: each kind warned once');
  for (const m of seen) assert.match(m, /addBox/);
});

test('DX-ADDBOX: an arena with no room for one more box leaves the volume as it was', () => {
  setup({ verts: 12, indices: 64 });
  const v = volume(1).setBox(10, 10, 10);
  const seen = warnings(() => v.addBox(4, 4, 10, 20));
  assert.ok(seen.length >= 1, 'the arena says it is full');
  assert.equal(mesh(1).n, 8);
  assert.equal(holdsVolume(1), true);
});

test('setHull: heights in the U column, no face on the floor, no point left inside', () => {
  // A box, and two points inside it.
  const points = [0, 0, 0, 20, 0, 0, 20, 10, 0, 0, 10, 0, 0, 0, 30, 20, 0, 30, 20, 10, 30, 0, 10, 30, 10, 5, 0, 10, 5, 15];
  volume(1).setHull(points);
  const { n, xy, heights, indices } = mesh(1);
  assert.equal(n, 8);
  assert.equal(indices.length, 30, 'twelve hull triangles, less the two on the floor');
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    assert.ok(tri.some((c) => heights[c] > 0), 'no triangle lies on the floor');
  }
  const sorted = [];
  for (let v = 0; v < n; v++) sorted.push(`${xy[v * 2]},${xy[v * 2 + 1]},${heights[v]}`);
  assert.deepEqual(new Set(sorted).size, 8);
  assert.ok(sorted.includes('20,10,30'));
  assert.ok(!sorted.includes('10,5,15'), 'an inner point goes');
});

test('setHull reads objects, and a height below the floor as the floor', () => {
  const corners = [[0, 0, -5], [20, 0, -5], [20, 10, -5], [0, 10, -5], [0, 0, 30], [20, 0, 30], [20, 10, 30], [0, 10, 30]];
  volume(1).setHull(corners.map(([x, y, z]) => ({ x, y, z })));
  const { heights } = mesh(1);
  assert.equal(Math.min(...heights), 0);
  assert.equal(Math.max(...heights), 30);
});

test('points that enclose nothing leave the volume as it was, and warn once', () => {
  const v = volume(1);
  v.setBox(10, 10, 10);
  const seen = warnings(() => {
    v.setHull([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    v.setHull([0, 0, 0, 1, 0, 0]);
  });
  assert.equal(seen.length, 1);
  assert.equal(mesh(1).n, 8);
});

test('a volume joins its layer and stays there when the entity changes layer', () => {
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  volume(1).setBox(10, 10, 10);
  assert.ok(MeshRenderer.layerMask[1] & bit);
  const entity = { index: 1, _hasComponents: { MeshRenderer: true, ShadowCaster: true } };
  GameObject.prototype.setLayers.call(entity, ['entities']);
  assert.equal(MeshRenderer.layerMask[1], Layer.entitiesMask() | bit);
  const plain = { index: 2, _hasComponents: { MeshRenderer: true } };
  GameObject.prototype.setLayers.call(plain, ['entities']);
  assert.equal(MeshRenderer.layerMask[2], Layer.entitiesMask(), 'a mesh without a volume is routed as before');
});

test('an entity with no volume stays off the layer, where its collider would fill in black', () => {
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  const entity = { index: 1, _hasComponents: { MeshRenderer: true, ShadowCaster: true } };
  GameObject.prototype.setLayers.call(entity, ['entities']);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0, 'never had a volume');
  const v = volume(1);
  v.setBox(10, 10, 10);
  assert.ok(MeshRenderer.layerMask[1] & bit);
  v.clear();
  assert.equal(MeshRenderer.layerMask[1] & bit, 0, 'cleared');
  GameObject.prototype.setLayers.call(entity, ['entities']);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0);
});

test('floorScaleY marks a held volume: the camera\'s by default, an option validated as groundScaleY is, 0 once cleared', () => {
  VolumeShadowCaster.defaultFloorScaleY = 0.5;
  const v = volume(1);
  assert.equal(v.floorScaleY, 0, 'no volume yet');
  assert.equal(holdsVolume(1), false);
  v.setBox(10, 10, 10);
  assert.equal(v.floorScaleY, 0.5, "config.camera's");
  assert.equal(holdsVolume(1), true);
  MeshRenderer.renderDirty[1] = 0;
  const epoch = MeshRenderer.paintEpoch[0];
  v.setBox(10, 10, 10, { floorScaleY: 0.7 });
  assert.equal(v.floorScaleY, Math.fround(0.7));
  assert.equal(MeshRenderer.renderDirty[1], 1, 'a new scale marks the row');
  assert.equal(MeshRenderer.paintEpoch[0], epoch + 1);
  v.addLevel([-1, -1, 1, -1, 1, 1], 10, 20);
  assert.equal(v.floorScaleY, Math.fround(0.7), 'a level without one keeps the volume\'s');
  v.setBox(10, 10, 10, { floorScaleY: -1 });
  assert.equal(v.floorScaleY, Math.fround(resolveGroundScaleY(-1)));
  v.clear();
  assert.equal(v.floorScaleY, 0);
  assert.equal(holdsVolume(1), false);
  v.setBox(10, 10, 10);
  assert.equal(v.floorScaleY, 0.5, 'a new volume starts from the camera\'s again');
});

test('a class without a MeshRenderer: the volume turns its row on while the entity is live, and off with the volume', () => {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(ENTITIES)), ENTITIES);
  try {
    MeshRenderer.active.fill(0);
    const v = volume(1, false);
    v.setBox(10, 10, 10);
    assert.equal(MeshRenderer.active[1], 0, 'in onSpawned the entity is not live yet: the spawn turns the row on');
    Transform.active[1] = 1;
    v.setBox(10, 10, 12);
    assert.equal(MeshRenderer.active[1], 1, 'live: on now');
    v.clear();
    assert.equal(MeshRenderer.active[1], 0, 'no volume, no row');
    // A class that lists MeshRenderer keeps its row as the spawn left it.
    MeshRenderer.active[2] = 1;
    Transform.active[2] = 1;
    const own = volume(2, true);
    own.setBox(10, 10, 10);
    own.clear();
    assert.equal(MeshRenderer.active[2], 1);
  } finally {
    Transform.clearArrays();
  }
});

test('a spawned slot drops the volume of its last entity, and a row it lent goes back to its defaults', () => {
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  volume(1, false).setBox(10, 10, 10);
  MeshRenderer.alpha[1] = 0.25;
  MeshRenderer.renderVisible[1] = 0;
  MeshGeometry.clearEntity(1); // the despawn's
  VolumeShadowCaster.resetRow(1, false);
  assert.equal(holdsVolume(1), false);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0);
  assert.equal(MeshRenderer.active[1], 0);
  assert.equal(MeshRenderer.alpha[1], 1);
  assert.equal(MeshRenderer.renderVisible[1], 1);
  volume(2, true).setBox(10, 10, 10);
  MeshRenderer.alpha[2] = 0.25;
  VolumeShadowCaster.resetRow(2, true);
  assert.equal(holdsVolume(2), false);
  assert.equal(MeshRenderer.alpha[2], 0.25, "with a MeshRenderer of its own, that component's reset is the one");
});

test('an entity with a volume refuses a mesh of its own, once in the console, and others are served', () => {
  volume(1).setBox(10, 10, 10);
  const before = mesh(1);
  const r = renderer(1);
  const seen = warnings(() => {
    assert.equal(r.setMesh([0, 0, 1, 0, 1, 1]), r);
    r.setVertices(new Float32Array(16));
    r.setHeights(new Float32Array(8));
    r.clearMesh();
    r.setPlane(10, 10, 1, 1);
    r.setRope([0, 0, 10, 0], 2);
    r.setPolygon([0, 0, 1, 0, 1, 1]);
  });
  assert.deepEqual(mesh(1), before);
  assert.equal(seen.length, 1);
  renderer(2).setMesh([0, 0, 1, 0, 1, 1]);
  assert.equal(MeshGeometry.vertCount[2], 3, 'an entity with no volume keeps its mesh');
});

test('a full arena warns about the knobs that widen it', () => {
  setup({ verts: 10, indices: 60 });
  const seen = warnings(() => {
    volume(1).setBox(10, 10, 10);
    volume(2).setBox(10, 10, 10);
  });
  assert.ok(seen.some((m) => m.includes('lighting.maxVolumes') && m.includes('lighting.maxVolumeVerts')), seen.join(' | '));
  assert.equal(holdsVolume(2), false, 'refused: it holds none');
  assert.equal(MeshGeometry.vertCount[1], 8);
  assert.equal(MeshGeometry.vertCount[2], 0);
  assert.equal(MeshRenderer.layerMask[2], 0, 'no mesh, not on the layer');
});

test('a level that does not fit leaves the volume it had, on the layer, and warns', () => {
  setup({ verts: 14, indices: 90 });
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  const v = volume(1);
  v.setBox(10, 10, 10);
  const box = mesh(1);
  assert.ok(MeshRenderer.layerMask[1] & bit);
  const seen = warnings(() => v.addLevel([-1, -1, 1, -1, 1, 1, -1, 1], 10, 20));
  assert.ok(seen.some((m) => m.includes('lighting.maxVolumeVerts')), seen.join(' | '));
  assert.deepEqual(mesh(1), box);
  assert.ok(MeshRenderer.layerMask[1] & bit);
  // Nothing leaked: the 6 vertices the box leaves still hold a three-cornered volume.
  assert.deepEqual(warnings(() => volume(2).addLevel([-1, -1, 1, -1, 1, 1], 0, 20)), []);
  assert.equal(MeshGeometry.vertCount[2], 6);
});

test('a hull that does not fit replaces the volume with none: the old one would be a wrong shadow', () => {
  setup({ verts: 14, indices: 90 });
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  const v = volume(1);
  v.setBox(10, 10, 10);
  assert.ok(MeshRenderer.layerMask[1] & bit);
  const prism = [];
  for (const z of [0, 20]) {
    for (let k = 0; k < 8; k++) prism.push(10 * Math.cos((k * Math.PI) / 4), 10 * Math.sin((k * Math.PI) / 4), z);
  }
  const seen = warnings(() => v.setHull(prism));
  assert.ok(seen.some((m) => m.includes('lighting.maxVolumeVerts')), seen.join(' | '));
  assert.equal(MeshGeometry.vertCount[1], 0);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0);
});

test('a volume the arena refuses outright leaves the layer with no mesh', () => {
  setup({ verts: 7, indices: 90 });
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  const v = volume(1);
  warnings(() => v.setBox(10, 10, 10));
  assert.equal(MeshGeometry.vertCount[1], 0);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0);
  warnings(() => v.addLevel([-1, -1, 1, -1, 1, 1, -1, 1], 0, 20));
  assert.equal(MeshGeometry.vertCount[1], 0);
  assert.equal(MeshRenderer.layerMask[1] & bit, 0);
});

test('the row carries a volume\'s floor scale in its tile offset, and a plain mesh keeps its own', () => {
  volume(1).setBox(10, 10, 10, { floorScaleY: 0.7 });
  renderer(2).setMesh([0, 0, 1, 0, 1, 1], null, [0, 0, 1, 0, 1, 1]);
  const bit = Layer.bit(Layer.get(VOLUME_LAYER).id);
  MeshRenderer.layerMask[2] = bit;
  MeshRenderer.tileOffsetU[2] = MeshRenderer.packTileOffset01(0.25);
  MeshRenderer.active.fill(1);
  const zero = new Float32Array(ENTITIES);
  const views = {
    entityCount: ENTITIES,
    meshActive: MeshRenderer.active,
    meshVisible: MeshRenderer.renderVisible,
    meshLayerMask: MeshRenderer.layerMask,
    meshTint: MeshRenderer.tint,
    meshAlpha: MeshRenderer.alpha,
    meshTextureId: MeshRenderer.textureId,
    meshTileMode: MeshRenderer.tileMode,
    meshRepeatX: MeshRenderer.repeatX,
    meshRepeatY: MeshRenderer.repeatY,
    meshTileOffU: MeshRenderer.tileOffsetU,
    meshTileOffV: MeshRenderer.tileOffsetV,
    meshFloorScale: VolumeShadowCaster.floorScaleY,
    meshBits: bit,
    meshHasUv: MeshGeometry.hasUv,
    meshVertexX: MeshGeometry.vertexX,
    meshVertexY: MeshGeometry.vertexY,
    meshUvU: MeshGeometry.uvU,
    meshUvV: MeshGeometry.uvV,
    meshIndices: MeshGeometry.indices,
    meshVertOffset: MeshGeometry.vertOffset,
    meshVertCount: MeshGeometry.vertCount,
    meshIndexOffset: MeshGeometry.indexOffset,
    meshIndexCount: MeshGeometry.indexCount,
    x: zero,
    y: zero,
    rotC: new Float32Array(ENTITIES).fill(1),
    rotS: zero,
  };
  const out = new Float32Array(32 * MESH_UV_FILL_FLOATS);
  const written = packMeshUvFill(out, 32, Layer.get(VOLUME_LAYER).id, views);
  assert.equal(written, 11, 'ten triangles of the box, one of the mesh');
  assert.equal(out[FILL_ROW.TILE_OFF], Math.fround(0.7));
  assert.equal(out[9 * MESH_UV_FILL_FLOATS + FILL_ROW.TILE_OFF], Math.fround(0.7));
  assert.ok(Math.abs(out[10 * MESH_UV_FILL_FLOATS + FILL_ROW.TILE_OFF] - 0.25) < 1e-4);
});

test('a ShadowCaster brings no MeshRenderer: the volume lends itself the row only while it holds one', () => {
  class House extends GameObject {
    static components = [ShadowCaster];
  }
  class Car extends House {}
  assert.ok(!collectComponents(House, GameObject).includes(MeshRenderer));
  assert.ok(!collectComponents(Car, GameObject).includes(MeshRenderer));
  assert.ok(!collectComponents(Car, GameObject).includes(VolumeShadowCaster), 'no class lists the volume');
});

test('a scene with room for volumes gets their layer and their share of the arena, and its class keeps its config', () => {
  class House extends GameObject {
    static components = [ShadowCaster];
  }
  class Car extends House {}
  class Person extends GameObject {}
  class Town extends Scene {
    static config = {
      renderer: { maxMeshVerts: 100, maxMeshIndices: 300 },
      lighting: { maxVolumes: 15 },
      layers: { ground: { kind: LAYER_KIND.MESH, zIndex: 0 } },
    };

    static entities = [[House, 10], [Car, 5], [Person, 1000]];
  }
  const scene = new Town({});
  const { config } = scene;
  const per = LIGHTING_DEFAULTS.maxVolumeVerts;
  assert.equal(config.renderer.maxMeshVerts, 100 + 15 * per);
  assert.equal(config.renderer.maxMeshIndices, 300 + 15 * per * 6);
  assert.deepEqual(config.layers[VOLUME_LAYER], { zIndex: VOLUME_LAYER_Z, kind: LAYER_KIND.MESH, sunProjected: true, volumeFloor: true });
  assert.ok(config.layers.ground, 'its own layers stay');
  assert.ok(scene.componentPools.VolumeShadowCaster, 'the volumes\' column is pooled');
  assert.equal(Town.config.renderer.maxMeshVerts, 100);
  assert.equal(Town.config.layers[VOLUME_LAYER], undefined);
  assert.equal(new Town({}).config.renderer.maxMeshVerts, 100 + 15 * per, 'a second load adds once');
});

test('a scene moves the layer with a config of its name, and lighting.maxVolumeVerts widens the arena', () => {
  class House extends GameObject {
    static components = [ShadowCaster];
  }
  class Town extends Scene {
    static config = { lighting: { maxVolumes: 10, maxVolumeVerts: 32 }, layers: { [VOLUME_LAYER]: { zIndex: 7 } } };

    static entities = [[House, 10]];
  }
  const { config } = new Town({});
  assert.equal(config.layers[VOLUME_LAYER].zIndex, 7);
  assert.equal(config.layers[VOLUME_LAYER].sunProjected, true);
  assert.equal(config.renderer.maxMeshVerts, 320);
});

test('a scene without room for volumes, or without a ShadowCaster, is left alone: no layer, no arena, no column', () => {
  class Person extends GameObject {}
  class Walker extends GameObject {
    static components = [ShadowCaster];
  }
  class Town extends Scene {
    static entities = [[Person, 10], [Walker, 40]];
  }
  const town = new Town({});
  assert.equal(town.config.layers?.[VOLUME_LAYER], undefined, 'casters, but maxVolumes 0');
  assert.equal(town.config.renderer.maxMeshVerts | 0, 0);
  assert.equal(town.componentPools.VolumeShadowCaster, undefined);
  class Field extends Scene {
    static config = { lighting: { maxVolumes: 8 } };

    static entities = [[Person, 10]];
  }
  const field = new Field({});
  assert.equal(field.config.layers?.[VOLUME_LAYER], undefined, 'room, but nothing to cast');
  assert.equal(field.config.renderer.maxMeshVerts | 0, 0);
});

// A point that is not finite: the hull's tolerances go NaN, every test fails and the first tetrahedron comes back.
test('setHull: a point that is not finite leaves the volume as it was, and warns', () => {
  const v = volume(1);
  v.setBox(10, 10, 10);
  const before = mesh(1);
  const box = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 20, 10, 0, 20, 10, 10, 20, 0, 10, 20];
  const seen = warnings(() => {
    for (const [at, bad] of [[18, NaN], [19, Infinity], [20, NaN], [5, -Infinity]]) {
      const points = box.slice();
      points[at] = bad;
      v.setHull(points);
    }
    v.setHull([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: NaN, z: 0 }, { x: 0, y: 0, z: 10 }]);
  });
  assert.deepEqual(mesh(1), before);
  assert.ok(seen.length >= 1 && seen.every((m) => /finite/.test(m)), seen.join(' | '));
});

test('addLevel: an outline with a point that is not finite says so', () => {
  const v = volume(2);
  const seen = warnings(() => {
    v.addLevel([0, 0, 10, 0, NaN, 10, 0, 10], 0, 9);
    v.addLevel([0, 0, 10, 0, 10, 10, 0, 10], 0, 9, [0, 0, 10, 0, 10, Infinity, 0, 10]);
    v.addLevel([0, 0, 10, 0, 10, 10, 0, 10], 0, Infinity);
  });
  assert.equal(MeshGeometry.vertOffset[2], -1, 'nothing written');
  assert.ok(seen.length >= 1 && seen.every((m) => /finite/.test(m)), seen.join(' | '));
});

test('setBox: an offset, a size or a topScale that is not finite is refused as such, not as a full arena', () => {
  const v = volume(1);
  v.setBox(10, 10, 10);
  const before = mesh(1);
  const seen = warnings(() => {
    v.setBox(10, 10, 10, { offsetX: NaN });
    v.setBox(10, 10, Infinity);
    v.setBox(10, 10, 10, { topScale: Infinity });
  });
  assert.deepEqual(mesh(1), before);
  assert.ok(!seen.some((m) => /arena/.test(m)), seen.join(' | '));
  assert.ok(seen.length >= 1);
});

test('setHull: more points than a hull takes leave the volume as it was, and warn', () => {
  setup({ verts: 4096 * 2, indices: 4096 * 12 });
  const v = volume(1);
  v.setBox(10, 10, 10);
  const before = mesh(1);
  const points = [];
  for (let i = 0; i < 5000; i++) {
    const a = i * 2.399963;
    const h = 1 - (2 * (i + 0.5)) / 5000;
    const r = Math.sqrt(1 - h * h);
    points.push(Math.cos(a) * r * 100, Math.sin(a) * r * 100, 100 + h * 100);
  }
  const seen = warnings(() => v.setHull(points));
  assert.deepEqual(mesh(1), before);
  assert.ok(seen.some((m) => /4096/.test(m)), seen.join(' | '));
});

/** Each triangle's doubled area in (x, y, height): no row should draw nothing. */
function areas(m) {
  const out = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const p = (k) => [m.xy[k * 2], m.xy[k * 2 + 1], m.heights[k]];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const w = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    out.push(Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]));
  }
  return out;
}

test('setBox: topScale 0 is a pyramid, four sides and no roof', () => {
  const seen = warnings(() => volume(1).setBox(100, 50, 40, { topScale: 0 }));
  assert.deepEqual(seen, []);
  const m = mesh(1);
  assert.equal(m.n, 8, 'both rings kept');
  assert.equal(m.indices.length, 12);
  for (let t = 0; t < 12; t += 3) {
    const roof = m.indices.slice(t, t + 3).filter((k) => m.heights[k] > 0).length;
    assert.equal(roof, 1, 'a side: two floor corners and the apex');
  }
  assert.ok(areas(m).every((a) => a > 0));
});

test('addLevel: a top that closes on a line is a gabled roof', () => {
  const v = volume(2);
  const seen = warnings(() => v.addLevel([-50, -25, 50, -25, 50, 25, -50, 25], 0, 40, [-50, 0, 50, 0, 50, 0, -50, 0]));
  assert.deepEqual(seen, []);
  const m = mesh(2);
  assert.equal(m.n, 8);
  assert.equal(m.indices.length, 18, 'six triangles for a base of four corners');
  assert.ok(areas(m).every((a) => a > 0));
});

test('setBox: a topScale below 0 is refused', () => {
  const v = volume(1);
  v.setBox(10, 10, 10);
  const before = mesh(1);
  const seen = warnings(() => v.setBox(10, 10, 10, { topScale: -1 }));
  assert.deepEqual(mesh(1), before);
  assert.equal(seen.length, 1);
});

// Its signed area is 0, as a flat top's is: flat means on one line, not without area.
test('addLevel: a top that crosses itself evenly is still refused', () => {
  const crossed = warnings(() => volume(2).addLevel([0, 0, 10, 0, 10, 10, 0, 10], 0, 9, [0, 0, 10, 10, 10, 0, 0, 10]));
  assert.equal(MeshGeometry.vertOffset[2], -1);
  assert.equal(crossed.length, 1);
});

test('two different mistakes warn once each', () => {
  const v = volume(1);
  const seen = warnings(() => {
    v.addLevel([0, 0, 1, 0, 1, 1], 0, 9, [0, 0, 1, 0]);
    v.addLevel([0, 0, 1, 0, 1, 1], 0, 9, [0, 0, 1, 0]);
    v.addLevel([0, 0, 1, 0, 1, 1], 9, 0);
    v.addLevel([0, 0, 1, 0, 1, 1], 9, 0);
  });
  assert.equal(seen.length, 2, seen.join(' | '));
  resetVolumeShadowCasterWarns();
  assert.equal(warnings(() => v.addLevel([0, 0, 1, 0, 1, 1], 9, 0)).length, 1, 'a reset warns again');
});
