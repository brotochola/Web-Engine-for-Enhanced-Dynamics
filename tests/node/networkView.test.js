import test from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from '../../src/core/camera.js';
import { ViewTeller, heardView } from '../../src/core/network/netView.js';
import { netPair } from '../helpers/netPair.mjs';

// What a client's camera looks at (netView.js): when it says it, and what the host tells it less finely.

/** A camera at the page's hand: `at` is where it looks. */
function camera(t, at) {
  t.mock.method(Camera, 'getViewportBounds', (out) => Object.assign(out, {
    left: at.x, top: at.y, right: at.x + at.width, bottom: at.y + at.height, width: at.width, height: at.height,
  }));
  t.mock.getter(Camera, 'zoom', () => at.zoom);
}

test('it says what it looks at when it goes past what it said, or its zoom does; and an older word undoes nothing', (t) => {
  const at = { x: 0, y: 0, width: 0, height: 0, zoom: 1 };
  camera(t, at);
  const packets = [];
  const teller = new ViewTeller();
  let now = 0;
  const frame = (ms = 100) => teller.frame((now += ms), { send: (data) => packets.push(data.slice(0)) }, 3);
  frame();
  assert.equal(packets.length, 0, 'no picture yet');
  Object.assign(at, { width: 1000, height: 500 });
  frame();
  assert.equal(packets.length, 1);
  for (let k = 0; k < 9; k++) {
    at.x += 20;
    frame();
  }
  assert.equal(packets.length, 1, 'it had said more than it sees');
  at.x += 40;
  frame();
  assert.equal(packets.length, 2);
  at.zoom = 1.2;
  frame();
  assert.equal(packets.length, 2);
  at.zoom = 1.3;
  frame();
  assert.equal(packets.length, 3);
  at.zoom = 2;
  frame(10);
  assert.equal(packets.length, 3, 'not that often');
  const heard = [];
  const kernel = { view: (...view) => heard.push(view) };
  let last = heardView(packets[2], 0, kernel);
  last = heardView(packets[0], last, kernel);
  assert.equal(last, 3);
  assert.deepEqual(heard.map((v) => v.map(Math.fround)), [[220 - 300, -150, 1220 + 300, 650, Math.fround(1.3)]]);
  assert.equal(heardView(new ArrayBuffer(12), last, kernel), 3);
  const bad = packets[2].slice(0);
  new DataView(bad).setUint32(4, 9, true);
  new DataView(bad).setFloat32(8, NaN, true);
  assert.equal(heardView(bad, last, kernel), 3);
});

const CLASSES = [{
  name: 'Tank', count: 60, fields: { Gun: { aim: Float32Array, hp: Uint8Array } }, networkSync: { Gun: { aim: { smooth: 'angle' }, hp: true } },
}];

test('what it does not look at is told when it is far off, its health at once and its aim when it looks', async (t) => {
  const at = { x: 0, y: 0, width: 400, height: 400, zoom: 1 };
  camera(t, at);
  const spawned = (side, i) => {
    side.parts.Gun.aim[i] = 0;
    side.parts.Gun.hp[i] = 100;
  };
  const pair = await netPair(t, { classes: CLASSES, spawned, network: { offScreenTolerance: 8 } });
  const { host } = pair;
  const create = (side) => {
    side.spawn(0, { x: 100, y: 100 });
    side.spawn(1, { x: 3000, y: 3000 });
  };
  create(host);
  pair.step(100);
  const client = await pair.client(create);
  pair.connect(client);
  pair.step(1000);
  for (const i of [0, 1]) {
    host.transform.x[i] += 5;
    host.parts.Gun.aim[i] = 1;
    host.parts.Gun.hp[i] = 40;
  }
  pair.step(600);
  const has = (i) => [Math.round(client.transform.x[i]), Math.round(client.parts.Gun.aim[i] * 100) / 100, client.parts.Gun.hp[i]];
  assert.deepEqual(has(0), [105, 1, 40]);
  assert.deepEqual(has(1), [3000, 0, 40]);
  // It goes there.
  at.x = at.y = 2800;
  pair.step(600);
  assert.deepEqual(has(1), [3005, 1, 40]);
  assert.deepEqual(has(0), [105, 1, 40]);
});
