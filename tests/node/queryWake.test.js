import test from 'node:test';
import assert from 'node:assert/strict';

import * as Box2dQueryAabb from '../../src/box2d/box2dQueryAabb.js';
import * as Box2dOverlapCircle from '../../src/box2d/box2dOverlapCircle.js';
import * as Box2dRayCast from '../../src/box2d/box2dRayCast.js';
import * as Box2dCastRayAll from '../../src/box2d/box2dCastRayAll.js';
import * as LiquidFunQuery from '../../src/box2d/liquidFunQuery.js';
import * as LiquidFunExtract from '../../src/box2d/liquidFunExtract.js';
import * as Box2dQueryRing from '../../src/box2d/box2dQueryRingCore.js';
import { setWakeService } from '../../src/box2d/box2dSyncSlot.js';
import { PHYSICS_STATS } from '../../src/box2d/box2dConstants.js';
import { WAIT_METER } from '../../src/util/waitMeter.js';
import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';

// Review N-24 / E-56. Physics answered the sync queries only inside doStep, and
// only QueryAABB had a wake between steps: a ray batch posted after the step's
// service point blocked its logic worker until the next frame (16.5 of 16.6 ms
// on RayVsBox2dBoxIdleScene). Every kind now wakes the host, and a burst no
// longer waits up to 2 ms inside the step for a request that may not come.
//
// The first two run the query modules alone; the rest run the physics host as shipped (physicsHostPayload.mjs), its
// query buffers bound in this realm's query modules as the host binds them, a logic worker's requests posted through
// those modules, its frames and clock the test's, and its bridge's two services (weedjsServiceQueries,
// weedjsServiceQueryRings) answering as the bridge does, counted.

