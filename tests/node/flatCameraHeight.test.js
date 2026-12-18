// N-532: a camera straight down or from the side (config.camera.pitch π/2 or 0) shows no height: heightScaleY is 0, so a
// row's lift on the screen is 0 whatever its Transform.z. The G-buffer took the row's height back from that lift, so a
// drone 150 px up over a lamp's map or a house's shadow was lit as if it lay on the floor. Checked on real keyed batches,
// WebGL and WebGPU: the pose block the batch uploads, read by its own G-buffer program's lines, gives each row's z under
// any camera, moves no row on the screen under a flat one, and leaves a row on the floor exactly where it was.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack } from '../../src/render/gpuPackClient.js';
import { resolveFloorScaleY, resolveHeightScaleY } from '../../src/util/cameraView.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const Z = [0, 150, 0.125, 900, 0, -20];
const N = Z.length;

/** A keyed batch with the G-buffer under `camera`, one frame of rows at the heights Z uploaded: its pose block and sources. */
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
  for (const x of [...batch._buffers, ...batch._slotBuffers, ...(batch._gbufBuffers || [])]) x.update = () => {};
  batch.opaque.setFrameTexels(new Uint8Array(1), null);
  batch.setGbufColumns(flags, null, null);
  batch.keyedFrame = 1;
  const n = batch.upload(q, {
    space: BATCH_SPACE.WORLD, type: q.type, indices, indexCount: N, depthDenom: N, includeType: -1, excludeType0: -1,
    excludeType1: -1,
  });
  batch.commitGbufFromStatics(n);
  const gbuf = batch.gbufMesh(resolveHeightScaleY(camera), resolveFloorScaleY(camera), new TextureSource({ width: 1, height: 1 }));
  const sources = (shader) => (useWebGpu
    ? [shader.gpuProgram.vertex.source, shader.gpuProgram.fragment.source]
    : [shader.glProgram.vertex, shader.glProgram.fragment]);
  const [gbufVertex, gbufFragment] = sources((gbuf.shader ? gbuf : gbuf.children[0]).shader);
  return {
    poses: batch.poses._rows, faceSpaceX: Math.fround(resolveHeightScaleY(camera)), gbufVertex, gbufFragment,
    colourVertex: sources(batch._rowShader)[0],
  };
}

/** A scalar expression of either language as a JS function of `names`. */
const js = (expression, names) => new Function(...names, 'poses', 'weedPr', `
  const max = Math.max;
  const select = (no, yes, when) => (when ? yes : no);
  const weedPose = (at) => poses[at];
  return ${expression.replace(/uniforms\.|in\./g, '').replace(/(\w+)\.(\w)\b/g, (m, a, b) => (/^\d/.test(a) ? m : `${a}_${b}`))
    .replace(/uPoses/g, 'poses').replace(/\b(\d+)u\b/g, '$1')};`);

/** The one match of `re` in `source`, its groups. */
function one(source, re, what) {
  const found = [...source.matchAll(new RegExp(re, 'g'))];
  assert.equal(found.length, 1, what);
  return found[0].slice(1);
}

/** What the programs make of row r: the height the G-buffer raises it by, how far the colour pass draws it up the screen. */
function readRow(d, r) {
  // E-203: a program's lift is weedLift, a queue row's set from its pose (a decoration row's 0).
  const liftOf = (source) => one(source, /weedLift = ((?:weedPose|uPoses)\[?\(?weedPr \+ \d+u?[\])]);\n/, 'the row\'s lift')[0];
  const [lift] = one(d.gbufVertex, /vRenderLift = vec2(?:<f32>)?\(0\.0, (.*)\);\n/, 'the row\'s z in the G-buffer');
  const [raise] = one(d.colourVertex, /world\.y - (.*), 1\.0\);\n/, 'the colour pass\'s raise');
  return {
    z: js(lift.split('weedLift').join(liftOf(d.gbufVertex)), ['uFaceSpace_x'])(d.faceSpaceX, d.poses, r),
    up: js(raise.split('weedLift').join(liftOf(d.colourVertex)), [])(d.poses, r),
  };
}

/** The G-buffer's texel of a sprite without maps that stands (its surface), `rise` screen px over its foot: its height or, lit as the floor, null. */
function cardHeight(d, r, rise) {
  const frag = d.gbufFragment;
  const at = frag.search(/if \(\(flags & 4u\) == 0u && [^\n]*\{\n/);
  assert.ok(at > 0, 'the card\'s test');
  const block = frag.slice(at, frag.indexOf('    }\n', frag.indexOf('faceTexel', at)));
  const [test_] = one(block, /if \((\(flags & 4u\) == 0u.*)\) \{\n/, 'its condition');
  const names = ['flags', 'uFaceSpace_x', 'vRenderLift_y', 'vFootY', 'vWorld_y', 'rise'];
  const args = [1, d.faceSpaceX, readRow(d, r).z, rise, 0];
  if (!js(test_, names)(...args, 0)) return null;
  // GLSL's faceTexel adds the row's z itself; in WGSL each call adds it, the rise in a variable of its own.
  const gl = block.match(/faceTexel\(vec2\(254\.0 \/ 255\.0\), (.*), false\);/);
  if (gl) return js(gl[1], names)(...args, 0) + args[2];
  const own = block.match(/let rise = (.*);\n/);
  const [, height] = block.match(/faceTexel\(vec2<f32>\(254\.0 \/ 255\.0\), (.*), false\);/);
  return js(height, names)(...args, own ? js(own[1], names)(...args, 0) : 0);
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
        else assert.equal(up, Math.fround(Z[r] * d.faceSpaceX), `${what}: drawn up the screen`);
        if (Z[r] === 0) assert.ok(Object.is(up, 0) && Object.is(z, 0), `${what}: a row on the floor is as it was`);
      }
    }
  });

  test(`N-532: a sprite without maps in the air is a card at its z under a flat camera, on the floor it lies on it (${backend})`, async () => {
    const flat = await drawn(useWebGpu, { pitch: Math.PI / 2 });
    assert.equal(cardHeight(flat, 0, 30), null, 'on the floor: lit as the floor');
    assert.equal(cardHeight(flat, 1, 30), 150, 'in the air: at its z, all of it (no height shows)');
    assert.equal(cardHeight(flat, 5, 30), null, 'under the floor: lit as the floor');
    const oblique = await drawn(useWebGpu, { pitch: 0.82 });
    const rise = 30 / oblique.faceSpaceX;
    assert.ok(Math.abs(cardHeight(oblique, 0, 30) - rise) < 1e-3, 'an oblique camera: its rise over its foot');
    assert.ok(Math.abs(cardHeight(oblique, 1, 30) - rise - 150) < 1e-2, 'and its z');
  });
}
