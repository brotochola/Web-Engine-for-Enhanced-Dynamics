import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';
import { PHYSICS_STATS } from '../../src/util/workersUtils.js';

import '../../src/box2d/box2dQueryAabb.js';
import '../../src/box2d/box2dOverlapCircle.js';
import '../../src/box2d/box2dRayCast.js';
import '../../src/box2d/box2dCastRayAll.js';
import '../../src/box2d/liquidFunQuery.js';
import '../../src/box2d/liquidFunExtract.js';

// Review N-24 / E-56. Physics answered the sync queries only inside doStep, and
// only QueryAABB had a wake between steps: a ray batch posted after the step's
// service point blocked its logic worker until the next frame (16.5 of 16.6 ms
// on RayVsBox2dBoxIdleScene). Every kind now wakes the host, and a burst no
// longer waits up to 2 ms inside the step for a request that may not come.

const KINDS = [
  { name: 'Box2dQueryAabb', create: 'createQueryAabbSab', bind: 'bindQueryAabbSab', post: (R) => R.box2dQueryAABBAsync(0, 0, 1, 1, new Int32Array(4)), service: (R) => R.servicePendingQuery(() => 0) },
  { name: 'Box2dOverlapCircle', create: 'createOverlapCircleSab', bind: 'bindOverlapCircleSab', post: (R) => R.box2dOverlapCircleAsync(0, 0, 1, new Int32Array(4)), service: (R) => R.servicePendingOverlapCircle(() => 0) },
  { name: 'Box2dRayCast', create: 'createRayCastSab', bind: 'bindRayCastSab', post: (R) => R.box2dCastRayClosestAsync(0, 0, 1, 0), service: (R) => R.servicePendingRayCast(() => ({ hit: false })) },
  { name: 'Box2dCastRayAll', create: 'createCastRayAllSab', bind: 'bindCastRayAllSab', post: (R) => R.box2dCastRayAllAsync(0, 0, 1, 0, []), service: (R) => R.servicePendingCastRayAll(() => 0) },
  { name: 'LiquidFunQuery', create: 'createLiquidFunQuerySab', bind: 'bindLiquidFunQuerySab', post: (R) => R.liquidFunQueryAABBAsync(0, 0, 1, 1, new Int32Array(4)), service: (R) => R.servicePendingLiquidFunQuery(() => 0) },
  { name: 'LiquidFunExtract', create: 'createLiquidFunExtractSab', bind: 'bindLiquidFunExtractSab', post: (R) => R.liquidFunExtractAsync(0, new Int32Array(1), 0), service: (R) => R.servicePendingLiquidFunExtract(() => -1) },
];

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('a request on every sync query kind wakes physics', async () => {
  for (const kind of KINDS) {
    const R = globalThis[kind.name];
    assert.equal(typeof R.armPendingWake, 'function', `${kind.name} has no armPendingWake`);
    const sab = R[kind.create]();
    R[kind.bind](sab);
    try {
      let fired = 0;
      assert.equal(R.armPendingWake(() => fired++), true, `${kind.name}: could not arm`);
      const pending = kind.post(R);
      // The wake is an Atomics.waitAsync callback: it comes when this thread next runs its event loop. A fixed 10 ms
      // wait missed it now and then under the suite's parallel files on 2 cores (N-400): wait for it, up to 2 s.
      const deadline = Date.now() + 2000;
      while (fired === 0 && Date.now() < deadline) await tick(5);
      assert.ok(fired >= 1, `${kind.name}: the request did not wake physics`);
      assert.ok(kind.service(R), `${kind.name}: nothing pending to answer`);
      await pending;
    } finally {
      R[kind.bind](null);
    }
  }
});

