import test from 'node:test';
import { bitsOfFlags } from '../../src/core/entityTypes.js';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Camera } from '../../src/core/camera.js';
import { Scene } from '../../src/core/scene.js';
import { Layer } from '../../src/core/layer.js';
import { LAYER_FEEDER_KIND } from '../../src/util/configDefaults.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Collider } from '../../src/components/collider.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import {
  createSpawnCommandRingSab,
  bindSpawnCommandRing,
  drainSpawnCommands,
  SPAWN_CMD_KIND,
} from '../../src/util/spawnCommandRing.js';

/** DX-SPOT: LightEmitter's cone columns, which the pooled reset writes. */
const CONE_COLUMNS = ["dirC","dirS","coneHalf","coneSoftness","coneCos","coneInvSpan","followFlip","tilt","tiltC","floorCos"];
function bindCone(n) {
  for (const k of CONE_COLUMNS) LightEmitter[k] = k === 'followFlip' ? new Uint8Array(n).fill(1) : new Float32Array(n).fill(9);
}
/** The reset rows hold the cone defaults; `untouched` (or -1) is a row left as bindCone wrote it. */
function assertConeReset(rows, untouched) {
  for (const i of rows) {
    assert.equal(LightEmitter.dirC[i], 1);
    assert.equal(LightEmitter.dirS[i], 0);
    assert.equal(LightEmitter.coneHalf[i], Math.fround(Math.PI));
    assert.equal(LightEmitter.coneCos[i], -2);
    assert.equal(LightEmitter.coneInvSpan[i], 0);
    assert.equal(LightEmitter.followFlip[i], 0);
    assert.equal(LightEmitter.tilt[i], 0);
    assert.equal(LightEmitter.tiltC[i], 1);
    assert.equal(LightEmitter.floorCos[i], -2);
  }
  if (untouched >= 0) assert.equal(LightEmitter.coneCos[untouched], 9);
}

test('Scene.preInitializeEntityTypeArrays fills registered ranges directly', { concurrency: false }, () => {
  class RangeFillA extends GameObject {}
  class RangeFillB extends GameObject {}
  class RangeFillEmpty extends GameObject {}

  const previousEntityType = Transform.entityType;

  RangeFillA.entityType = 2;
  RangeFillB.entityType = 5;
  RangeFillEmpty.entityType = 9;
  Transform.entityType = new Uint8Array(7);
  Transform.entityType.fill(255);

  try {
    Scene.prototype.preInitializeEntityTypeArrays.call({
      totalEntityCount: 7,
      registeredClasses: [
        { class: RangeFillA, startIndex: 0, count: 3 },
        { class: RangeFillEmpty, startIndex: 3, count: 0 },
        { class: RangeFillB, startIndex: 3, count: 4 },
      ],
    });

    assert.deepEqual(Array.from(Transform.entityType), [2, 2, 2, 5, 5, 5, 5]);
  } finally {
    Transform.entityType = previousEntityType;
  }
});

