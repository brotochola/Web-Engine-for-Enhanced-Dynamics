// E-678: a piece character (.lpc or Adobe) is one row of the render queue, which the GPU expands into its layers
// (preRenderEmit.c adobe_root, gpuPack.c's pieces form). So the queue and every region by queue row (the emit's
// collector, the painter's state, the pack's index list and marks) take the queue's rows, a row a character, and only the
// regions of the sprite instances (Pixi's entity batch and its keyed table's slots, the GPU queue's sprites) take the
// characters' layers too. N-704: the batch's poses, the pose diff's records and the keyed updates are by queue row as
// well (an instance fetches its pose by its queue row; the keyed pack sends a row's statics once, whatever its layers). The rows used to count the layers as well: every region by queue row was as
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
  GPU_HEADER_INTS, computeGpuQueueBufferSize, createGpuQueueViews, gpuIndexedStaticRows, gpuQueueCaps,
} from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS,
} from '../../src/render/gpuPackClient.js';
import { POSE_BLOCKS } from '../../src/render/gpuQueueLayout.js';
import { ROW_LAYER_SHIFT, poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { keyedPoseRecordCap, renderQueueMemoryMap } from '../../src/util/renderQueueMemory.js';
import { createSceneSharedBuffers, renderQueueMemorySpec } from '../../src/util/sceneSharedBuffers.js';
import { PIXI_KEYED_HEADER as H, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { spriteGlslShaders } from './engineShaderSources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHARACTERS = 300;
const PROPS = 200;
const ENTITIES = CHARACTERS + PROPS;
const KEY_NONE = 0xffffffff;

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
 * `preRender`'s packer).
 */
function pieceScene(asset, over = {}, preRender = { packGpuSprites: 'pixi', sortSprites: 'pixi' }, lighting = {}) {
  Query.reset();
  const scene = {
    totalEntityCount: ENTITIES,
    nextComponentId: 4,
    registeredClasses: [
      { class: Character, count: CHARACTERS, startIndex: 0, entityType: 0, components: Character.components },
      { class: Prop, count: PROPS, startIndex: CHARACTERS, entityType: 1, components: Prop.components },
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
  assert.equal(L.pixiKeyRows, gpuIndexedStaticRows(ENTITIES + instances), 'a key an entity, a slot an instance');
  // N-704: by queue row, though Pixi's batch holds the instances: its poses (as the batch sizes them), the pose diff's
  // records and the keyed updates (with their texture and tint words).
  assert.equal(L.pixiKeyPoseBlock, poseBlockFloats(rows), 'its poses, a queue row each');
  assert.equal(L.pixiKeyPoseRecordCap, keyedPoseRecordCap(rows), 'the pose records, a quad of queue rows each');
  assert.equal(L.pixiKeyUpdateRows, rows, 'the keyed updates, a queue row each');
  assert.equal(scene.gpuQueueCaps.maxSprites, instances, 'the GPU queue\'s sprites');
  // Pixi packs: the GPU queue holds its header (the light slots' caps stay by the instances).
  assert.equal(scene.gpuQueueCaps.maxPacked, 0, 'no instances in the GPU queue where Pixi packs');
  const gpuQueueBytes = L.gpuBByte - L.gpuAByte;
  assert.ok(gpuQueueBytes >= computeGpuQueueBufferSize(scene.gpuQueueCaps) && gpuQueueBytes < 4096,
    `a GPU queue buffer of ${gpuQueueBytes} bytes`);
  const gq = createGpuQueueViews(scene.renderQueueMemory.buffer, scene.gpuQueueCaps, L.gpuAByte);
  assert.equal(gq.header.length, GPU_HEADER_INTS);
  for (const region of ['sprites', 'spritePose', 'spriteSlots', 'glow', 'spriteGbuf']) assert.equal(gq[region].length, 0, region);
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
  assert.equal(gq.spritePose.length >= scene.maxSpriteInstances, true, 'a row (u32) an instance at spritePose');
  assert.equal(gq.spriteIxUpdates.length > 0, true, 'and its update lists');
  // The same caps where Pixi packs: the light slots' caps as they were, no instance regions.
  const lit = { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 };
  const pre = gpuQueueCaps(1000, lit, false, true);
  const pixi = gpuQueueCaps(1000, lit, false, false, true);
  for (const k of ['maxSprites', 'maxSun', 'maxStamp', 'maxStampLights']) assert.equal(pixi[k], pre[k], k);
  for (const k of ['maxPacked', 'maxGlow', 'maxGbuf', 'maxIndexedUpdates']) assert.equal(pixi[k], 0, k);
  assert.equal(pre.maxPacked, 1000);
});

/** Pixi bound to the scene's render queues as its init binds them (WebGL; a statics texture that keeps nothing). */
async function bindPixi(px, scene, glowAdd = false) {
  const m = scene.renderQueueMemory;
  const data = { renderQueueMemory: m.memory, renderQueueLayout: m.layout };
  px.config = scene.config;
  px._renderQueueMemory = m.memory;
  px._ySort = true;
  px._packGpuSpritesOn = 'pixi';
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
    const scene = await quietly(() => pieceScene(asset));
    const batch = await quietly(() => bindPixi(px, scene));
    assert.equal(batch.capacity, scene.maxSpriteInstances, 'the batch holds the instances');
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

test('N-704: the glow batch reads the entity batch\'s poses, a block of queue rows, whatever the characters\' layers', async () => {
  const asset = lpcPieceAsset('lpc', await lpcFixtureDoc());
  AdobeAnimRegistry.clearForSceneUnload();
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    const scene = await quietly(() => pieceScene(asset, {}, undefined, { lightGlow: 'add' }));
    assert.ok(scene.renderQueueMemory.layout.pixiGlowRows >= scene.maxSpriteInstances, 'the glow rows laid out');
    const batch = await quietly(() => bindPixi(px, scene, true));
    const glow = px.entitiesGlowBatch;
    assert.ok(glow !== null, 'the added halos\' batch');
    assert.equal(glow.capacity, scene.maxSpriteInstances, 'it holds the instances');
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
  // N-704: 2 986 since the poses, the pose records and the keyed updates take queue rows (4 906 when they took instances,
  // 11 237 when the rows counted the layers).
  assert.ok(perCharacter < 3500, `${perCharacter.toFixed(0)} bytes a character`);
  assert.ok(at.plan.pages * 65536 < 950 * 1048576, `Box2D's memory and the block: ${(at.plan.pages / 16).toFixed(0)} MB (1 156 before N-704)`);
  const far = block(300000);
  assert.ok(far.plan, 'the block fits at 300 000');
  assert.equal(far.error, null);
});