// How many times one burst, with nothing after its first request, sleeps.
async function burstSleeps(inWake) {
  const R = globalThis.Box2dRayCast;
  R.bindRayCastSab(R.createRayCastSab());
  const realWait = Atomics.wait;
  let waits = 0;
  Atomics.wait = function (...args) {
    waits++;
    return realWait.apply(this, args);
  };
  try {
    const pending = R.box2dCastRayClosestAsync(0, 0, 10, 0);
    await new Promise((r) => setImmediate(r));
    globalThis.Box2dSyncSlot.setWakeService(inWake);
    try {
      assert.equal(R.servicePendingRayCastBurst(() => ({ hit: false }), 4), 1);
    } finally {
      globalThis.Box2dSyncSlot.setWakeService(false);
    }
    await pending;
    return waits;
  } finally {
    Atomics.wait = realWait;
    R.bindRayCastSab(null);
  }
}

test('a burst in the host wake only spins; one in the step keeps its wait', async () => {
  // The wake runs between steps on the host's event loop: a 2 ms sleep there
  // would hold the next frame. In the step the sleep keeps a caller's stream
  // of casts in one burst (shorter tails cost logic up to 50 % on 384 casts).
  assert.equal(await burstSleeps(true), 0, 'the wake slept waiting for a request that never came');
  assert.ok((await burstSleeps(false)) >= 1, 'the step burst no longer waits for the next request');
});

// The host's wake loop: physicsHostImpl.js run whole (physicsHostPayload.mjs), the query kinds and the logic workers'
// rings stood in for by fakes that keep the wake they are armed with. Its clock and its display frames are the test's:
// 'start' runs the first frame, `frame()` each next one; every frame pumps the wakes at its end.
function bootWakeHost({ ready = true, serviceQueries = () => {}, rings = null, serviceRings = () => {}, onStep = () => {} } = {}) {
  const fakes = {};
  for (const { name } of KINDS) {
    const fake = { arms: 0, onPending: null, fireOnArm: false };
    fake.armPendingWake = (onPending) => {
      fake.arms++;
      fake.onPending = onPending;
      if (fake.fireOnArm) onPending();
      return true;
    };
    // The rest of the kind (its buffer made and bound at init) does nothing.
    fakes[name] = new Proxy(fake, { get: (target, key) => (key in target ? target[key] : () => null) });
  }
  const noRing = { createQueryRingSab: () => null, bindQueryRingSab() {}, queryRingsPosted: () => false, armQueryRingWake: () => false };
  const clock = { t: 1000 };
  const frames = [];
  let host = null;
  host = loadPhysicsHost({
    stubs: {
      ...fakes,
      Box2dQueryRing: rings || noRing,
      weedjsServiceQueries: serviceQueries,
      weedjsServiceQueryRings: serviceRings,
      weedjsDoStep: (...args) => onStep(...args),
      weedjsHandleInit(payload) {
        if (ready) host.context.weedjsOnReady({ bodyCapacity: payload.maxBodies });
      },
      performance: { now: () => clock.t, timeOrigin: 0 },
      requestAnimationFrame: (fn) => frames.push(fn),
    },
  });
  const stats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  host.send(physicsInit(4, { buffers: { physicsStats: stats } }));
  host.send({ msg: 'start' });
  const frame = () => {
    clock.t += 16;
    frames.shift()(clock.t);
  };
  return { host, fakes, clock, frame, stats: new Float32Array(stats) };
}

test('the physics host arms one wake per query kind, once', () => {
  const { fakes, frame } = bootWakeHost();
  frame();
  for (const { name } of KINDS) assert.equal(fakes[name].arms, 1, `${name} armed ${fakes[name].arms} times`);
});

test('a wake answers the queries and arms that kind again', () => {
  let serviced = 0;
  const { fakes } = bootWakeHost({ serviceQueries: () => serviced++ });
  fakes.Box2dRayCast.onPending();
  assert.equal(serviced, 1);
  assert.equal(fakes.Box2dRayCast.arms, 2);
  assert.equal(fakes.LiquidFunQuery.arms, 1);
});