test('despawnAll clears attached decorations plus rigidbody, light, and flash pooled state', { concurrency: false }, () => {
  class BulkDespawnEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousRigidBodyActive = RigidBody.active;
  const previousRigidBodySleeping = RigidBody.sleeping;
  const previousLightEmitterActive = LightEmitter.active;
  const previousLightEmitterColor = LightEmitter.color;
  const previousLightEmitterRadius = LightEmitter.radius;
  const previousLightEmitterBrightness = LightEmitter.brightness;
  const previousLightEmitterElevation = LightEmitter.elevation;
  const previousLightEmitterGlowOffsetY = LightEmitter.glowOffsetY;
  const previousLightEmitterGlow = LightEmitter.glow;
  const previousLightEmitterGlowRadius = LightEmitter.glowRadius;
  const previousLightEmitterGlowLayerId = LightEmitter.glowLayerId;
  const previousLightEmitterOffsetX = LightEmitter.offsetX;
  const previousLightEmitterOffsetY = LightEmitter.offsetY;
  const previousFlashActive = FlashComponent.active;
  const previousFlashLifespan = FlashComponent.lifespan;
  const previousFlashCurrentLife = FlashComponent.currentLife;
  const previousFlashInitialRadius = FlashComponent.initialRadius;
  const previousFlashInitialGlow = FlashComponent.initialGlow;
  const previousLightCastShadows = LightEmitter.castShadows;
  const previousLightShadowRange = LightEmitter.shadowRange;
  const previousLightCone = CONE_COLUMNS.map((k) => LightEmitter[k]);
  const previousClearAttached = DecorationPool.clearAttachedAndDespawnAll;

  const onDespawnedCalls = [];
  const clearedAttachments = [];

  Transform.active = new Uint8Array([1, 0, 1]);
  RigidBody.active = new Uint8Array([1, 0, 1]);
  RigidBody.sleeping = new Uint8Array([1, 7, 1]);
  LightEmitter.active = new Uint8Array([1, 0, 1]);
  LightEmitter.color = new Uint32Array([0x112233, 0x010203, 0x445566]);
  LightEmitter.radius = new Float32Array([900, 25, 400]);
  LightEmitter.brightness = new Float32Array([30, 5, 20]);
  LightEmitter.elevation = new Float32Array([7, 1, 9]);
  LightEmitter.glowOffsetY = new Float32Array([3, 2, 8]);
  LightEmitter.glow = new Float32Array([0, 1, 0]);
  LightEmitter.glowRadius = new Float32Array([12, 7, 30]);
  LightEmitter.glowLayerId = new Uint8Array([4, 5, 6]);
  LightEmitter.offsetX = new Float32Array([2, 4, 6]);
  LightEmitter.offsetY = new Float32Array([1, 3, 5]);
  FlashComponent.active = new Uint8Array([1, 0, 1]);
  FlashComponent.lifespan = new Float32Array([90, 12, 45]);
  FlashComponent.currentLife = new Float32Array([10, 3, 20]);
  FlashComponent.initialRadius = new Float32Array([1000, 50, 600]);
  FlashComponent.initialGlow = new Float32Array([0.5, 0.25, 0.75]);
  LightEmitter.castShadows = new Uint8Array([0, 0, 0]);
  LightEmitter.shadowRange = new Float32Array([40, 50, 60]);
  bindCone(3);

  DecorationPool.clearAttachedAndDespawnAll = (entityIndex) => {
    clearedAttachments.push(entityIndex);
  };

  BulkDespawnEntity.startIndex = 0;
  BulkDespawnEntity.endIndex = 3;
  BulkDespawnEntity.poolSize = 3;
  BulkDespawnEntity.entityType = 0;
  BulkDespawnEntity.freeList = null;
  BulkDespawnEntity.freeListTop = null;
  BulkDespawnEntity._activeList = null;
  BulkDespawnEntity.instances = [
    { onDespawned: () => onDespawnedCalls.push(0) },
    { onDespawned: () => onDespawnedCalls.push(1) },
    { onDespawned: () => onDespawnedCalls.push(2) },
  ];

  try {
    const despawned = BulkDespawnEntity.despawnAll();

    assert.equal(despawned, 2);
    assert.deepEqual(onDespawnedCalls, [0, 2]);
    assert.deepEqual(clearedAttachments, [0, 2]);
    assert.deepEqual(Array.from(Transform.active), [0, 0, 0]);
    assert.deepEqual(Array.from(RigidBody.active), [0, 0, 0]);
    assert.deepEqual(Array.from(RigidBody.sleeping), [0, 7, 0]);
    assert.deepEqual(Array.from(LightEmitter.active), [0, 0, 0]);
    assert.deepEqual(Array.from(LightEmitter.color), [0xffffff, 0x010203, 0xffffff]);
    assert.deepEqual(Array.from(LightEmitter.radius), [0, 25, 0]);
    assert.deepEqual(Array.from(LightEmitter.brightness), [1, 5, 1]);
    assert.deepEqual(Array.from(LightEmitter.elevation), [0, 1, 0]);
    assert.deepEqual(Array.from(LightEmitter.glowOffsetY), [0, 2, 0]);
    assert.deepEqual(Array.from(LightEmitter.glow), [0, 1, 0]);
    assert.deepEqual(Array.from(LightEmitter.glowRadius), [0, 7, 0]);
    assert.deepEqual(Array.from(LightEmitter.glowLayerId), [0, 5, 0]);
    assert.deepEqual(Array.from(LightEmitter.offsetX), [0, 4, 0]);
    assert.deepEqual(Array.from(LightEmitter.offsetY), [0, 3, 0]);
    assert.deepEqual(Array.from(FlashComponent.active), [0, 0, 0]);
    assert.deepEqual(Array.from(FlashComponent.lifespan), [0, 12, 0]);
    assert.deepEqual(Array.from(FlashComponent.currentLife), [0, 3, 0]);
    assert.deepEqual(Array.from(FlashComponent.initialRadius), [0, 50, 0]);
    assert.deepEqual(Array.from(FlashComponent.initialGlow), [0, 0.25, 0]);
    assert.deepEqual(Array.from(LightEmitter.castShadows), [1, 0, 1], 'a reset light casts again');
    assert.deepEqual(Array.from(LightEmitter.shadowRange), [0, 50, 0]);
    assertConeReset([0, 2], 1);
  } finally {
    Transform.active = previousTransformActive;
    RigidBody.active = previousRigidBodyActive;
    RigidBody.sleeping = previousRigidBodySleeping;
    LightEmitter.active = previousLightEmitterActive;
    LightEmitter.color = previousLightEmitterColor;
    LightEmitter.radius = previousLightEmitterRadius;
    LightEmitter.brightness = previousLightEmitterBrightness;
    LightEmitter.elevation = previousLightEmitterElevation;
    LightEmitter.glowOffsetY = previousLightEmitterGlowOffsetY;
    LightEmitter.glow = previousLightEmitterGlow;
    LightEmitter.glowRadius = previousLightEmitterGlowRadius;
    LightEmitter.glowLayerId = previousLightEmitterGlowLayerId;
    LightEmitter.offsetX = previousLightEmitterOffsetX;
    LightEmitter.offsetY = previousLightEmitterOffsetY;
    FlashComponent.active = previousFlashActive;
    FlashComponent.lifespan = previousFlashLifespan;
    FlashComponent.currentLife = previousFlashCurrentLife;
    FlashComponent.initialRadius = previousFlashInitialRadius;
    FlashComponent.initialGlow = previousFlashInitialGlow;
    LightEmitter.castShadows = previousLightCastShadows;
    LightEmitter.shadowRange = previousLightShadowRange;
    CONE_COLUMNS.forEach((k, n) => { LightEmitter[k] = previousLightCone[n]; });
    DecorationPool.clearAttachedAndDespawnAll = previousClearAttached;
  }
});

