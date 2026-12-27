import test from 'node:test';
import assert from 'node:assert/strict';

import { createRenderQueueMemory, renderQueueMemoryBytes } from '../../src/util/renderQueueMemory.js';
import { box2dBlockError, box2dBlockPlan } from '../../src/util/box2dEngineBlock.js';
import { box2dMemoryPages } from '../../src/box2d/box2dMemory.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { POSE_SLOTS } from '../../src/util/poseSlots.js';

// Phase 4: with physics on, the render-queue regions are laid in a block of Box2D's memory. These check the
// two halves that do not need a browser: the regions placed in a given memory at a byte, and the plan that sizes
// the block and Box2D's memory before any buffer exists.

const ARGS = [500, 500 * 64, 4096, null, null, false, null];

test('the render-queue regions sit in a given memory from its byte, every region shifted by it', () => {
  const own = createRenderQueueMemory(...ARGS);
  const bytes = renderQueueMemoryBytes(...ARGS);
  assert.ok(bytes > 0);
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
  const base = 65536 * 3;
  const placed = createRenderQueueMemory(...ARGS, null, { memory, baseByte: base });
  assert.ok(placed);
  assert.equal(placed.memory, memory);
  assert.equal(placed.buffer, memory.buffer);
  for (const key of ['queueAByte', 'queueBByte', 'gpuAByte', 'gpuBByte', 'indexByte', 'tableByte', 'resultsByte']) {
    assert.equal(placed.layout[key], own.layout[key] + base, key);
  }
  assert.equal(createRenderQueueMemory(...ARGS, null, { memory, baseByte: base + 8 }), null, 'an unaligned byte is refused');
  const small = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  assert.equal(createRenderQueueMemory(...ARGS, null, { memory: small, baseByte: 0 }), null, 'a block too small is refused');
});

test('the block plan: physics on and the switch on, Box2D grown by the block', () => {
  const scene = (over = {}) => ({
    _physicsEnabled: true,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: {},
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { wasmMemoryMB: 64 },
      wasm: {},
      renderer: { maxVisibleRenderables: 500 },
      lighting: { enabled: false, shadows: false },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
      ...over,
    },
  });
  const plan = box2dBlockPlan(scene());
  assert.ok(plan && plan.bytes > 0);
  assert.ok(plan.pages > box2dMemoryPages({ wasmMemoryMB: 64 }));
  assert.ok((plan.pages - box2dMemoryPages({ wasmMemoryMB: 64 })) * 65536 >= plan.bytes, 'the pages hold the block');
  assert.equal(box2dBlockPlan({ ...scene(), _physicsEnabled: false }), null, 'no physics, no block');
  assert.equal(box2dBlockPlan(scene({ physics: { wasmMemoryMB: 2048 } })), null, 'past 2 GB there is no block');
  // And no block with physics is an error at scene creation that names what to lower (reserveBox2dBlock throws it).
  assert.match(box2dBlockError(scene({ physics: { wasmMemoryMB: 2048 } })), /physics.wasmMemoryMB, 2048 MB.*Lower/s);
  assert.equal(box2dBlockError(scene()), null, 'a block that fits');
  assert.equal(box2dBlockError({ ...scene(), _physicsEnabled: false }), null, 'no physics');
  // N-685: a render-queue part past 2 GB by itself (9 000 000 entities here: 2190 MB) is the same error. Its 64-byte
  // alignment was int32 math, so the part turned negative: no block and no error, and the physics host's boot failed
  // later on 'RigidBody.px is not in the memory of Box2D' (lpcCrowdScene at 200 000 characters).
  const huge = { ...scene({ renderer: { maxVisibleRenderables: 9000000 } }), totalEntityCount: 9000000 };
  assert.equal(box2dBlockPlan(huge), null, 'no block past 2 GB');
  assert.match(box2dBlockError(huge), /physics.wasmMemoryMB, 64 MB\) and the engine block the kernels read \(\d{4} MB.*pass the 2048 MB.*Lower physics.wasmMemoryMB or the scene's pools/s);

  // A spatial part that would take the block past 2 GB stays out of it, and the render-queue part keeps its place.
  const spatial = (maxNeighbors, entityIdWidth = 16) => ({
    ...scene({
      entityIdWidth,
      worldWidth: 4096,
      worldHeight: 4096,
      spatial: { numberOfSpatialWorkers: 2, cellSize: 128, maxEntitiesPerCell: 64, maxNeighbors },
    }),
    totalEntityCount: 60000,
    registeredClasses: [],
  });
  try {
    const fits = box2dBlockPlan(spatial(64));
    assert.ok(fits && fits.spatialBytes > 60000 * 65 * 2 * 2, 'a spatial part that fits is in the block');
    const big = box2dBlockPlan(spatial(9000));
    assert.ok(big, 'the block stays');
    assert.equal(big.spatialBytes, 0, 'the spatial part past 2 GB stays out');
    assert.equal(big.queueBytes, fits.queueBytes, 'the render-queue part keeps its place');
    assert.equal(big.bytes, big.queueBytes);
    // W8b: at 32-bit ids the part is laid out too, with 4-byte ids, and past 2 GB at half the neighbours.
    const wide = box2dBlockPlan(spatial(64, 32));
    assert.ok(wide && wide.spatialBytes > 60000 * 65 * 4 * 2, 'at 32-bit ids the spatial part is in the block, 4-byte ids');
    assert.equal(box2dBlockPlan(spatial(4500, 32)).spatialBytes, 0, 'at 32-bit ids, past 2 GB it stays out');
  } finally {
    bindEntityIdWidth(16);
  }
});

