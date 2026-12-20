// N-532: a camera straight down or from the side (config.camera.pitch π/2 or 0) shows no height: heightScaleY is 0, so a
// row's lift on the screen is 0 whatever its Transform.z. The G-buffer took the row's height back from that lift, so a
// drone 150 px up over a lamp's map or a house's shadow was lit as if it lay on the floor. Checked on real keyed batches,
// WebGL and WebGPU: the pose block the batch uploads, run through its own G-buffer and colour programs on the CPU (N-699),
// gives each row's z under any camera, moves no row on the screen under a flat one, and leaves a row on the floor exactly
// where it was.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack } from '../../src/render/gpuPackClient.js';
import { resolveFloorScaleY, resolveHeightScaleY } from '../../src/util/cameraView.js';
import { GBUF_FLAGS_SHIFT, SPRITE_NORMALS } from '../../src/render/gbufWord.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { spriteGlslVertexRun, spritePixelRun, spriteRowVertexRun } from '../helpers/spriteRun.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const Z = [0, 150, 0.125, 900, 0, -20];
const N = Z.length;

/** A keyed batch with the G-buffer under `camera`, one frame of rows at the heights Z uploaded: its pose block and programs. */
async function drawn(useWebGpu, camera) {
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 4096, shared: true });
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(memory.buffer, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32().fill(1), scaleY: f32().fill(1), rotC: f32().fill(1), rotS: f32(), z: f32(),
    alpha: f32().fill(1), tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  q.z.set(Z);
  const keyRows = gpuIndexedStaticRows(2 * N);
  const keyed = {
    keyBase: N, keyRows, markRows: N, shadowByte: -1,
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, keyRows * 12).byteOffset,
    marksByte: alloc(Uint32Array, 1).byteOffset,
    headerByte: alloc(Uint32Array, 16).byteOffset,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
  };
  const indices = alloc(Uint32Array, N);
  for (let i = 0; i < N; i++) q.key[i] = indices[i] = i;
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const flags = alloc(Uint8Array, N).fill(1);
  const gpuPack = await bindGpuPack(memory, {
    tableByte: alloc(Uint32Array, 4 * 32).byteOffset, tableSlots: 4,
    indexByte: alloc(Uint32Array, N).byteOffset, indexCap: N, resultsByte: alloc(Uint32Array, 64).byteOffset,
  });
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'flat', useWebGpu, gpuPack, split: true, data: rows, keyed, gbuf: true,
    heightScaleY: resolveHeightScaleY(camera),
    shaders: useWebGpu
      ? { sprite: readEngineShader('instancedSprite.wgsl') }
      : { ...spriteGlslShaders(), faceFrag: readEngineShader('faceMap.frag.glsl') },
    statics: useWebGpu
      ? { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} }
      : { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} },
  });
  for (const x of [...batch.ring.rows, ...batch.ring.slots, ...(batch._gbufBuffers || [])]) x.update = () => {};
  batch.opaque.setFrameTexels(new Uint8Array(1), null);
  batch.setGbufColumns(flags, null, null);
  batch.keyedFrame = 1;
  const n = batch.upload(q, {
    space: BATCH_SPACE.WORLD, type: q.type, indices, indexCount: N, depthDenom: N, includeType: -1, excludeType0: -1,
    excludeType1: -1,
  });
  batch.commitGbufFromStatics(n);
  const gbuf = batch.gbufMesh(resolveHeightScaleY(camera), resolveFloorScaleY(camera), new TextureSource({ width: 1, height: 1 }));
  const poses = new Float32Array(batch.poses._rows);
  // The same rows on the floor: the pose block's last column, the lift (spriteIndexed.js: x, y, rotC, rotS, lift), zero.
  const floor = poses.slice();
  floor.fill(0, (4 * poses.length) / 5);
  return {
    webgpu: useWebGpu, poses, floor, floorY: undefined, faceSpaceX: Math.fround(resolveHeightScaleY(camera)),
    gbuf: (gbuf.shader ? gbuf : gbuf.children[0]).shader, colour: batch._rowShader,
  };
}

/** A program's uniform values as the batch set them (its uniform groups': uFaceSpace, uTileWorld). */
const valuesOf = (shader) => Object.assign({}, ...Object.values(shader.groups).flatMap((g) => Object.values(g.resources))
  .filter((r) => r?.uniforms).map((r) => r.uniforms));

/** The pose block as a WebGL program reads it (spriteIndexed.js weedPose: a float's bits a channel, 1024 texels a row). */
function poseTexture(poses) {
  const words = new Uint32Array(Math.ceil(poses.length / 4096) * 4096);
  words.set(new Uint32Array(poses.buffer, poses.byteOffset, poses.length));
  return wgslTexture(1024, words.length / 4096, words);
}

