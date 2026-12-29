// DX-QUERYHOOK: the ring that carries Box2d.queryAABBNextFrame and the rest from a logic worker to physics and back.
// Two copies of box2dQueryRingCore.js stand for the two workers (each worker has its own copy of the module): each
// import under a query of its own is a module instance of its own.
import test from 'node:test';
import assert from 'node:assert/strict';

const COPIES = await Promise.all(
  Array.from({ length: 32 }, (_, k) => import(`../../src/box2d/box2dQueryRingCore.js?copy=${k}`)),
);
let copiesUsed = 0;

/** A fresh copy of the ring module, as a worker of its own has it. */
function loadRing() {
  assert.ok(copiesUsed < COPIES.length, 'out of ring module copies: import more');
  return COPIES[copiesUsed++];
}

function hitsFor(R) {
  const cap = R.queryRingHitCapacity();
  return { index: new Int32Array(cap), fraction: new Float32Array(cap), x: new Float32Array(cap), y: new Float32Array(cap) };
}

/**
 * A physics side whose answer to a request whose first float a = n is n hits: index 100 + k, fraction k / 10, x = b,
 * y = c. Its callback reads the floats from the ring, as weedjsPost.js does.
 */
function fakeAnswer(R) {
  const { i32, f32, hitCap } = R.views();
  return (kind, at, category, mask, hitBase, room) => {
    const a = f32[at + R.REQUEST_A];
    const b = f32[at + R.REQUEST_A + 1];
    const c = f32[at + R.REQUEST_A + 2];
    const n = Math.min(a | 0, room);
    for (let k = 0; k < n; k++) {
      i32[hitBase + k] = 100 + k;
      f32[hitBase + hitCap + k] = k / 10;
      f32[hitBase + 2 * hitCap + k] = b;
      f32[hitBase + 3 * hitCap + k] = c;
    }
    return n;
  };
}

function quietWarn(fn) {
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return warned;
}

test('no hook, no ring: capacity 0 makes no buffer and nothing binds', () => {
  const R = loadRing();
  assert.equal(R.queryRingBytes(2, 0), 0);
  assert.equal(R.createQueryRingSab(2, 0), null);
  R.bindQueryRingSab(null, 0);
  assert.equal(R.isQueryRingBound(), false);
  assert.equal(R.requestNextFrame(R.KIND_AABB, 1, 0, 1, 1, -1, 0, 0, 1, 1), false);
  assert.equal(R.hasAnswers(), false);
});

test('a frame of requests is answered in order, with its hits, the entity and its life', () => {
  const sab = loadRing().createQueryRingSab(2, 16);
  const logic = loadRing();
  const physics = loadRing();
  logic.bindQueryRingSab(sab, 1);
  physics.bindQueryRingSab(sab, -1);
  assert.equal(logic.isQueryRingBound(), true);
  assert.equal(physics.isQueryRingBound(), false);

  assert.equal(logic.requestNextFrame(logic.KIND_RAY_CLOSEST, 7, 3, 11, 1, -1, 2, 5.5, 6.5, 0), true);
  assert.equal(logic.requestNextFrame(logic.KIND_AABB, 8, 4, 12, 2, 0x0f, 0, 0, 0, 0), true);
  assert.equal(logic.requestNextFrame(logic.KIND_RAY_ALL, 9, 5, 13, 1, -1, 3, 1.25, 2.5, 0), true);
  assert.equal(physics.queryRingsPosted(), false, 'nothing posted before the frame ends');
  logic.postFrame(40);
  assert.equal(physics.queryRingsPosted(), true);

  const seen = [];
  const answer = fakeAnswer(physics);
  const filters = [];
  assert.equal(
    physics.serviceQueryRings((kind, at, category, mask, hitBase, room) => {
      filters.push([category, mask]);
      return answer(kind, at, category, mask, hitBase, room);
    }),
    3,
  );
  assert.deepEqual(filters, [[1, -1], [2, 0x0f], [1, -1]], 'filters reach physics as int32 (no heap number)');
  assert.equal(physics.queryRingsPosted(), false);
  assert.equal(logic.hasAnswers(), true);

  const hits = hitsFor(logic);
  const heard = logic.takeAnswers(hits, function (entity, life, requestId, count) {
    seen.push({
      self: this.tag,
      entity,
      life,
      requestId,
      count,
      index: Array.from(hits.index.subarray(0, count)),
      fraction: Array.from(hits.fraction.subarray(0, count)),
      x: Array.from(hits.x.subarray(0, count)),
    });
  }, { tag: 'logic' });
  assert.equal(heard, 3);
  assert.deepEqual(seen, [
    { self: 'logic', entity: 7, life: 3, requestId: 11, count: 2, index: [100, 101], fraction: [0, 0.10000000149011612], x: [5.5, 5.5] },
    { self: 'logic', entity: 8, life: 4, requestId: 12, count: 0, index: [], fraction: [], x: [] },
    { self: 'logic', entity: 9, life: 5, requestId: 13, count: 3, index: [100, 101, 102], fraction: [0, 0.10000000149011612, 0.20000000298023224], x: [1.25, 1.25, 1.25] },
  ]);
  assert.equal(logic.hasAnswers(), false, 'the bank is free again');
});

