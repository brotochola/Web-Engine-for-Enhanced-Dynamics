// E-378: with pixel depth the G-buffer pass is two programs (pixelDepth.js GBUF_SPLIT_*: the frames without heights write
// their depth from the vertex, early depth on) only where they pay: the second costs a vertex pass over every instance, the
// first saves fill, so a frame with few instances for the target's texels draws the two, one with many the program as
// N-274 made it (AUX_GBUF_WHOLE). Checked on real batches (keyed by queue row on WebGL; on WebGPU by queue row, E-567, and
// by pose): which the pass draws at each side of the line, and the margin either way.
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import {
  AUX_GBUF_VDEPTH, AUX_GBUF_WHOLE, BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch,
} from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack } from '../../src/render/gpuPackClient.js';
import { GBUF_SPLIT_PIXEL } from '../../src/render/pixelDepth.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const N = 400;
const ENTITIES = 600;
const KEY_NONE = 0xffffffff;

async function setup(useWebGpu, byRow) {
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 4096, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENTITIES,
    keyRows: gpuIndexedStaticRows(ENTITIES + N),
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENTITIES + N) * 12).byteOffset,
    // E-193: the pack's marks, a bit a queue row.
    marksByte: alloc(Uint32Array, (N + 31) >>> 5).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  const list = alloc(Uint32Array, N);
  // The entities' G-buffer flags (SpriteRenderer.gbufFlags), in the memory as the pack reads them.
  const flags = alloc(Uint8Array, ENTITIES).fill(1);
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  const statics = useWebGpu
    ? { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} }
    : { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
  const shaders = useWebGpu
    ? { sprite: readEngineShader('instancedSprite.wgsl') }
    : { ...spriteGlslShaders(), faceFrag: readEngineShader('faceMap.frag.glsl') };
  const batch = new InstancedSpriteBatch({
    capacity: N, label: 'e378g', useWebGpu, shaders, gpuPack: pack, split: true, data: rows, statics, keyed,
    posesByRow: byRow, gbuf: true,
    pixelDepth: { maps: new TextureSource({ width: 1, height: 1 }), plainEdge: true },
    depthFaces: true, heightFrames: true,
  });
  for (const x of [...batch._buffers, ...(batch._staticBuffers || []), ...(batch._slotBuffers || []), ...(batch._gbufBuffers || [])]) {
    x.update = () => {};
  }
  batch.setFrameTexels(new Uint8Array(3), null);
  batch.setGbufColumns(flags, null, null);
  for (let i = 0; i < N; i++) {
    q.x[i] = i;
    q.y[i] = i * 2;
    q.rotC[i] = 1;
    q.rotS[i] = 0;
    q.scaleX[i] = q.scaleY[i] = 1;
    q.alpha[i] = i % 7 === 0 ? 0.3 : 1;
    q.textureId[i] = i % 3;
    q.type[i] = 0;
    q.key[i] = i < ENTITIES ? i : KEY_NONE;
    list[i] = N - 1 - i;
  }
  const maps = new TextureSource({ width: 1, height: 1 });
  let frame = 0;
  const draw = (commit = true) => {
    frame++;
    batch.keyedFrame = frame;
    batch.keyedBuffer = frame & 1;
    const n = batch.upload(q, {
      space: BATCH_SPACE.WORLD, type: q.type, indices: list, indexCount: N, depthDenom: N, includeType: -1,
      excludeType0: -1, excludeType1: -1,
    });
    // The words in the slots' statics, as a keyed frame without bands carries them (E-455 step 3).
    if (commit) batch.commitGbufFromStatics(n);
    return { n, host: batch.gbufMesh(1, 1, maps) };
  };
  return { batch, draw };
}

for (const [useWebGpu, byRow] of [[false, true], [true, false], [true, true]]) {
  const backend = `${useWebGpu ? 'WebGPU' : 'WebGL'} (keyed by ${byRow ? 'queue row' : 'pose'})`;
  test(`${backend}: the two programs where the target has many texels an instance, the one program elsewhere`, async () => {
    const { batch, draw } = await setup(useWebGpu, byRow);
    assert.equal(batch.posesByRow, byRow);
    assert.equal(batch._gbufSplit(), GBUF_SPLIT_PIXEL, 'faces and frames with heights');
    const maps = new TextureSource({ width: 1, height: 1 });
    // The target unknown (0): as last, the two at first: the vertex-depth mesh, then the per-pixel one.
    const { n, host } = draw();
    const entry = batch._gbufHosts.find((e) => e.host === host);
    assert.ok(entry, 'a host');
    assert.deepEqual(entry.host.children.map((m) => batch._aux[AUX_GBUF_VDEPTH].meshes.includes(m)), [true, false]);
    // Few texels an instance (Predator's crowd: 15): the one program, every fragment writing its depth, no cull.
    const wholes = batch._aux[AUX_GBUF_WHOLE].meshes;
    const whole = batch.gbufMesh(1, 1, maps, n * 15);
    assert.ok(wholes.includes(whole));
    const vertex = useWebGpu ? whole.shader.gpuProgram.vertex.source : whole.shader.glProgram.vertex;
    const fragment = useWebGpu ? whole.shader.gpuProgram.fragment.source : whole.shader.glProgram.fragment;
    assert.ok(fragment.includes(useWebGpu ? 'frag_depth' : 'gl_FragDepth') && !vertex.includes('gbufVertex'));
    // E-567: drawn by queue row, every pass's program reads the instance's row, its pose from the pose buffer.
    for (const mesh of [whole, ...entry.host.children]) {
      const program = useWebGpu ? mesh.shader.gpuProgram.vertex.source : mesh.shader.glProgram.vertex;
      assert.equal(program.includes(useWebGpu ? '@location(1) aInstRow: f32,' : 'in float aInstRow;'), byRow, mesh.label);
      if (useWebGpu && byRow) assert.equal(mesh.shader.gpuProgram.layout[2].uPoses, 7, `${mesh.label}: the poses' binding`);
      assert.equal(mesh.shader.resources.uPoses === batch._poseSource, byRow, `${mesh.label}: the pose buffer`);
    }
    assert.ok(whole.state.depthTest && whole.state.depthMask);
    // Between the margins (768 to 1024 an instance) it stays as it was; past the upper one, the two again, and they stay.
    draw();
    assert.ok(wholes.includes(batch.gbufMesh(1, 1, maps, n * 900)), 'still the one (a mesh a ring slot)');
    const again = batch.gbufMesh(1, 1, maps, n * 2000);
    assert.ok(batch._gbufHosts.some((e) => e.host === again), 'the two from 1024');
    assert.ok(!wholes.includes(batch.gbufMesh(1, 1, maps, n * 900)), 'and they stay between the margins');
    assert.ok(wholes.includes(batch.gbufMesh(1, 1, maps, n * 700)), 'the one again under 768');
  });
}