test('in the block, the collect keeps RigidBody and the two published pose buffers instead of the Weed pose', () => {
  const entities = 300;
  const withBodies = { entities, transformBytes: 3 * entities, colliderBytes: 64 * entities, rigidBodyBytes: 80 * entities };
  const args = [500, 500 * 64, 4096, { entities, spriteBytes: 200 * entities, casterBytes: 0, decorationBytes: 0 }, null, false];
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 128, shared: true });
  const base = 65536 * 2;
  const placed = createRenderQueueMemory(...args, withBodies, null, { memory, baseByte: base });
  assert.ok(placed);
  assert.equal(placed.layout.inBox2dBlock, true);
  const c = placed.layout.collect;
  assert.equal(c.poseByte, -1, 'no Weed pose with physics');
  for (const key of ['transformByte', 'rigidBodyByte', 'colliderByte']) {
    assert.ok(c[key] >= base && c[key] % 64 === 0, key);
  }
  // The pose ring's slots (src/util/poseSlots.js), each x, y, rotC, rotS, in order and before Collider.
  assert.equal(c.bodyPoseBytes.length, POSE_SLOTS);
  c.bodyPoseBytes.forEach((at, s) => {
    assert.ok(at >= base && at % 64 === 0, `pose slot ${s}`);
    const next = s < POSE_SLOTS - 1 ? c.bodyPoseBytes[s + 1] : c.colliderByte;
    assert.ok(next >= at + entities * 16, `pose slot ${s} holds x, y, rotC, rotS`);
  });
  assert.ok(renderQueueMemoryBytes(...args, withBodies) > renderQueueMemoryBytes(...args, null) + POSE_SLOTS * entities * 16, 'the block is sized with them');

  const own = createRenderQueueMemory(...args, { ...withBodies, rigidBodyBytes: 0 });
  assert.equal(own.layout.inBox2dBlock, false);
  assert.ok(own.layout.collect.poseByte > 0, 'without physics, the Weed pose');
  assert.equal(own.layout.collect.rigidBodyByte, -1);
  assert.deepEqual(own.layout.collect.bodyPoseBytes, new Array(POSE_SLOTS).fill(-1));
});

