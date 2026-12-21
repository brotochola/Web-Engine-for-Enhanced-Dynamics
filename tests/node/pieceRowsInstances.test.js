// E-678: a piece character (.lpc or Adobe) is one row of the render queue, which the GPU expands into its layers
// (preRenderEmit.c adobe_root, gpuPack.c's pieces form). So the queue and every region by queue row (the emit's
// collector, the painter's state, the pack's index list and marks) take the queue's rows, a row a character, and only the
// regions of the sprite instances (Pixi's entity batch, the GPU queue's sprites) take the characters' layers too. N-704:
// the batch's poses, the pose diff's records and the keyed updates are by queue row as well (an instance fetches its pose
// by its queue row; the keyed pack sends a row's statics once, whatever its layers). N-713: and so are the keyed table's
// slots, with the statics, the held words and the custom layers' and the glows' key bases after them (a keyless row's
// key is keyBase + its row ordinal, which its layers share). The rows used to count the layers as well: every region by queue row was as
// big as the instances, about 16 times what lpcCrowdScene's characters need, and its engine block passed Box2D's 2 GB
// at 179 000 characters. And the GPU queue's instances (with its glow rows and G-buffer words) are only where
// pre-render's keyed pack writes them: where Pixi packs, in rows of its own, the queue holds none. Checked on a scene's
// real layout, on Pixi's entity batch made from it, and on lpcCrowdScene's block (tests/bench/engineBlockSizes.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { GameObject } from '../../src/core/gameObject.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { Query } from '../../src/core/query.js';
import { createViews, computeBufferSize } from '../../src/render/renderQueueLayout.js';
import {
  GPU_HEADER_INTS, computeGpuQueueBufferSize, createGpuQueueViews, gpuIndexedStaticRows, gpuQueueCaps, makePackContext,
} from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_HELD_TEX_WORDS, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_POSE_RECORD_WORDS,
  GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS, bindGpuPack, opaqueTablesFloats,
} from '../../src/render/gpuPackClient.js';
import {
  GPU_GLOW_ROW_WORDS, GPU_INDEXED_SLOT_FLOATS, GPU_INDEXED_STATIC_FLOATS, GPU_KEYED_CASTER_FLOATS, PIECE_CAST_LAYER0,
  PIECE_CAST_ROOT_STEP, POSE_BLOCKS, floatFrameWord,
} from '../../src/render/gpuQueueLayout.js';
import { packKeyedCastersScanWasm } from '../../src/render/gpuPackClient.js';
import { INSTANCED_SPRITE_FLOATS, SPLIT_ROW_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { KeyedCasterRows } from '../../src/render/keyedCasterRows.js';
import { computeLightSlotBytes, createLightSlotViews } from '../../src/render/lightSlots.js';
import { ROW_LAYER_SHIFT, poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { keyedPoseRecordCap, renderQueueMemoryMap } from '../../src/util/renderQueueMemory.js';
import { createSceneSharedBuffers, renderQueueMemorySpec } from '../../src/util/sceneSharedBuffers.js';
import { GpuSpritePack } from '../../src/workers/preRender/gpuSpritePack.js';
import { PIXI_INSTANCE_FLOATS, PIXI_KEYED_HEADER as H, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { spriteGlslShaders } from './engineShaderSources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHARACTERS = 300;
const PROPS = 200;
const ENTITIES = CHARACTERS + PROPS;
const KEY_NONE = 0xffffffff;
/** A light's halo row of the queue (gpuQueueLayout.js GLOW_ROW_TYPE), which the glow split lists apart. */
const GLOW_ROW_TYPE = 3;

// GlProgram.from probes shader precision on a canvas (the worker's adapter makes an OffscreenCanvas); Node has none.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

class Character extends GameObject {}
Character.components = [SpriteRenderer, LpcAnimComponent];
class Prop extends GameObject {}
Prop.components = [SpriteRenderer];

/** The fixture character's largest frame of pieces (sceneSharedBuffers.js maxFramePieces). */
function layersOf(asset) {
  let most = 1;
  for (const c of asset.framePieceCount) if (c > most) most = c;
  return most;
}

/**
 * A scene of CHARACTERS .lpc characters and PROPS sprites, its queue sized automatically, Pixi packing keyed frames (or
 * `preRender`'s packer). With `atlasFrames`, its atlas's textureIds known before the memory is made (as a scene without
 * physics installs its assets first): N-719's opaque tables laid at the memory's end.
 */
function pieceScene(asset, over = {}, preRender = { packGpuSprites: 'pixi', sortSprites: 'pixi' }, lighting = {}, characters = CHARACTERS,
  atlasFrames = 0) {
  Query.reset();
  const scene = {
    ...(atlasFrames > 0 ? { _emitTextureBytes: 1 << 16, textureMetadata: { totalFrames: atlasFrames } } : {}),
    totalEntityCount: ENTITIES,
    nextComponentId: 4,
    registeredClasses: [
      { class: Character, count: characters, startIndex: 0, entityType: 0, components: Character.components },
      { class: Prop, count: ENTITIES - characters, startIndex: characters, entityType: 1, components: Prop.components },
    ],
    componentPools: {
      Transform: { ComponentClass: Transform },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
      LpcAnimComponent: { ComponentClass: LpcAnimComponent },
    },
    _pieceCharacters: { lpc: asset },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { enabled: false, maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0, ...lighting },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: null, ySort: true, backend: 'webgl', ...over },
      preRender,
      layers: {},
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
  createSceneSharedBuffers(scene);
  return scene;
}

test('a piece character is a queue row: the queue\'s regions by row, the instance regions by its layers', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  assert.ok(layers > 4, `the fixture character draws ${layers} layers in its largest frame`);
  const scene = await quietly(() => pieceScene(asset));
  const rows = ENTITIES;
  const instances = ENTITIES + CHARACTERS * (layers - 1);
  assert.equal(scene.maxVisibleRenderables, rows, 'a row a character and a sprite');
  assert.equal(scene.maxSpriteInstances, instances, 'and the characters\' layers past their rows');
  const L = scene.renderQueueMemory.layout;
  // By queue row.
  assert.equal(L.indexCap, rows, 'the pack\'s index list and the marks');
  assert.equal(L.emit.persistRows, rows, 'the emit\'s rows');
  assert.equal(L.pixiPainter.rows, rows, 'Pixi\'s painter state');
  assert.ok(L.queueBByte - L.queueAByte < computeBufferSize(instances), 'a queue buffer of rows');
  assert.ok(L.queueBByte - L.queueAByte >= computeBufferSize(rows));
  // By sprite instance.
  assert.equal(L.pixiInstanceRows, instances, 'Pixi\'s entity batch');
  // N-704, N-713: by queue row, though Pixi's batch holds the instances: its keyed table's slots, its poses (as the batch
  // sizes them), the pose diff's records and the keyed updates (with their texture and tint words).
  assert.equal(L.pixiKeyRows, gpuIndexedStaticRows(ENTITIES + rows), 'a key an entity, a slot a queue row');
  assert.ok(L.pixiKeyRows < gpuIndexedStaticRows(ENTITIES + instances), 'fewer keys than a slot an instance');
  assert.equal(L.pixiKeyBase, ENTITIES, 'the keyless rows\' slots past the entities\' keys');
  assert.equal(L.pixiKeyPoseBlock, poseBlockFloats(rows), 'its poses, a queue row each');
  assert.equal(L.pixiKeyPoseRecordCap, keyedPoseRecordCap(rows), 'the pose records, a quad of queue rows each');
  assert.equal(L.pixiKeyUpdateRows, rows, 'the keyed updates, a queue row each');
  assert.equal(scene.gpuQueueCaps.maxSprites, instances, 'the GPU queue\'s sprites');
  // Pixi packs: the GPU queue holds its header.
  assert.equal(scene.gpuQueueCaps.maxPacked, 0, 'no instances in the GPU queue where Pixi packs');
  const gpuQueueBytes = L.gpuBByte - L.gpuAByte;
  assert.ok(gpuQueueBytes >= computeGpuQueueBufferSize(scene.gpuQueueCaps) && gpuQueueBytes < 4096,
    `a GPU queue buffer of ${gpuQueueBytes} bytes`);
  const gq = createGpuQueueViews(scene.renderQueueMemory.buffer, scene.gpuQueueCaps, L.gpuAByte);
  assert.equal(gq.header.length, GPU_HEADER_INTS);
  for (const region of ['spriteRows', 'spriteSlots', 'glow', 'spriteGbuf', 'spriteIxUpdates']) assert.equal(gq[region].length, 0, region);
  // What it saves: the same scene with as many queue rows as instances (the old sizing).
  const spec = renderQueueMemorySpec(scene);
  const [, , gpuBytes, emit, stamp, pixiPack] = spec.args;
  const old = renderQueueMemoryMap(instances, computeBufferSize(instances), gpuBytes, emit, stamp, pixiPack, spec.collect, spec.painter);
  const now = renderQueueMemoryMap(...spec.args, spec.collect, spec.painter);
  const R = now.regions;
  assert.equal(R.pixiKeyPoses.bytes, poseBlockFloats(rows) * 4 * POSE_BLOCKS, 'the held poses by queue row');
  assert.equal(R.pixiKeyPoseRecords.bytes, keyedPoseRecordCap(rows) * GPU_KEYED_POSE_RECORD_WORDS * 4, 'their records');
  assert.equal(R.pixiKeyUpdates.bytes, rows * GPU_KEYED_ROW_WORDS * 4, 'an update a queue row');
  assert.equal(R.pixiKeyTexUpdates.bytes, rows * GPU_KEYED_TEX_WORDS * 4, 'a texture update a queue row');
  assert.equal(R.pixiKeyTintUpdates.bytes, rows * GPU_KEYED_TINT_WORDS * 4, 'a tint update a queue row');
  // N-713: the words the statics hold and their texture words, a key's each (the table's keys).
  assert.equal(R.pixiKeyHeld.bytes, L.pixiKeyRows * GPU_KEYED_HELD_WORDS * 4, 'the held words, a key\'s each');
  assert.equal(R.pixiKeyHeldTex.bytes, L.pixiKeyRows * GPU_KEYED_HELD_TEX_WORDS * 4, 'the held texture words');
  // At least the two queue buffers' rows past the characters' (the emit's, the painter's and the index lists' rows too).
  const queues = 2 * (computeBufferSize(instances) - computeBufferSize(rows));
  assert.ok(old.bytes - now.bytes > queues, `${old.bytes - now.bytes} bytes fewer, the queues alone ${queues}`);
});

test('where pre-render packs (keyed), the GPU queue holds the sprite instances its pack writes', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const scene = await quietly(() => pieceScene(asset, {}, { packGpuSprites: 'preRender', sortSprites: 'preRender' }));
  const caps = scene.gpuQueueCaps;
  assert.equal(caps.keyedPack, true, 'pre-render runs the keyed pack');
  assert.equal(caps.maxPacked, scene.maxSpriteInstances, 'an instance a layer');
  const L = scene.renderQueueMemory.layout;
  assert.equal(L.gpuBByte - L.gpuAByte >= computeGpuQueueBufferSize(caps), true);
  const gq = createGpuQueueViews(scene.renderQueueMemory.buffer, caps, L.gpuAByte);
  assert.equal(gq.spriteRows.length >= scene.maxSpriteInstances, true, 'a row (u32) an instance at spriteRows');
  assert.equal(gq.spriteIxUpdates.length > 0, true, 'and its update lists');
  // The same caps where Pixi packs: the light slots' caps as they were, no instance regions.
  const lit = { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 };
  const pre = gpuQueueCaps(1000, lit, false, true);
  const pixi = gpuQueueCaps(1000, lit, false, false, true);
  for (const k of ['maxSprites', 'maxSun', 'maxStamp', 'maxStampLights']) assert.equal(pixi[k], pre[k], k);
  for (const k of ['maxPacked', 'maxGlow', 'maxGbuf', 'maxIndexedUpdates']) assert.equal(pixi[k], 0, k);
  assert.equal(pre.maxPacked, 1000);
});

/** The keyed pack's options for a whole queue in world space (no list, no type filter), as pre-render's spec resets them. */
const PACK_OPTS = {
  space: 0, indices: null, indexCount: 0, includeType: -1, excludeType0: -1, excludeType1: -1, zoom: 1, cameraX: 0, cameraY: 0,
  resolution: 1,
};

test('where pre-render packs, a frame whose every queue row is a piece root whose statics changed fits the GPU queue (a row word and a slot an instance, a row\'s statics once), and Pixi draws every layer', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    // Every entity a character, pre-render packing; lighting off and the halos sorted: no glow region, no G-buffer words.
    const scene = await quietly(() => pieceScene(asset, {}, { packGpuSprites: 'preRender', sortSprites: 'preRender' }, {},
      ENTITIES));
    const rows = scene.maxVisibleRenderables;
    const instances = scene.maxSpriteInstances;
    assert.equal(instances, rows * layers, 'every row a character of layers');
    const caps = scene.gpuQueueCaps;
    const m = scene.renderQueueMemory;
    const L = m.layout;
    const gq = createGpuQueueViews(m.buffer, caps, L.gpuAByte);
    // The sprite region: each instance's queue row word, then its slot; the update lists right after (it was 17 words an
    // instance: room for 15-float rows, two streams and indexed statics, which nothing writes).
    assert.equal(gq.spriteRows.length, instances, 'a row word an instance');
    assert.equal(gq.spriteSlots.byteOffset, gq.spriteRows.byteOffset + instances * 4);
    assert.equal(gq.spriteSlots.length, instances, 'a slot an instance');
    assert.equal(gq.spriteIxUpdates.byteOffset, gq.spriteSlots.byteOffset + instances * 4, 'the lists right after');
    const listsEnd = gq.spriteIxTexUpdates.byteOffset + gq.spriteIxTexUpdates.byteLength;
    assert.equal(listsEnd - L.gpuAByte, computeGpuQueueBufferSize(caps));
    // The update lists: an update and a texture update a queue row (a row's statics go once, whatever its layers; they were
    // 16 times as many, an instance's each).
    assert.equal(caps.maxIndexedUpdates, rows, 'a list entry a queue row');
    assert.equal(gq.spriteIxUpdates.length, rows * GPU_KEYED_ROW_WORDS);
    assert.equal(gq.spriteIxTexUpdates.length, rows * GPU_KEYED_TEX_WORDS);
    // Pre-render's pack (gpuSpritePack.js) bound as the worker binds it, on the scene's memory; Pixi's entity batch made as
    // in pre-render pack mode.
    const batch = await quietly(() => bindPixi(px, scene, false, 'preRender'));
    const worker = {
      _ySort: false, _sortSprites: 'preRender', _packGpuSpritesOn: 'preRender', _keyedFrames: true, _keyedTexUpdates: true,
      _emitPieceInstances: rows, gpuQueueCaps: caps,
    };
    const pack = new GpuSpritePack(worker);
    pack.bind(caps, rows, false, null, await bindGpuPack(m.memory, L), m.memory, L);
    assert.equal(pack._keyedPackOn, true, 'the keyed pack');
    const header = new Uint32Array(m.buffer, L.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
    const q = { ...px.renderQueueBuffers[0], count: rows };
    // What follows the lists to the end of the other GPU queue buffer: no write of the pack lands there.
    const tailEnd = L.gpuBByte + computeGpuQueueBufferSize(caps);
    const tail = () => Uint8Array.from(new Uint8Array(m.buffer, listsEnd, tailEnd - listsEnd));
    const rowWords = new Uint32Array(m.buffer, gq.spriteRows.byteOffset, instances);
    // Every row a root with all its layers, keyed by its entity: in frame 1 its statics changed (an update each), in frame 3
    // its texture alone (a texture update each); frame 2 Pixi skips. Both lists' most.
    for (const [frame, flags, want] of [[1, GPU_KEYED_CHANGED, [rows, 0]], [3, GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY, [0, rows]]]) {
      writeKeylessRoots(q, layers);
      for (let i = 0; i < rows; i++) {
        q.key[i] = (i | flags) >>> 0;
        q.type[i] = 0;
      }
      // The emit stores the DRAWN it read as this buffer's SINCE.
      Atomics.store(header, H.SINCE0, Atomics.load(header, H.DRAWN));
      const before = tail();
      const ctx = makePackContext(q, { ...PACK_OPTS, depthDenom: rows, type: q.type }, caps.maxSprites, {});
      const n = pack._packSpritesKeyed(q, ctx, gq, caps.maxSprites);
      assert.equal(n, instances, `frame ${frame}: every layer of every root`);
      assert.equal(pack._keyedPackSpec.piecesDropped, false);
      const lists = [pack._packKeyedUpdates, pack._packKeyedTexUpdates];
      assert.deepEqual(lists, want, `frame ${frame}: a row's statics once, whatever its layers`);
      assert.deepEqual(tail(), before, `frame ${frame}: nothing written past the update lists`);
      let wrong = 0;
      for (let k = 0; k < instances; k++) {
        const row = (k / layers) | 0;
        if (rowWords[k] !== ((row | ((k % layers) << ROW_LAYER_SHIFT)) >>> 0) || gq.spriteSlots[k] !== row) wrong++;
      }
      assert.equal(wrong, 0, `frame ${frame}: each instance's row word and slot`);
      const keys = new Set();
      for (let u = 0; u < lists[0]; u++) keys.add(gq.spriteIxUpdates[u * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD]);
      for (let u = 0; u < lists[1]; u++) keys.add(gq.spriteIxTexUpdates[u * GPU_KEYED_TEX_WORDS]);
      assert.equal(keys.size, rows, `frame ${frame}: every row's key listed once`);
      // Pixi takes it as it takes pre-render's keyed frames (InstancedSpriteBatch.commitKeyed): every layer drawn.
      batch.keyedFrame = frame;
      batch.keyedBuffer = (frame - 1) & 1;
      assert.equal(batch.commitKeyed(q, gq, n, lists[0], lists[1], rows), instances, `frame ${frame}: drawn`);
      assert.equal(batch.pieceFrameRows >= 0, true, `frame ${frame}: not kept`);
      assert.equal(batch.dataU32[instances - 1], rowWords[instances - 1]);
      assert.equal(Atomics.load(header, H.DRAWN), frame);
    }
    // A scan past the lists' rows (no scene makes one: the queue holds as many rows) is declined, and nothing written.
    worker.gpuQueueCaps = { ...caps, maxIndexedUpdates: rows - 1 };
    const buffers = () => Uint8Array.from(new Uint8Array(m.buffer, L.gpuAByte, tailEnd - L.gpuAByte));
    const held = buffers();
    const ctx = makePackContext(q, { ...PACK_OPTS, depthDenom: rows, type: q.type }, caps.maxSprites, {});
    assert.equal(pack._packSpritesKeyed(q, ctx, gq, caps.maxSprites), -1, 'declined');
    assert.deepEqual(buffers(), held, 'the GPU queue buffers as they were');
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

test('N-713\'s GPU queue follower: where pre-render packs, the glow region is a word a queue row with the halos added, lit or not, none with \'sorted\'', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const pre = { packGpuSprites: 'preRender', sortSprites: 'preRender' };
  const lit = { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 };
  for (const [lighting, lightGlow] of [[lit, 'add'], [lit, 'sorted'], [{}, 'add']]) {
    const scene = await quietly(() => pieceScene(asset, {}, pre, { ...lighting, lightGlow }, ENTITIES));
    const rows = scene.maxVisibleRenderables;
    assert.ok(scene.maxSpriteInstances > 4 * rows, 'every entity a character of layers');
    const caps = scene.gpuQueueCaps;
    assert.equal(caps.maxPacked, scene.maxSpriteInstances, 'the sprite region by instance');
    const L = scene.renderQueueMemory.layout;
    const gq = createGpuQueueViews(scene.renderQueueMemory.buffer, caps, L.gpuAByte);
    if (lightGlow === 'add') {
      // At most every queue row a glow, listed once whatever its layers (gpuSpritePack.js _writePackedGlow).
      assert.equal(caps.maxGlow, rows, 'a glow row a queue row');
      assert.equal(gq.glowU32.length, rows * GPU_GLOW_ROW_WORDS, 'a word each: its queue row');
    } else {
      assert.equal(caps.maxGlow, 0, 'the halos are rows of the entities: no glow region');
      assert.equal(gq.glowU32.length, 0);
    }
    assert.ok(L.gpuBByte - L.gpuAByte >= computeGpuQueueBufferSize(caps));
  }
});

test('N-713\'s light slot follower: a frame whose every queue row is a casting piece root fits the light slot\'s sun rows, a row a root, which the maps expand', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    // Every entity a character: every queue row can be a root that casts.
    const lit = { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 };
    const scene = await quietly(() => pieceScene(asset, {}, undefined, lit, ENTITIES));
    const rows = scene.maxVisibleRenderables;
    assert.equal(scene.maxSpriteInstances, rows * layers);
    // The caps: the sun's casters a queue row each, the stamp's four lights' worth of them (no cap a light or an entity).
    const caps = scene.gpuQueueCaps;
    assert.equal(caps.maxSun, rows, 'a sun caster row a queue row');
    assert.equal(caps.maxStamp, 4 * rows, 'a stamp row a queue row and a light');
    const L = scene.renderQueueMemory.layout;
    assert.equal(L.lightSlots.bytes, computeLightSlotBytes(caps), 'the light slots by those caps');
    const slot = createLightSlotViews(scene.renderQueueMemory.buffer, caps, L.lightSlots.aByte);
    assert.equal(slot.sun.length, rows * GPU_KEYED_CASTER_FLOATS);
    await quietly(() => bindPixi(px, scene));
    // The frame: every row a piece root with every layer of the fixture's largest frame, keyed by its entity, casting.
    const q = { ...px.renderQueueBuffers[0], count: rows };
    for (let i = 0; i < rows; i++) {
      q.x[i] = 3 * i;
      q.y[i] = 5 * i;
      q.rotC[i] = 1;
      q.rotS[i] = 0;
      q.scaleX[i] = q.scaleY[i] = 1;
      q.textureId[i] = 0xffffff;
      q.pieces[i] = layers;
      q.key[i] = i;
      q.type[i] = 6;
      q.shadowH[i] = 1;
    }
    // The scan the lighting worker runs into the slot (shadowPack.js _packGpuSun), at its cap: every root, a row each.
    const n = packKeyedCastersScanWasm(px._pixiGpuPack, q, rows, slot.sun, L.pixiKeyBase, caps.maxSun);
    assert.equal(n, rows, 'every root cast, none past the slot');
    for (let c = 0; c < n; c++) {
      const word = floatFrameWord(slot.sun[c * GPU_KEYED_CASTER_FLOATS + 3]);
      if (word !== PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * layers) assert.fail(`row ${c}: its root code`);
    }
    // The maps' copy (shadowMaps.js: a capacity of the slot's caps) casts every layer of every root.
    const casters = new KeyedCasterRows({ capacity: Math.max(caps.maxSun, caps.maxStamp), useWebGpu: false });
    const geometry = casters.commit(slot.sun, n, GPU_KEYED_CASTER_FLOATS, null, true);
    assert.equal(geometry.instanceCount, rows * layers, 'a row a layer');
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

/** Pixi bound to the scene's render queues as its init binds them (WebGL; a statics texture that keeps nothing). */
async function bindPixi(px, scene, glowAdd = false, pack = 'pixi') {
  const m = scene.renderQueueMemory;
  const data = { renderQueueMemory: m.memory, renderQueueLayout: m.layout };
  px.config = scene.config;
  px._renderQueueMemory = m.memory;
  px._ySort = true;
  px._packGpuSpritesOn = pack;
  px._queueInterp = false;
  px._lightGlowAdd = glowAdd;
  px._useWebGpu = false;
  px._engineShaders = spriteGlslShaders();
  px.atlasScaleMode = 'linear';
  px.renderQueueEnabled = true;
  // As _initRenderQueue takes them from the scene (sceneWorkerBootstrap.js renderQueue: maxItems, maxInstances).
  px.renderQueueMaxItems = scene.maxVisibleRenderables;
  px.renderQueueMaxInstances = scene.maxSpriteInstances;
  px.gpuQueueBuffers = null;
  for (const b of [0, 1]) {
    const views = createViews(m.buffer, scene.maxVisibleRenderables, b ? m.layout.queueBByte : m.layout.queueAByte);
    px.renderQueueBuffers[b] = views;
    px._sortKeyU32ByBuf[b] = views.sortKeyU32;
    px.renderQueueCameraBuffers[b] = null;
    px.renderQueuePoseReadyBuffers[b] = null;
  }
  px.gpuRecording.textureOps = () => ({
    maxSize: 16384,
    make: (bits, width, height, label) => new TextureSource({ width, height, label }),
    upload() {},
    scatter() {},
    scatterPoses() {},
  });
  await px._bindPixiGpuPack(data);
  await px._bindPainterRadix(data);
  px.layerBatches.createEntities(px.renderQueueMaxItems, px.renderQueueMaxInstances);
  const batch = px.entitiesBatch;
  for (const buf of [...batch.ring.rows, ...batch.ring.slots]) buf.update = () => {};
  return batch;
}

test('Pixi\'s entity batch holds every layer of a queue whose every row is a character', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    const scene = await quietly(() => pieceScene(asset, {}, undefined, {}, CHARACTERS, 3000));
    const batch = await quietly(() => bindPixi(px, scene));
    assert.equal(batch.capacity, scene.maxSpriteInstances, 'the batch holds the instances');
    // N-719: its opaque pass takes the frames' tables where the layout laid them, sized by the atlas's 3 000 frames.
    const L = scene.renderQueueMemory.layout;
    assert.equal(L.pixiOpaqueTablesFloats, opaqueTablesFloats(3000));
    assert.equal(batch.opaque.wanted, true);
    assert.equal(batch.opaque._sharedTables, px._pixiOpaqueTables);
    assert.equal(px._pixiOpaqueTables.byteOffset, L.pixiOpaqueTablesByte);
    assert.equal(px._pixiOpaqueTables.length, opaqueTablesFloats(3000));
    assert.equal(px._pixiOpaqueTables.buffer, scene.renderQueueMemory.buffer);
    assert.equal(batch.keyed, true, 'keyed with the layout\'s regions');
    assert.equal(batch.poses._diff.on, true, 'its poses sent as they change: the layout\'s pose block is the batch\'s');
    // N-704: its poses and keyed updates (and their copies in its arena) by queue row, as the layout's regions are.
    const rows = scene.maxVisibleRenderables;
    assert.equal(batch.queueRows, rows, 'the queue rows it draws');
    assert.equal(batch.poses.block, poseBlockFloats(rows), 'a pose block of queue rows');
    assert.equal(batch.poses._rows.length, poseBlockFloats(rows) * POSE_BLOCKS, 'the poses\' copy');
    const ks = batch.keyedStatics;
    assert.equal(ks._sharedUpdates.length, rows * GPU_KEYED_ROW_WORDS, 'an update a queue row');
    assert.equal(ks._updates.length, rows * GPU_KEYED_ROW_WORDS, 'and its copy');
    assert.equal(ks._sharedTexUpdates.length, rows * GPU_KEYED_TEX_WORDS, 'a texture update a queue row');
    assert.equal(ks._sharedTintUpdates.length, rows * GPU_KEYED_TINT_WORDS, 'a tint update a queue row');
    assert.equal(px.layerBatches.idxEntity.length, scene.maxVisibleRenderables, 'the painter\'s slot list a queue row');
    // A frame of every character (its largest frame's layers each) and every prop, then keyless rows to the queue's end:
    // as many rows as the queue holds.
    const m = scene.renderQueueMemory;
    const views = px.renderQueueBuffers[0];
    const q = { ...views, count: scene.maxVisibleRenderables };
    let expected = 0;
    for (let i = 0; i < q.count; i++) {
      const root = i < CHARACTERS;
      q.x[i] = 4 * i;
      q.y[i] = 2 * i;
      q.rotC[i] = 1;
      q.rotS[i] = 0;
      q.scaleX[i] = q.scaleY[i] = 1;
      q.alpha[i] = 1;
      q.tint[i] = 0xffffff;
      q.textureId[i] = root ? 0xffffff : 5;
      q.key[i] = i < ENTITIES ? (i | GPU_KEYED_CHANGED) >>> 0 : KEY_NONE;
      q.pieces[i] = root ? layers : 0;
      expected += root ? layers : 1;
    }
    const header = new Uint32Array(m.buffer, m.layout.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
    header[H.ROOTS0] = CHARACTERS;
    batch.keyedFrame = 1;
    batch.keyedBuffer = 0;
    const drawn = batch.upload(q, { indices: null, indexCount: 0, depthDenom: q.count + 1, includeType: -1 });
    assert.equal(drawn, expected, 'a root\'s layers each, a sprite one');
    assert.equal(batch.keyedStatics.pack.piecesDropped, false, 'no character left out');
    // The last character's last layer, then the first prop.
    const at = (CHARACTERS - 1) * layers + layers - 1;
    assert.equal(batch.dataU32[at], ((CHARACTERS - 1) | ((layers - 1) << ROW_LAYER_SHIFT)) >>> 0);
    assert.equal(batch.dataU32[at + 1], CHARACTERS);
    // Every queue row's pose went up from the smaller block: the last row's x, y, rotC and rotS where the GPU holds them.
    const held = batch.poses._held;
    const block = batch.poses.block;
    const last = q.count - 1;
    assert.deepEqual([held[last], held[block + last], held[2 * block + last], held[3 * block + last]],
      [q.x[last], q.y[last], q.rotC[last], q.rotS[last]]);
    // The keyed sends of the frame fit their lists: a row's statics once (every row changed), never a layer's.
    assert.ok(ks.pack.updates <= rows, `${ks.pack.updates} updates for ${rows} rows`);
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

/**
 * N-713's worst case: a queue of `rows` rows whose rows are piece roots with every layer of the fixture's largest frame
 * (all but `glowEvery`'s, keyless glow rows of one instance each where it is given), none with a key: each takes the
 * keyed table's slot of its row, and each root's layers that slot too.
 */
function writeKeylessRoots(q, layers, glowEvery = 0) {
  for (let i = 0; i < q.count; i++) {
    const glow = glowEvery > 0 && i % glowEvery === 1;
    q.x[i] = 3 * i;
    q.y[i] = 5 * i;
    q.rotC[i] = 1;
    q.rotS[i] = 0;
    q.scaleX[i] = q.scaleY[i] = 1;
    q.anchorX[i] = q.anchorY[i] = 0.5;
    q.alpha[i] = 1;
    q.tint[i] = 0xffffff;
    q.textureId[i] = glow ? 7 : 0xffffff;
    q.key[i] = KEY_NONE;
    q.pieces[i] = glow ? 0 : layers;
  }
}

test('N-713: a queue whose every row is a keyless piece root draws all its layers from a keyed table of its rows', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    // Every entity a character: every queue row can be a root.
    const scene = await quietly(() => pieceScene(asset, {}, undefined, {}, ENTITIES));
    const rows = scene.maxVisibleRenderables;
    assert.equal(rows, ENTITIES);
    assert.equal(scene.maxSpriteInstances, rows * layers, 'every row a character, its layers each');
    const L = scene.renderQueueMemory.layout;
    const keyRows = gpuIndexedStaticRows(ENTITIES + rows);
    assert.equal(L.pixiKeyRows, keyRows, 'a key an entity, a slot a queue row');
    assert.ok(keyRows < gpuIndexedStaticRows(ENTITIES + scene.maxSpriteInstances), 'not a slot an instance');
    const batch = await quietly(() => bindPixi(px, scene));
    assert.equal(batch.capacity, rows * layers);
    // The statics hold the table's keys, a row each: the texture, its CPU copy, the held words and the CPU mirror.
    const ks = batch.keyedStatics;
    assert.equal(ks.keyCount(), keyRows, 'the statics texture, a row a key');
    assert.equal(ks._rows.length, keyRows * GPU_INDEXED_STATIC_FLOATS, 'its CPU copy');
    assert.equal(ks.pack.heldKeys, keyRows, 'the held words');
    assert.equal(ks.mirror.length, keyRows * 3, 'the statics\' mirror');
    // A frame of every row a keyless root with all its layers: every instance the batch holds, none left out.
    const q = { ...px.renderQueueBuffers[0], count: rows };
    writeKeylessRoots(q, layers);
    const header = new Uint32Array(scene.renderQueueMemory.buffer, L.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
    header[H.ROOTS0] = rows;
    batch.keyedFrame = 1;
    batch.keyedBuffer = 0;
    const drawn = batch.upload(q, { indices: null, indexCount: 0, depthDenom: rows + 1, includeType: -1 });
    assert.equal(drawn, rows * layers, 'every layer of every row drawn');
    assert.equal(ks.pack.piecesDropped, false);
    // Each instance: its row and layer, and its row's slot (keyBase + the row), below the table's keys.
    let wrong = 0;
    let most = 0;
    for (let m = 0; m < drawn; m++) {
      const row = (m / layers) | 0;
      const slot = batch._sharedSlots[m];
      if (slot > most) most = slot;
      if (slot !== L.pixiKeyBase + row || batch.dataU32[m] !== ((row | ((m % layers) << ROW_LAYER_SHIFT)) >>> 0)) wrong++;
    }
    assert.equal(wrong, 0, 'every instance at its row\'s slot');
    assert.ok(most < keyRows, `the greatest key ${most}, below the table's ${keyRows}`);
    // A keyless row's statics went up once (into its slot), whatever its layers.
    assert.equal(ks.pack.updates, rows, 'an update a row');
    assert.ok(ks.pack.keyMax < keyRows && ks.pack.keyMin === L.pixiKeyBase, `keys sent ${ks.pack.keyMin}..${ks.pack.keyMax}`);
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

test('N-713: the glows\' keyless slots end at the entity batch\'s queue rows, past its own rows\' slots, within the table', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    const scene = await quietly(() => pieceScene(asset, {}, undefined, { lightGlow: 'add' }, ENTITIES));
    const rows = scene.maxVisibleRenderables;
    const L = scene.renderQueueMemory.layout;
    const batch = await quietly(() => bindPixi(px, scene, true));
    const glow = px.entitiesGlowBatch;
    for (const buf of [...glow.ring.rows, ...glow.ring.slots]) buf.update = () => {};
    assert.equal(glow.capacity, rows, 'the glows\' batch holds a queue row each');
    // The queue: piece roots (keyless) the entity batch lists, a keyless glow row every fourth the glows list.
    const q = { ...px.renderQueueBuffers[0], count: rows };
    writeKeylessRoots(q, layers, 4);
    const idxE = [];
    const idxG = [];
    for (let i = 0; i < rows; i++) (i % 4 === 1 ? idxG : idxE).push(i);
    const listE = px.layerBatches.idxEntity;
    const listG = px.layerBatches.idxGlow;
    listE.set(idxE);
    listG.set(idxG);
    const header = new Uint32Array(scene.renderQueueMemory.buffer, L.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
    header[H.ROOTS0] = idxE.length;
    for (const b of [batch, glow]) {
      b.keyedFrame = 1;
      b.keyedBuffer = 0;
    }
    const opts = (list, n) => ({ indices: list, indexCount: n, depthDenom: rows + 1, includeType: -1 });
    assert.equal(batch.upload(q, opts(listE, idxE.length)), idxE.length * layers, 'the roots\' layers');
    const ng = idxG.length;
    assert.equal(glow.upload(q, opts(listG, ng)), ng, 'every glow drawn, none declined');
    const base = L.pixiKeyBase;
    assert.equal(glow.keyedStatics.pack.keyBase, base + rows - ng, 'the glows\' first slot: the queue rows\' end less the glows');
    for (let k = 0; k < ng; k++) {
      const key = glow._sharedSlots[k];
      assert.equal(key, base + rows - ng + k, `glow ${k}: a slot at the end of the entities' range`);
    }
    // The entity batch's keyless rows took base .. base + its rows; the glows' never meet them, and end within the table.
    assert.ok(base + idxE.length <= base + rows - ng, 'the two sets of slots never meet');
    assert.ok(base + rows <= batch.keyedStatics.pack.heldKeys, 'the glows\' last slot within the table');
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

/**
 * A frame Pixi packs as the renderer does each frame (PixiKeyedFrames.updateSpritesFromRenderQueue: the glow split, the
 * painter's order, the entity batch then the glows' batch), of the queue `q` (buffer 0) as `frame`.
 */
function packFrame(px, q, frame) {
  px.renderQueueBuffers[0].count[0] = q.count;
  px._setReadBuffer(0);
  px._newQueueThisFrame = 1;
  px.lastReadFrame = frame;
  px.keyedFrames.updateSpritesFromRenderQueue();
}

test('N-713: with lightGlow \'add\' the glows\' batch holds a queue row each: every row a piece root with all its layers, then every row a glow, all drawn', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    // Every entity a character: every queue row can be a root, the instances a character's layers a row.
    const scene = await quietly(() => pieceScene(asset, {}, undefined, { lightGlow: 'add' }, ENTITIES));
    const rows = scene.maxVisibleRenderables;
    assert.equal(rows, ENTITIES);
    assert.equal(scene.maxSpriteInstances, rows * layers);
    // The layout: the glow rows a queue row each (15 floats), not an instance each.
    const L = scene.renderQueueMemory.layout;
    assert.equal(L.pixiGlowRows, rows, 'the glow rows, a queue row each');
    const spec = renderQueueMemorySpec(scene);
    const R = renderQueueMemoryMap(...spec.args, spec.collect, spec.painter).regions;
    assert.equal(R.pixiGlowRows.bytes, rows * INSTANCED_SPRITE_FLOATS * 4, 'their region: 60 bytes a queue row');
    const batch = await quietly(() => bindPixi(px, scene, true));
    const glow = px.entitiesGlowBatch;
    for (const buf of [...glow.ring.rows, ...glow.ring.slots]) buf.update = () => {};
    assert.equal(batch.capacity, rows * layers, 'the entity batch holds every layer');
    // The glows' batch: a queue row each, in the layout's region; its streams' copies (in its arena) and its ring buffers
    // as many; the entity batch's poses (the same queue).
    assert.equal(px._pixiGlowRows.byteOffset, L.pixiGlowByte);
    assert.equal(px._pixiGlowRows.length, rows * INSTANCED_SPRITE_FLOATS, 'the glow rows Pixi binds');
    assert.equal(glow.capacity, rows, 'its instances');
    assert.equal(glow.queueRows, rows);
    assert.equal(glow.data.length, rows * SPLIT_ROW_FLOATS, 'its row stream\'s copy');
    assert.equal(glow._slotData.length, rows * GPU_INDEXED_SLOT_FLOATS, 'its slot stream\'s copy');
    assert.equal(glow.ring.rows[0].data.length, rows * SPLIT_ROW_FLOATS, 'its ring\'s buffers');
    assert.equal(glow._keyPosesShared, true, 'the entity batch\'s poses');
    const q = { ...px.renderQueueBuffers[0], count: rows };
    const header = new Uint32Array(scene.renderQueueMemory.buffer, L.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
    // Frame 1: every row a keyless piece root with all its layers (no glow): every instance the entity batch holds.
    writeKeylessRoots(q, layers);
    for (let i = 0; i < rows; i++) {
      q.type[i] = 0;
      q.sortKey[i] = i;
    }
    header[H.ROOTS0] = rows;
    packFrame(px, q, 1);
    assert.equal(px.visibleEntityCount, rows * layers, 'every layer of every row drawn');
    assert.equal(batch.keyedStatics.pack.piecesDropped, false);
    // Frame 2: every row a glow (a keyless row, one instance each), the most a frame can hold: every one drawn, at the
    // slots of the end of the entities' range (all of it), within the keyed table.
    writeKeylessRoots(q, layers, 1);
    for (let i = 0; i < rows; i++) {
      q.textureId[i] = 7;
      q.pieces[i] = 0;
      q.type[i] = GLOW_ROW_TYPE;
    }
    header[H.ROOTS0] = 0;
    packFrame(px, q, 2);
    assert.equal(glow.geometry.instanceCount, rows, 'every glow drawn, none declined');
    assert.equal(glow.mesh.visible, true);
    const base = L.pixiKeyBase;
    assert.equal(glow.keyedStatics.pack.keyBase, base, 'the glows\' first slot: the queue rows\' end less all of them');
    const seen = new Uint8Array(rows);
    for (let k = 0; k < rows; k++) {
      const row = glow.dataU32[k];
      seen[row] = 1;
      assert.equal(glow._slotData[k], base + k, `glow ${k}: its slot`);
    }
    assert.equal(seen.reduce((a, b) => a + b, 0), rows, 'each queue row once');
    assert.ok(base + rows <= batch.keyedStatics.pack.heldKeys, 'the last slot within the table');
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

test('lighting off, the halos added, pre-render packing: the GPU queue lists every glow row, and Pixi\'s glow batch draws them all', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  const layers = layersOf(asset);
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    // Lighting off (pieceScene's), lightGlow 'add', pre-render packing; every entity a character.
    const scene = await quietly(() => pieceScene(asset, {}, { packGpuSprites: 'preRender', sortSprites: 'preRender' },
      { lightGlow: 'add' }, ENTITIES));
    assert.equal(scene.config.lighting.enabled, false);
    const rows = scene.maxVisibleRenderables;
    // The glow region pre-render lists the glow rows into: the queue's rows (a region of none dropped them).
    const caps = scene.gpuQueueCaps;
    assert.equal(caps.maxGlow, rows, 'a glow row a queue row, lighting off too');
    const L = scene.renderQueueMemory.layout;
    const gq = createGpuQueueViews(scene.renderQueueMemory.buffer, caps, L.gpuAByte);
    await quietly(() => bindPixi(px, scene, true, 'preRender'));
    const glow = px.entitiesGlowBatch;
    assert.ok(glow !== null, 'the added halos\' batch');
    for (const buf of [...glow.ring.rows, ...glow.ring.slots]) buf.update = () => {};
    // Every row a glow (a keyless row, one instance each), listed in the region as pre-render's split lists them.
    const q = { ...px.renderQueueBuffers[0], count: rows };
    writeKeylessRoots(q, layers, 1);
    for (let i = 0; i < rows; i++) {
      q.textureId[i] = 7;
      q.pieces[i] = 0;
      q.type[i] = GLOW_ROW_TYPE;
      gq.glowU32[i] = rows - 1 - i;
    }
    px.renderQueueBuffers[0].count[0] = rows;
    px._setReadBuffer(0);
    px.lastReadFrame = 1;
    px.keyedFrames.uploadListedGlow(gq.glowU32, rows);
    assert.equal(glow.geometry.instanceCount, rows, 'every glow drawn');
    assert.equal(glow.mesh.visible, true);
    for (let k = 0; k < rows; k++) if (glow.dataU32[k] !== rows - 1 - k) assert.fail(`glow ${k}: the row listed`);
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

test('N-704: the glow batch reads the entity batch\'s poses, a block of queue rows, whatever the characters\' layers', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    const scene = await quietly(() => pieceScene(asset, {}, undefined, { lightGlow: 'add' }));
    assert.equal(scene.renderQueueMemory.layout.pixiGlowRows, scene.maxVisibleRenderables, 'the glow rows laid out, a queue row each');
    const batch = await quietly(() => bindPixi(px, scene, true));
    const glow = px.entitiesGlowBatch;
    assert.ok(glow !== null, 'the added halos\' batch');
    assert.equal(glow.capacity, scene.maxVisibleRenderables, 'it holds a queue row each (N-713: a glow row is one instance)');
    assert.equal(glow.queueRows, scene.maxVisibleRenderables, 'and draws the queue\'s rows');
    assert.equal(glow._keyPosesShared, true, 'it shares the entity batch\'s poses (the same pose block)');
    assert.equal(glow.poses, batch.poses);
    assert.equal(batch.poses.block, poseBlockFloats(scene.maxVisibleRenderables));
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
  }
});

test('lpcCrowdScene (?variety=8) at 179 000 characters fits Box2D\'s 2 GB with room, and at 300 000 too', () => {
  // engineBlockSizes.mjs builds the scene as Scene.init does up to the block's plan, in a process of its own.
  const tool = path.join(ROOT, 'tests/bench/engineBlockSizes.mjs');
  const block = (characters) => JSON.parse(execFileSync(process.execPath, [tool, '--one', `variety=8&characters=${characters}`],
    { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').pop());
  const at = block(179000);
  assert.equal(at.queueRows, 179000, 'a queue row a character');
  assert.ok(at.instances > 10 * at.queueRows, 'its layers are instances');
  assert.ok(at.plan, 'the block fits');
  const perCharacter = at.queueBytes / 179000;
  // WS-7: 1 716 since pre-render's children passes' region (50 bytes an entity) and N-714's captured local poses (60, a
  // SharedArrayBuffer of their own before) joined the block (the owner, 2026-12-21: reserved in every large scene).
  // N-719: 1 599 since the opaque pass's frame tables left Pixi's shared rows for a region sized by the atlas and the opaque
  // rows took the G-buffer words' place (1 791 with the tables gone only; N-713: 2 239
  // since the keyed table's slots and the held words after them take queue rows; 3 079 when they took instances; N-704:
  // 4 906 when the poses, the pose records and the keyed updates took them too, 11 237 when the rows counted the layers).
  assert.ok(perCharacter < 1750, `${perCharacter.toFixed(0)} bytes a character`);
  assert.ok(at.plan.pages * 65536 < 625 * 1048576, `Box2D's memory and the block: ${(at.plan.pages / 16).toFixed(0)} MB (592 before WS-7, 701 before N-719, 844 before N-713, 1 156 before N-704)`);
  // N-719: Pixi's shared rows, PIXI_INSTANCE_FLOATS an instance: 320 bytes a character (960 with the tables in them, 512
  // with the G-buffer words apart from the opaque rows).
  const pixiRows = at.regions.find((r) => r.name === 'pixiInstances').bytes;
  assert.equal(pixiRows, at.instances * PIXI_INSTANCE_FLOATS * 4);
  assert.ok(pixiRows / 179000 < 400, `${(pixiRows / 179000).toFixed(0)} bytes a character in Pixi's shared rows`);
  const far = block(300000);
  assert.ok(far.plan, 'the block fits at 300 000');
  assert.equal(far.error, null);
});

test('N-713\'s GPU queue follower: lpcCrowdScene lit with pre-render\'s pack (?variety=8&lit=1&pack=preRender) loads at 179 000 characters', () => {
  const tool = path.join(ROOT, 'tests/bench/engineBlockSizes.mjs');
  const block = (query) => JSON.parse(execFileSync(process.execPath, [tool, '--one', query],
    { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').pop());
  const at = block('variety=8&lit=1&pack=preRender&characters=179000');
  assert.equal(at.error, null);
  // 2 134 MB of Box2D's 2 048 before: each GPU queue buffer held 15 floats an instance of glow rows (163.9 MB).
  assert.ok(at.plan, 'the block fits');
  const gpu = (b) => b.regions.find((r) => r.name === 'gpuA').bytes;
  // A character in each GPU queue buffer: its 16 instances' row words and slots (8 bytes each) and G-buffer words (12),
  // its row's update and texture update (76): 396 bytes (2 496 with 17 words an instance and the lists by instance).
  const perCharacter = gpu(at) / 179000;
  assert.ok(perCharacter < 450, `${perCharacter.toFixed(0)} bytes a character in a GPU queue buffer`);
  const added = block('variety=8&lit=1&pack=preRender&glow=add&characters=179000');
  // With the halos added, a word a queue row more in each buffer (none with 'sorted').
  const rows = added.queueRows;
  assert.ok(gpu(added) - gpu(at) >= rows * 4 && gpu(added) - gpu(at) < rows * 4 + 4096,
    `${gpu(added) - gpu(at)} bytes of glow rows for ${rows} queue rows`);
});
