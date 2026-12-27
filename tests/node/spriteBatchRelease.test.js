// Resource lifetime of the sprite batch (F2): InstancedSpriteBatch.destroy lets go of every GPU resource the batch and
// its parts made (the ring's buffers and geometries, the opaque pass, the statics and poses, the casters' records, the
// light's passes, its meshes and shaders), never what it was given nor what a follower reads of its owner's; the renderer
// calls it where a batch goes (the scene's end, a custom layer's list made again); and the texture the opaque pass makes
// again for more frames' rectangles lets the old one go once its program holds the new one. Checked on real batches by
// what their fields reach: a resource a later change adds is checked with the others.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Buffer, BufferUsage, Container, DOMAdapter, Geometry, GpuProgram, Shader, Texture, TextureSource, UniformGroup, WebWorkerAdapter,
} from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_HELD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords, keyedMarksBytes, opaqueTablesFloats,
} from '../../src/render/gpuPackClient.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { OPAQUE_RECT_TEXELS } from '../../src/render/opaquePass.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { sunMapWgsl } from '../../src/render/sunShadowMap.js';
import { sunShadowGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { assertAllDestroyed, assertNoneDestroyed, pixiObjects as walkPixiObjects } from './pixiResourceWalk.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

const N = 300;
const L = 200;
const ENTITIES = 500;
const KEY_NONE = 0xffffffff;

/** pixiResourceWalk.mjs's walk, stopping at another batch (an owner's). */
const pixiObjects = (root, stops) => walkPixiObjects(root, stops, InstancedSpriteBatch);

/** A queue of `rows` rows in `alloc`'s memory, a sprite a row (an entity's key for the first `keyed` rows). */
function queue(alloc, rows, keyed) {
  const f32 = () => alloc(Float32Array, rows);
  const q = {
    count: rows, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, rows), textureId: alloc(Uint32Array, rows), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, rows), repeatY: alloc(Uint16Array, rows), tileMode: alloc(Uint8Array, rows),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, rows), tileOffsetV: alloc(Uint32Array, rows),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, rows), key: alloc(Uint32Array, rows),
  };
  for (let i = 0; i < rows; i++) {
    q.x[i] = i * 3;
    q.y[i] = i * 2;
    q.scaleX[i] = q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = i % 5 === 0 ? 0.5 : 1;
    q.textureId[i] = i % 7;
    q.key[i] = i < keyed ? (i | 0x80000000) >>> 0 : KEY_NONE;
  }
  return q;
}

const worldOpts = (q) => ({
  space: BATCH_SPACE.WORLD, type: q.type, depthDenom: q.count, includeType: -1, excludeType0: -1, excludeType1: -1,
});

/** What the renderer gives its batches as the clip table and as the decorations' copy, on either backend. */
const table = (webgpu, label) => (webgpu
  ? new Buffer({ data: new Uint32Array(16), usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label })
  : new TextureSource({ width: 4, height: 1, label }));

/**
 * The entities' keyed batch (the opaque pass, an arena, the casters' records), a custom layer's and the glows' (its
 * poses the entities'), drawn by queue row, on WebGL or WebGPU, as the renderer makes them; `gbuf`: the entities' with
 * pixel depth and the G-buffer words instead of the opaque pass, its light passes made. `layers` (N-713): the entities'
 * batch holds that many instances a queue row (a piece character's layers), its queue N rows; the glows' a queue row
 * each (a glow row is one instance), as the renderer makes it.
 */
