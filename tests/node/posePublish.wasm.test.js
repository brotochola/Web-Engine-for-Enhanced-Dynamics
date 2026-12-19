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
import { POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, poseSlotOf, poseStampWord } from '../../src/util/poseSlots.js';
import { bindLatencyStamp } from '../../src/util/latencyStamp.js';

// Five blocks of 64 slots and 23 more, so the last word is a part of one.
const N = 64 * 5 + 23;
const GUARD = 16;
const SENTINEL = -7;
const KINEMATIC = 2;
const CH = { x: 0, y: 1, rotC: 6, rotS: 7 };
const PUBLISHED = ['x', 'y', 'rotC', 'rotS'];

const shared = (n) => new SharedArrayBuffer(n * 4);
const bitsOf = (f) => new Int32Array(f.buffer, f.byteOffset, f.length);
/** The ring's slots by letter: A, B, … */
const RING = Array.from({ length: POSE_SLOTS }, (_, s) => String.fromCharCode(65 + s));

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
  // What weedjsPost.js imports for it: poseSlots.js's ring and words, latencyStamp.js's binder.
  return new Function(
    'env',
    'POSE_SYNC',
    'poseStampWord',
    'bindLatencyStamp',
    `const { Module, views, aliasesHeap, poseGenEpoch, bodyDirtyWords, bodyGeneration, seenBodyGeneration, hasBody } = env;
    let poseSync = null, latencyI32 = null, poseStamp = 0, poseFrameTime = 0;
    const POSE_SLOTS = ${POSE_SLOTS};
    let poseBuffers = new Array(POSE_SLOTS).fill(null), rotationEpoch = null;
    const poseRotationSince = new Int32Array(POSE_SLOTS);
    let poseFrame = 0, seenPoseGenEpoch = 0;
    ${src.slice(s, e)}
    ${src.slice(gs, ge)}
    return { bindRotationEpoch, bindPosePublish, snapshotPrevPose, publishPose, posePublishBlocked };`,
  )(env, POSE_SYNC, poseStampWord, bindLatencyStamp);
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
  // The pose ring's slots (src/util/poseSlots.js).
  const out = RING.map(() => columns(4));
  const heaps = out.map(() => memory.buffer);
  const bytes = out.map((o) => o.byte);
  const prev = columns(2);
  const sync = {
    bodyDirtyFlags: shared(N), bodyDirtyWords: shared((N + 31) >> 5), bodyGeneration: shared(N), bodyGenEpoch: shared(1),
    poseData: heaps, poseDataByte: bytes, poseCapacity: N,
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
  const poseSync = new Int32Array(new SharedArrayBuffer(POSE_SYNC_BYTES));
  glue.bindPosePublish({ sync: poseSync.buffer, data: heaps, dataByte: bytes, capacity: N });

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
    const buf = out[poseSlotOf(poseSync[0])];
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
  w.publish('slot 1');
  for (let k = 2; k <= POSE_SLOTS; k++) {
    w.step();
    w.publish(`slot ${k % POSE_SLOTS}`);
  }
  const held = w.out[1].column(0)[40];
  w.state.x[40] = 12345;
  w.publish('slot 1 again');
  assert.equal(w.out[1].column(0)[40], held, 'slot 40 is no longer read');
});

test('E-327: a turn reaches every slot of the ring, each when it is next published, and a block nobody stamped is left alone', () => {
  const w = makeWorld((i) => i % 3 !== 0); // none of them spins
  for (const slot of RING) w.publish(`first ${slot}`);
  w.fn('body_set_transform')(70, 1, 2, 0, 1);
  w.publish('turned A');
  w.fn('body_set_transform')(200, 3, 4, 0, -1);
  w.publish('turned B');
  for (const slot of RING.slice(2)) w.publish(slot);
  w.publish('A again');
  // Written behind Box2D's back (logic's setters write these columns before their command): no export, no stamp, and
  // N-712: not published either. The pose published is the one Box2D exported, the body's.
  const before = w.out[1].column(2)[10];
  const x = w.out[1].column(0)[10];
  w.state.rotC[10] = 0.125;
  w.state.x[10] = 99;
  w.glue.publishPose();
  assert.equal(w.out[1].column(2)[10], before);
  assert.equal(w.out[1].column(0)[10], x);
});

