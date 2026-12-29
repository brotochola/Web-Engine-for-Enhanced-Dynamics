/**
 * The published pose and the previous one (W15), on the physics worker as shipped (physicsWorkerBodies.mjs: physicsHost.js
 * and weedjsPost.js on the shipped Box2D WASM) with the scene's pose ring in Box2D's memory, each slot of it with a guard
 * either side, and the despawn protocol of box2dBodySync.js on the same memory. Each step snapshots the previous pose
 * (snapshot_previous_pose), steps and publishes (publish_pose) into the ring slot no reader holds. Every slot with a body
 * gets its pose bit for bit, no other slot and nothing past a column changes, rotations go only where Box2D stamped one
 * (E-327), and a slot that changed life since the step's sync shows none (N-86). A logic worker's write that lands inside
 * a step (a despawn, a column written behind Box2D's back) runs right after the Box2D call it follows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { bumpBodyGeneration, markBodyDirty, BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';
import { enqueueSetTransform } from '../../src/box2d/box2dCommandRing.js';
import { POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, poseSlotOf } from '../../src/util/poseSlots.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

// Five blocks of 64 slots and 23 more, so the last word is a part of one.
const N = 64 * 5 + 23;
const GUARD = 16;
const SENTINEL = -7;
const PUBLISHED = ['x', 'y', 'rotC', 'rotS'];

const bitsOf = (f) => new Int32Array(f.buffer, f.byteOffset, f.length);
/** The ring's slots by letter: A, B, … */
const RING = Array.from({ length: POSE_SLOTS }, (_, s) => String.fromCharCode(65 + s));

/**
 * The first angle from `angle` on whose cosine and sine, as floats, are a unit to the bit: Box2D normalises the rotation
 * a body is made at, and keeps the bits of these (the columns stay as logic wrote them, N-747).
 */
function unitAngle(angle) {
  const f = Math.fround;
  const length = (c, s) => f(Math.sqrt(f(f(c * c) + f(s * s))));
  let a = angle;
  while (length(f(Math.cos(a)), f(Math.sin(a))) !== 1) a += 1e-4;
  return a;
}

/** Entity i's body: kinematic, no shape, at (3i, -i) turned about `at`, moving at (5 + i, -2); every third one turning. */
const body = (i, at = i * 0.02) => (e) => {
  const angle = unitAngle(at);
  RigidBody.active[e] = 1;
  RigidBody.static[e] = 0;
  RigidBody.kinematic[e] = 1;
  RigidBody.vx[e] = 5 + i;
  RigidBody.vy[e] = -2;
  RigidBody.angularVelocity[e] = i % 3 === 0 ? 2 + i * 0.01 : 0;
  Transform.x[e] = i * 3;
  Transform.y[e] = -i;
  Transform.rotation[e] = angle;
  Transform.rotC[e] = Math.cos(angle);
  Transform.rotS[e] = Math.sin(angle);
};

/**
 * The worker with N entities, no gravity, sleeping off, the pose ring (`pose`: overrides of what the init hands it), and
 * a body in each slot `isBody` picks, made by the first step, turned `angleOf(i)`. `w.after(name, fn)` runs fn once, right after the step's
 * next call of that Box2D function (step_world, publish_pose).
 */
