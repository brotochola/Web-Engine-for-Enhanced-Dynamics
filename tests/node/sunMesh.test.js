// DX-SUNMESH on the real path: heights go in the mesh's U column and reach the UV batch's rows; a layer flagged
// sunProjected moves its uniform with the sun, and only a sun that moved redraws it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { MeshUvFillBatch } from '../../src/render/meshUvFillBatch.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { runWgsl, wgslTexture } from '../helpers/wgslRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { MATRICES } from '../helpers/spriteRun.mjs';

const read = (name) => readEngineShader(name);

function geometry(entities = 4, verts = 64, indices = 96) {
  const bytes = MeshGeometry.getBufferSize(verts, indices, entities);
  MeshGeometry.initializeArrays(new SharedArrayBuffer(bytes), verts, indices, entities);
  MeshGeometry.clearAll?.();
}

test('setHeights writes one height per vertex to U, zeroes V and moves the mesh to the UV rows', () => {
  geometry();
  const positions = [0, 0, 10, 0, 10, 10, 0, 10];
  assert.equal(MeshGeometry.replace(1, positions, [0, 1, 2, 0, 2, 3], null), true);
  const revision = MeshGeometry.revision[0];
  assert.equal(MeshGeometry.hasUv[1], 0);

  assert.equal(MeshGeometry.writeHeights(1, [0, 0, 40, 40]), true);
  const off = MeshGeometry.vertOffset[1];
  assert.deepEqual(Array.from(MeshGeometry.uvU.subarray(off, off + 4)), [0, 0, 40, 40]);
  assert.deepEqual(Array.from(MeshGeometry.uvV.subarray(off, off + 4)), [0, 0, 0, 0]);
  assert.equal(MeshGeometry.hasUv[1], 1);
  assert.equal(MeshGeometry.revision[0], revision + 1, 'the rows move batch: a topology change');
});

test('heights on a mesh already in the UV rows are an in-place write: generations, no topology change', () => {
  geometry();
  MeshGeometry.replace(1, [0, 0, 10, 0, 10, 10], null, null);
  MeshGeometry.writeHeights(1, [0, 0, 40]);
  const revision = MeshGeometry.revision[0];
  const uvGen = MeshGeometry.uvGen[1];
  const vertGen = MeshGeometry.vertGen[1];
  const epoch = MeshGeometry.vertEpoch[0];
  assert.equal(MeshGeometry.writeHeights(1, [0, 0, 50]), true);
  assert.equal(MeshGeometry.revision[0], revision);
  assert.equal(MeshGeometry.uvGen[1], uvGen + 1);
  assert.equal(MeshGeometry.vertGen[1], vertGen + 1);
  assert.equal(MeshGeometry.vertEpoch[0], epoch + 1);
});

test('setHeights refuses a wrong count, a non-finite height and a mesh that is not there', () => {
  geometry();
  MeshGeometry.replace(1, [0, 0, 10, 0, 10, 10], null, null);
  assert.equal(MeshGeometry.writeHeights(1, [0, 0]), false);
  assert.equal(MeshGeometry.writeHeights(1, [0, NaN, 1]), false);
  assert.equal(MeshGeometry.writeHeights(2, [0, 0, 1]), false);
  assert.equal(MeshGeometry.hasUv[1], 0);
});

test('MeshRenderer.setHeights is the geometry call, on this entity, and chains', () => {
  geometry();
  MeshGeometry.replace(2, [0, 0, 10, 0, 10, 10], null, null);
  const renderer = Object.create(MeshRenderer.prototype);
  Object.defineProperty(renderer, 'index', { value: 2 });
  assert.equal(renderer.setHeights([1, 2, 3]), renderer);
  const off = MeshGeometry.vertOffset[2];
  assert.deepEqual(Array.from(MeshGeometry.uvU.subarray(off, off + 3)), [1, 2, 3]);
});

/**
 * The mesh pose table with no pose of its own for any entity and `lift` for entity 2: four texels a row, five rows (the
 * poses' four fifths, then the lifts, four a texel: meshPoseLift.test.js has the table's side).
 */
function liftTable(lift) {
  const texels = new Float32Array(4 * 5 * 4);
  texels[(4 * 4) * 4 + 2] = lift;
  return wgslTexture(4, 5, texels);
}

test('both UV shaders move the vertex by height times the uniform', () => {
  // N-699: the WGSL form runs on the CPU (tests/helpers/wgslRun.mjs). A vertex record (E-453): its local point (6, -4),
  // its height the record's own U (40), V 0; entity 2 at (100, 50), unturned, no texture.
  const wgsl = read('meshUvFill.wgsl');
  const worldOf = (uSunShadow, lift) => runWgsl(
    wgsl,
    'mainVert',
    { aVert0: [6, -4, 40, 0], aVert1: [100, 50, 1, 0], aVert2: [0, 0, -1, 2], aVert3: [0, 0, 0, 0] },
    { sunShadow: { uSunShadow }, uPoseTable: liftTable(lift), ...MATRICES },
  ).out.vWorld;
  const near = (actual, expected, what) => expected.forEach((e, i) => assert.ok(Math.abs(actual[i] - e) < 1e-4, `${what}: ${actual} ≈ ${expected}`));
  // A sunProjected layer (setSunShadow: the shift, w 1): the vertex moves its height times the shift.
  near(worldOf([0.5, -0.25, 0, 1], 0), [106 + 40 * 0.5, 46 - 40 * 0.25], 'a projected layer');
  // DX-WORLD3D 1g: plus the entity's lift on a projected layer, a height like the vertex's own.
  near(worldOf([0.5, -0.25, 0, 1], 8), [106 + 48 * 0.5, 46 - 48 * 0.25], 'a projected layer, lifted');
  // Any other layer: its heights move nothing; the lift draws the whole mesh that much higher.
  near(worldOf([0, 0, 0, 0], 8), [106, 46 - 8], 'a layer that is not projected, lifted');
  // The GLSL twin (WebGL): its interface; its arithmetic is the WGSL's, run above.
  const glsl = glslDeclarations(read('meshUvFill.vert.glsl'));
  assert.deepEqual([glsl.in.aVert0, glsl.uniform.uSunShadow, glsl.uniform.uPoseTable, glsl.out.vWorld], ['vec4', 'vec4', 'sampler2D', 'vec2']);
});

test('the UV batch\'s sun uniform starts at 0, and only a sun that moved changes it', () => {
  // A layer that is not sunProjected never sets it, so its heights move nothing.
  const batch = new MeshUvFillBatch({ capacity: 4, useWebGpu: true, shaders: { meshUvFill: read('meshUvFill.wgsl') } });
  const uniform = batch.shader.resources.sunShadow.uniforms.uSunShadow;
  assert.deepEqual(Array.from(uniform), [0, 0, 0, 0]);
  assert.equal(batch.setSunShadow(0.5, -0.25), true);
  assert.deepEqual(Array.from(uniform), [0.5, -0.25, 0, 1]);
  assert.equal(batch.setSunShadow(0.5, -0.25), false, 'the same sun redraws nothing');
});
