/**
 * The published pose and the previous one (W15): the wrapper's publish_pose and snapshot_previous_pose on real bodies, with
 * weedjsPost.js's block round them run as shipped and the despawn protocol of box2dBodySync.js on the same memory.
 * Every slot with a body gets its pose bit for bit, no other slot and nothing past a column changes, rotations go only where
 * Box2D stamped one (E-327), and a slot that changed life since the step's sync shows none (N-86).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { bindBodySyncBuffers, bumpBodyGeneration, markBodyDirty, BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';

// Five blocks of 64 slots and 23 more, so the last word is a part of one.
const N = 64 * 5 + 23;
const GUARD = 16;
const SENTINEL = -7;
const KINEMATIC = 2;
const CH = { x: 0, y: 1, rotC: 6, rotS: 7 };
const PUBLISHED = ['x', 'y', 'rotC', 'rotS'];

const shared = (n) => new SharedArrayBuffer(n * 4);
const bitsOf = (f) => new Int32Array(f.buffer, f.byteOffset, f.length);

/** weedjsPost.js's pose-publish block on `env`, as shipped. */
function loadBlock(env) {
  const src = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const s = src.indexOf('// pose-publish-start');
  const e = src.indexOf('// pose-publish-end');
  assert.ok(s >= 0 && e > s, 'the pose-publish block is missing in weedjsPost.js');
  // The publish's guard (maybePublishPose skips a publish while it says so), as shipped.
  const gs = src.indexOf('function posePublishBlocked()');
  const ge = src.indexOf('function notePosePublishStats()', gs);
  assert.ok(gs >= 0 && ge > gs, 'posePublishBlocked is missing in weedjsPost.js');
  return new Function(
    'env',
    `const { Module, views, aliasesHeap, poseGenEpoch, bodyDirtyWords, bodyGeneration, seenBodyGeneration, hasBody } = env;
    let poseSync = null, latencyI32 = null, poseStamp = 0;
    let poseBuffers = [null, null], rotationEpoch = null;
    const poseRotationSince = new Int32Array(2);
    let poseFrame = 0, seenPoseGenEpoch = 0;
    ${src.slice(s, e)}
    ${src.slice(gs, ge)}
    return { bindRotationEpoch, bindPosePublish, snapshotPrevPose, publishPose, posePublishBlocked };`,
  )(env);
}