test('N-86: a slot despawned since the sync shows no rotation in any slot of the ring until its new body is there', () => {
  const w = makeWorld(() => true);
  const ring = RING;
  for (const slot of ring) w.publish(slot);
  bumpBodyGeneration(12);
  bumpBodyGeneration(130);
  bumpBodyGeneration(N - 1);
  w.step(); // every block holds a body that turns, so every rotation is copied
  for (const slot of ring) w.publish(`${slot}, three old lives`, [12, 130, N - 1]);
  w.sync(true);
  for (const slot of ring) w.publish(`${slot}, their new bodies`);
});

test('N-86: a slot that changes life while the publish copies keeps its invalidation', () => {
  let respawn = -1;
  const w = makeWorld(() => true, { duringPublish: () => respawn >= 0 && bumpWhileCopied() });
  /** The copy read the epoch before and wrote the old body's rotation after: what a bump half way leaves. */
  function bumpWhileCopied() {
    bumpBodyGeneration(respawn);
    const buf = w.out[poseSlotOf(w.poseSync[0] + 1)];
    buf.column(2)[respawn] = w.state.rotC[respawn];
    buf.column(3)[respawn] = w.state.rotS[respawn];
    respawn = -1;
  }
  w.publish('A');
  respawn = 77;
  for (const slot of [...RING.slice(1), 'A']) w.publish(`${slot}, 77 respawned`, [77]);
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
  const pose = {
    sync: new SharedArrayBuffer(POSE_SYNC_BYTES), data: RING.map(() => shared(N * 4)), dataByte: RING.map(() => 0), capacity: N,
  };
  assert.throws(() => w.glue.bindPosePublish(pose), /not in the memory of Box2D/);
  const inside = { ...pose, data: w.out.map(() => w.state.x.buffer), dataByte: w.out.map((o) => o.byte) };
  assert.throws(() => w.glue.bindPosePublish({ ...inside, capacity: N - 1 }), /a slot a body/);
  w.glue.bindPosePublish(inside);
});

// R-2877 (Fable's review): with two slots the guard held only the newest pose, and the next publish went into the slot a
// reader had latched as its previous (pre-render's interpolation) or the renderer drew from. The ring (src/util/poseSlots.js)
// keeps pre-render's two frames and the renderer's two (RENDERER_HELD, its queue frame's and the one before) for as long
// as they hold them, the renderer's up to POSE_SLOTS - 2 frames behind the newest (four slots blocked it at two: R-2882).
// N-701: pre-render takes the frame of the vsync before (pickPoseFrame), so physics publishes past the one it took, up to
// the slot of the older of its two.
test('the ring keeps every frame a reader holds: pre-render\'s taken and previous, the renderer\'s and the one before it', () => {
  const w = makeWorld((i) => i < 8);
  const column = (f) => w.out[poseSlotOf(f)].column(0);
  const snap = (f) => Array.from(column(f).slice(0, 8));
  const take = (f) => Atomics.store(w.poseSync, POSE_SYNC.CONSUMED, f); // pre-render's _latchPose(true, its pick)
  const draw = (f) => Atomics.store(w.poseSync, POSE_SYNC.RENDERER_HELD, f); // Pixi: the frame its queue frame carries
  const publish = (label) => {
    w.step();
    assert.equal(w.glue.posePublishBlocked(), false, `${label}: not blocked`);
    w.publish(label);
  };
  publish('1');
  take(1);
  publish('2');
  take(2);
  draw(2); // the renderer draws frame 2 (and 1); pre-render holds 2 and 1
  // Pre-render stays on frame 2 (each of its frames took the vsync before's, and physics ran ahead) while physics publishes
  // up to the ring's last slot.
  for (let f = 3; f <= POSE_SLOTS; f++) publish(`${f}, pre-render and the renderer ${f - 2} frames behind`);
  const kept = new Map(RING.map((_, s) => [s + 1, snap(s + 1)]));
  w.step();
  assert.equal(w.glue.posePublishBlocked(), true, `frame ${POSE_SLOTS + 1} would go into frame 1's slot, which both still hold`);
  draw(3); // the renderer's next queue frame carries frame 3 (and 2)
  assert.equal(w.glue.posePublishBlocked(), true, 'pre-render still holds frame 1, the one before the 2 it took');
  take(3); // pre-render holds 3 and 2
  for (const [f, xs] of kept) assert.deepEqual(snap(f), xs, `frame ${f} as published`);
  assert.equal(w.glue.posePublishBlocked(), false, 'frame 1 is nobody\'s now');
  w.publish(`${POSE_SLOTS + 1}, into frame 1's slot`);
  for (const [f, xs] of kept) if (f > 1) assert.deepEqual(snap(f), xs, `frame ${f} still as published`);
});
