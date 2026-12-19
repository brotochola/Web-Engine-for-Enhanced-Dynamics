// The engine-feature catalog (tests/bench/engineFeatureCatalog.mjs): a row for each hot engine feature, the scene, kernel
// and keys that measure it. Each scene is loaded as the bench page loads it (its module, the page's WEED.params), its
// config read and its drivers ticked with the engine call that makes the row's load recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The scenes import the engine and each other as the page serves them ('/src/…', '/demos/…'), and read the WEED global.
import '../helpers/registerWebRoot.mjs';
import { ENGINE_FEATURES, getFeature, filterFeatures } from '../bench/engineFeatureCatalog.mjs';
import { setSceneParams } from '../../src/core/sceneParams.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { bindWeedPoseFields, createWeedPosePayload } from '../../src/box2d/box2dHotFields.js';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

/**
 * The module of a row's scene, as the bench page loads it: `query` the page's URL parameters (WEED.params), which a
 * scene module reads as it loads, so each query loads a module of its own.
 */
async function sceneModule(row, query = '') {
  const url = pathToFileURL(path.join(root, row.scene.path.replace(/^\//, ''))).href;
  setSceneParams(query);
  try {
    return await import(query ? `${url}?${query}` : url);
  } finally {
    setSceneParams('');
  }
}

/** The row's scene class (its default page). */
async function sceneOf(row) {
  return (await sceneModule(row))[row.scene.exportName];
}

/** A seeded scene replays the same run: the A/B gate's load keys stay within 5 % without a seed of the page's. */
function assertSeeded(Scene) {
  assert.ok(Number.isInteger(Scene.config.seed), `${Scene.name}: config.seed ${Scene.config.seed}`);
}

/** Whether the scene spawns entities of `Class`. */
const spawns = (Scene, Class) => Scene.entities.some(([C]) => C === Class);

/** Runs `fn` with object[key] a recorder answering `answer`; returns each call's arguments. */
function recording(object, key, fn, answer) {
  const calls = [];
  const saved = object[key];
  object[key] = (...args) => {
    calls.push(args);
    return answer;
  };
  try {
    fn();
  } finally {
    object[key] = saved;
  }
  return calls;
}

/**
 * This realm's entity columns for n entities, as a logic worker binds them before it spawns (the pose in a buffer of
 * its own, as with physics off).
 */
function bindColumns(n) {
  for (const C of [Transform, RigidBody, Collider]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(n)), n);
  bindWeedPoseFields(createWeedPosePayload(n));
}

/** A logic object of `Class` at entity 0 of 8, made and spawned with `options` as a logic worker does. */
function spawnDriver(Class, options) {
  bindColumns(8);
  const driver = new Class(0);
  driver.onSpawned(options);
  return driver;
}

const REQUIRED = [
  'spotLights',
  'flashlights',
  'ray',
  'rayVsBox2d',
  'decals',
  'emit',
  'spatial',
  'box2d',
  'liquidfun',
  'liquidfunCouple',
  'liquidfunQuery',
  'queryAabb',
  'nav',
  'visPoly',
  'tilemap',
  'tilemapGid',
  'contactDrain',
  'box2dRayJs',
  'queryPublish',
  'preRender',
  'compute',
  'decorations',
  'bullets',
  'spawn',
  'steadyCombat',
  'decalBlit',
  'sceneryCam',
  'meshFillMoving',
  'meshFillPan',
  'meshFillLook',
  'audioStorm',
  'audioSlots',
  'gameObjectAccess',
  'shadowStamp',
  'gpuQueuePack',
  'painterRadix',
  'publishPose',
  'preRenderWorker',
  'layerFeedBodies',
  'textureUpload',
  // DX-LIGHT3D owner scenes (plan §10).
  'sunShadowMap',
  'selfShadow',
  'depthSort',
  'unshaded',
  'tweenPool',
  'despawnLists',
  'atlasPack',
  'atlasFrameScan',
  'messageRing1',
  'messageRing4',
  'messageRing16',
  'messageRingMixed',
  'messageRingWriters4',
];

test('catalog has one unique row per hot engine feature', () => {
  const ids = ENGINE_FEATURES.map((f) => f.id);
  assert.deepEqual([...new Set(ids)].sort(), [...REQUIRED].sort());
  for (const id of REQUIRED) {
    const row = getFeature(id);
    assert.ok(row, `missing ${id}`);
    assert.ok(row.module && row.module.startsWith('src/'), `${id} module`);
    // A module that moved (a JS path that left src/ for tests/reference) leaves its row pointing nowhere.
    assert.ok(fs.existsSync(path.join(root, row.module)), `${id}: ${row.module} exists`);
    assert.ok(Array.isArray(row.primary), `${id} primary`);
    assert.ok(Array.isArray(row.load), `${id} load`);
    if (row.kernel) {
      assert.ok(fs.existsSync(path.join(root, row.kernel.script)), `${id} kernel ${row.kernel.script}`);
    }
    if (row.scene) {
      assert.ok(row.scene.path && row.scene.exportName, `${id} scene path`);
      assert.ok(fs.existsSync(path.join(root, row.scene.path.replace(/^\//, ''))), `${id} scene file`);
    }
  }
});

test('every row\'s scene is a module that exports its class, a Scene, as the bench page loads it', async () => {
  for (const row of ENGINE_FEATURES.filter((r) => r.scene)) {
    const Scene = await sceneOf(row);
    assert.ok(Scene?.prototype instanceof WEED.Scene, `${row.id}: ${row.scene.path} exports ${row.scene.exportName}`);
  }
});

test('box2d / balls-equivalent load includes BODY_COUNT', () => {
  const row = getFeature('box2d');
  assert.ok(row.load.includes('BODY_COUNT'));
  assert.equal(row.scene.exportName, 'BallsScene');
});

test('visPoly scene is the walls bench, not Predator', async () => {
  const row = getFeature('visPoly');
  assert.match(row.scene.path, /visPolyStressScene/);
  // The scene asks for walls (lighting.walls) unless a race arm without them is asked for (?arm=maps|plain).
  for (const [query, walls] of [['', true], ['arm=walls', true], ['arm=maps', false], ['arm=plain', false]]) {
    const { VisPolyStressScene } = await sceneModule(row, query);
    assert.equal(VisPolyStressScene.config.lighting.walls, walls, `lighting.walls with ?${query}`);
  }
  assertSeeded(await sceneOf(row));
});

test('steadyCombat is a seeded bench scene, not demos/predator', async () => {
  const row = getFeature('steadyCombat');
  assert.match(row.scene.path, /steadyCombatScene/);
  assertSeeded(await sceneOf(row));
});

test('bullets row uses BulletStressScene and a kernel, not RayStress', async () => {
  const row = getFeature('bullets');
  assert.match(row.scene.path, /bulletStressScene/);
  assert.equal(row.scene.exportName, 'BulletStressScene');
  assert.equal(row.kernel.script, 'tests/bench/bulletTickWasmMicrobench.mjs');
  assert.ok(row.load.includes('ACTIVE_BULLETS'));
  assert.equal(row.load.includes('BODY_COUNT'), false);
  const Scene = await sceneOf(row);
  assert.ok(Scene.config.bullet.maxBullets > 0, 'the scene asks for a bullet pool');
  assertSeeded(Scene);
  // Its drivers fire their rate of bullets a tick through BulletPool: what ACTIVE_BULLETS counts.
  const { BulletStressDriver } = await import('../bench/stressScenes/bullets/bulletStressDriver.js');
  assert.ok(spawns(Scene, BulletStressDriver));
  const driver = spawnDriver(BulletStressDriver, { seed: 7, spawnPerTick: 40 });
  const shots = recording(WEED.BulletPool, 'spawnPreset', () => driver.tick(), 0);
  assert.equal(shots.length, 40);
  for (const [, , , , vx, vy] of shots) assert.ok(Math.abs(Math.sqrt(vx * vx + vy * vy) - 1500) < 0.01, 'at 1500 px/s');
});

test('filterFeatures --only keeps the named subset', () => {
  const rows = filterFeatures(['box2d', 'emit']);
  assert.deepEqual(rows.map((r) => r.id), ['emit', 'box2d']);
});

test('preRender load key is entities processed, not BODY_COUNT', () => {
  const row = getFeature('preRender');
  assert.ok(row.load.includes('ENTITIES_PROCESSED'));
  assert.equal(row.load.includes('BODY_COUNT'), false);
});

test('tilemap has a seeded stress scene with primary and load', async () => {
  const row = getFeature('tilemap');
  assert.ok(row.scene, 'tilemap scene');
  assert.match(row.scene.path, /tilemapStressScene/);
  assert.equal(row.scene.exportName, 'TilemapStressScene');
  assert.deepEqual(row.primary, ['logic0_STEP_MS']);
  assert.ok(row.load.includes('ENTITIES_PROCESSED'));
  const Scene = await sceneOf(row);
  assertSeeded(Scene);
  // Its queriers ask the scene's map for tile ids (getTileId) every tick.
  const { TilemapStressQuerier } = await import('../bench/stressScenes/tilemapStress/tilemapStressQuerier.js');
  assert.ok(spawns(Scene, TilemapStressQuerier));
  const querier = spawnDriver(TilemapStressQuerier, { salt: 3 });
  const layers = [];
  const map = { getTileId: (x, y, layer) => layers.push(layer) };
  const named = recording(WEED.TileMap, 'get', () => querier.tick(), map);
  assert.deepEqual(named, [['benchMap']]);
  assert.ok(layers.length > 1000 && layers.every((layer) => layer === 'ground'), `${layers.length} queries`);
});

test('tilemapGid is a distinct scene from getTileId tilemap', async () => {
  const row = getFeature('tilemapGid');
  assert.match(row.scene.path, /tilemapCullStressScene/);
  assert.equal(row.scene.exportName, 'TilemapCullStressScene');
  assert.doesNotMatch(row.scene.path, /tilemapStressScene\.js$/);
  assert.deepEqual(row.primary, ['pixi_STEP_MS']);
  assert.ok(row.load.includes('ENTITIES_PROCESSED'));
  assert.equal(row.kernel.script, 'tests/bench/tilemapGidMicrobench.mjs');
  const Scene = await sceneOf(row);
  assertSeeded(Scene);
  // The renderer draws its map as a TILEMAP layer, and its driver pans the camera every tick.
  const layers = Object.values(Scene.config.layers);
  assert.ok(layers.some((l) => l.kind === WEED.LAYER_KIND.TILEMAP && l.tilemap === 'benchMap'));
  const { TilemapCullPanDriver } = await import('../bench/stressScenes/tilemapCull/tilemapCullPanDriver.js');
  assert.ok(spawns(Scene, TilemapCullPanDriver));
  const driver = spawnDriver(TilemapCullPanDriver, {});
  const centers = recording(WEED.Camera, 'centerOn', () => {
    driver.tick();
    driver.tick();
  });
  assert.equal(centers.length, 2);
  assert.notDeepEqual(centers[0], centers[1], 'the camera moves');
  // The pages' code: tileMapGid.test.js; the renderer drawing a tilemap by them: Predator's TILEMAP layer in
  // predatorPlaySmoke.mjs.
});

test('contactDrain scene uses CollisionListener pile', async () => {
  const row = getFeature('contactDrain');
  assert.match(row.scene.path, /contactDrainStressScene/);
  assert.equal(row.scene.exportName, 'ContactDrainStressScene');
  assert.deepEqual(row.primary, ['logic0_STEP_MS']);
  assert.ok(row.load.includes('BODY_COUNT'));
  const Scene = await sceneOf(row);
  assertSeeded(Scene);
  // Its bodies hear their contacts (CollisionListener), with hooks of their own for the three events logic drains.
  const { ContactDrainBody } = await import('../bench/stressScenes/contactDrain/contactDrainBody.js');
  assert.ok(spawns(Scene, ContactDrainBody));
  assert.ok(ContactDrainBody.components.includes(WEED.CollisionListener));
  for (const hook of ['onCollisionEnter', 'onCollisionStay', 'onCollisionExit']) {
    assert.ok(Object.hasOwn(ContactDrainBody.prototype, hook), hook);
  }
});

test('box2dRayJs uses the BoxBusy scene, whose driver casts its rays through Box2d', async () => {
  const row = getFeature('box2dRayJs');
  assert.equal(row.scene.exportName, 'RayVsBox2dBoxBusyScene');
  assert.match(row.scene.path, /rayVsBox2dStressScene/);
  // The castRayClosest JS service runs on the physics worker (DX-SCORELOAD); ?casts raises its load.
  assert.ok(row.primary.includes('physics_STEP_MS'));
  assert.equal(row.scene.loadKnob?.key, 'casts');
  assert.ok(row.load.includes('BODY_COUNT'));
  const Scene = await sceneOf(row);
  assert.deepEqual([Scene.backend, Scene.physicsLoad], ['box2d', 'busy']);
  // Its driver, on that backend, casts its rays a tick through Box2d (the physics worker answers them), as many as
  // its casts.
  const { RayStressDriver } = await sceneModule(row);
  assert.ok(spawns(Scene, RayStressDriver));
  const driver = spawnDriver(RayStressDriver, { seed: 5, backend: 'box2d', casts: 64 });
  // The static obstacles it casts between.
  for (let i = 1; i < 5; i++) {
    Transform.active[i] = 1;
    Collider.active[i] = 1;
    RigidBody.static[i] = 1;
    Transform.x[i] = 100 + i * 300;
    Transform.y[i] = 200;
  }
  const casts = recording(WEED.Box2d, 'castRayClosestBatch', () => driver.tick());
  assert.equal(casts.length, 1, 'one batch a tick');
  assert.equal(casts[0][0], 64);
});

// N-161: audioStorm's load key was BODY_COUNT in a scene with no bodies, 0 on both sides, so the row could never
// decide. Every row's load keys must be ones the measurement publishes, and audioStorm's counts its drivers.
test('every load key is one extractMetrics publishes; audioStorm counts its drivers, not bodies', async () => {
  const { extractMetrics } = await import('../bench/measureLib.mjs');
  const published = new Set(Object.keys(extractMetrics({ workers: [] })));
  for (const row of ENGINE_FEATURES) {
    for (const key of row.load) assert.ok(published.has(key), `${row.id}: load key ${key} is not published`);
  }
  const row = getFeature('audioStorm');
  assert.deepEqual(row.load, ['MARK_ACTIVE']);
  const { AudioStormDriver } = await import('../bench/stressScenes/audio/audioStormDriver.js');
  assert.ok(spawns(await sceneOf(row), AudioStormDriver));
  assert.equal(AudioStormDriver.reportMarkActive, true, 'the drivers are what MARK_ACTIVE counts');
});