// physicsHost.js binds the three blocks from the components' own layouts (transformLayout.js, rigidBodyLayout.js,
// colliderLayout.js); it runs whole here and the views it hands Box2D at init are compared with the engine's own
// columns, laid at the same bytes.
test('the physics host views Transform, RigidBody and Collider where the engine lays them at a byte', async () => {
  const { Transform } = await import('../../src/components/transform.js');
  const { RigidBody } = await import('../../src/components/rigidBody.js');
  const { Collider } = await import('../../src/components/collider.js');
  const { loadPhysicsHost, physicsInit } = await import('../helpers/physicsHostPayload.mjs');
  const n = 37;
  const host = loadPhysicsHost();
  host.send(physicsInit(n, { at: { Transform: 64 * 5, RigidBody: 64 * 300, Collider: 64 * 900 } }));
  assert.equal(host.payloads.length, 1, 'the host booted Box2D');
  const { views, links } = host.payloads[0];
  const pairs = [
    [views.entityActive, Transform.active, 'Transform.active'],
    [views.rbActive, RigidBody.active, 'RigidBody.active'],
    [views.rbStatic, RigidBody.static, 'RigidBody.static'],
    [views.rbKinematic, RigidBody.kinematic, 'RigidBody.kinematic'],
    [views.colActive, Collider.active, 'Collider.active'],
    // DX-PARENT: the parent column and its link region, after Transform's columns.
    [links.words, Transform.links, 'Transform.links'],
    [links.parentLife, Transform.parentLife, 'Transform.parentLife'],
    [links.list, Transform.childList, 'Transform.childList'],
    [links.orphans, Transform.orphans, 'Transform.orphans'],
    [links.life, Transform.life, 'Transform.life'],
  ];
  for (const name of ['parent', 'localX', 'localY', 'localRotation', 'z', 'localZ']) {
    pairs.push([links[name], Transform[name], `Transform.${name}`]);
  }
  for (const name of ['ax', 'ay', 'px', 'py', 'pRotation', 'angularAccel', 'mass', 'inertia', 'linearDamping',
    'angularDamping', 'fixedRotation', 'sleepThreshold']) {
    pairs.push([views[name], RigidBody[name], `RigidBody.${name}`]);
  }
  // fixtureCount is the last column the host binds: a Collider column added, dropped or retyped before it moves it.
  for (const name of ['offsetX', 'offsetY', 'shapeType', 'radius', 'width', 'height', 'isTrigger', 'collisionLayer',
    'collisionMask', 'collisionGroupIndex', 'friction', 'restitution', 'enableHitEvents', 'polyCount', 'polyVertexX',
    'polyVertexY', 'fixtureCount']) {
    pairs.push([views[name], Collider[name], `Collider.${name}`]);
  }
  for (const [mine, engine, label] of pairs) {
    assert.ok(mine && engine, label);
    assert.equal(mine.buffer, engine.buffer, `${label} in the same buffer`);
    assert.equal(mine.byteOffset, engine.byteOffset, `${label} at the same byte`);
    assert.equal(mine.length, engine.length, `${label} the same length`);
    assert.equal(mine.BYTES_PER_ELEMENT, engine.BYTES_PER_ELEMENT, `${label} the same type`);
  }
});

test('the spec: with physics the collect asks for the body variant, which needs the block switch', async () => {
  const { renderQueueMemorySpec } = await import('../../src/util/sceneSharedBuffers.js');
  const { Transform } = await import('../../src/components/transform.js');
  const { RigidBody } = await import('../../src/components/rigidBody.js');
  const { SpriteRenderer } = await import('../../src/components/spriteRenderer.js');
  const scene = (physics, wasm = {}) => ({
    _physicsEnabled: physics,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { enabled: physics, wasmMemoryMB: 64 },
      wasm,
      renderer: { maxVisibleRenderables: 500 },
      lighting: { enabled: false, shadows: false },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
    },
  });
  assert.ok(renderQueueMemorySpec(scene(true)).collect.rigidBodyBytes > 0);
  assert.equal(renderQueueMemorySpec(scene(false)).collect.rigidBodyBytes, 0, 'without physics, the Weed pose variant');
});