/** `shader`'s vertex for the top-left corner of queue row `row`, its place, facing and lift from `poses`: its outputs. */
function vertex(d, shader, poses, row) {
  const given = { row, uniforms: valuesOf(shader), inputs: { aInstGbuf: [0, 0, 0] } };
  return d.webgpu
    ? spriteRowVertexRun(shader.gpuProgram.vertex.source, {}, { ...given, resources: { uPoses: poses } })
    : spriteGlslVertexRun(shader.glProgram.vertex, {}, { ...given, resources: { uPoses: poseTexture(poses) } });
}

/** The colour pass's top-left corner of row r on the screen (its y). */
function screenY(d, poses, r) {
  const out = vertex(d, d.colour, poses, r);
  return (out.gl_Position ?? out.position)[1];
}

/**
 * What the programs make of row r: the height the G-buffer raises it by, how far the colour pass draws it up the screen
 * (from where it draws the rows on the floor, every one at the same place and facing).
 */
function readRow(d, r) {
  d.floorY ??= screenY(d, d.floor, 0);
  return { z: vertex(d, d.gbuf, d.poses, r).vRenderLift[1], up: d.floorY - screenY(d, d.poses, r) };
}

// Entity 1's words: normals 'map', the surface standing (no GBUF_FLAGS.FLOOR).
const STANDING = 1 + (SPRITE_NORMALS.MAP << GBUF_FLAGS_SHIFT);

/**
 * The G-buffer's texel of a sprite without maps that stands (its surface), `rise` screen px over its foot: its height (in
 * eighths of a px, as faceMap.frag.glsl's faceTexel keeps it) or, lit as the floor (an empty texel), null.
 */
function cardHeight(d, r, rise) {
  const v = vertex(d, d.gbuf, d.poses, r);
  const vary = { ...Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('v'))), vGbuf: [STANDING, 0], vFootY: rise, vWorld: [v.vWorld[0], 0] };
  const maps = wgslTexture(4, 4, new Float32Array(64));
  const values = valuesOf(d.gbuf);
  const { fragment } = d.webgpu ? d.gbuf.gpuProgram : d.gbuf.glProgram;
  const texel = d.webgpu
    ? spritePixelRun(fragment.source, fragment.entryPoint, vary, { uniforms: values, resources: { uMaps: maps } }).out.face
    : runGlsl(fragment, 'fragment', vary, { ...values, uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, 1])), uMaps: maps }, { pick: true }).out.finalColor;
  if (texel.every((c) => c === 0)) return null;
  return ((Math.round(texel[2] * 255) * 256 + Math.round(texel[3] * 255)) & 32767) / 8;
}

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';
  test(`N-532: the G-buffer holds a row's z under any camera, and a flat one moves no row (${backend})`, async () => {
    for (const camera of [{ pitch: Math.PI / 2 }, { pitch: 0 }, { pitch: 0.82 }, {}]) {
      const d = await drawn(useWebGpu, camera);
      const flat = resolveHeightScaleY(camera) === 0;
      for (let r = 0; r < N; r++) {
        const what = `${JSON.stringify(camera)}, z ${Z[r]}`;
        const { z, up } = readRow(d, r);
        assert.ok(Math.abs(z - Z[r]) <= 1e-4 * Math.abs(Z[r]), `${what}: the G-buffer's z is ${z}`);
        // No height shows: a vertex's place, an f32 of hundreds of px, does not move.
        if (flat) assert.equal(Math.fround(321.5 - up), 321.5, `${what}: not drawn up the screen`);
        else assert.ok(Math.abs(up - Z[r] * d.faceSpaceX) <= 1e-6 * Math.abs(Z[r] * d.faceSpaceX), `${what}: drawn up the screen ${up}`);
        if (Z[r] === 0) assert.ok(up === 0 && Object.is(z, 0), `${what}: a row on the floor is as it was`);
      }
    }
  });

  test(`N-532: a sprite without maps in the air is a card at its z under a flat camera, on the floor it lies on it (${backend})`, async () => {
    const flat = await drawn(useWebGpu, { pitch: Math.PI / 2 });
    assert.equal(cardHeight(flat, 0, 30), null, 'on the floor: lit as the floor');
    assert.equal(cardHeight(flat, 1, 30), 150, 'in the air: at its z, all of it (no height shows)');
    assert.equal(cardHeight(flat, 5, 30), null, 'under the floor: lit as the floor');
    const oblique = await drawn(useWebGpu, { pitch: 0.82 });
    // Its rise over its foot and its z, in eighths of a px.
    const rise = 30 / oblique.faceSpaceX;
    assert.equal(cardHeight(oblique, 0, 30), Math.floor(rise * 8) / 8, 'an oblique camera: its rise over its foot');
    assert.equal(cardHeight(oblique, 1, 30), Math.floor((rise + 150) * 8) / 8, 'and its z');
    assert.equal(cardHeight(oblique, 5, 30), Math.floor((rise - 20) * 8) / 8, 'and a z under the floor');
  });
}