test('the other worker\'s ring is its own', () => {
  const sab = loadRing().createQueryRingSab(2, 4);
  const a = loadRing();
  const b = loadRing();
  const physics = loadRing();
  a.bindQueryRingSab(sab, 0);
  b.bindQueryRingSab(sab, 1);
  physics.bindQueryRingSab(sab, -1);
  a.requestNextFrame(a.KIND_AABB, 1, 0, 1, 1, -1, 1, 0, 0, 0);
  a.postFrame(1);
  physics.serviceQueryRings(fakeAnswer(physics));
  assert.equal(a.hasAnswers(), true);
  assert.equal(b.hasAnswers(), false);
});

test('a full frame and a ring physics has not served refuse, warning once each', () => {
  const sab = loadRing().createQueryRingSab(1, 2);
  const logic = loadRing();
  logic.bindQueryRingSab(sab, 0);
  const full = quietWarn(() => {
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 1, 1, -1, 0, 0, 0, 0), true);
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 2, 1, -1, 0, 0, 0, 0), true);
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 3, 1, -1, 0, 0, 0, 0), false);
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 4, 1, -1, 0, 0, 0, 0), false);
  });
  assert.equal(full.length, 1);
  assert.match(full[0], /physics\.queryRingCapacity/);
  logic.postFrame(1);
  // Two more frames posted and none served: every bank waits.
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 5, 1, -1, 0, 0, 0, 0);
  logic.postFrame(2);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 6, 1, -1, 0, 0, 0, 0);
  logic.postFrame(3);
  const behind = quietWarn(() => {
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 7, 1, -1, 0, 0, 0, 0), false);
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, 8, 1, -1, 0, 0, 0, 0), false);
  });
  assert.equal(behind.length, 1);
  assert.match(behind[0], /banks/);
});

test('answers of two frames are heard oldest first; a hook that throws still frees its bank', () => {
  const sab = loadRing().createQueryRingSab(1, 4);
  const logic = loadRing();
  const physics = loadRing();
  logic.bindQueryRingSab(sab, 0);
  physics.bindQueryRingSab(sab, -1);
  const answer = fakeAnswer(physics);
  // Frame 10 lands in bank 0, frame 11 in bank 1; free bank 0 first so frame 12 lands there, newer than bank 1's.
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 10, 1, -1, 1, 0, 0, 0);
  logic.postFrame(10);
  physics.serviceQueryRings(answer);
  logic.takeAnswers(hitsFor(logic), () => {}, null);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 11, 1, -1, 1, 0, 0, 0);
  logic.postFrame(11);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 12, 1, -1, 1, 0, 0, 0);
  logic.postFrame(12);
  physics.serviceQueryRings(answer);
  const order = [];
  logic.takeAnswers(hitsFor(logic), (entity, life, requestId) => order.push(requestId), null);
  assert.deepEqual(order, [11, 12]);

  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 13, 1, -1, 1, 0, 0, 0);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 14, 1, -1, 1, 0, 0, 0);
  logic.postFrame(13);
  physics.serviceQueryRings(answer);
  assert.throws(() => logic.takeAnswers(hitsFor(logic), () => { throw new Error('hook'); }, null), /hook/);
  assert.equal(logic.hasAnswers(), false);
  for (let frame = 14; frame < 20; frame++) {
    assert.equal(logic.requestNextFrame(logic.KIND_AABB, 1, 0, frame, 1, -1, 1, 0, 0, 0), true, 'no bank was lost');
    logic.postFrame(frame);
    physics.serviceQueryRings(answer);
    logic.takeAnswers(hitsFor(logic), () => {}, null);
  }
});