// LW-3: with shadows on, the stamp spec carries the light slots' bytes (from the GPU queue's caps), so the render-queue
// part of the block Box2D reserves, sized from the same spec, holds the two light slots and their state line; LW-6: and
// the lighting worker's column tables and results for the pack kernel after them.
test('the spec: with shadows the stamp spec carries the light slots, and the block\'s render-queue part holds them', async () => {
  const { renderQueueMemorySpec, renderQueueBlockBytes } = await import('../../src/util/sceneSharedBuffers.js');
  const { computeLightSlotBytes } = await import('../../src/render/lightSlots.js');
  const { LIGHT_PACK_RESULTS_BYTES, LIGHT_PACK_TABLE_SLOTS } = await import('../../src/util/renderQueueMemory.js');
  const { GPU_PACK_COLUMNS } = await import('../../src/wasm/kernelTables.js');
  const line = (bytes) => Math.ceil(bytes / 64) * 64;
  const { Transform } = await import('../../src/components/transform.js');
  const { SpriteRenderer } = await import('../../src/components/spriteRenderer.js');
  const scene = (shadows) => ({
    _physicsEnabled: false,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: { Transform: { ComponentClass: Transform }, SpriteRenderer: { ComponentClass: SpriteRenderer } },
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { enabled: false, wasmMemoryMB: 64 },
      wasm: {},
      renderer: { maxVisibleRenderables: 500 },
      lighting: { enabled: true, shadows, maxLights: 16, maxShadowCastingLights: 6, maxShadowsPerLight: 24 },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
    },
  });
  const on = renderQueueMemorySpec(scene(true));
  const stamp = on.args[4];
  assert.ok(stamp && stamp.lightSlotBytes > 0, 'the stamp spec names the light slots\' bytes');
  assert.equal(stamp.lightSlotBytes, computeLightSlotBytes(on.gpuCaps), 'from the GPU queue\'s caps');
  assert.equal(renderQueueMemorySpec(scene(false)).args[4], null, 'no shadows, no stamp spec, no light slots');
  const a = on.args;
  const bytesWithout = renderQueueMemoryBytes(a[0], a[1], a[2], a[3], { ...stamp, lightSlotBytes: 0 }, a[5], on.collect,
    on.painter);
  assert.equal(renderQueueBlockBytes(scene(true)), line(bytesWithout) + 64 + 2 * stamp.lightSlotBytes
    + line(LIGHT_PACK_TABLE_SLOTS * GPU_PACK_COLUMNS.length * 4) + line(LIGHT_PACK_RESULTS_BYTES),
  'the block holds the state line, both slots and the lighting worker\'s pack tables and results past the rest');
  // Placed in a block, the light slots shift with every other region.
  const own = createRenderQueueMemory(...a, on.collect, on.painter);
  const memory = new WebAssembly.Memory({ initial: own.memory.buffer.byteLength / 65536 + 2, maximum: 1024, shared: true });
  const placed = createRenderQueueMemory(...a, on.collect, on.painter, { memory, baseByte: 65536 });
  assert.ok(placed && own.layout.lightSlots);
  for (const key of ['stateByte', 'aByte', 'bByte', 'packTableByte', 'packResultsByte']) {
    assert.equal(placed.layout.lightSlots[key], own.layout.lightSlots[key] + 65536, key);
  }
  assert.equal(placed.layout.lightSlots.bytes, stamp.lightSlotBytes);
});

test('the spatial publish regions sit in the block after the render-queue part, every region shifted', async () => {
  const { createSpatialPublishMemory, spatialPublishMemoryBytes } = await import('../../src/util/spatialPublishMemory.js');
  const { box2dBlockParts } = await import('../../src/util/box2dEngineBlock.js');
  const grid = { totalCells: 40 * 30, cellByteSize: 4 + 32 * 2 };
  const own = createSpatialPublishMemory(2000, 16, 2, grid);
  assert.ok(own);
  const bytes = spatialPublishMemoryBytes(2000, 16, 2, grid);
  assert.ok(bytes > 0);
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 128, shared: true });
  const block = box2dBlockParts({ memory, byte: 65536, bytes: 65536 * 3 + bytes }, { queueBytes: 65536 * 3, spatialBytes: bytes });
  assert.equal(block.spatialByte, 65536 * 4);
  const placed = createSpatialPublishMemory(2000, 16, 2, grid, { memory, baseByte: block.spatialByte });
  assert.ok(placed);
  assert.equal(placed.memory, memory);
  for (const key of ['posByte', 'rangeByte', 'neighborByte', 'candByte', 'listByte', 'gridByte', 'markerByte', 'truncatedByte', 'rebuildByte', 'orderByte', 'patternByte']) {
    assert.equal(placed[key], own[key] + block.spatialByte, key);
  }
  assert.ok(placed.patternByte + placed.patternBytes <= block.spatialByte + bytes, 'the regions fit the part');
  assert.equal(createSpatialPublishMemory(2000, 16, 2, grid, { memory, baseByte: block.spatialByte + 4 }), null, 'unaligned');
  assert.equal(box2dBlockParts(null, { queueBytes: 0, spatialBytes: 0 }), null);
});

test('the block plan sizes the spatial part after the render-queue part', () => {
  const scene = (spatial) => ({
    _physicsEnabled: true,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: {},
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { wasmMemoryMB: 64 },
      wasm: {},
      renderer: { maxVisibleRenderables: 500 },
      lighting: { enabled: false, shadows: false },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
      worldWidth: 4096,
      worldHeight: 4096,
      spatial: { numberOfSpatialWorkers: spatial, cellSize: 128, maxNeighbors: 16, maxEntitiesPerCell: 32 },
    },
  });
  const without = box2dBlockPlan(scene(0));
  const withSpatial = box2dBlockPlan(scene(2));
  assert.equal(without.spatialBytes, 0);
  assert.equal(withSpatial.queueBytes, without.queueBytes);
  assert.equal(withSpatial.queueBytes % 64, 0);
  assert.ok(withSpatial.spatialBytes > 0);
  assert.equal(withSpatial.bytes, withSpatial.queueBytes + withSpatial.spatialBytes);
});

