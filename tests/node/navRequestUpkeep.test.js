import test from 'node:test';
import assert from 'node:assert/strict';

import { NavGrid } from '../../src/core/navGrid.js';

// What the path and flowfield requests leave behind: the logic worker's record of the ones it waits for, and the buffers
// of a scene that is gone.

const CONFIG = { enabled: true, cellSize: 1, maxFlowfields: 2, maxPaths: 8, maxPathLength: 8, maxProcessingMsPerFrame: 8 };

function makeGrid(w, h) {
  const sab = new SharedArrayBuffer(NavGrid.calculateSABSize(CONFIG, w, h));
  NavGrid.writeHeader(sab, CONFIG, w, h);
  NavGrid.reset();
  NavGrid.initialize(sab, { worldWidth: w, worldHeight: h });
  const posted = [];
  NavGrid.setNavWorkerPort({ postMessage: (m) => posted.push(m), close() {} });
  return { sab, posted };
}

/** performance.now() from a variable, for the retry time. */
function withClock(fn) {
  const real = performance.now;
  const clock = { now: 1000 };
  performance.now = () => clock.now;
  try {
    return fn(clock);
  } finally {
    performance.now = real;
  }
}

test('a path or flowfield request nobody asks for again is forgotten once it is stale', { concurrency: false }, () => {
  withClock((clock) => {
    makeGrid(100, 100);
    const out = { x: 0, y: 0 };
    // An agent pushed from cell to cell before its answer comes: each pair is asked once and never again.
    for (let i = 0; i < 5000; i++) {
      clock.now += 16;
      NavGrid.getNextAStarPosition(i % 100, (i / 100) | 0, 99, 99, out);
      NavGrid.requestVector(50, 50, i % 100, (i / 100) | 0, out);
    }
    assert.ok(NavGrid._pendingPathRequests.size < 20, `${NavGrid._pendingPathRequests.size} path requests remembered`);
    assert.ok(NavGrid._pendingFlowfieldRequests.size < 20, `${NavGrid._pendingFlowfieldRequests.size} flowfield requests remembered`);
  });
});

test('a request is asked again only after the retry time, also when others were asked in between', { concurrency: false }, () => {
  withClock((clock) => {
    const { posted } = makeGrid(16, 16);
    const retry = NavGrid._PENDING_REQUEST_RETRY_MS;
    NavGrid._requestPath(1, 2);
    clock.now += retry - 1;
    NavGrid._requestPath(3, 4);
    NavGrid._requestPath(1, 2);
    assert.equal(posted.length, 2, 'still waiting');
    clock.now += 1;
    NavGrid._requestPath(1, 2);
    NavGrid._requestPath(3, 4);
    assert.equal(posted.length, 3, 'the first one again, the second still waiting');
    clock.now += retry - 1;
    NavGrid._requestPath(1, 2);
    assert.equal(posted.length, 3, 'its wait started again');
  });
});

test('a target that cannot be reached is answered from its slot, not asked again every frame', { concurrency: false }, () => {
  withClock((clock) => {
    const { posted } = makeGrid(16, 16);
    const out = { x: 0, y: 0 };
    NavGrid.getNextAStarPosition(2.5, 3.5, 9, 9, out);
    assert.equal(posted.length, 1);
    NavGrid.writePathData(NavGrid.allocatePathSlot(posted[0].fromCell, posted[0].toCell), [], 0); // the empty path
    for (let i = 0; i < 100; i++) {
      clock.now += 16;
      NavGrid.getNextAStarPosition(2.5, 3.5, 9, 9, out);
      assert.deepEqual(out, { x: 2.5, y: 3.5 }, 'it stays where it is');
    }
    assert.equal(posted.length, 1, `${posted.length} requests for one answer`);
    NavGrid.invalidate();
    NavGrid.getNextAStarPosition(2.5, 3.5, 9, 9, out);
    assert.equal(posted.length, 2, 'asked again once the grid changed');
  });
});

test('reset lets go of the old scene navigation memory', { concurrency: false }, () => {
  const { sab } = makeGrid(16, 16);
  NavGrid.setNavRequestRing({ i32: new Int32Array(new SharedArrayBuffer(64)), mask: 0 });
  NavGrid.reset();
  for (const name of Object.getOwnPropertyNames(NavGrid)) {
    const v = NavGrid[name];
    assert.ok(v !== sab && !(v && v.buffer === sab), `NavGrid.${name} still holds it`);
  }
  assert.equal(NavGrid._navRing, null);
});