test('a bank\'s requests share its hits, each an even share of what is left; none written past it', () => {
  const sab = loadRing().createQueryRingSab(1, 4);
  const logic = loadRing();
  const physics = loadRing();
  logic.bindQueryRingSab(sab, 0);
  physics.bindQueryRingSab(sab, -1);
  const cap = physics.queryRingHitCapacity();
  assert.equal(cap, 4 * physics.HITS_PER_REQUEST);
  // Asked for: 1, then far more than the bank holds, three times.
  for (const [id, want] of [[1, 1], [2, 500], [3, 500], [4, 500]]) {
    logic.requestNextFrame(logic.KIND_RAY_ALL, id, 0, id, 1, -1, want, 0, 0, 0);
  }
  logic.postFrame(1);
  const rooms = [];
  const answer = fakeAnswer(physics);
  physics.serviceQueryRings((kind, at, cat, mask, hitBase, room) => {
    rooms.push(room);
    return answer(kind, at, cat, mask, hitBase, room);
  });
  const share1 = (cap / 4) | 0;
  const share2 = ((cap - 1) / 3) | 0;
  const share3 = ((cap - 1 - share2) / 2) | 0;
  const share4 = cap - 1 - share2 - share3;
  assert.deepEqual(rooms, [share1, share2, share3, share4]);
  const counts = [];
  logic.takeAnswers(hitsFor(logic), (e, l, id, n) => counts.push(n), null);
  assert.deepEqual(counts, [1, share2, share3, share4]);
  assert.equal(counts.reduce((x, y) => x + y, 0), cap, 'every hit of the bank used, none past it');

  // One request alone may keep them all.
  logic.requestNextFrame(logic.KIND_RAY_ALL, 5, 0, 5, 1, -1, 500, 0, 0, 0);
  logic.postFrame(2);
  rooms.length = 0;
  physics.serviceQueryRings((kind, at, cat, mask, hitBase, room) => {
    rooms.push(room);
    return answer(kind, at, cat, mask, hitBase, room);
  });
  assert.deepEqual(rooms, [cap]);
});

test('the wake: armed on what physics last served, so a post in between is never missed', async () => {
  const sab = loadRing().createQueryRingSab(1, 2);
  const logic = loadRing();
  const physics = loadRing();
  logic.bindQueryRingSab(sab, 0);
  physics.bindQueryRingSab(sab, -1);
  let woke = 0;
  // On a loaded machine a wake may take more than any short sleep; one that is lost never comes.
  const wakes = async (times) => {
    for (const since = performance.now(); woke < times && performance.now() - since < 2000;) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  assert.equal(physics.armQueryRingWake(() => woke++), true);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 1, 1, -1, 0, 0, 0, 0);
  logic.postFrame(1);
  await wakes(1);
  assert.equal(woke, 1);
  // Posted again before physics served the first: arming must refuse (serve first).
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 2, 1, -1, 0, 0, 0, 0);
  logic.postFrame(2);
  assert.equal(physics.armQueryRingWake(() => woke++), false);
  physics.serviceQueryRings(fakeAnswer(physics));
  assert.equal(physics.armQueryRingWake(() => woke++), true);
  logic.takeAnswers(hitsFor(logic), () => {}, null);
  logic.requestNextFrame(logic.KIND_AABB, 1, 0, 3, 1, -1, 0, 0, 0, 0);
  logic.postFrame(3);
  await wakes(2);
  assert.equal(woke, 2);
});
