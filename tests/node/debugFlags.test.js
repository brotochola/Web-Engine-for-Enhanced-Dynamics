import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DebugFlags,
  DEBUG_FLAGS,
  DEBUG_FLAG_COUNT,
  DEBUG_SELECTED_ENTITY_OFFSET,
  DEBUG_FLAG_KEYS,
  WORLD_3D_ALL,
  WORLD_3D_LAYERS,
  world3dMask,
} from '../../src/core/debug/debugFlags.js';
import { getInspectorPropertyNames } from '../../src/util/utils.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import {
  createWeedPosePayload,
  bindWeedPoseFields,
} from '../../src/box2d/box2dHotFields.js';

test('selected entity storage does not alias joint and origin flags', () => {
  const debugBuffer = new SharedArrayBuffer(32);
  const flags = new DebugFlags(debugBuffer);

  flags.showJoints(true);
  flags.showEntityOrigins(true);
  flags.setSelectedEntity(1234);

  assert.equal(DEBUG_SELECTED_ENTITY_OFFSET, 20);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_JOINTS), true);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_ORIGINS), true);
  assert.equal(flags.getSelectedEntity(), 1234);
});

test('constructor and disableAll keep selected entity at -1', () => {
  const debugBuffer = new SharedArrayBuffer(32);
  const flags = new DebugFlags(debugBuffer);

  assert.equal(flags.getSelectedEntity(), -1);

  flags.showJoints(true);
  flags.setSelectedEntity(7);
  flags.disableAll();

  assert.equal(flags.getSelectedEntity(), -1);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_JOINTS), false);
  assert.equal(DEBUG_FLAG_COUNT, 20);
});

test('mesh flag sits in the pad byte and does not alias the selected entity', () => {
  const debugBuffer = new SharedArrayBuffer(32);
  const flags = new DebugFlags(debugBuffer);
  flags.showMeshes(true);
  flags.setSelectedEntity(99);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_MESHES), true);
  assert.equal(flags.getSelectedEntity(), 99);
  flags.disableAll();
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_MESHES), false);
  assert.equal(flags.getSelectedEntity(), -1);
});

test('the 3D world byte is the old pad: a bit a layer, no aliasing with the selected entity, cleared by disableAll', () => {
  const flags = new DebugFlags(new SharedArrayBuffer(32));
  assert.equal(DEBUG_FLAGS.SHOW_WORLD_3D, 19);
  assert.equal(DEBUG_FLAG_KEYS.world3d, 19);
  assert.equal(flags.getWorld3dLayers(), 0);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_WORLD_3D), false);

  flags.showWorld3d(['volumes', 'solids']);
  flags.setSelectedEntity(0x01020304);
  assert.equal(flags.getWorld3dLayers(), WORLD_3D_LAYERS.volumes | WORLD_3D_LAYERS.solids);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_WORLD_3D), true, 'any layer counts as on');
  assert.equal(flags.getSelectedEntity(), 0x01020304);
  assert.equal(new Uint8Array(flags.flags.buffer)[20], 0x04, 'the Int32 still starts at byte 20');

  flags.disableAll();
  assert.equal(flags.getWorld3dLayers(), 0);
  assert.equal(flags.getSelectedEntity(), -1);
});

test('a world3d value is every layer, none, a mask, a name or a list of names', () => {
  assert.equal(world3dMask(true), WORLD_3D_ALL);
  assert.equal(world3dMask(false), 0);
  assert.equal(world3dMask(undefined), 0);
  assert.equal(world3dMask(0), 0);
  assert.equal(world3dMask(5), 5);
  assert.equal(world3dMask(0xffff), WORLD_3D_ALL, 'bits that name no layer are dropped');
  assert.equal(world3dMask('cards'), WORLD_3D_LAYERS.cards);
  assert.equal(world3dMask(['lights', 'cards']), WORLD_3D_LAYERS.lights | WORLD_3D_LAYERS.cards);
  assert.throws(() => world3dMask('orbit'), /no layer "orbit"/);

  const bits = Object.values(WORLD_3D_LAYERS);
  assert.equal(bits.reduce((a, b) => a | b, 0), WORLD_3D_ALL);
  assert.equal(new Set(bits).size, bits.length, 'one bit a layer');
});

test('enable({ world3d }) and setFlag take a layer mask; getState says whether any layer is on', () => {
  const flags = new DebugFlags(new SharedArrayBuffer(32));
  flags.enable({ world3d: ['cards', 'lights'] });
  assert.equal(flags.getWorld3dLayers(), WORLD_3D_LAYERS.cards | WORLD_3D_LAYERS.lights);
  assert.equal(flags.getState().world3d, true);
  flags.enable({ world3d: true });
  assert.equal(flags.getWorld3dLayers(), WORLD_3D_ALL);
  flags.setFlag(DEBUG_FLAGS.SHOW_WORLD_3D, false);
  assert.equal(flags.getWorld3dLayers(), 0);
  assert.equal(flags.getState().world3d, false);
  flags.enable({ colliders: true });
  assert.equal(flags.getWorld3dLayers(), 0, 'another key leaves the byte alone');
});

test('enable() forwards debugDraws, joints, lights, and activeOnly', () => {
  const debugBuffer = new SharedArrayBuffer(32);
  const flags = new DebugFlags(debugBuffer);

  flags.enable({
    debugDraws: true,
    joints: true,
    lights: true,
    activeOnly: true,
  });

  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_DEBUG_DRAWS), true);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_JOINTS), true);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_LIGHTS), true);
  assert.equal(flags.isEnabled(DEBUG_FLAGS.SHOW_ACTIVE_ONLY), true);
});

test('getInspectorPropertyNames lists RigidBody HEAP extras when bound', () => {
  const names = getInspectorPropertyNames(RigidBody);
  assert.ok(names.includes('mass'));
  assert.ok(!names.includes('active'));

  const n = 2;
  RigidBody.vx = new Float32Array(n);
  RigidBody.vy = new Float32Array(n);
  RigidBody.angularVelocity = new Float32Array(n);
  RigidBody.sleeping = new Uint8Array(n);
  try {
    const withHeap = getInspectorPropertyNames(RigidBody);
    assert.ok(withHeap.includes('vx'));
    assert.ok(withHeap.includes('vy'));
    assert.ok(withHeap.includes('angularVelocity'));
    assert.ok(withHeap.includes('sleeping'));
  } finally {
    RigidBody.vx = null;
    RigidBody.vy = null;
    RigidBody.angularVelocity = null;
    RigidBody.sleeping = null;
  }
});

test('getInspectorPropertyNames lists Transform pose when bound', () => {
  const names = getInspectorPropertyNames(Transform);
  assert.ok(!names.includes('x'));
  assert.ok(!names.includes('active'));

  const payload = createWeedPosePayload(2);
  bindWeedPoseFields(payload);
  try {
    const withPose = getInspectorPropertyNames(Transform);
    assert.ok(withPose.includes('x'));
    assert.ok(withPose.includes('y'));
    assert.ok(withPose.includes('rotation'));
    assert.ok(withPose.includes('rotC'));
    assert.ok(withPose.includes('rotS'));
  } finally {
    Transform.clearArrays();
  }
});
