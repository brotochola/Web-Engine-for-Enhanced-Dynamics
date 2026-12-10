// DX-ONEPATH (the owner's decision 1 of 2026-12-06): the keyed sun pool has no cap. In Box2D's block its words are not
// known when the block is reserved (the atlas is not in yet), so once it is the page asks the physics worker for a block
// of its own (sceneWorkerBootstrap.js placeKeyedSunPool, physicsHostImpl.js reserveEngineBlock's part 'keyedSunPool').
import test from 'node:test';
import assert from 'node:assert/strict';

import { box2dBlockPages, requestBox2dBlock } from '../../src/util/box2dEngineBlock.js';
import { placeKeyedSunPool, sceneKeyedSunPoolWords } from '../../src/util/sceneWorkerBootstrap.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildTextureMetadata } from '../../src/core/atlas/textureMetadata.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { box2dMemoryPages } from '../../src/box2d/box2dMemory.js';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

/** A physics worker that answers 'reserveEngineBlock' as physicsHostImpl.js does: the part asked, a byte, or none. */
function fakePhysics(byteOf) {
  const w = new EventTarget();
  w.asked = [];
  w.postMessage = (data) => {
    w.asked.push(data);
    const byte = byteOf(data);
    queueMicrotask(() => {
      // Another part's answer first: each request takes only its own.
      w.dispatchEvent(new MessageEvent('message', { data: { msg: 'engineBlock', part: 'other', memory: {}, byte: 8, bytes: 8 } }));
      w.dispatchEvent(new MessageEvent('message', {
        data: { msg: 'engineBlock', part: data.part, memory: byte > 0 ? {} : null, byte, bytes: data.bytes },
      }));
    });
  };
  return w;
}

/** A sheet of 8 uniform directions in 2 groups: Scene._installBigAtlas's table. */
function directionalSheet() {
  const angles = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4);
  return {
    count: 8, angles, uniform: true, start: 0, step: Math.PI / 4, groups: ['walk', 'idle'],
    anim: Array.from({ length: 16 }, (_, s) => (s < 8 ? 0 : 1)), flip: new Array(16).fill(0),
  };
}

/** A scene whose atlas has the walker sheet, its animations of 3 and 5 frames, with the direction table or without. */
function poolScene(words) {
  installAtlas({ sheets: { walker: { animations: { walk: 3, idle: 5 } } } }, words > 0 ? { walker: { directions: directionalSheet() } } : {});
  return {
    scene: {
      textureMetadata: buildTextureMetadata(),
      renderQueueMemory: { layout: { keyedSunByte: 4096, keyedSunLights: 20, keyedSunPoolByte: -1, keyedSunPoolWords: -1, inBox2dBlock: true } },
      workers: { physics: null },
      config: { lighting: { shadows: true } },
      componentPools: { ShadowCaster: { ComponentClass: class {} } },
    },
  };
}

test('requestBox2dBlock takes the answer of the part it asked for', async () => {
  const w = fakePhysics((data) => (data.part === 'keyedSunPool' ? 640 : 128));
  const pool = await requestBox2dBlock(w, 1000, 'keyedSunPool');
  assert.equal(pool.byte, 640);
  const engine = await requestBox2dBlock(w, 1000);
  assert.equal(engine.byte, 128);
  assert.deepEqual(w.asked.map((d) => d.part), ['keyedSunPool', 'engine']);
});

test('placeKeyedSunPool asks the physics worker for the pool\'s words once the atlas is in, and lays its byte in the layout', async () => {
  const { scene } = poolScene(1);
  // DX-ONEPATH decision 2: the sheet table (sheet ids 0, bigAtlas's 1 and the walker's 2, 16 words each); 8 directions (axes),
  // frames 8 x 2 x 5 twice (uniform), the angles and doubles, the lamps' geometry (a quarter of 2).
  const words = sceneKeyedSunPoolWords(scene);
  assert.equal(words, 3 * 16 + 8 + (160 + 0 + 2 * (8 + 4)) + (0 + 2 * (4 + 4)));
  scene.workers.physics = fakePhysics(() => 1 << 20);
  await placeKeyedSunPool(scene);
  const L = scene.renderQueueMemory.layout;
  assert.deepEqual(scene.workers.physics.asked, [{ msg: 'reserveEngineBlock', bytes: words * 4, part: 'keyedSunPool' }]);
  assert.equal(L.keyedSunPoolByte, 1 << 20);
  assert.equal(L.keyedSunPoolWords, words);
  // Laid already: nothing more asked.
  await placeKeyedSunPool(scene);
  assert.equal(scene.workers.physics.asked.length, 1);
  SpriteSheetRegistry.clearForSceneUnload();
});

test('placeKeyedSunPool: no tables, no block; no room in Box2D\'s memory, a load error that says what to raise', async () => {
  const empty = poolScene(0).scene;
  empty.workers.physics = fakePhysics(() => 64);
  await placeKeyedSunPool(empty);
  assert.equal(empty.renderQueueMemory.layout.keyedSunPoolWords, 0);
  assert.equal(empty.workers.physics.asked.length, 0);
  const { scene } = poolScene(1);
  scene.workers.physics = fakePhysics(() => 0);
  await assert.rejects(placeKeyedSunPool(scene), /physics\.wasmMemoryMB/);
  // Without shadows pre-render builds no table: no words.
  const dark = poolScene(1).scene;
  dark.config.lighting.shadows = false;
  dark.workers.physics = fakePhysics(() => 64);
  await placeKeyedSunPool(dark);
  assert.equal(dark.renderQueueMemory.layout.keyedSunPoolWords, 0);
  SpriteSheetRegistry.clearForSceneUnload();
});

test('Box2D\'s memory as the block plan sizes it holds the engine block and then a pool of a few hundred KB', () => {
  // The engine block of a Predator-sized scene (about 120 MB) and a pool far past Predator's (8 688 words).
  const blockBytes = 120 * 1024 * 1024;
  const poolBytes = 256 * 1024;
  const pages = box2dMemoryPages({}) + box2dBlockPages(blockBytes);
  const { fn } = instantiateBox2dWasm(['malloc'], { pages });
  assert.ok((fn('malloc')(blockBytes + 64) >>> 0) > 0, 'the engine block');
  assert.ok((fn('malloc')(poolBytes + 64) >>> 0) > 0, 'the pool after it');
});