async function setup({ webgpu = false, gbuf = false, layers = 1 } = {}) {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 4096, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const qE = queue(alloc, N, N);
  const qL = queue(alloc, L, L / 2);
  const keyRows = gpuIndexedStaticRows(ENTITIES + N + L);
  const updateRows = Math.max(N, L);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENTITIES,
    recordKeys: ENTITIES,
    keyRows,
    updateRows,
    updatesByte: alloc(Uint32Array, updateRows * GPU_KEYED_ROW_WORDS).byteOffset,
    texUpdatesByte: alloc(Uint32Array, updateRows * GPU_KEYED_TEX_WORDS).byteOffset,
    heldByte: alloc(Uint32Array, keyRows * GPU_KEYED_HELD_WORDS).byteOffset,
    marksByte: alloc(Uint8Array, keyedMarksBytes(updateRows)).byteOffset,
    markRows: updateRows,
    extraByte: alloc(Uint32Array, keyedExtraWords(keyRows)).byteOffset,
    headerByte: header.byteOffset,
    shadowByte: -1,
  };
  const rowsE = alloc(Float32Array, N * layers * INSTANCED_SPRITE_FLOATS);
  const rowsL = alloc(Float32Array, L * INSTANCED_SPRITE_FLOATS);
  const rowsG = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  // N-719: the opaque pass's frame tables, as the layout lays them (room for 2 048 frames).
  const opaqueTables = alloc(Float32Array, opaqueTablesFloats(2048));
  const tableByte = (top = (top + 63) & ~63);
  top += 8 * 40 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += updateRows * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 8, indexByte, indexCap: updateRows, resultsByte });
  // The helpers as the renderer hands them over (PixiGpuRecording.textureOps on WebGL), the GPU's side left out.
  const statics = webgpu
    ? { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {}, scatterPoses() {}, writeRange() {} }
    : {
        maxSize: 16384,
        make: (bits, width, height, label) => new TextureSource({ width, height, label }),
        upload() {},
        scatter() {},
        scatterPoses() {},
      };
  const shaders = webgpu
    ? { sprite: readEngineShader('instancedSprite.wgsl') }
    : { ...spriteGlslShaders(), faceFrag: readEngineShader('faceMap.frag.glsl') };
  const atlas = new TextureSource({ width: 8, height: 8, label: 'atlas' });
  const lut = new TextureSource({ width: 8, height: 1, label: 'lut' });
  const maps = new TextureSource({ width: 1, height: 1, label: 'maps' });
  const animClips = table(webgpu, 'clips');
  const decorationCopy = table(webgpu, 'decorations');
  const given = [atlas, lut, maps, animClips, decorationCopy, Texture.EMPTY.source, Texture.WHITE.source, statics, pack];
  const common = {
    useWebGpu: webgpu, shaders, gpuPack: pack, split: true, statics, atlasSource: atlas, lutSource: lut, animClips, decorationCopy,
  };
  const owner = new InstancedSpriteBatch({
    ...common, capacity: N * layers, queueRows: N, label: 'entities', data: rowsE, keyed, depthTest: false, depthMask: false,
    arena: createPrivateArena(memory, 1 << 21),
    ...(gbuf
      ? { gbuf: true, pixelDepth: { maps, plainEdge: true }, depthFaces: true, heightFrames: true }
      : { opaquePass: webgpu ? { maxStorageBytes: 1 << 30 } : statics, opaqueTables }),
  });
  const layer = new InstancedSpriteBatch({
    ...common, capacity: L, label: 'layer', data: rowsL, keyShare: { owner, keyBase: ENTITIES + N },
    arena: createPrivateArena(memory, 1 << 20),
  });
  const glow = new InstancedSpriteBatch({
    ...common, capacity: N, queueRows: N, label: 'glow', data: rowsG, premultiplyAlpha: false, blendMode: 'add',
    keyShare: { owner, tail: true, poses: true },
  });
  for (const b of [owner, layer, glow]) {
    for (const x of [...b.ring.rows, ...b.ring.slots, ...(b._gbufBuffers ?? []), ...(b.opaque._buffers ?? [])]) x.update = () => {};
  }
  let frame = 0;
  const queues = new Map([[owner, qE], [layer, qL], [glow, qE]]);
  /** A frame of each of `batches` (the three unless said). */
  const draw = (batches = [owner, layer, glow]) => {
    frame++;
    for (const b of batches) {
      const q = queues.get(b);
      b.keyedFrame = frame;
      b.keyedBuffer = (frame - 1) & 1;
      assert.equal(b.upload(q, worldOpts(q)), q.count, `${b._label} drew frame ${frame}`);
    }
  };
  return { owner, layer, glow, draw, given, maps, atlas, lut };
}

/** What each batch reaches, the owner's apart from its followers'. */
function reached(s) {
  const owner = pixiObjects(s.owner, s.given);
  const stops = [...s.given, ...owner];
  return { owner, layer: pixiObjects(s.layer, stops), glow: pixiObjects(s.glow, stops) };
}