function makeWorld(isBody, { pose = {}, angleOf = (i) => i * 0.02 } = {}) {
  const out = [];
  let ring = null;
  const after = new Map();
  const runAfter = (name) => {
    const fn = after.get(name);
    if (!fn) return;
    after.delete(name);
    fn();
  };
  const options = {
    physics: { gravity: { x: 0, y: 0 }, sleeping: false },
    buffers: { bodyGenEpoch: new SharedArrayBuffer(4) },
  };
  const w = bootPhysicsBodies(N, options, (worker) => {
    const { memory } = worker;
    const malloc = worker.fn('malloc');
    /** `count` columns of N floats with a guard on either side, all SENTINEL. */
    const columns = (count) => {
      const byte = malloc((count * N + 2 * GUARD) * 4);
      const whole = new Float32Array(memory.buffer, byte, count * N + 2 * GUARD).fill(SENTINEL);
      return { byte: byte + GUARD * 4, whole, column: (c) => new Float32Array(memory.buffer, byte + GUARD * 4 + c * N * 4, N) };
    };
    for (let s = 0; s < POSE_SLOTS; s++) out.push(columns(4));
    ring = {
      sync: new SharedArrayBuffer(POSE_SYNC_BYTES),
      data: out.map(() => memory.buffer),
      dataByte: out.map((o) => o.byte),
      capacity: N,
      ...pose,
    };
    options.posePublish = ring;
    // The step's calls of the two, each followed by what a test lands right after it.
    const Module = worker.context.Module;
    const publish = Module._publish_pose;
    Module._publish_pose = (...args) => {
      publish(...args);
      runAfter('publish_pose');
    };
    const cwrap = Module.cwrap;
    Module.cwrap = (name, ...types) => {
      const f = cwrap(name, ...types);
      if (name !== 'step_world') return f;
      return (...args) => {
        const result = f(...args);
        runAfter('step_world');
        return result;
      };
    };
  });
  // The previous pose of a slot with no body is no reader's: SENTINEL shows the snapshot never writes one.
  RigidBody.px.fill(SENTINEL);
  RigidBody.py.fill(SENTINEL);
  for (let i = 0; i < N; i++) if (isBody(i)) w.spawn(i, body(i, angleOf(i)));
  const poseSync = new Int32Array(ring.sync);
  // Slots that ever held a body: what they hold afterwards is no reader's.
  const lived = new Set();
  for (let i = 0; i < N; i++) if (isBody(i)) lived.add(i);
  /** The worker has a body in slot i: a live entity with one, made by a step. */
  const hasBody = (i) => Transform.active[i] === 1 && RigidBody.active[i] === 1;

  const world = {
    ...w,
    out,
    poseSync,
    lived,
    after(name, fn) {
      after.set(name, fn);
    },
    /** Pre-render takes the newest frame (its _latchPose(true)). */
    take: () => Atomics.store(poseSync, POSE_SYNC.CONSUMED, poseSync[POSE_SYNC.READY]),
    /** A step; with `publishes`, the frame it publishes (pre-render took the last one), else none. */
    frame(publishes = true) {
      const ready = poseSync[POSE_SYNC.READY];
      w.step();
      assert.deepEqual([...after.keys()], [], 'what was to land in the step ran');
      assert.equal(poseSync[POSE_SYNC.READY], ready + (publishes ? 1 : 0), publishes ? 'a frame published' : 'no frame published');
    },
    /** Takes the newest frame, steps, and checks the buffer it published: `without`, slots whose rotation must read none. */
    publish(label, without = []) {
      world.take();
      world.frame();
      world.check(label, without);
    },
    check(label, without = []) {
      const buf = out[poseSlotOf(poseSync[POSE_SYNC.READY])];
      const state = { x: Transform.x, y: Transform.y, rotC: Transform.rotC, rotS: Transform.rotS };
      PUBLISHED.forEach((name, c) => {
        const got = bitsOf(buf.column(c));
        const want = bitsOf(state[name]);
        for (let i = 0; i < N; i++) {
          if (without.includes(i)) {
            if (c > 1) assert.equal(buf.column(c)[i], 0, `${label}: ${name} of slot ${i}, whose body is an old life's`);
          } else if (hasBody(i)) {
            assert.equal(got[i], want[i], `${label}: ${name} of slot ${i}`);
          } else if (!lived.has(i)) {
            assert.equal(buf.column(c)[i], SENTINEL, `${label}: ${name} of empty slot ${i}`);
          }
        }
      });
      for (const { whole } of out) {
        for (let g = 0; g < GUARD; g++) {
          assert.equal(whole[g], SENTINEL, `${label}: ${GUARD - g} before a buffer`);
          assert.equal(whole[whole.length - 1 - g], SENTINEL, `${label}: ${GUARD - g} past a buffer`);
        }
      }
    },
    /** A despawn as a scene's: the entity off, its generation moved and its slot marked. */
    despawn(i) {
      Transform.active[i] = 0;
      RigidBody.active[i] = 0;
      bumpBodyGeneration(i);
    },
  };
  return world;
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
    let last = N - 1;
    while (!isBody(last)) last--;
    try {
      w.publish('the bodies made');
      for (let f = 1; f <= POSE_SLOTS; f++) {
        const before = { x: Transform.x.slice(), y: Transform.y.slice() };
        w.publish(`frame ${f}`);
        for (let i = 0; i < N; i++) {
          assert.equal(RigidBody.px[i], isBody(i) ? before.x[i] : SENTINEL, `frame ${f}: px of slot ${i}`);
          assert.equal(RigidBody.py[i], isBody(i) ? before.y[i] : SENTINEL, `frame ${f}: py of slot ${i}`);
        }
        assert.notEqual(Transform.x[last], before.x[last], 'the bodies move');
      }
      assert.equal(w.poseSync[POSE_SYNC.READY], POSE_SLOTS + 1);
    } finally {
      w.release();
    }
  });
}

