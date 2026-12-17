import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as Box2dQueryAabb from '../../src/box2d/box2dQueryAabb.js';
import * as Box2dOverlapCircle from '../../src/box2d/box2dOverlapCircle.js';
import * as Box2dRayCast from '../../src/box2d/box2dRayCast.js';
import * as Box2dCastRayAll from '../../src/box2d/box2dCastRayAll.js';
import * as LiquidFunQuery from '../../src/box2d/liquidFunQuery.js';
import * as LiquidFunExtract from '../../src/box2d/liquidFunExtract.js';
import { setWakeService } from '../../src/box2d/box2dSyncSlot.js';

// Review N-24 / E-56. Physics answered the sync queries only inside doStep, and
// only QueryAABB had a wake between steps: a ray batch posted after the step's
// service point blocked its logic worker until the next frame (16.5 of 16.6 ms
// on RayVsBox2dBoxIdleScene). Every kind now wakes the host, and a burst no
// longer waits up to 2 ms inside the step for a request that may not come.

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

// The host's wake loop, evaluated alone against fake query kinds: its free names (the query kinds by name, the rings,
// the bridge's service calls, the wait meter, the slot's wake flag) are handed in.
function loadWakeLoop(state, serviceQueries, rings = null, serviceRings = null) {
  const src = readFileSync(new URL('../../src/box2d/physicsHost.js', import.meta.url), 'utf8');
  const start = src.indexOf('  var WAKE_KINDS = [');
  const end = src.indexOf('\n  /** The scene\'s time scale');
  assert.ok(start > 0 && end > start, 'wake block not found in physicsHost.js');
  const fakes = {};
  for (const { name } of KINDS) {
    const fake = { arms: 0, onPending: null, fireOnArm: false };
    fake.armPendingWake = (onPending) => {
      fake.arms++;
      fake.onPending = onPending;
      if (fake.fireOnArm) onPending();
      return true;
    };
    fakes[name] = fake;
  }
  // The host's wait meter (it imports waitMeter.js's WAIT_METER).
  const waitMeter = { ms: 0 };
  const host = new Function(
    'QUERY_KINDS',
    'Box2dQueryRing',
    'state',
    'post',
    'WAIT_METER',
    'setWakeService',
    `${src.slice(start, end)}\nreturn { pumpQueryWake: pumpQueryWake, wakeMs: function () { return queryWakeMs; } };`,
  )(fakes, rings, state, { weedjsServiceQueries: serviceQueries, weedjsServiceQueryRings: serviceRings }, waitMeter, setWakeService);
  return { host, fakes, waitMeter };
}

test('the physics host arms one wake per query kind, once', () => {
  const { host, fakes } = loadWakeLoop({ _inStep: false, box2dReady: true }, () => {});
  host.pumpQueryWake();
  host.pumpQueryWake();
  for (const { name } of KINDS) assert.equal(fakes[name].arms, 1, `${name} armed ${fakes[name].arms} times`);
});

test('a wake answers the queries and arms that kind again', () => {
  let serviced = 0;
  const { host, fakes } = loadWakeLoop({ _inStep: false, box2dReady: true }, () => serviced++);
  host.pumpQueryWake();
  fakes.Box2dRayCast.onPending();
  assert.equal(serviced, 1);
  assert.equal(fakes.Box2dRayCast.arms, 2);
  assert.equal(fakes.LiquidFunQuery.arms, 1);
  assert.ok(host.wakeMs() >= 0);
});

test('a wake counts its own work: the time its bursts spun for the next request is a wait', () => {
  // The step zeroes the wait meter, so a wake that left its spin in QUERY_WAKE_MS read as physics' own work: a ray
  // stream answered between steps showed physics at 3.8 ms a frame where it worked 0.35 (R-2884, box2dRayJs).
  let meter = null;
  const burn = (ms) => {
    const t = performance.now();
    while (performance.now() - t < ms);
  };
  const { host, fakes, waitMeter } = loadWakeLoop({ _inStep: false, box2dReady: true }, () => {
    burn(1);
    const t = performance.now();
    burn(8);
    meter.ms += performance.now() - t;
  });
  meter = waitMeter;
  host.pumpQueryWake();
  fakes.Box2dRayCast.onPending();
  const ms = host.wakeMs();
  assert.ok(ms >= 0.9 && ms < 5, `the wake counted ${ms.toFixed(2)} ms: about 1 is its work, 8 more its wait`);
});

test('a wake while not ready or mid-step leaves it to the end-of-frame pump', () => {
  for (const state of [{ _inStep: false, box2dReady: false }, { _inStep: true, box2dReady: true }]) {
    let serviced = 0;
    const { host, fakes } = loadWakeLoop(state, () => serviced++);
    host.pumpQueryWake();
    fakes.Box2dQueryAabb.onPending();
    assert.equal(serviced, 0);
    assert.equal(fakes.Box2dQueryAabb.arms, 1);
    host.pumpQueryWake();
    assert.equal(fakes.Box2dQueryAabb.arms, 2, 'the pump did not arm it again');
  }
});

test('a wake that keeps firing as it is armed stops instead of overflowing the stack', () => {
  let serviced = 0;
  const { host, fakes } = loadWakeLoop({ _inStep: false, box2dReady: true }, () => serviced++);
  fakes.Box2dRayCast.fireOnArm = true;
  host.pumpQueryWake();
  assert.ok(serviced > 0 && serviced <= 10, `serviced ${serviced} times in one synchronous chain`);
});

// DX-QUERYHOOK: the logic workers' rings of the queries answered next frame wake the host as the sync kinds do.
function fakeRings() {
  const rings = { posted: false, arms: 0, onPosted: null };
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
  const state = { _inStep: false, box2dReady: true, queryRingSab: {} };
  const { host } = loadWakeLoop(state, () => {}, rings, () => {
    served++;
    rings.posted = false;
  });
  host.pumpQueryWake();
  host.pumpQueryWake();
  assert.equal(rings.arms, 1, 'armed once');
  rings.posted = true;
  rings.onPosted();
  assert.equal(served, 1, 'the post was answered');
  assert.equal(rings.arms, 2, 'and the wake armed again');

  state._inStep = true;
  rings.posted = true;
  rings.onPosted();
  assert.equal(served, 1, 'not answered mid-step');
  state._inStep = false;
  host.pumpQueryWake();
  assert.equal(served, 2, 'the pump after the step answered it');
  assert.equal(rings.arms, 3);
});

test('no query ring (no type defines onPhysicsQuery): the pump arms nothing for it', () => {
  const rings = fakeRings();
  const { host } = loadWakeLoop({ _inStep: false, box2dReady: true, queryRingSab: null }, () => {}, rings, () => {});
  host.pumpQueryWake();
  assert.equal(rings.arms, 0);
});