for (const webgpu of [false, true]) {
  const backend = webgpu ? 'WebGPU' : 'WebGL';

  test(`${backend}: a custom layer's batch goes alone; the entities' draw on, then go whole with nothing they were given`, async () => {
    const s = await setup({ webgpu });
    const { owner, layer, glow } = s;
    assert.ok(owner.keyed && layer.keyed && glow.keyed && owner.opaque.on, 'keyed, with the opaque pass');
    owner.registerKeyedCasters();
    s.draw();
    s.draw();
    const rects = new Float32Array(7 * 4).fill(0.25);
    owner.opaque.setFrameTexels(new Uint8Array(7), new Float32Array(7).fill(1 << 20), { rects, area: new Float32Array(7).fill(9) });
    s.draw();
    const r = reached(s);
    assert.ok(r.owner.has(owner.keyedStatics.source) && r.owner.has(owner.poses.source) && r.owner.has(owner._casterWaysSource));
    assert.ok(!r.layer.has(owner.keyedStatics.source) && r.layer.has(layer.poses.source), 'a layer reads its owner\'s statics, its own poses');
    assert.ok(!r.glow.has(owner.poses.source), 'the glows read the entities\' poses');
    assert.ok([...r.owner].some((o) => o instanceof Buffer) && [...r.owner].some((o) => o instanceof Shader));

    layer.destroy();
    assertAllDestroyed(r.layer, 'the layer');
    assert.equal(layer.mesh.parent, null);
    assertNoneDestroyed(r.owner, 'the entities\' batch with the layer gone');
    s.draw([owner, glow]);
    assert.equal(owner.mesh.shader, owner._rowShader, 'the entities\' next frame drawn by queue row');

    glow.destroy();
    assertAllDestroyed(r.glow, 'the glows');
    assertNoneDestroyed(r.owner, 'the entities\' batch with the glows gone');

    owner.destroy();
    assertAllDestroyed(r.owner, 'the entities\' batch');
    assertNoneDestroyed(new Set(s.given.filter((o) => o instanceof TextureSource || o instanceof Buffer)), 'what the batches were given');
    owner.destroy();
    layer.destroy();
  });

  test(`${backend}: N-713: statics sized by the queue's rows, not the instances its piece characters' layers add, go with the batch`, async () => {
    const s = await setup({ webgpu, layers: 4 });
    const { owner, layer, glow } = s;
    assert.equal(owner.capacity, 4 * N, 'the instances');
    assert.equal(owner.queueRows, N, 'the queue rows');
    const keys = gpuIndexedStaticRows(ENTITIES + N + L);
    assert.equal(owner.keyedStatics.keyCount(), keys, 'the statics: the table\'s keys, a slot a queue row');
    assert.ok(keys < gpuIndexedStaticRows(owner.capacity), 'fewer than a slot an instance');
    assert.equal(owner.keyedStatics.mirror.length, 3 * keys, 'their CPU mirror');
    s.draw();
    s.draw();
    const r = reached(s);
    assert.ok(r.owner.has(owner.keyedStatics.source), 'the entities\' batch reaches its statics');
    assert.ok(!r.glow.has(owner.keyedStatics.source) && !r.layer.has(owner.keyedStatics.source), 'its followers read them');
    // The glows' batch, a queue row each as the renderer makes it: its streams' ring buffers go with it (below).
    assert.ok([...glow.ring.rows, ...glow.ring.slots].every((b) => r.glow.has(b)), 'the glows reach their streams\' buffers');
    glow.destroy();
    layer.destroy();
    assertNoneDestroyed(r.owner, 'the entities\' batch with its followers gone');
    owner.destroy();
    assertAllDestroyed(r.owner, 'the entities\' batch, its statics with it');
    assertAllDestroyed(r.glow, 'the glows');
    assertAllDestroyed(r.layer, 'the layer');
  });

  test(`${backend}: a batch with pixel depth and the G-buffer words lets its light passes go with it`, async () => {
    const s = await setup({ webgpu, gbuf: true });
    const { owner } = s;
    s.draw();
    const passes = [owner.gbufMesh(1, 1, s.maps, 1), owner.faceMesh(1, 1, s.maps), owner.unshadedPass(1, 1, s.maps)];
    assert.ok(passes.every((p) => p !== null), 'the light\'s passes made');
    s.draw();
    const r = reached(s);
    assert.ok(owner._gbufBuffers.every((b) => r.owner.has(b)) && r.owner.has(owner.edgeMesh));
    for (const b of [s.layer, s.glow, owner]) b.destroy();
    assertAllDestroyed(r.owner, 'the entities\' batch');
    assertAllDestroyed(r.layer, 'the layer');
    assertAllDestroyed(r.glow, 'the glows');
  });

  test(`${backend}: pixel depth turned on lets the opaque pass go whole; the next frames draw by queue row without it (N-703)`, async () => {
    const s = await setup({ webgpu });
    const { owner } = s;
    const rects = { rects: new Float32Array(7 * 4).fill(0.25), area: new Float32Array(7).fill(9) };
    owner.opaque.setFrameTexels(new Uint8Array(7), new Float32Array(7).fill(1 << 20), rects);
    s.draw();
    s.draw();
    assert.ok(owner.opaque.on && owner.opaque.innerRowShader !== null, 'the opaque pass and its inner draw');
    const pass = pixiObjects(owner.opaque, s.given);
    assert.ok([...pass].some((o) => o instanceof Buffer) && [...pass].some((o) => o instanceof Geometry), 'its rows\' buffers');
    const before = pixiObjects(owner, s.given);
    assert.equal(owner.enablePixelDepth(s.maps, true), true);
    for (let f = 0; f < 2; f++) {
      s.draw();
      owner.opaque.setFrameTexels(new Uint8Array(7), new Float32Array(7).fill(1 << 20), rects);
    }
    assertAllDestroyed(pass, 'the opaque pass');
    const after = pixiObjects(owner, s.given);
    assertAllDestroyed(new Set([...before].filter((o) => !after.has(o))), 'what pixel depth replaced');
    assertNoneDestroyed(after, 'what the entities\' batch draws with now');
    assertNoneDestroyed(new Set([...pixiObjects(s.layer, []), ...pixiObjects(s.glow, [])]), 'what its followers draw with');
    assert.ok(!owner.opaque.on && !owner.opaque.wanted && owner.opaque.host === null, 'no pass');
    assert.deepEqual(owner.opaque.variants(), []);
    assert.equal(owner.mesh.shader, owner._rowShader);
    assert.equal(owner.mesh.state, owner._blendState, 'the batch\'s own state, testing and writing the depth');
    assert.ok(owner._blendState.depthTest && owner._blendState.depthMask);
  });

  test(`${backend}: depth programs made again let the programs, meshes and hosts they replaced go; the next frame makes the light's passes again (N-703)`, async () => {
    const s = await setup({ webgpu, gbuf: true });
    const { owner } = s;
    const passes = () => [owner.gbufMesh(1, 1, s.maps, 1), owner.faceMesh(1, 1, s.maps), owner.unshadedPass(1, 1, s.maps)];
    // Two frames, each ring slot's geometry with its passes' meshes.
    const frames = () => {
      for (let f = 0; f < 2; f++) {
        s.draw();
        assert.ok(passes().every((p) => p !== null), "the light's passes drawn");
      }
    };
    frames();
    const changes = [['faces off', () => owner.setDepthFaces(false)], ['faces on', () => owner.setDepthFaces(true)],
      ['no frame with heights', () => owner.setHeightFrames(false)]];
    for (const [what, change] of changes) {
      const before = pixiObjects(owner, s.given);
      assert.equal(change(), true, `${what}: the programs made again`);
      frames();
      const after = pixiObjects(owner, s.given);
      const dropped = new Set([...before].filter((o) => !after.has(o)));
      assert.ok([...dropped].some((o) => o instanceof Shader) && [...dropped].some((o) => o instanceof Container), `${what}: replaced`);
      assertAllDestroyed(dropped, `${what}: what the programs made again replaced`);
      assertNoneDestroyed(after, `${what}: what the entities' batch draws with now`);
      assert.equal(owner.vdepthMesh?.shader ?? null, owner._vdepthRowShader, `${what}: the vertex-depth twin's mesh on its program, or none`);
      assertNoneDestroyed(new Set([...pixiObjects(s.layer, []), ...pixiObjects(s.glow, [])]), `${what}: what its followers draw with`);
      const groups = new Set(owner._aux.filter((a) => a.row !== null).map((a) => a.row.resources.uniforms));
      assert.deepEqual(new Set(owner._faceGroups), groups, `${what}: the depth terms update the passes' uniform groups alone`);
      assert.equal(owner._faceGroups.length, groups.size);
    }
  });
}