test('W19: with physics the bodies part carries the bullet tick regions, for any pool (no switch)', async () => {
  const { renderQueueMemorySpec } = await import('../../src/util/sceneSharedBuffers.js');
  const { Transform } = await import('../../src/components/transform.js');
  const { RigidBody } = await import('../../src/components/rigidBody.js');
  const { WASM_DEFAULTS } = await import('../../src/util/configDefaults.js');
  assert.equal(Object.hasOwn(WASM_DEFAULTS, 'bulletTick'), false, 'no switch');
  const scene = (over = {}) => ({
    _physicsEnabled: true,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: { Transform: { ComponentClass: Transform }, RigidBody: { ComponentClass: RigidBody } },
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { enabled: true, wasmMemoryMB: 64, maxFixturePoolSize: over.fixtures ?? 0, maxChainPoints: over.points ?? 0 },
      wasm: over.wasm || {},
      renderer: { maxVisibleRenderables: 500 },
      lighting: { enabled: false, shadows: false },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
      bullet: { maxBullets: over.maxBullets ?? 4000, maxImpactsPerFrame: 128 },
      worldWidth: 4096,
      worldHeight: 4096,
      spatial: { numberOfSpatialWorkers: over.spatial ?? 1, cellSize: 128, maxNeighbors: 16, maxEntitiesPerCell: 32 },
    },
  });
  const b = renderQueueMemorySpec(scene()).collect?.bullets;
  assert.ok(b, 'no sprites to collect, yet the bodies part is laid for the bullets');
  assert.equal(b.bullets, 4000);
  assert.equal(b.impacts, 128);
  // Past 65 535 bullets the kernel's 32-bit form runs (close-out group B): the regions are laid for it too.
  assert.equal(renderQueueMemorySpec(scene({ maxBullets: 70000 })).collect?.bullets?.bullets, 70000, 'a 32-bit pool gets the kernel');
  assert.equal(renderQueueMemorySpec(scene({ spatial: 0 })).collect?.bullets?.bullets, 4000, 'without a spatial grid they fly');
  assert.equal(renderQueueMemorySpec(scene({ maxBullets: 0 })).collect, null, 'no bullets');
  // The shapes the bullets and the rays are cast at: a scene with fixtures or chains has their columns in the block too.
  const { ColliderFixture } = await import('../../src/core/colliderFixture.js');
  const { ChainPoints } = await import('../../src/core/chainPoints.js');
  const bare = renderQueueMemorySpec(scene()).collect;
  const shapes = renderQueueMemorySpec(scene({ fixtures: 300, points: 500 })).collect;
  const poolBytes = { fixtureBytes: ColliderFixture.getBufferSize(300, 1000), chainBytes: ChainPoints.getBufferSize(500, 1000) };
  assert.deepEqual([bare.fixtureBytes, bare.chainBytes], [0, 0]);
  assert.deepEqual([shapes.fixtureBytes, shapes.chainBytes], [poolBytes.fixtureBytes, poolBytes.chainBytes]);

  const args = [500, 500 * 64, 4096, null, null, false];
  const withBullets = { entities: 1000, transformBytes: 3000, colliderBytes: 64000, rigidBodyBytes: 80000, bullets: b };
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 256, shared: true });
  const placed = createRenderQueueMemory(...args, withBullets, null, { memory, baseByte: 65536 });
  const c = placed.layout.collect;
  const l = c.bullets;
  for (const key of ['componentByte', 'activeByte', 'impactsByte', 'returnedByte', 'tableByte', 'resultsByte']) {
    assert.ok(l[key] >= 65536 && l[key] % 64 === 0, key);
  }
  assert.ok(l.impactsByte >= l.activeByte + (4000 + 1) * 2 && l.returnedByte >= l.impactsByte + 128 * 24);
  assert.deepEqual([c.fixtureByte, c.chainByte], [-1, -1], 'no pool, no region');
  for (const bullets of [b, null]) {
    const p = createRenderQueueMemory(...args, { ...withBullets, ...poolBytes, bullets }, null, { memory, baseByte: 65536 }).layout.collect;
    assert.ok(p.fixtureByte % 64 === 0 && p.chainByte % 64 === 0 && p.chainByte >= p.fixtureByte + poolBytes.fixtureBytes,
      bullets ? 'with bullets' : 'without them');
  }
});