/** A world whose bodies sit in the slots `isBody` picks, every third one turning, all moving. */
function makeWorld(isBody, { duringPublish = () => {} } = {}) {
  const { memory, fn } = instantiateBox2dWasm(['malloc', 'publish_pose', 'snapshot_previous_pose']);
  const worldId = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(N, 0));
  fn('world_enable_sleeping')(worldId, 0);
  const stateByte = fn('get_state_byte_offset')();
  const state = Object.fromEntries(Object.entries(CH).map(([k, c]) => [k, new Float32Array(memory.buffer, stateByte + c * N * 4, N)]));
  /** `count` columns of N floats with a guard on either side, all SENTINEL. */
  const columns = (count) => {
    const byte = fn('malloc')((count * N + 2 * GUARD) * 4);
    const whole = new Float32Array(memory.buffer, byte, count * N + 2 * GUARD).fill(SENTINEL);
    return { byte: byte + GUARD * 4, whole, column: (c) => new Float32Array(memory.buffer, byte + GUARD * 4 + c * N * 4, N) };
  };
  const out = [columns(4), columns(4)];
  const prev = columns(2);
  const sync = {
    bodyDirtyFlags: shared(N), bodyDirtyWords: shared((N + 31) >> 5), bodyGeneration: shared(N), bodyGenEpoch: shared(1),
    poseDataA: memory.buffer, poseDataB: memory.buffer, poseDataAByte: out[0].byte, poseDataBByte: out[1].byte, poseCapacity: N,
  };
  bindBodySyncBuffers(sync);
  const env = {
    Module: {
      HEAPF32: new Float32Array(memory.buffer),
      _get_body_capacity: fn('get_body_capacity'),
      _snapshot_previous_pose: fn('snapshot_previous_pose'),
      _publish_pose: (...args) => {
        fn('publish_pose')(...args);
        duringPublish();
      },
    },
    views: { ...state, px: prev.column(0), py: prev.column(1) },
    aliasesHeap: (buffer, heap) => buffer === heap,
    poseGenEpoch: new Int32Array(sync.bodyGenEpoch),
    bodyDirtyWords: new Int32Array(sync.bodyDirtyWords),
    bodyGeneration: new Int32Array(sync.bodyGeneration),
    seenBodyGeneration: new Int32Array(N),
    hasBody: new Uint8Array(N),
  };
  const glue = loadBlock(env);
  glue.bindRotationEpoch(memory.buffer, { rotationEpochByteOffset: fn('get_rotation_epoch_byte_offset')() });
  const poseSync = new Int32Array(shared(4));
  glue.bindPosePublish({ sync: poseSync.buffer, dataA: memory.buffer, dataB: memory.buffer, dataAByte: out[0].byte, dataBByte: out[1].byte, capacity: N });

  const w = { fn, state, out, prev, env, glue, poseSync };
  w.make = (i) => {
    const spin = i % 3 === 0 ? 2 + i * 0.01 : 0;
    assert.equal(fn('create_body')(worldId, KINEMATIC, i * 3, -i, i * 0.02, 0, 0, 1, 5 + i, -2, spin, 0, i), i);
    env.hasBody[i] = 1;
    env.seenBodyGeneration[i] = env.bodyGeneration[i];
  };
  w.destroy = (i) => {
    fn('destroy_body')(i);
    env.hasBody[i] = 0;
  };
  /** The step's sync of the marks, as syncBodies: the old body ends and, with `again`, the slot's new life gets its own. */
  w.sync = (again) => {
    for (let i = 0; i < N; i++) {
      if ((env.bodyDirtyWords[i >> 5] & (1 << (i & 31))) === 0) continue;
      if (env.hasBody[i] && env.seenBodyGeneration[i] !== env.bodyGeneration[i]) w.destroy(i);
      if (again && !env.hasBody[i]) w.make(i);
    }
    env.bodyDirtyWords.fill(0);
  };
  w.step = () => fn('step_world')(worldId, 1 / 60, 1);
  /** Publishes, and checks the buffer it wrote: `without`, slots whose rotation must read none. */
  w.publish = (label, without = []) => {
    glue.publishPose();
    const buf = out[(poseSync[0] - 1) & 1];
    PUBLISHED.forEach((name, c) => {
      const got = bitsOf(buf.column(c));
      const want = bitsOf(state[name]);
      for (let i = 0; i < N; i++) {
        if (without.includes(i)) {
          if (c > 1) assert.equal(buf.column(c)[i], 0, `${label}: ${name} of slot ${i}, whose body is an old life's`);
        } else if (env.hasBody[i]) {
          assert.equal(got[i], want[i], `${label}: ${name} of slot ${i}`);
        } else if (!w.lived.has(i)) {
          assert.equal(buf.column(c)[i], SENTINEL, `${label}: ${name} of empty slot ${i}`);
        }
      }
    });
    w.checkGuards(label);
  };
  w.checkGuards = (label) => {
    for (const { whole } of [...out, prev]) {
      for (let g = 0; g < GUARD; g++) {
        assert.equal(whole[g], SENTINEL, `${label}: ${GUARD - g} before a buffer`);
        assert.equal(whole[whole.length - 1 - g], SENTINEL, `${label}: ${GUARD - g} past a buffer`);
      }
    }
  };
  // Slots that ever held a body: what they hold afterwards is no reader's.
  w.lived = new Set();
  for (let i = 0; i < N; i++) if (isBody(i)) w.make(i);
  for (let i = 0; i < N; i++) if (isBody(i)) w.lived.add(i);
  return w;
}

const PATTERNS = {
  'every slot': () => true,
  'a pool\'s first five of every eight': (i) => i % 8 < 5,
  'scattered, with empty and full blocks': (i) => (i >= 128 && i < 192) || (i >= 256 && (i * 7) % 11 < 5),
  'one body, in the last slot': (i) => i === N - 1,
};

for (const [name, isBody] of Object.entries(PATTERNS)) {
  test(`publish and previous pose, ${name}: every body's bits, nothing else`, () => {
    const w = makeWorld(isBody);
    for (let f = 0; f < 6; f++) {
      const before = { x: w.state.x.slice(), y: w.state.y.slice() };
      w.glue.snapshotPrevPose();
      w.step();
      w.publish(`frame ${f}`);
      for (let i = 0; i < N; i++) {
        assert.equal(w.env.views.px[i], isBody(i) ? before.x[i] : SENTINEL, `frame ${f}: px of slot ${i}`);
        assert.equal(w.env.views.py[i], isBody(i) ? before.y[i] : SENTINEL, `frame ${f}: py of slot ${i}`);
      }
    }
    assert.equal(w.poseSync[0], 6);
  });
}

test('a body made or destroyed enters or leaves the walk', () => {
  const w = makeWorld((i) => i % 2 === 0);
  w.step();
  w.publish('before');
  w.destroy(40);
  w.lived.add(41);
  w.make(41);
  w.step();
  w.publish('B');
  w.step();
  w.publish('A');
  const held = w.out[1].column(0)[40];
  w.state.x[40] = 12345;
  w.publish('B again');
  assert.equal(w.out[1].column(0)[40], held, 'slot 40 is no longer read');
});