test('WebGPU: every program of the batches, and the sun map\'s over the casters\' keyed rows, is given what its WGSL declares and no more', async () => {
  const { owner, layer, glow, draw, atlas, lut } = await setup({ webgpu: true });
  const wgsl = sunMapWgsl(spriteIndexedWgsl(readEngineShader('instancedSpriteShadow.wgsl'), { shadow: true, casterRows: true }));
  const casters = owner.makeKeyedRowsShader(
    { gpuProgram: sunShadowGpuProgram(GpuProgram, wgsl, 'mainFragMap', 'sun-map-keyed', { statics: true }) },
    { uTexture: atlas, uSampler: atlas.style, uTexLut: lut, uniforms: new UniformGroup({ uSun: { value: 1, type: 'f32' } }) },
  );
  draw();
  const shaders = [...new Set([owner, layer, glow].flatMap((b) => [...walkPixiObjects(b, [])]))].filter((o) => o instanceof Shader);
  assert.ok(shaders.includes(casters) && shaders.includes(owner._rowShader) && shaders.includes(owner.opaque.rowShader));
  // Pixi warns of a resource that the program does not name, and files it in a group of its own, 99.
  assert.deepEqual(shaders.filter((shader) => shader.groups[99] !== undefined).map((shader) => shader.gpuProgram.name), []);

  // A table made again (it grew) reaches each program that reads it.
  const [clips, copy] = [table(true, 'more clips'), table(true, 'more decorations')];
  owner.setAnimClips(clips);
  owner.setDecorationCopy(copy);
  for (const shader of [owner._rowShader, owner.opaque.rowShader]) {
    assert.ok(shader.resources.uAnimClips === clips && shader.resources.uDecoCopy === copy, shader.gpuProgram.name);
  }
  assert.equal(casters.resources.uAnimClips, clips);
  assert.equal(casters.resources.uDecoCopy, undefined, 'a caster\'s row is no decoration');
});

