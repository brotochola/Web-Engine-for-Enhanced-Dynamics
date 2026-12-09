// DX-WORLD3D 1g: meshes and volumes stand on their entity's Transform.z. The mesh pose table holds each entity's lift
// (z x heightScaleY, screen px) in the rows after the poses, where the mesh shaders read it (a plain layer draws the mesh
// that much higher, a projected one adds it to every vertex's height); a lift that moves re-uploads the table like a pose
// that moves; the sun map's margins grow with the highest caster's z.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ColliderFillBatch,
  MESH_FILL_MOVED,
  meshPoseTableRows,
  trackMeshFillPose,
  writeMeshPoseTable,
} from '../../src/render/colliderFillBatch.js';
import { MeshUvFillBatch } from '../../src/render/meshUvFillBatch.js';
import { keyedRowsTallestZ } from '../../src/render/keyedCasterRows.js';
import { GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS } from '../../src/render/gpuQueueLayout.js';

/** Views as Pixi's _ensureColliderFillViews gives them, without a frame of sprite poses: `n` live, visible meshes. */
function meshViews(n, z, heightScaleY) {
  const views = {
    entityCount: n,
    meshActive: new Uint8Array(n).fill(1),
    meshVisible: new Uint8Array(n).fill(1),
    rbStatic: new Uint8Array(n).fill(1),
    x: new Float32Array(n),
    y: new Float32Array(n),
    rotC: new Float32Array(n).fill(1),
    rotS: new Float32Array(n),
    liveX: new Float32Array(n),
    liveY: new Float32Array(n),
    liveRotC: new Float32Array(n).fill(1),
    liveRotS: new Float32Array(n),
    queueFrame: -1,
    z: Float32Array.from(z),
    heightScaleY,
  };
  for (let i = 0; i < n; i++) {
    views.x[i] = views.liveX[i] = 10 * i;
    views.y[i] = views.liveY[i] = 5 * i;
  }
  return views;
}

const emptyRecord = () => ({
  x: new Float32Array(0), y: new Float32Array(0), rotC: new Float32Array(0), rotS: new Float32Array(0),
  z: new Float32Array(0), active: new Uint8Array(0), visible: new Uint8Array(0),
});

test('the table is the pose rows, then a quarter as many rows of lifts, and the shaders find the split from its height', () => {
  for (const entities of [1, 255, 256, 257, 1024, 1025, 4096, 4097, 70000]) {
    const poseRows = Math.max(1, Math.ceil(entities / 256));
    const rows = meshPoseTableRows(entities);
    assert.equal(rows, poseRows + Math.ceil(poseRows / 4), `${entities} entities`);
    // meshUvFill.vert.glsl: int poseRows = textureSize(uPoseTable, 0).y * 4 / 5.
    assert.equal(Math.trunc((rows * 4) / 5), poseRows, `${entities} entities: the shader's split`);
    // Entity i's lift at float poseRows * 1024 + i: texel (i >> 2) % 256 of row poseRows + (i >> 2) / 256, lane i & 3.
    const last = entities - 1;
    const q = last >> 2;
    const at = ((poseRows + Math.trunc(q / 256)) * 256 + (q % 256)) * 4 + (last & 3);
    assert.equal(at, poseRows * 1024 + last);
    assert.ok(at < rows * 1024, `${entities} entities: the last lift is inside the table`);
  }
});

test('both batches upload each entity\'s lift beside its pose, sampled or from the record, and keep the tallest', () => {
  const z = [0, 12, -3, 40, 7];
  const views = meshViews(5, z, 0.75);
  const ids = new Uint32Array([0, 0, 1, 2, 3, 3, 4]);
  const record = emptyRecord();
  trackMeshFillPose(views, record);
  for (const proto of [ColliderFillBatch.prototype, MeshUvFillBatch.prototype]) {
    for (const framePose of [null, record]) {
      const ctx = { poseTable: null, _poseGen: null, _poseStamp: 0, mesh: { visible: false } };
      proto.uploadPoseTable.call(ctx, ids, ids.length, views, framePose);
      const table = ctx.poseTable;
      assert.equal(table.length, meshPoseTableRows(5) * 256 * 4);
      assert.equal(ctx._poseHeight, 2);
      for (let i = 0; i < 5; i++) {
        assert.equal(table[i * 4], 10 * i, `entity ${i}'s x`);
        assert.equal(table[1024 + i], Math.fround(z[i] * 0.75), `entity ${i}'s lift`);
      }
      assert.equal(ctx._poseTallestZ, Math.fround(40 * 0.75));
    }
  }
});

test('an entity in no row writes no lift; the tallest is 0 with everything on the floor', () => {
  const table = new Float32Array(meshPoseTableRows(4) * 1024);
  const views = meshViews(4, [0, 0, 0, 9], 1);
  const tallest = writeMeshPoseTable(table, new Int32Array(4), 1, new Uint32Array([0, 1, 2]), 3, 4, views, null, 1024);
  assert.equal(tallest, 0);
  assert.equal(table[1024 + 3], 0, 'entity 3 is in no row');
});

test('a lift that moves is a move, as a pose is; one that holds is not; the camera\'s ratio moves every lift', () => {
  const views = meshViews(3, [0, 0, 0], 0.75);
  const record = emptyRecord();
  trackMeshFillPose(views, record);
  assert.equal(trackMeshFillPose(views, record), 0, 'nothing moved');
  views.z[1] = 20;
  assert.equal(trackMeshFillPose(views, record) & MESH_FILL_MOVED, MESH_FILL_MOVED, 'a z moved');
  assert.equal(record.z[1], Math.fround(20 * 0.75), 'the record holds the lift the table gets');
  assert.equal(trackMeshFillPose(views, record), 0, 'held');
  views.heightScaleY = 0.5;
  assert.equal(trackMeshFillPose(views, record) & MESH_FILL_MOVED, MESH_FILL_MOVED, 'the camera tilted');
  // Views without a z column (tests, tools): every mesh on the floor.
  const bare = meshViews(3, [0, 0, 0], 1);
  delete bare.z;
  const bareRecord = emptyRecord();
  trackMeshFillPose(bare, bareRecord);
  assert.equal(trackMeshFillPose(bare, bareRecord), 0);
  assert.deepEqual([...bareRecord.z], [0, 0, 0]);
});

test('keyedRowsTallestZ: the highest z among the sun\'s or a lamp\'s keyed rows, 0 when all stand on the floor', () => {
  const sun = new Float32Array(3 * GPU_KEYED_CASTER_FLOATS);
  assert.equal(keyedRowsTallestZ(sun, 3), 0);
  sun[1 * GPU_KEYED_CASTER_FLOATS + GPU_KEYED_CASTER_FLOATS - 1] = 64;
  sun[2 * GPU_KEYED_CASTER_FLOATS + GPU_KEYED_CASTER_FLOATS - 1] = -5;
  assert.equal(keyedRowsTallestZ(sun, 3), 64);
  assert.equal(keyedRowsTallestZ(sun, 1), 0, 'only the rows counted');
  const stamp = new Float32Array(2 * GPU_KEYED_STAMP_FLOATS);
  stamp[GPU_KEYED_STAMP_FLOATS + GPU_KEYED_CASTER_FLOATS - 1] = 30;
  assert.equal(keyedRowsTallestZ(stamp, 2, GPU_KEYED_STAMP_FLOATS), 30);
  assert.equal(keyedRowsTallestZ(sun, 4), 0, 'more rows than the array holds: none read');
});