test('a wake counts its own work: the time its bursts spun for the next request is a wait', () => {
  // The step zeroes the wait meter, so a wake that left its spin in QUERY_WAKE_MS read as physics' own work: a ray
  // stream answered between steps showed physics at 3.8 ms a frame where it worked 0.35 (R-2884, box2dRayJs).
  let w = null;
  w = bootWakeHost({
    serviceQueries: () => {
      w.clock.t += 1; // its work
      w.clock.t += 8; // a burst spinning for the next request, metered as a wait
      w.host.context.__weedWaitMeter.ms += 8;
    },
  });
  w.fakes.Box2dRayCast.onPending();
  w.frame();
  assert.equal(w.stats[PHYSICS_STATS.QUERY_WAKE_MS], 1, 'about 1 ms is its work, 8 more its wait');
});

test('a wake while not ready or mid-step leaves it to the end-of-frame pump', () => {
  // Not ready: Box2D has not said so yet.
  let serviced = 0;
  const notReady = bootWakeHost({ ready: false, serviceQueries: () => serviced++ });
  notReady.fakes.Box2dQueryAabb.onPending();
  assert.equal(serviced, 0);
  assert.equal(notReady.fakes.Box2dQueryAabb.arms, 1);
  notReady.frame();
  assert.equal(notReady.fakes.Box2dQueryAabb.arms, 2, 'the pump did not arm it again');

  // Mid-step: a request lands while Box2D steps.
  let fakes = null;
  const midStep = bootWakeHost({
    serviceQueries: () => serviced++,
    onStep: () => fakes?.Box2dQueryAabb.onPending?.(),
  });
  fakes = midStep.fakes;
  assert.equal(fakes.Box2dQueryAabb.arms, 1);
  midStep.frame();
  assert.equal(serviced, 0, 'not answered mid-step');
  assert.equal(fakes.Box2dQueryAabb.arms, 2, 'the pump after the step armed it again');
});

test('a wake that keeps firing as it is armed stops instead of overflowing the stack', () => {
  let serviced = 0;
  const { fakes } = bootWakeHost({ serviceQueries: () => serviced++ });
  // The ray kind's wake now fires as soon as it is armed: a request is always waiting.
  fakes.Box2dRayCast.fireOnArm = true;
  fakes.Box2dRayCast.onPending();
  assert.ok(serviced > 0 && serviced <= 10, `serviced ${serviced} times in one synchronous chain`);
});

// DX-QUERYHOOK: the logic workers' rings of the queries answered next frame wake the host as the sync kinds do.
function fakeRings(made = {}) {
  const rings = { posted: false, arms: 0, onPosted: null };
  rings.createQueryRingSab = () => made;
  rings.bindQueryRingSab = () => {};
  rings.queryRingsPosted = () => rings.posted;
  rings.armQueryRingWake = (onPosted) => {
    if (rings.posted) return false; // posted since the last service: serve first
    rings.arms++;
    rings.onPosted = onPosted;
    return true;
  };
  return rings;
}

test('the query rings: armed once, a post answered between steps, a post mid-step left to the pump', () => {
  const rings = fakeRings();
  let served = 0;
  let servedInStep = 0;
  let midStep = false;
  let stepping = false;
  const w = bootWakeHost({
    rings,
    serviceRings: () => {
      served++;
      if (stepping) servedInStep++;
      rings.posted = false;
    },
    onStep: () => {
      if (!midStep) return;
      stepping = true;
      rings.posted = true;
      rings.onPosted();
      stepping = false;
    },
  });
  w.frame();
  assert.equal(rings.arms, 1, 'armed once');
  rings.posted = true;
  rings.onPosted();
  assert.equal(served, 1, 'the post was answered');
  assert.equal(rings.arms, 2, 'and the wake armed again');

  midStep = true;
  const servedBefore = served;
  w.frame();
  assert.equal(servedInStep, 0, 'not answered mid-step');
  assert.equal(served, servedBefore + 1, 'the pump after the step answered it');
  assert.equal(rings.arms, 3);
});

test('no query ring (no type defines onPhysicsQuery): the pump arms nothing for it', () => {
  const rings = fakeRings(null);
  const w = bootWakeHost({ rings });
  w.frame();
  assert.equal(rings.arms, 0);
});