test('a body made or destroyed enters or leaves the walk', () => {
  const w = makeWorld((i) => i % 2 === 0);
  try {
    w.publish('the bodies made');
    w.publish('before');
    w.despawn(40);
    w.lived.add(41);
    w.spawn(41, body(41));
    w.publish('slot C');
    for (let k = 3; k < POSE_SLOTS + 1; k++) w.publish(`slot ${RING[k % POSE_SLOTS]}`);
    // Slot B again: 'before' wrote 40's pose there, and the walk no longer reads it.
    const b = w.out[1].column(0);
    const held = b[40];
    assert.notEqual(held, SENTINEL);
    w.after('step_world', () => {
      Transform.x[40] = 12345;
    });
    w.publish('slot B again');
    assert.equal(poseSlotOf(w.poseSync[POSE_SYNC.READY]), 1, 'slot B');
    assert.equal(b[40], held, 'slot 40 is no longer read');
    assert.equal(b[41], Transform.x[41], "41's new body is");
  } finally {
    w.release();
  }
});

test('E-327: a turn reaches every slot of the ring, each when it is next published, and a block nobody stamped is left alone', () => {
  // None of them turns, and none is turned: a step leaves its rotation as it is, to the bit (Box2D's step normalises a
  // rotation it integrates, which can move a turned one by an ulp and stamp its block).
  const w = makeWorld((i) => i % 3 !== 0, { angleOf: () => 0 });
  try {
    for (const slot of RING) w.publish(`first ${slot}`);
    // logic's setRotation on 70, then 200: the columns, then a command, whose export Box2D stamps (N-712: the
    // command's teleport leaves the columns as logic wrote them).
    const turn = (i, c, s) => {
      Transform.rotC[i] = c;
      Transform.rotS[i] = s;
      assert.ok(enqueueSetTransform(i, NaN, NaN, c, s));
    };
    turn(70, 0, 1);
    w.publish('turned A');
    assert.deepEqual([Transform.rotC[70], Transform.rotS[70]], [0, 1]);
    turn(200, 0, -1);
    w.publish('turned B');
    for (const slot of RING.slice(2)) w.publish(slot);
    w.publish('A again');
    // Written behind Box2D's back, after its step (logic's setters write these columns before their command): no export,
    // no stamp, and N-712: not published either. The pose published is the one Box2D exported, the body's.
    const b = w.out[1];
    const before = b.column(2)[10];
    let x = NaN;
    w.after('step_world', () => {
      x = Transform.x[10];
      Transform.rotC[10] = 0.125;
      Transform.x[10] = 99;
    });
    w.take();
    w.frame();
    assert.equal(poseSlotOf(w.poseSync[POSE_SYNC.READY]), 1, 'slot B');
    assert.equal(b.column(2)[10], before);
    assert.equal(b.column(0)[10], x);
  } finally {
    w.release();
  }
});

test('N-86: a slot despawned since the sync shows no rotation until its new body is there, then in every slot of the ring', () => {
  const w = makeWorld(() => true);
  try {
    for (const slot of RING) w.publish(slot);
    // Three entities end and start again while the world steps: after the step's sync, before its publish.
    const respawned = [12, 130, N - 1];
    w.after('step_world', () => {
      for (const i of respawned) bumpBodyGeneration(i);
    });
    w.publish('A, three old lives', respawned); // every block holds a body that turns, so every rotation is copied
    // The next step's sync ends the old bodies and makes the new ones, whose creation stamps their blocks.
    for (const slot of [...RING.slice(1), 'A']) w.publish(`${slot}, their new bodies`);
  } finally {
    w.release();
  }
});