test('E-327: a turn reaches both buffers, each when it is next published, and a block nobody stamped is left alone', () => {
  const w = makeWorld((i) => i % 3 !== 0); // none of them spins
  w.publish('first A');
  w.publish('first B');
  w.fn('body_set_transform')(70, 1, 2, 0, 1);
  w.publish('turned A');
  w.fn('body_set_transform')(200, 3, 4, 0, -1);
  w.publish('turned B');
  w.publish('A again');
  // Written behind Box2D's back: no export, no stamp.
  const before = w.out[1].column(2)[10];
  w.state.rotC[10] = 0.125;
  w.state.x[10] = 99;
  w.glue.publishPose();
  assert.equal(w.out[1].column(2)[10], before);
  assert.equal(w.out[1].column(0)[10], 99);
});

test('N-86: a slot despawned since the sync shows no rotation in either buffer until its new body is there', () => {
  const w = makeWorld(() => true);
  w.publish('A');
  w.publish('B');
  bumpBodyGeneration(12);
  bumpBodyGeneration(130);
  bumpBodyGeneration(N - 1);
  w.step(); // every block holds a body that turns, so every rotation is copied
  w.publish('A, three old lives', [12, 130, N - 1]);
  w.publish('B, three old lives', [12, 130, N - 1]);
  w.sync(true);
  w.publish('A, their new bodies');
  w.publish('B, their new bodies');
});

test('N-86: a slot that changes life while the publish copies keeps its invalidation', () => {
  let respawn = -1;
  const w = makeWorld(() => true, { duringPublish: () => respawn >= 0 && bumpWhileCopied() });
  /** The copy read the epoch before and wrote the old body's rotation after: what a bump half way leaves. */
  function bumpWhileCopied() {
    bumpBodyGeneration(respawn);
    const buf = w.out[w.poseSync[0] & 1];
    buf.column(2)[respawn] = w.state.rotC[respawn];
    buf.column(3)[respawn] = w.state.rotS[respawn];
    respawn = -1;
  }
  w.publish('A');
  respawn = 77;
  w.publish('B, 77 respawned', [77]);
  w.publish('A, 77 respawned', [77]);
  w.sync(true);
  w.publish('B, its new body');
});

test('a slot marked for something else, its body the same, is published', () => {
  const w = makeWorld(() => true);
  markBodyDirty(20, BODY_DIRTY.FRICTION);
  bumpBodyGeneration(21);
  w.publish('A', [21]);
});

test('pose buffers outside the memory of Box2D, or of another size, are refused', () => {
  const w = makeWorld((i) => i < 4);
  const pose = { sync: shared(4), dataA: shared(N * 4), dataB: shared(N * 4), dataAByte: 0, dataBByte: 0, capacity: N };
  assert.throws(() => w.glue.bindPosePublish(pose), /not in the memory of Box2D/);
  const inside = { ...pose, dataA: w.state.x.buffer, dataB: w.state.x.buffer, dataAByte: w.out[0].byte, dataBByte: w.out[1].byte };
  assert.throws(() => w.glue.bindPosePublish({ ...inside, capacity: N - 1 }), /a slot a body/);
  w.glue.bindPosePublish(inside);
});

// Fable's review (2026-12-16): the guard holds only the newest pose: physics publishes once the reader has latched the
// newest, into the other slot, which is the one the reader latched as its previous (abstractWorker.js _latchPose:
// pre-render's interpolation reads it; Pixi pins the slot of the queue frame it draws). With E-198's chain the reader's
// frame ended before physics's next publish; with no waits (R-2869) a reader's frame can span it. This pins down that
// the previous slot is rewritten while the reader holds it, so a change to the slots shows here.
test('the guard holds only the newest pose: the slot a reader latched as its previous is the next one physics writes', () => {
  const w = makeWorld((i) => i < 8);
  const latch = () => {
    const ready = w.poseSync[0];
    Atomics.store(w.poseSync, 1, ready); // pre-render's _latchPose(true)
    return { cur: w.out[(ready - 1) & 1].column(0), prev: w.out[ready & 1].column(0) };
  };
  w.step();
  assert.equal(w.glue.posePublishBlocked(), false);
  w.publish('1');
  latch();
  w.step();
  assert.equal(w.glue.posePublishBlocked(), false, 'the reader took the newest: physics may publish');
  w.publish('2');
  const held = latch();
  const prevBefore = held.prev.slice(0, 8);
  const curBefore = held.cur.slice(0, 8);
  // The reader's frame goes on with pose 2 and its previous, pose 1; physics steps and publishes 3 meanwhile.
  w.step();
  assert.equal(w.glue.posePublishBlocked(), false, 'nothing holds the previous slot');
  w.publish('3');
  assert.deepEqual(Array.from(held.cur.slice(0, 8)), Array.from(curBefore), 'the newest slot the reader holds stays');
  assert.notDeepEqual(Array.from(held.prev.slice(0, 8)), Array.from(prevBefore), 'its previous slot now holds pose 3');
  w.step();
  assert.equal(w.glue.posePublishBlocked(), true, 'pose 3 not latched yet: the next publish waits');
});