test('WebGL: the opaque pass\'s rectangles texture made again for more frames: the old one goes once the program holds the new', async () => {
  const s = await setup();
  const { owner } = s;
  const rects = (frames) => ({ rects: new Float32Array(frames * 4).fill(0.25), area: new Float32Array(frames).fill(9) });
  const texels = (frames) => new Uint8Array(frames);
  owner.opaque.setFrameTexels(texels(7), new Float32Array(7).fill(1 << 20), rects(7));
  s.draw();
  const first = owner.opaque._rectSource;
  assert.equal(owner.opaque.innerRowShader.resources.uOpRects, first);
  // More frames than a texture row holds: a texture of two rows.
  const many = OPAQUE_RECT_TEXELS + 5;
  owner.opaque.setFrameTexels(texels(many), new Float32Array(many).fill(1 << 20), rects(many));
  const second = owner.opaque._rectSource;
  assert.notEqual(second, first);
  assert.equal(first.destroyed, true, 'the old texture is destroyed');
  assert.equal(second.destroyed, false);
  assert.equal(owner.opaque.innerRowShader.resources.uOpRects, second, 'the inner program reads the new one');
  s.draw();
  assert.equal(owner.opaque.mesh.shader, owner.opaque.innerRowShader, 'the next frame draws the inner program over it');
});

test('the renderer lets its sprite batches go where they go: the scene\'s end (before Pixi\'s application) and a custom layers\' list made again', async () => {
  const px = cloneWorker(shared);
  const order = [];
  const batch = (label) => ({ destroy: () => order.push(label) });
  px.customLayers.list = [{ batch: batch('layer a') }, { batch: null }, { batch: batch('layer b') }];
  px.entitiesGlowBatch = batch('glows');
  px.entitiesBatch = batch('entities');
  px.pixiApp = { destroy: () => order.push('application') };
  await px.releaseSceneResources();
  assert.deepEqual(order, ['layer a', 'layer b', 'glows', 'entities', 'application']);

  const fresh = cloneWorker(shared);
  order.length = 0;
  fresh.customLayers.list = [{ batch: batch('old layer') }, { batch: null }];
  await fresh.customLayers.initialize({}, true);
  assert.deepEqual(order, ['old layer']);
});