test('despawn clears LightEmitter and FlashComponent pooled state without relying on onDespawned', { concurrency: false }, () => {
  class FlashCleanupEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousLightEmitterActive = LightEmitter.active;
  const previousLightEmitterColor = LightEmitter.color;
  const previousLightEmitterRadius = LightEmitter.radius;
  const previousLightEmitterBrightness = LightEmitter.brightness;
  const previousLightEmitterElevation = LightEmitter.elevation;
  const previousLightEmitterGlowOffsetY = LightEmitter.glowOffsetY;
  const previousLightEmitterGlow = LightEmitter.glow;
  const previousLightEmitterGlowRadius = LightEmitter.glowRadius;
  const previousLightEmitterGlowLayerId = LightEmitter.glowLayerId;
  const previousLightEmitterOffsetX = LightEmitter.offsetX;
  const previousLightEmitterOffsetY = LightEmitter.offsetY;
  const previousFlashActive = FlashComponent.active;
  const previousFlashLifespan = FlashComponent.lifespan;
  const previousFlashCurrentLife = FlashComponent.currentLife;
  const previousFlashInitialRadius = FlashComponent.initialRadius;
  const previousFlashInitialGlow = FlashComponent.initialGlow;
  const previousLightCastShadows = LightEmitter.castShadows;
  const previousLightShadowRange = LightEmitter.shadowRange;
  const previousLightCone = CONE_COLUMNS.map((k) => LightEmitter[k]);
  const previousClearAttached = DecorationPool.clearAttachedAndDespawnAll;

  Transform.active = new Uint8Array([1]);
  LightEmitter.active = new Uint8Array([1]);
  LightEmitter.color = new Uint32Array([0x123456]);
  LightEmitter.radius = new Float32Array([777]);
  LightEmitter.brightness = new Float32Array([27.87472]);
  LightEmitter.elevation = new Float32Array([13]);
  LightEmitter.glowOffsetY = new Float32Array([4]);
  LightEmitter.glow = new Float32Array([0]);
  LightEmitter.glowRadius = new Float32Array([25]);
  LightEmitter.glowLayerId = new Uint8Array([9]);
  LightEmitter.offsetX = new Float32Array([8]);
  LightEmitter.offsetY = new Float32Array([9]);
  FlashComponent.active = new Uint8Array([1]);
  FlashComponent.lifespan = new Float32Array([120]);
  FlashComponent.currentLife = new Float32Array([45]);
  FlashComponent.initialRadius = new Float32Array([8000]);
  FlashComponent.initialGlow = new Float32Array([0.5]);
  LightEmitter.castShadows = new Uint8Array([0]);
  LightEmitter.shadowRange = new Float32Array([70]);
  bindCone(1);

  DecorationPool.clearAttachedAndDespawnAll = () => {};

  FlashCleanupEntity.entityType = 0;
  FlashCleanupEntity.freeList = null;
  FlashCleanupEntity.freeListTop = null;

  const entity = {
    index: 0,
    constructor: FlashCleanupEntity,
    lightEmitter: true,
    flashComponent: true,
  };

  try {
    GameObject.prototype.despawn.call(entity);

    assert.deepEqual(Array.from(Transform.active), [0]);
    assert.deepEqual(Array.from(LightEmitter.active), [0]);
    assert.deepEqual(Array.from(LightEmitter.color), [0xffffff]);
    assert.deepEqual(Array.from(LightEmitter.radius), [0]);
    assert.deepEqual(Array.from(LightEmitter.brightness), [1]);
    assert.deepEqual(Array.from(LightEmitter.elevation), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowOffsetY), [0]);
    assert.deepEqual(Array.from(LightEmitter.glow), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowRadius), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowLayerId), [0]);
    assert.deepEqual(Array.from(LightEmitter.offsetX), [0]);
    assert.deepEqual(Array.from(LightEmitter.offsetY), [0]);
    assert.deepEqual(Array.from(FlashComponent.active), [0]);
    assert.deepEqual(Array.from(FlashComponent.lifespan), [0]);
    assert.deepEqual(Array.from(FlashComponent.currentLife), [0]);
    assert.deepEqual(Array.from(FlashComponent.initialRadius), [0]);
    assert.deepEqual(Array.from(FlashComponent.initialGlow), [0]);
    assert.deepEqual(Array.from(LightEmitter.castShadows), [1]);
    assert.deepEqual(Array.from(LightEmitter.shadowRange), [0]);
    assertConeReset([0], -1);
  } finally {
    Transform.active = previousTransformActive;
    LightEmitter.active = previousLightEmitterActive;
    LightEmitter.color = previousLightEmitterColor;
    LightEmitter.radius = previousLightEmitterRadius;
    LightEmitter.brightness = previousLightEmitterBrightness;
    LightEmitter.elevation = previousLightEmitterElevation;
    LightEmitter.glowOffsetY = previousLightEmitterGlowOffsetY;
    LightEmitter.glow = previousLightEmitterGlow;
    LightEmitter.glowRadius = previousLightEmitterGlowRadius;
    LightEmitter.glowLayerId = previousLightEmitterGlowLayerId;
    LightEmitter.offsetX = previousLightEmitterOffsetX;
    LightEmitter.offsetY = previousLightEmitterOffsetY;
    FlashComponent.active = previousFlashActive;
    FlashComponent.lifespan = previousFlashLifespan;
    FlashComponent.currentLife = previousFlashCurrentLife;
    FlashComponent.initialRadius = previousFlashInitialRadius;
    FlashComponent.initialGlow = previousFlashInitialGlow;
    LightEmitter.castShadows = previousLightCastShadows;
    LightEmitter.shadowRange = previousLightShadowRange;
    CONE_COLUMNS.forEach((k, n) => { LightEmitter[k] = previousLightCone[n]; });
    DecorationPool.clearAttachedAndDespawnAll = previousClearAttached;
  }
});

