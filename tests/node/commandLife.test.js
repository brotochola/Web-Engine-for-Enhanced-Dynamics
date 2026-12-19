// What was asked of an entity's body (a velocity, an impulse, a kinematic target) waits in the command ring for the
// physics step. An entity that despawned meanwhile leaves its slot to the next one of its class, often at once (the
// free list gives back the last slot): that one's new body took the dead one's commands. A platform that despawned at
// the end of its way and spawned again at the start was driven to the end in one step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { STATE_CHANNEL_COUNT } from '../../src/box2d/box2dConstants.js';
import { bindCommandRing, createCommandRingSab, drainCommandRing, isCommandRingBound } from '../../src/box2d/box2dCommandRing.js';
import { teardownSceneSharedState } from '../../src/util/sceneSharedBuffers.js';

const N = 2;

/** weedjsPost's drainCommands as shipped, on this ring and handlers. */
function physicsDrain(commandSab, handlers) {
  const src = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const s = src.indexOf('  function drainCommands() {');
  const e = src.indexOf('\n  }\n', s);
  assert.ok(s >= 0 && e > s, 'drainCommands is missing in weedjsPost.js');
  return new Function('drainBox2dCommandRing', 'cmdI32', 'cmdF32', 'cmdHandlers', 'commandLives', `let commandLimit = 0; ${src.slice(s, e + 4)} return drainCommands;`)(
    drainCommandRing, new Int32Array(commandSab), new Float32Array(commandSab), handlers, Transform.life,
  );
}

test("a dead entity's velocity, impulse and kinematic target do not reach the next entity in its slot", async () => {
  class Lift extends GameObject {
    static components = [RigidBody, Collider];
    onSpawned() {
      this.isKinematic = true;
      RigidBody.applyImpulse(this.index, 7, 0);
    }
  }
  const { scene, logic } = await buildSaveWorld([{ class: Lift, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const commandSab = createCommandRingSab(64);
  logic.reportReady = () => {}; // this world has no page to load
  // As physics posts it: its pose channels and its command ring.
  logic.handleCustomMessage({
    msg: 'box2dReady',
    sab: new SharedArrayBuffer(N * STATE_CHANNEL_COUNT * 4),
    channelOffsets: Array.from({ length: STATE_CHANNEL_COUNT }, (_, k) => k * N),
    bodyCapacity: N,
    sleepingByteOffset: -1,
    commandSab,
  });
  let asked = [];
  const drainCommands = physicsDrain(commandSab, {
    setVelocity: (e, vx, vy) => asked.push(['velocity', e, vx, vy]),
    applyImpulse: (e, ix, iy) => asked.push(['impulse', e, ix, iy]),
    moveKinematic: (e, x, y) => asked.push(['target', e, x, y]),
  });
  const drain = () => {
    asked = [];
    drainCommands();
    return asked;
  };
  try {
    const first = GameObject._spawnAt(Lift, { x: 0, y: 0 }, -1, false);
    const lift = GameObject._instanceOf(Lift, first);
    lift.moveKinematicTo(500, 0);
    assert.deepEqual(drain(), [['impulse', first, 7, 0], ['target', first, 500, 0]], 'the living one is driven');

    // The end of the way: its last steps, then it goes and another starts, all before the next physics step.
    lift.setVelocity(30, 0);
    RigidBody.applyImpulse(first, 900, 0);
    lift.moveKinematicTo(510, 0);
    Lift.despawn(first);
    assert.equal(GameObject._spawnAt(Lift, { x: 0, y: 0 }, -1, false), first, 'the same slot');
    GameObject._instanceOf(Lift, first).moveKinematicTo(10, 0);
    // (Its start at rest is told too: the last one's body is still there.)
    assert.deepEqual(drain(), [['velocity', first, 0, 0], ['impulse', first, 7, 0], ['target', first, 10, 0]], "only the new one's own");

    teardownSceneSharedState(scene);
    assert.equal(isCommandRingBound(), false, "the scene's end lets go of the ring, and of Transform.life with it");
  } finally {
    bindCommandRing(null);
  }
});