test('W2b: with physics and walls (lighting.walls) the bodies part carries LightOccluder, the visibility regions and the gather\'s', async () => {
  const { renderQueueMemorySpec } = await import('../../src/util/sceneSharedBuffers.js');
  const { Transform } = await import('../../src/components/transform.js');
  const { RigidBody } = await import('../../src/components/rigidBody.js');
  const { Collider } = await import('../../src/components/collider.js');
  const { LightOccluder } = await import('../../src/components/lightOccluder.js');
  const { WASM_DEFAULTS } = await import('../../src/util/configDefaults.js');
  const { visibilityMemoryBytes, visibilityMemoryOpts } = await import('../../src/util/visibilityMemory.js');
  for (const key of ['visibilitySweep', 'solidSegments', 'visibilityGather']) assert.equal(Object.hasOwn(WASM_DEFAULTS, key), false, key + ': no switch');
  const scene = (over = {}) => ({
    _physicsEnabled: true,
    totalEntityCount: 1000,
    registeredClasses: [],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      ...(over.noOccluders ? {} : { LightOccluder: { ComponentClass: LightOccluder } }),
    },
    config: {
      logic: { numberOfLogicWorkers: 1 },
      spatial: { numberOfSpatialWorkers: 1 },
      physics: { enabled: true, wasmMemoryMB: 64, maxFixturePoolSize: over.fixtures ?? 300 },
      wasm: over.wasm || {},
      renderer: { maxVisibleRenderables: 500 },
      // As Scene._applyConfigDefaults leaves it: lighting.walls resolved to a boolean (OL-4).
      lighting: { enabled: true, walls: over.walls ?? true, shadows: false, maxPolygonVertices: 256 },
      decoration: { maxDecorations: 0 },
      particle: {},
      preRender: {},
      bullet: { maxBullets: 0 },
      worldWidth: 4096,
      worldHeight: 4096,
      spatial: { numberOfSpatialWorkers: over.spatial ?? 1, cellSize: 128, maxNeighbors: 48, maxEntitiesPerCell: 32 },
    },
  });
  const v = renderQueueMemorySpec(scene()).collect?.visibility;
  assert.ok(v, 'no sprites to collect, yet the bodies part is laid for the gather');
  const opts = visibilityMemoryOpts({ maxVerts: 256, entities: 1000, fixtures: 300 });
  assert.deepEqual(v.opts, opts);
  assert.equal(v.bytes, visibilityMemoryBytes(opts));
  assert.equal(v.occluderBytes, LightOccluder.getBufferSize(1000));
  assert.equal(v.events, 48, 'one record per neighbour a row holds');
  assert.equal(renderQueueMemorySpec(scene({ fixtures: 0 })).collect.visibility.opts.fixtures, 0, 'no fixture pool: no outline regions');
  assert.equal(renderQueueMemorySpec(scene({ walls: false })).collect, null, 'no walls');
  assert.equal(renderQueueMemorySpec(scene({ spatial: 0 })).collect, null, 'no neighbour rows');
  assert.equal(renderQueueMemorySpec(scene({ noOccluders: true })).collect, null, 'no occluders');

  const args = [500, 500 * 64, 4096, null, null, false];
  const collect = { entities: 1000, transformBytes: 3000, colliderBytes: 64000, rigidBodyBytes: 80000, bullets: null, visibility: v };
  const memory = new WebAssembly.Memory({ initial: 512, maximum: 512, shared: true });
  const placed = createRenderQueueMemory(...args, collect, null, { memory, baseByte: 65536 });
  const l = placed.layout.collect.visibility;
  for (const key of ['occluderByte', 'byte', 'tableByte', 'resultsByte', 'eventsByte']) {
    assert.ok(l[key] >= 65536 && l[key] % 64 === 0, key);
  }
  assert.ok(l.byte >= l.occluderByte + v.occluderBytes && l.tableByte >= l.byte + v.bytes, 'in order, apart');
  assert.ok(l.eventsByte + 48 * 48 <= memory.buffer.byteLength);
  assert.deepEqual(l.opts, opts);
});