test('N-86: a slot that changes life while the publish copies keeps its invalidation', () => {
  const w = makeWorld(() => true);
  try {
    w.publish('A');
    // The copy read the epoch before and wrote the old body's rotation after: what a respawn half way leaves.
    w.after('publish_pose', () => {
      bumpBodyGeneration(77);
      const buf = w.out[poseSlotOf(w.poseSync[POSE_SYNC.READY] + 1)];
      buf.column(2)[77] = Transform.rotC[77];
      buf.column(3)[77] = Transform.rotS[77];
    });
    w.publish('B, 77 respawned', [77]);
    w.publish('C, its new body');
  } finally {
    w.release();
  }
});

test('a slot marked for something else, its body the same, is published', () => {
  const w = makeWorld(() => true);
  try {
    w.publish('the bodies made');
    w.after('step_world', () => {
      markBodyDirty(20, BODY_DIRTY.FRICTION);
      bumpBodyGeneration(21);
    });
    w.publish('B', [21]);
  } finally {
    w.release();
  }
});

test('pose buffers outside the memory of Box2D, or of another size, are refused', () => {
  const outside = { data: RING.map(() => new SharedArrayBuffer(N * 16)), dataByte: RING.map(() => 0) };
  assert.throws(() => makeWorld((i) => i < 4, { pose: outside }), /not in the memory of Box2D/);
  assert.throws(() => makeWorld((i) => i < 4, { pose: { capacity: N - 1 } }), /a slot a body/);
  makeWorld((i) => i < 4).release();
});

// R-2877 (Fable's review): with two slots the guard held only the newest pose, and the next publish went into the slot a
// reader had latched as its previous (pre-render's interpolation) or the renderer drew from. The ring (src/util/poseSlots.js)
// keeps pre-render's two frames and the renderer's two (RENDERER_HELD, its queue frame's and the one before) for as long
// as they hold them, the renderer's up to POSE_SLOTS - 2 frames behind the newest (four slots blocked it at two: R-2882).
// N-701: pre-render takes the frame of the vsync before (poseSlots.js pickFrameByTime), so physics publishes past the one it took, up to
// the slot of the older of its two.
test('the ring keeps every frame a reader holds: pre-render\'s taken and previous, the renderer\'s and the one before it', () => {
  const w = makeWorld((i) => i < 8);
  try {
    const snap = (f) => Array.from(w.out[poseSlotOf(f)].column(0).slice(0, 8));
    const take = (f) => Atomics.store(w.poseSync, POSE_SYNC.CONSUMED, f); // pre-render's _latchPose(true, its pick)
    const draw = (f) => Atomics.store(w.poseSync, POSE_SYNC.RENDERER_HELD, f); // Pixi: the frame its queue frame carries
    w.frame(); // 1
    take(1);
    w.frame(); // 2
    take(2);
    draw(2); // the renderer draws frame 2 (and 1); pre-render holds 2 and 1
    // Pre-render stays on frame 2 (each of its frames took the vsync before's, and physics ran ahead) while physics
    // publishes up to the ring's last slot.
    for (let f = 3; f <= POSE_SLOTS; f++) w.frame();
    const kept = new Map(RING.map((_, s) => [s + 1, snap(s + 1)]));
    w.frame(false); // frame POSE_SLOTS + 1 would go into frame 1's slot, which both still hold
    draw(3); // the renderer's next queue frame carries frame 3 (and 2)
    w.frame(false); // pre-render still holds frame 1, the one before the 2 it took
    take(3); // pre-render holds 3 and 2
    for (const [f, xs] of kept) assert.deepEqual(snap(f), xs, `frame ${f} as published`);
    w.frame(); // into frame 1's slot, nobody's now
    for (const [f, xs] of kept) if (f > 1) assert.deepEqual(snap(f), xs, `frame ${f} still as published`);
    assert.notDeepEqual(snap(POSE_SLOTS + 1), kept.get(1), "frame 1's slot holds the newest frame now");
  } finally {
    w.release();
  }
});
