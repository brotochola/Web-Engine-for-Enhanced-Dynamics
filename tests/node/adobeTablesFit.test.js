// DX-ONEPATH: the emit kernel's tables for the piece-animation assets (Adobe Animate and .lpc characters) are sized from
// the assets Scene.init compiled before the render-queue memory is made, not from a fixed preRender.adobeTablesMB. A fixed
// 4 MB held about 7 .lpc characters and the rest silently did not draw; the exact size holds any number of them.
import test from 'node:test';
import assert from 'node:assert/strict';

import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { Query } from '../../src/core/query.js';
import { GameObject } from '../../src/core/gameObject.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { EMIT_ADOBE_ASSET_BYTES, EMIT_ADOBE_MAX_ASSETS } from '../../src/util/wasmMemoryMap.js';
import { EMIT_SLOTS, emitAdobeTablesBytes, writeEmitAdobeAssets } from '../../src/workers/preRenderEmitClient.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

class Walker extends GameObject {}
Walker.components = [Transform, SpriteRenderer, LpcAnimComponent];

/** A scene as Scene.init leaves it before createSharedBuffers: its entities, and the piece assets compiled at load. */
function buildScene(compiledAssets) {
  const previousLog = console.log;
  console.log = () => {};
  try {
    Query.reset();
    const scene = {
      totalEntityCount: 200,
      nextComponentId: 4,
      registeredClasses: [{ class: Walker, count: 200, startIndex: 0, entityType: 0, components: Walker.components }],
      componentPools: {
        Transform: { ComponentClass: Transform },
        SpriteRenderer: { ComponentClass: SpriteRenderer },
        LpcAnimComponent: { ComponentClass: LpcAnimComponent },
      },
      config: {
        worldWidth: 2000,
        worldHeight: 1000,
        canvasWidth: 800,
        canvasHeight: 600,
        particle: { maxParticles: 0 },
        decoration: { maxDecorations: 0 },
        bullet: { maxBullets: 0 },
        physics: { maxJoints: 0 },
        spatial: { cellSize: 100, maxNeighbors: 32, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 2 },
        lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
        logic: { staggeredUpdates: false },
        debug: { maxDebugDrawEntries: 1 },
        navigation: { enabled: false },
        renderer: { maxVisibleRenderables: 20000 },
        layers: {},
        wasm: {},
      },
      buffers: { componentData: {} },
      views: {},
      camera: { zoom: 1, x: 0, y: 0 },
      inputBufferSize: 1,
      keyMap: {},
      updateKeyboardBuffer() {},
      preInitializeEntityTypeArrays() {},
      constructor: { queries: [] },
      _preparedAdobeAssets: { compiledAssets, spritesheetConfigs: {} },
    };
    createSceneSharedBuffers(scene);
    return scene;
  } finally {
    console.log = previousLog;
  }
}

/** `n` characters of the owner's .lpc, each its own compiled asset (as prepareAdobeAnimateAssets leaves them). */
async function characters(n) {
  const doc = await lpcFixtureDoc();
  const out = {};
  for (let i = 0; i < n; i++) out[`character${i}`] = lpcPieceAsset(`character${i}`, doc);
  return out;
}

/** The registry as Scene.finalizeAdobeAnimateAssets fills it (texture ids by sprite name; here all 0). */
function register(compiled) {
  AdobeAnimRegistry.clearForSceneUnload();
  for (const [name, asset] of Object.entries(compiled)) {
    asset.pieceTextureId = new Uint16Array(asset.pieceSpriteNames.length);
    AdobeAnimRegistry.register(name, asset);
  }
}

/** writeEmitAdobeAssets on the scene's memory, as pre-render binds it. */
function write(scene, assets) {
  const b = { layout: scene.renderQueueMemory.layout.emit, buffer: scene.renderQueueMemory.buffer, table: new Uint32Array(EMIT_SLOTS.length) };
  return { b, skipped: writeEmitAdobeAssets(b, assets) };
}

test('twelve .lpc characters (more than the 4 MB the fixed key held) fit their tables exactly, and none is left out', async () => {
  const compiled = await characters(12);
  const bytes = emitAdobeTablesBytes(compiled);
  assert.ok(bytes > 4 * 1048576, `twelve characters need ${bytes} bytes, past the old 4 MB default`);
  const scene = buildScene(compiled);
  const e = scene.renderQueueMemory.layout.emit;
  assert.equal(e.adobeAssetsBytes, EMIT_ADOBE_MAX_ASSETS * EMIT_ADOBE_ASSET_BYTES + bytes, 'the directory and exactly the assets\' tables');

  register(compiled);
  const { b, skipped } = write(scene, AdobeAnimRegistry.assetById);
  assert.deepEqual(skipped, [], 'every character is in the tables');
  assert.equal(b.adobeReady, true);
  assert.equal(b.adobeAssets, 13, 'the directory holds the twelve (ids 1..12)');
});

test('the size is exact: one byte less and the last character is left out, saying why', async () => {
  const compiled = await characters(3);
  const bytes = emitAdobeTablesBytes(compiled);
  register(compiled);
  const scene = buildScene(compiled);
  const e = scene.renderQueueMemory.layout.emit;
  const short = { layout: { ...e, adobeAssetsBytes: e.adobeAssetsBytes - 1 }, buffer: scene.renderQueueMemory.buffer, table: new Uint32Array(EMIT_SLOTS.length) };
  const skipped = writeEmitAdobeAssets(short, AdobeAnimRegistry.assetById);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'room');
  assert.equal(skipped[0].name, 'character2');
  assert.ok(bytes > 0);
});

test('no compiled assets: the directory alone, and a scene with Adobe characters but none loaded draws none', () => {
  assert.equal(emitAdobeTablesBytes({}), 0);
  assert.equal(emitAdobeTablesBytes(undefined), 0);
  const scene = buildScene({});
  assert.equal(scene.renderQueueMemory.layout.emit.adobeAssetsBytes, EMIT_ADOBE_MAX_ASSETS * EMIT_ADOBE_ASSET_BYTES);
});