test('spawn initializes LightEmitter and FlashComponent defaults for reused pooled entities', { concurrency: false }, () => {
  class SpawnFlashEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousTransformX = Transform.x;
  const previousTransformY = Transform.y;
  const previousTransformRotation = Transform.rotation;
  const previousLightEmitterActive = LightEmitter.active;
  const previousLightEmitterColor = LightEmitter.color;
  const previousLightEmitterRadius = LightEmitter.radius;
  const previousLightEmitterBrightness = LightEmitter.brightness;
  const previousLightEmitterElevation = LightEmitter.elevation;
  const previousLightEmitterGlowOffsetY = LightEmitter.glowOffsetY;
  const previousLightEmitterGlow = LightEmitter.glow;
  const previousLightEmitterGlowRadius = LightEmitter.glowRadius;
  const previousLightEmitterGlowLayerId = LightEmitter.glowLayerId;
  const previousLightEmitterOffsetX = LightEmitter.offsetX;
  const previousLightEmitterOffsetY = LightEmitter.offsetY;
  const previousFlashActive = FlashComponent.active;
  const previousFlashLifespan = FlashComponent.lifespan;
  const previousFlashCurrentLife = FlashComponent.currentLife;
  const previousFlashInitialRadius = FlashComponent.initialRadius;
  const previousFlashInitialGlow = FlashComponent.initialGlow;
  const previousLightCastShadows = LightEmitter.castShadows;
  const previousLightShadowRange = LightEmitter.shadowRange;
  const previousLightCone = CONE_COLUMNS.map((k) => LightEmitter[k]);
  const previousNextTick = GameObject.nextTick;

  Transform.active = new Uint8Array([0]);
  Transform.x = new Float32Array([99]);
  Transform.y = new Float32Array([88]);
  Transform.rotation = new Float32Array([77]);
  LightEmitter.active = new Uint8Array([0]);
  LightEmitter.color = new Uint32Array([0xabcdef]);
  LightEmitter.radius = new Float32Array([555]);
  LightEmitter.brightness = new Float32Array([23.558437]);
  LightEmitter.elevation = new Float32Array([17]);
  LightEmitter.glowOffsetY = new Float32Array([6]);
  LightEmitter.glow = new Float32Array([0]);
  LightEmitter.glowRadius = new Float32Array([25]);
  LightEmitter.glowLayerId = new Uint8Array([7]);
  LightEmitter.offsetX = new Float32Array([8]);
  LightEmitter.offsetY = new Float32Array([9]);
  FlashComponent.active = new Uint8Array([0]);
  FlashComponent.lifespan = new Float32Array([120]);
  FlashComponent.currentLife = new Float32Array([45]);
  FlashComponent.initialRadius = new Float32Array([8000]);
  FlashComponent.initialGlow = new Float32Array([0.5]);
  LightEmitter.castShadows = new Uint8Array([0]);
  LightEmitter.shadowRange = new Float32Array([70]);
  bindCone(1);
  GameObject.nextTick = null;

  // Treiber-stack free list: links array + [head, count] header
  const freeListTopSAB = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  const freeListTop = new Int32Array(freeListTopSAB);
  const freeListLinks = new Uint16Array(1);
  resetFreeList(freeListTop, freeListLinks, 1, 1);

  const pooledInstance = {
    _hasComponents: {
      LightEmitter: true,
      FlashComponent: true,
    },
  };

  SpawnFlashEntity.startIndex = 0;
  SpawnFlashEntity.poolSize = 1;
  SpawnFlashEntity.entityType = 0;
  SpawnFlashEntity.freeList = freeListLinks;
  SpawnFlashEntity.freeListTop = freeListTop;
  SpawnFlashEntity.instances = [pooledInstance];
  SpawnFlashEntity._componentClassMap = {};

  try {
    const spawned = SpawnFlashEntity.spawn({});

    assert.strictEqual(spawned, pooledInstance);
    assert.deepEqual(Array.from(Transform.active), [1]);
    assert.deepEqual(Array.from(Transform.x), [0]);
    assert.deepEqual(Array.from(Transform.y), [0]);
    assert.deepEqual(Array.from(Transform.rotation), [0]);
    assert.deepEqual(Array.from(LightEmitter.active), [1]);
    assert.deepEqual(Array.from(LightEmitter.color), [0xffffff]);
    assert.deepEqual(Array.from(LightEmitter.radius), [0]);
    assert.deepEqual(Array.from(LightEmitter.brightness), [1]);
    assert.deepEqual(Array.from(LightEmitter.elevation), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowOffsetY), [0]);
    assert.deepEqual(Array.from(LightEmitter.glow), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowRadius), [0]);
    assert.deepEqual(Array.from(LightEmitter.glowLayerId), [0]);
    assert.deepEqual(Array.from(LightEmitter.offsetX), [0]);
    assert.deepEqual(Array.from(LightEmitter.offsetY), [0]);
    assert.deepEqual(Array.from(FlashComponent.active), [1]);
    assert.deepEqual(Array.from(FlashComponent.lifespan), [0]);
    assert.deepEqual(Array.from(FlashComponent.currentLife), [0]);
    assert.deepEqual(Array.from(FlashComponent.initialRadius), [0]);
    assert.deepEqual(Array.from(FlashComponent.initialGlow), [0]);
    assert.deepEqual(Array.from(LightEmitter.castShadows), [1]);
    assert.deepEqual(Array.from(LightEmitter.shadowRange), [0]);
    assertConeReset([0], -1);
    assert.equal(freeListTop[1], 0); // free count drained
    assert.equal(freeListTop[0] & 0xffff, 0); // stack head empty
  } finally {
    Transform.active = previousTransformActive;
    Transform.x = previousTransformX;
    Transform.y = previousTransformY;
    Transform.rotation = previousTransformRotation;
    LightEmitter.active = previousLightEmitterActive;
    LightEmitter.color = previousLightEmitterColor;
    LightEmitter.radius = previousLightEmitterRadius;
    LightEmitter.brightness = previousLightEmitterBrightness;
    LightEmitter.elevation = previousLightEmitterElevation;
    LightEmitter.glowOffsetY = previousLightEmitterGlowOffsetY;
    LightEmitter.glow = previousLightEmitterGlow;
    LightEmitter.glowRadius = previousLightEmitterGlowRadius;
    LightEmitter.glowLayerId = previousLightEmitterGlowLayerId;
    LightEmitter.offsetX = previousLightEmitterOffsetX;
    LightEmitter.offsetY = previousLightEmitterOffsetY;
    FlashComponent.active = previousFlashActive;
    FlashComponent.lifespan = previousFlashLifespan;
    FlashComponent.currentLife = previousFlashCurrentLife;
    FlashComponent.initialRadius = previousFlashInitialRadius;
    FlashComponent.initialGlow = previousFlashInitialGlow;
    LightEmitter.castShadows = previousLightCastShadows;
    LightEmitter.shadowRange = previousLightShadowRange;
    CONE_COLUMNS.forEach((k, n) => { LightEmitter[k] = previousLightCone[n]; });
    GameObject.nextTick = previousNextTick;
  }
});