const MODULES = { Box2dQueryAabb, Box2dOverlapCircle, Box2dRayCast, Box2dCastRayAll, LiquidFunQuery, LiquidFunExtract };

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
    const R = MODULES[kind.name];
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
  const R = Box2dRayCast;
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
    setWakeService(inWake);
    try {
      assert.equal(R.servicePendingRayCastBurst(() => ({ hit: false }), 4), 1);
    } finally {
      setWakeService(false);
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

/** Every sync query kind's pending request answered, as the bridge's weedjsServiceQueries answers them: how many. */
const answerEveryKind = () => KINDS.reduce((n, kind) => n + (kind.service(MODULES[kind.name]) ? 1 : 0), 0);

/**
 * The physics host booted on Box2D's stand-in and started (one frame run, its next one asked for), handed to `body`;
 * then its query buffers let go of. `serve` is its bridge's weedjsServiceQueries (default: every kind answered),
 * `serveRings` its weedjsServiceQueryRings (default: the rings answered with no hits); each call is counted. With
 * `ready` false, Box2D is not ready until `makeReady()`. `frame()` runs the next display frame, 16 ms on.
 *
 * One realm holds one instance of each query module, which every host of the file binds: a host's wake that fires
 * late (a release after its last answer) arms again on the buffers bound then. So each host's are let go of before the
 * next boots, and a late wake of its arms nothing.
 */
async function withHost(options, body) {
  const { physics = {}, ready = true, serve = answerEveryKind } = options;
  const { serveRings = () => Box2dQueryRing.serviceQueryRings(() => 0) } = options;
  const clock = { t: 1000 };
  let next = null;
  const counts = { services: 0, ringServices: 0 };
  const stats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const host = loadPhysicsHost({
    globals: {
      performance: { now: () => clock.t, timeOrigin: 0 },
      requestAnimationFrame(fn) {
        next = fn;
        return 1;
      },
      cancelAnimationFrame() {
        next = null;
      },
    },
    bridge: {
      weedjsServiceQueries() {
        counts.services++;
        serve();
      },
      weedjsServiceQueryRings() {
        counts.ringServices++;
        serveRings();
      },
      ...(ready ? {} : { weedjsHandleInit() {} }),
    },
  });
  host.send(physicsInit(4, { physics, buffers: { physicsStats: stats } }));
  host.send({ msg: 'start' });
  try {
    await body({
      ...host,
      counts,
      stats: new Float32Array(stats),
      frame() {
        const fn = next;
        next = null;
        clock.t += 16;
        host.scope.run(() => fn(clock.t));
      },
      makeReady: () => host.scope.run(() => host.bridge.hooks.onReady({ bodyCapacity: 4 })),
    });
  } finally {
    await tick(5);
    for (const kind of KINDS) MODULES[kind.name][kind.bind](null);
    Box2dQueryRing.bindQueryRingSab(null, -1);
  }
}

/** Lets the event loop run (the wakes are Atomics.waitAsync callbacks) until `done()`, up to 2 s. */
async function until(done) {
  const deadline = Date.now() + 2000;
  while (!done() && Date.now() < deadline) await tick(1);
}

test('between steps, a request of every sync query kind is answered by the physics host, each kind again after its answer', async () => {
  await withHost({}, async (host) => {
    for (const kind of KINDS) {
      const R = MODULES[kind.name];
      for (let round = 0; round < 2; round++) {
        const before = host.counts.services;
        let answered = false;
        kind.post(R).then(() => {
          answered = true;
        });
        await until(() => answered);
        assert.ok(answered, `${kind.name}, request ${round + 1}: answered without a frame`);
        assert.ok(host.counts.services > before, `${kind.name}, request ${round + 1}: by the host's wake`);
      }
    }
    assert.equal(host.steps.length, 1, 'no step ran: only the frame of the start');
  });
});

test('the physics host arms one wake per query kind, however many frames it runs', async () => {
  // A wake armed twice on a kind answers each request twice: a request after many frames is served as often as one
  // after the first.
  const servicesOfOneRequest = async (host) => {
    await tick(1);
    const before = host.counts.services;
    await Box2dRayCast.box2dCastRayClosestAsync(0, 0, 1, 0);
    await tick(5);
    return host.counts.services - before;
  };
  await withHost({}, async (host) => {
    const afterOne = await servicesOfOneRequest(host);
    assert.ok(afterOne >= 1);
    for (let f = 0; f < 5; f++) host.frame();
    assert.equal(await servicesOfOneRequest(host), afterOne);
  });
});

test('a wake counts its own work: the time its bursts spun for the next request is a wait', async () => {
  // The step zeroes the wait meter, so a wake that left its spin in QUERY_WAKE_MS read as physics' own work: a ray
  // stream answered between steps showed physics at 3.8 ms a frame where it worked 0.35 (R-2884, box2dRayJs).
  // The wake runs on the event loop, on this thread's clock (the frames run on the test's).
  const burn = (ms) => {
    const t = performance.now();
    while (performance.now() - t < ms);
  };
  // Its work is about 1 ms, and more when the system takes the CPU from it meanwhile (the suite's files run in parallel): it
  // is timed. Taken between two readings of the clock, 3 ms a time, it is in neither: so the wait is long, and the limit half.
  let work = 0;
  const serve = () => {
    Box2dRayCast.servicePendingRayCast(() => {
      const start = performance.now();
      burn(1);
      const spin = performance.now();
      work += spin - start;
      burn(40); // its burst spinning for a next request, as serviceBurst meters it
      WAIT_METER.ms += performance.now() - spin;
      return { hit: false };
    });
  };
  await withHost({ serve }, async (host) => {
    await Box2dRayCast.box2dCastRayClosestAsync(0, 0, 1, 0);
    await tick(5);
    host.frame();
    const ms = host.stats[PHYSICS_STATS.QUERY_WAKE_MS];
    assert.ok(ms >= work - 0.1 && ms < work + 20, `the wake counted ${ms.toFixed(2)} ms: ${work.toFixed(2)} are its work, 40 more its wait`);
  });
});

test('a request while Box2D is not ready is left to the first frame after it is', async () => {
  // A logic worker has the query buffers only from box2dReady; this realm's modules, bound by the host at its init,
  // let a request in before.
  await withHost({ ready: false }, async (host) => {
    let answered = false;
    Box2dRayCast.box2dCastRayClosestAsync(0, 0, 1, 0).then(() => {
      answered = true;
    });
    await tick(10);
    assert.equal(host.counts.services, 0, 'not answered while Box2D is not ready');
    host.frame();
    assert.equal(host.counts.services, 0, 'nor in a frame before it is');
    host.makeReady();
    host.frame();
    assert.ok(host.counts.services >= 1, 'the frame after it is answered it');
    await until(() => answered);
    assert.ok(answered);
  });
});

test('a wake that keeps firing as it is armed stops instead of overflowing the stack', async () => {
  // A service that leaves the request pending: the wake armed again finds it pending at once, and fires again.
  await withHost({ serve() {} }, async (host) => {
    const pending = Box2dRayCast.box2dCastRayClosestAsync(0, 0, 1, 0);
    await until(() => host.counts.services > 0);
    await tick(5);
    const chain = host.counts.services;
    assert.ok(chain > 0 && chain <= 10, `served ${chain} times in one synchronous chain`);
    host.frame();
    assert.ok(host.counts.services > chain, 'the next frame takes it up again');
    assert.ok(Box2dRayCast.servicePendingRayCast(() => ({ hit: false })), 'still pending');
    await pending;
  });
});

// DX-QUERYHOOK: the logic workers' rings of the queries answered next frame wake the host as the sync kinds do. The
// rings bound in this realm as logic worker 0 binds them (the host's binding serves every worker's rings).
function postRing(frame) {
  assert.equal(Box2dQueryRing.requestNextFrame(Box2dQueryRing.KIND_AABB, 0, 0, frame, -1, -1, 0, 0, 1, 1), true);
  Box2dQueryRing.postFrame(frame);
}

const takeRingAnswers = () => Box2dQueryRing.takeAnswers({ index: [], fraction: [], x: [], y: [] }, () => {});

test('the query rings: a post between steps is answered at once, and the next one too', async () => {
  await withHost({ physics: { queryRingCapacity: 4 } }, async (host) => {
    Box2dQueryRing.bindQueryRingSab(host.messages('box2dReady')[0].queryRingSab, 0);
    for (let frame = 1; frame <= 2; frame++) {
      postRing(frame);
      await until(() => Box2dQueryRing.hasAnswers());
      assert.equal(host.counts.ringServices, frame, `post ${frame}: served by the wake`);
      assert.equal(takeRingAnswers(), 1);
    }
    assert.equal(host.steps.length, 1, 'no step ran');
  });
});

test('no query ring (no type defines onPhysicsQuery): no ring buffer, and the host serves none', async () => {
  await withHost({}, async (host) => {
    assert.equal(host.messages('box2dReady')[0].queryRingSab, null);
    for (let f = 0; f < 3; f++) host.frame();
    await tick(5);
    assert.equal(host.counts.ringServices, 0);
  });
});