test('despawnAll forwards non-logic0 logic workers to logic0 without mutating local state', { concurrency: false }, () => {
  class ForwardedDespawnEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousRigidBodyActive = RigidBody.active;
  const previousRigidBodySleeping = RigidBody.sleeping;
  const previousClearAttached = DecorationPool.clearAttachedAndDespawnAll;
  const previousSelf = globalThis.self;

  const onDespawnedCalls = [];
  const clearedAttachments = [];
  const forwardedMessages = [];

  Transform.active = new Uint8Array([1, 1]);
  RigidBody.active = new Uint8Array([1, 1]);
  RigidBody.sleeping = new Uint8Array([1, 1]);

  DecorationPool.clearAttachedAndDespawnAll = (entityIndex) => {
    clearedAttachments.push(entityIndex);
  };

  ForwardedDespawnEntity.startIndex = 0;
  ForwardedDespawnEntity.endIndex = 2;
  ForwardedDespawnEntity.poolSize = 2;
  ForwardedDespawnEntity.entityType = 0;
  ForwardedDespawnEntity.freeList = null;
  ForwardedDespawnEntity.freeListTop = null;
  ForwardedDespawnEntity._activeList = null;
  ForwardedDespawnEntity.instances = [
    { onDespawned: () => onDespawnedCalls.push(0) },
    { onDespawned: () => onDespawnedCalls.push(1) },
  ];

  globalThis.self = {
    logicWorker: {
      workerIndex: 1,
      sendDataToWorker(workerName, data) {
        forwardedMessages.push({ workerName, data });
        return true;
      },
    },
  };

  try {
    const result = ForwardedDespawnEntity.despawnAll();

    assert.equal(result, undefined);
    assert.deepEqual(forwardedMessages, [
      {
        workerName: 'logic0',
        data: {
          msg: 'despawnAll',
          className: 'ForwardedDespawnEntity',
          lives: new Uint16Array(0), // this test binds no messages: every entity alive goes
        },
      },
    ]);
    assert.deepEqual(onDespawnedCalls, []);
    assert.deepEqual(clearedAttachments, []);
    assert.deepEqual(Array.from(Transform.active), [1, 1]);
    assert.deepEqual(Array.from(RigidBody.active), [1, 1]);
    assert.deepEqual(Array.from(RigidBody.sleeping), [1, 1]);
  } finally {
    Transform.active = previousTransformActive;
    RigidBody.active = previousRigidBodyActive;
    RigidBody.sleeping = previousRigidBodySleeping;
    DecorationPool.clearAttachedAndDespawnAll = previousClearAttached;
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
});

test('despawnAll returns 0 and preserves local state when non-logic0 forwarding fails', { concurrency: false }, () => {
  class FailedForwardDespawnEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousRigidBodyActive = RigidBody.active;
  const previousRigidBodySleeping = RigidBody.sleeping;
  const previousClearAttached = DecorationPool.clearAttachedAndDespawnAll;
  const previousSelf = globalThis.self;

  const onDespawnedCalls = [];
  const clearedAttachments = [];

  Transform.active = new Uint8Array([1, 1]);
  RigidBody.active = new Uint8Array([1, 1]);
  RigidBody.sleeping = new Uint8Array([1, 1]);

  DecorationPool.clearAttachedAndDespawnAll = (entityIndex) => {
    clearedAttachments.push(entityIndex);
  };

  FailedForwardDespawnEntity.startIndex = 0;
  FailedForwardDespawnEntity.endIndex = 2;
  FailedForwardDespawnEntity.poolSize = 2;
  FailedForwardDespawnEntity.entityType = 0;
  FailedForwardDespawnEntity.freeList = null;
  FailedForwardDespawnEntity.freeListTop = null;
  FailedForwardDespawnEntity._activeList = null;
  FailedForwardDespawnEntity.instances = [
    { onDespawned: () => onDespawnedCalls.push(0) },
    { onDespawned: () => onDespawnedCalls.push(1) },
  ];

  globalThis.self = {
    logicWorker: {
      workerIndex: 1,
      sendDataToWorker() {
        return false;
      },
    },
  };

  try {
    const result = FailedForwardDespawnEntity.despawnAll();

    assert.equal(result, 0);
    assert.deepEqual(onDespawnedCalls, []);
    assert.deepEqual(clearedAttachments, []);
    assert.deepEqual(Array.from(Transform.active), [1, 1]);
    assert.deepEqual(Array.from(RigidBody.active), [1, 1]);
    assert.deepEqual(Array.from(RigidBody.sleeping), [1, 1]);
  } finally {
    Transform.active = previousTransformActive;
    RigidBody.active = previousRigidBodyActive;
    RigidBody.sleeping = previousRigidBodySleeping;
    DecorationPool.clearAttachedAndDespawnAll = previousClearAttached;
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
});

test('render facade works for Adobe-only entities and fan-outs method updates when both render components exist', () => {
  const previousSpriteAlpha = SpriteRenderer.alpha;
  const previousSpriteBaseTint = SpriteRenderer.baseTint;
  const previousSpriteTint = SpriteRenderer.tint;
  const previousSpriteVisible = SpriteRenderer.renderVisible;
  const previousSpriteScaleX = SpriteRenderer.scaleX;
  const previousSpriteScaleY = SpriteRenderer.scaleY;
  const previousSpriteFlip = SpriteRenderer.flip;
  const previousSpriteDirty = SpriteRenderer.renderDirty;
  const previousSpriteOnScreen = SpriteRenderer.isItOnScreen;
  const previousSpriteLayerMask = SpriteRenderer.layerMask;
  const previousSpriteUpdateBounds = SpriteRenderer.updateBounds;

  const previousAdobeAlpha = AdobeAnimComponent.alpha;
  const previousAdobeTint = AdobeAnimComponent.tint;
  const previousAdobeVisible = AdobeAnimComponent.renderVisible;
  const previousAdobeScaleX = AdobeAnimComponent.scaleX;
  const previousAdobeScaleY = AdobeAnimComponent.scaleY;
  const previousAdobeFlip = AdobeAnimComponent.flip;
  const previousAdobeOnScreen = AdobeAnimComponent.isItOnScreen;
  const previousAdobeLayerMask = AdobeAnimComponent.layerMask;
  const previousAdobeApplyClipBounds = AdobeAnimComponent.applyClipBounds;

  const previousLayerGetName = Layer.getName;
  const previousLayerGetId = Layer.getId;
  const previousLayerGetById = Layer.getById;
  const previousFeederKind = Layer.feederKind;
  const previousEntitiesId = Layer.entitiesId;

  const spriteBoundsUpdates = [];
  const adobeBoundsUpdates = [];

  SpriteRenderer.alpha = new Float32Array([1, 1]);
  SpriteRenderer.baseTint = new Uint32Array([0xffffff, 0xffffff]);
  SpriteRenderer.tint = new Uint32Array([0xffffff, 0xffffff]);
  SpriteRenderer.renderVisible = new Uint8Array([0, 1]);
  SpriteRenderer.scaleX = new Float32Array([1, 1]);
  SpriteRenderer.flip = new Uint8Array(2);
  SpriteRenderer.scaleY = new Float32Array([1, 1]);
  SpriteRenderer.renderDirty = new Uint8Array([0, 0]);
  SpriteRenderer.keyedDirty = new Uint8Array([0, 0]);
  SpriteRenderer.isItOnScreen = new Uint8Array([0, 1]);
  SpriteRenderer.layerMask = new Uint16Array([0, 1 << 1]);
  SpriteRenderer.updateBounds = (index) => spriteBoundsUpdates.push(index);

  AdobeAnimComponent.alpha = new Float32Array([1, 1]);
  AdobeAnimComponent.tint = new Uint32Array([0xffffff, 0xffffff]);
  AdobeAnimComponent.renderVisible = new Uint8Array([0, 1]);
  AdobeAnimComponent.scaleX = new Float32Array([1, 1]);
  AdobeAnimComponent.flip = new Uint8Array(2);
  AdobeAnimComponent.scaleY = new Float32Array([1, 1]);
  AdobeAnimComponent.isItOnScreen = new Uint8Array([1, 0]);
  AdobeAnimComponent.layerMask = new Uint16Array([1 << 7, 1 << 3]);
  AdobeAnimComponent.applyClipBounds = (index) => adobeBoundsUpdates.push(index);

  Layer.getName = (id) => `layer-${id}`;
  Layer.getId = (name) => (name === 'fx' ? 9 : -1);
  Layer.getById = (id) => ({ name: `layer-${id}` });
  Layer.feederKind = () => LAYER_FEEDER_KIND.SPRITES;
  Layer.entitiesId = 4;

  const adobeOnly = Object.create(GameObject.prototype);
  adobeOnly.index = 0;
  adobeOnly._hasComponents = { adobeAnimComponent: true };
  adobeOnly._componentBits = bitsOfFlags(adobeOnly._hasComponents);

  const both = Object.create(GameObject.prototype);
  both.index = 1;
  both._hasComponents = { SpriteRenderer: true, adobeAnimComponent: true };
  both._componentBits = bitsOfFlags(both._hasComponents);

  try {
    adobeOnly.alpha = 0.4;
    adobeOnly.tint = 0x123456;
    adobeOnly.visible = true;
    adobeOnly.scaleX = 2;
    adobeOnly.scaleY = 3;

    assert.ok(Math.abs(adobeOnly.alpha - 0.4) < 1e-6);
    assert.equal(adobeOnly.tint, 0x123456);
    assert.equal(adobeOnly.visible, true);
    const prevTx = Transform.x;
    const prevTy = Transform.y;
    const prevCam = Camera._data;
    const prevCamW = Camera._canvasWidth;
    const prevCamH = Camera._canvasHeight;
    Transform.x = new Float32Array(2);
    Transform.y = new Float32Array(2);
    Transform.x[0] = 10;
    Transform.y[0] = 10;
    Camera._data = new Float32Array([1, 0, 0]);
    Camera._canvasWidth = 100;
    Camera._canvasHeight = 100;
    assert.equal(adobeOnly.isOnScreen, true);
    Camera._data[1] = 500;
    assert.equal(adobeOnly.isOnScreen, false);
    Transform.x = prevTx;
    Transform.y = prevTy;
    Camera._data = prevCam;
    Camera._canvasWidth = prevCamW;
    Camera._canvasHeight = prevCamH;
    assert.equal(adobeOnly.layerName, 'layer-7');
    assert.ok(Math.abs(AdobeAnimComponent.alpha[0] - 0.4) < 1e-6);
    assert.equal(AdobeAnimComponent.tint[0], 0x123456);
    assert.equal(AdobeAnimComponent.renderVisible[0], 1);
    assert.ok(Math.abs(AdobeAnimComponent.scaleX[0] - 2) < 1e-6);
    assert.ok(Math.abs(AdobeAnimComponent.scaleY[0] - 3) < 1e-6);

    both.setAlpha(0.25).setTint(0x224466).setVisible(false).setScale(1.5, 2.5).setLayer('fx');

    assert.ok(Math.abs(SpriteRenderer.alpha[1] - 0.25) < 1e-6);
    assert.ok(Math.abs(AdobeAnimComponent.alpha[1] - 0.25) < 1e-6);
    assert.equal(SpriteRenderer.baseTint[1], 0x224466);
    assert.equal(SpriteRenderer.tint[1], 0x224466);
    assert.equal(AdobeAnimComponent.tint[1], 0x224466);
    assert.equal(SpriteRenderer.renderVisible[1], 0);
    assert.equal(AdobeAnimComponent.renderVisible[1], 0);
    assert.ok(Math.abs(SpriteRenderer.scaleX[1] - 1.5) < 1e-6);
    assert.ok(Math.abs(SpriteRenderer.scaleY[1] - 2.5) < 1e-6);
    assert.ok(Math.abs(AdobeAnimComponent.scaleX[1] - 1.5) < 1e-6);
    assert.ok(Math.abs(AdobeAnimComponent.scaleY[1] - 2.5) < 1e-6);
    assert.equal(SpriteRenderer.layerMask[1], 1 << 9);
    assert.equal(AdobeAnimComponent.layerMask[1], 1 << 9);
    assert.equal(both.layerName, 'layer-9');
    assert.deepEqual(spriteBoundsUpdates, [1]);
    assert.deepEqual(adobeBoundsUpdates, [0, 0, 1]);
    assert.equal(SpriteRenderer.renderDirty[1], 1);
    assert.equal(SpriteRenderer.keyedDirty[1], 1, 'E-177: the statics setters flag the keyed frames');
  } finally {
    SpriteRenderer.alpha = previousSpriteAlpha;
    SpriteRenderer.baseTint = previousSpriteBaseTint;
    SpriteRenderer.tint = previousSpriteTint;
    SpriteRenderer.renderVisible = previousSpriteVisible;
    SpriteRenderer.scaleX = previousSpriteScaleX;
    SpriteRenderer.scaleY = previousSpriteScaleY;
    SpriteRenderer.flip = previousSpriteFlip;
    SpriteRenderer.renderDirty = previousSpriteDirty;
    SpriteRenderer.isItOnScreen = previousSpriteOnScreen;
    SpriteRenderer.layerMask = previousSpriteLayerMask;
    SpriteRenderer.updateBounds = previousSpriteUpdateBounds;

    AdobeAnimComponent.alpha = previousAdobeAlpha;
    AdobeAnimComponent.tint = previousAdobeTint;
    AdobeAnimComponent.renderVisible = previousAdobeVisible;
    AdobeAnimComponent.scaleX = previousAdobeScaleX;
    AdobeAnimComponent.scaleY = previousAdobeScaleY;
    AdobeAnimComponent.flip = previousAdobeFlip;
    AdobeAnimComponent.isItOnScreen = previousAdobeOnScreen;
    AdobeAnimComponent.layerMask = previousAdobeLayerMask;
    AdobeAnimComponent.applyClipBounds = previousAdobeApplyClipBounds;

    Layer.getName = previousLayerGetName;
    Layer.getId = previousLayerGetId;
    Layer.getById = previousLayerGetById;
    Layer.feederKind = previousFeederKind;
    Layer.entitiesId = previousEntitiesId;
  }
});

test('Scene.getPoolStats handles entity classes that start at index 0', () => {
  const previousTransformActive = Transform.active;
  Transform.active = new Uint8Array([1, 0, 1]);

  try {
    const stats = Scene.prototype.getPoolStats.call({}, {
      startIndex: 0,
      endIndex: 3,
      poolSize: 3,
    });

    assert.deepEqual(stats, {
      total: 3,
      active: 2,
      available: 1,
      dropped: 0,
    });
  } finally {
    Transform.active = previousTransformActive;
  }
});

test('setLayer(fire) keeps ENTITIES sprite bit and packs collider into fire', () => {
  const previousSpriteMask = SpriteRenderer.layerMask;
  const previousSpriteDirty = SpriteRenderer.renderDirty;
  const previousColliderMask = Collider.layerMask;
  try {
    Layer.reset();
    Layer.initializeFromConfig(
      { fire: { shader: { fragment: 'f', compute: 's' } } },
      { decals: {}, castedShadows: {}, entities: {}, lighting: {} },
      true
    );
    const fireId = Layer.getId('fire');
    const entities = Layer.entitiesMask();
    SpriteRenderer.layerMask = new Uint16Array(2);
    SpriteRenderer.renderDirty = new Uint8Array(2);
    SpriteRenderer.keyedDirty = new Uint8Array(2);
    Collider.layerMask = new Uint16Array(2);
    const go = Object.create(GameObject.prototype);
    go.index = 0;
    go._hasComponents = { SpriteRenderer: true, Collider: true };
    go._componentBits = bitsOfFlags(go._hasComponents);
    go.setLayer('fire');
    assert.equal(SpriteRenderer.layerMask[0] & entities, entities);
    assert.equal(SpriteRenderer.layerMask[0] & (1 << fireId), 1 << fireId);
    assert.equal(Collider.layerMask[0] & (1 << fireId), 1 << fireId);
    assert.equal(go.layerName, 'entities');
    assert.equal(SpriteRenderer.keyedDirty[0], 0, 'E-177: a layer is no static');
  } finally {
    Layer.reset();
    SpriteRenderer.layerMask = previousSpriteMask;
    SpriteRenderer.renderDirty = previousSpriteDirty;
    Collider.layerMask = previousColliderMask;
  }
});

test('onSpawned despawn aborts before Transform.active=1', { concurrency: false }, () => {
  class AbortSpawnEntity extends GameObject {}

  const previousTransformActive = Transform.active;
  const previousTransformX = Transform.x;
  const previousTransformY = Transform.y;
  const previousTransformRotation = Transform.rotation;
  const previousForceProcessOnLogicWorker = GameObject.forceProcessOnLogicWorker;
  const previousNextTick = GameObject.nextTick;

  Transform.active = new Uint8Array([0]);
  Transform.x = new Float32Array([9]);
  Transform.y = new Float32Array([8]);
  Transform.rotation = new Float32Array([7]);
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.nextTick = null;

  const freeListTopSAB = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  const freeListTop = new Int32Array(freeListTopSAB);
  const freeListLinks = new Uint16Array(1);
  resetFreeList(freeListTop, freeListLinks, 1, 1);

  const pooledInstance = {
    index: 0,
    _hasComponents: {},
    despawn: GameObject.prototype.despawn,
    onSpawned() {
      this.despawn();
    },
  };

  AbortSpawnEntity.startIndex = 0;
  AbortSpawnEntity.poolSize = 1;
  AbortSpawnEntity.entityType = 0;
  AbortSpawnEntity.freeList = freeListLinks;
  AbortSpawnEntity.freeListTop = freeListTop;
  AbortSpawnEntity.instances = [pooledInstance];
  AbortSpawnEntity._componentClassMap = {};

  try {
    const spawned = AbortSpawnEntity.spawn({});
    assert.equal(spawned, null);
    assert.equal(Transform.active[0], 0);
    assert.equal(pooledInstance._spawnAborted, false);
    assert.equal(freeListTop[1], 1);
  } finally {
    Transform.active = previousTransformActive;
    Transform.x = previousTransformX;
    Transform.y = previousTransformY;
    Transform.rotation = previousTransformRotation;
    GameObject.forceProcessOnLogicWorker = previousForceProcessOnLogicWorker;
    GameObject.nextTick = previousNextTick;
  }
});

// A spawn pinned to another worker is set up there: logic0 through the ring
// (x/y only, the pin rides the entry), any other worker by message, never
// through logic0 on the way. The caller gets its own copy back.
function withForwardSetup(workerIndex, fn) {
  class ForcedForwardEntity extends GameObject {}

  const previousSelf = globalThis.self;
  const previousForce = GameObject.forceProcessOnLogicWorker;
  const previousTypeFlag = GameObject.entityTypeHasForcedLogicWorker;
  const previousTypeCount = GameObject.entityTypeForcedLogicWorkerCount;
  const previousTransformActive = Transform.active;
  const forwarded = [];
  const sab = createSpawnCommandRingSab(4);
  bindSpawnCommandRing(sab);

  GameObject.forceProcessOnLogicWorker = new Int16Array(1);
  GameObject.forceProcessOnLogicWorker[0] = -1;
  GameObject.entityTypeHasForcedLogicWorker = new Uint8Array(8);
  GameObject.entityTypeForcedLogicWorkerCount = new Uint16Array(8);
  Transform.active = new Uint8Array(1);

  const freeListTopSAB = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  const freeListTop = new Int32Array(freeListTopSAB);
  const freeListLinks = new Uint16Array(1);
  resetFreeList(freeListTop, freeListLinks, 1, 1);

  const pooled = { index: 0, _hasComponents: {} };
  ForcedForwardEntity.startIndex = 0;
  ForcedForwardEntity.poolSize = 1;
  ForcedForwardEntity.entityType = 0;
  ForcedForwardEntity.freeList = freeListLinks;
  ForcedForwardEntity.freeListTop = freeListTop;
  ForcedForwardEntity.instances = [pooled];
  ForcedForwardEntity._componentClassMap = {};

  globalThis.self = {
    logicWorker: {
      workerIndex,
      totalLogicWorkers: 2,
      sendDataToWorker(workerName, data) {
        forwarded.push({ workerName, data });
        return true;
      },
    },
  };

  try {
    const drained = [];
    const drain = () =>
      drainSpawnCommands((kind, typeId, entityIndex, x, y, owner) => {
        drained.push({ kind, typeId, entityIndex, x, y, owner });
      });
    fn({ ForcedForwardEntity, pooled, forwarded, drained, drain });
  } finally {
    bindSpawnCommandRing(null);
    GameObject.forceProcessOnLogicWorker = previousForce;
    GameObject.entityTypeHasForcedLogicWorker = previousTypeFlag;
    GameObject.entityTypeForcedLogicWorkerCount = previousTypeCount;
    Transform.active = previousTransformActive;
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
}

test('a spawn pinned to logic1 goes to logic1 by message and returns this worker\'s copy', { concurrency: false }, () => {
  withForwardSetup(0, ({ ForcedForwardEntity, pooled, forwarded, drain }) => {
    const spawned = ForcedForwardEntity.spawn({ x: 3, y: 4, forceProcessOnLogicWorker: 1 });
    assert.equal(spawned, pooled);
    assert.equal(drain(), 0, 'not through logic0');
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].workerName, 'logic1');
    assert.equal(forwarded[0].data.entityIndex, 0);
    assert.equal(GameObject.forceProcessOnLogicWorker[0], 1);
    assert.equal(Transform.active[0], 0, 'logic1 activates it');
  });
});

test('a spawn pinned to logic0 rides the ring with its pin', { concurrency: false }, () => {
  withForwardSetup(1, ({ ForcedForwardEntity, pooled, forwarded, drained, drain }) => {
    const spawned = ForcedForwardEntity.spawn({ x: 3, y: 4, forceProcessOnLogicWorker: 0 });
    assert.equal(spawned, pooled);
    assert.equal(forwarded.length, 0);
    assert.equal(drain(), 1);
    assert.equal(drained[0].kind, SPAWN_CMD_KIND.SPAWN);
    assert.equal(drained[0].entityIndex, 0);
    assert.equal(drained[0].x, 3);
    assert.equal(drained[0].y, 4);
    assert.equal(drained[0].owner, 0, 'the pin survives the ring');
  });
});
