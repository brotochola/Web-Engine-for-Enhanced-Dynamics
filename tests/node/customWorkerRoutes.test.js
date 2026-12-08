import test from 'node:test';
import assert from 'node:assert/strict';

import { CustomWorker } from '../../src/core/customWorker.js';
import {
  CUSTOM_SEND_ENVELOPE,
  CustomWorkerRoutes,
  createCustomWorkerPorts,
  customPortsOf,
  customWorkerRoutes,
  leastBusyCopy,
  parseCustomWorkers,
} from '../../src/core/customWorkerRoutes.js';
import { MAX_CUSTOM, CUSTOM_SLOT0, SPATIAL_SLOT0, MAX_SPATIAL, frameClockSlot } from '../../src/util/frameClock.js';
import { Messages } from '../../src/core/messages.js';
import { portsDeliver } from '../helpers/portsDeliver.mjs';

// DX-CUSTOMWORKER: a game's own workers. `static customWorkers` is checked at load; every thread that runs game code
// holds a port to every copy, and `RoutingWorker.send(data)` with no workerIndex goes to the copy with the fewest
// unfinished messages (a counter per copy in a SharedArrayBuffer), ties round robin. The host: customWorkerHost.test.js.

class WeatherWorker extends CustomWorker {}
class RoutingWorker extends CustomWorker {}
class NotAWorker {}

/** A routes table for the rows, as the page builds it (sceneWorkerBootstrap.js customWorkerTable). */
function tableOf(rows, counters = new SharedArrayBuffer(4 * MAX_CUSTOM)) {
  return { counters, scene: 'FarmScene', rows: rows.map(({ name, count, base }) => ({ name, count, base })) };
}

/** Two ends of a channel per copy: the sender's ports and what each copy hears. */
function channels(count) {
  const to = [];
  const heard = [];
  for (let c = 0; c < count; c++) {
    const channel = new MessageChannel();
    to.push(channel.port1);
    heard.push([]);
    channel.port2.onmessage = (e) => heard[c].push(e.data);
  }
  return { to, heard, close: () => to.forEach((p) => p.close()) };
}

test('the declaration: rows of [Class] or [Class, options], counters in row order, the cap and every mistake named', () => {
  assert.deepEqual(parseCustomWorkers(undefined, CustomWorker), []);
  const rows = parseCustomWorkers(
    [[WeatherWorker, { fixedFps: 0.5 }], [RoutingWorker, { count: 3, noLimitFPS: true }]],
    CustomWorker,
    'FarmScene',
  );
  assert.deepEqual(
    rows.map(({ name, count, fixedFps, noLimitFPS, base }) => [name, count, fixedFps, noLimitFPS, base]),
    [['WeatherWorker', 1, 0.5, false, 0], ['RoutingWorker', 3, 0, true, 1]],
  );
  assert.equal(rows[0].Class, WeatherWorker);
  assert.equal(parseCustomWorkers([[WeatherWorker]], CustomWorker)[0].count, 1, 'options may be left out');

  const fails = (value, pattern) => assert.throws(() => parseCustomWorkers(value, CustomWorker, 'FarmScene'), pattern);
  fails(WeatherWorker, /FarmScene\.customWorkers: write an array of rows/);
  fails([WeatherWorker], /row 0 \(WeatherWorker\) is \[Class\] or \[Class, \{ count/);
  fails([[NotAWorker]], /extends WEED\.CustomWorker/);
  fails([[WeatherWorker, { count: 0 }]], /count is a whole number from 1/);
  fails([[WeatherWorker, { count: 1.5 }]], /count is a whole number from 1/);
  fails([[WeatherWorker, { fps: 2 }]], /unknown option 'fps' \(the options: count, fixedFps, noLimitFPS\)/);
  fails([[WeatherWorker, { fixedFps: -1 }]], /fixedFps is a number of steps a second/);
  fails([[WeatherWorker, { noLimitFPS: 1 }]], /noLimitFPS is true or false/);
  fails([[WeatherWorker, 2]], /options are an object/);
  fails([[WeatherWorker], [WeatherWorker, { count: 2 }]], /WeatherWorker is declared twice/);
  fails([[RoutingWorker, { count: MAX_CUSTOM }], [WeatherWorker]], new RegExp(`at most ${MAX_CUSTOM} custom worker copies`));
});

test('the frame clock: custom slots after the spatial ones, so no engine slot moves', () => {
  assert.equal(frameClockSlot('logic', 0), 5);
  assert.equal(frameClockSlot('spatial', 0), 13);
  assert.equal(CUSTOM_SLOT0, SPATIAL_SLOT0 + MAX_SPATIAL);
  assert.equal(frameClockSlot('custom', 0), CUSTOM_SLOT0);
  assert.equal(frameClockSlot('custom', MAX_CUSTOM - 1), CUSTOM_SLOT0 + MAX_CUSTOM - 1);
  assert.equal(frameClockSlot('custom', MAX_CUSTOM), -1);
  assert.equal(frameClockSlot('spatial', MAX_SPATIAL), -1, 'the last spatial slot does not run into the custom ones');
});

test('the least busy copy: fewest unfinished messages, a busy copy skipped, ties round robin from the start', () => {
  const counters = new Int32Array(8);
  // Copies 0-2 of a class at base 2; copy 0 works on a long message with two more queued.
  counters[2] = 3;
  assert.equal(leastBusyCopy(counters, 2, 3, 0), 1, 'the scan from copy 0 skips it');
  assert.equal(leastBusyCopy(counters, 2, 3, 2), 2);
  counters[3] = 1;
  counters[4] = 1;
  assert.equal(leastBusyCopy(counters, 2, 3, 0), 1, 'a tie: the first from the start');
  assert.equal(leastBusyCopy(counters, 2, 3, 2), 2);
  counters.fill(0);
  const picks = [];
  let next = 0;
  for (let k = 0; k < 6; k++) {
    const copy = leastBusyCopy(counters, 2, 3, next);
    next = copy + 1 === 3 ? 0 : copy + 1;
    picks.push(copy);
  }
  assert.deepEqual(picks, [0, 1, 2, 0, 1, 2], 'idle copies take turns');
});

test('send: the envelope, the counter of the copy it went to, a workerIndex chosen or out of range', async () => {
  const counters = new SharedArrayBuffer(4 * 4);
  const view = new Int32Array(counters);
  const rows = parseCustomWorkers([[WeatherWorker], [RoutingWorker, { count: 3 }]], CustomWorker);
  const routes = new CustomWorkerRoutes();
  const weather = channels(1);
  const routing = channels(3);
  routes.bind(tableOf(rows, counters), { WeatherWorker: weather.to, RoutingWorker: routing.to }, (name) =>
    name === 'WeatherWorker' ? WeatherWorker : name === 'RoutingWorker' ? RoutingWorker : undefined,
  );
  try {
    assert.equal(WeatherWorker.workerCount, 1, 'bind sets each class\'s copies');
    assert.equal(RoutingWorker.workerCount, 3);
    for (const data of [42, 'cold', { kind: 1, cell: 12 }, [1, 2, 3]]) assert.equal(routes.send(WeatherWorker, data), true);
    assert.equal(routes.send(RoutingWorker, 'to one', 2), true);
    // Copy 2 has one unfinished: the engine's choice goes round the other two first.
    assert.equal(routes.send(RoutingWorker, 'a'), true);
    assert.equal(routes.send(RoutingWorker, 'b'), true);
    assert.deepEqual(Array.from(view), [4, 1, 1, 1], 'a counter per copy: Weather, Routing 0-2');
    assert.throws(() => routes.send(RoutingWorker, 'x', 3), /workerIndex is 0 to 2 \(RoutingWorker runs 3 copies\)/);
    assert.throws(() => routes.send(RoutingWorker, 'x', 1.5), RangeError);
    assert.throws(() => routes.send(NotAWorker, 'x'), /NotAWorker is not in FarmScene's static customWorkers/);
    assert.throws(() => routes.send(WeatherWorker, () => 1), /could not be cloned/);
    assert.equal(view[0], 4, 'a message that could not be cloned is not counted');
    await portsDeliver(() => weather.heard[0].length >= 4 && routing.heard.reduce((sum, h) => sum + h.length, 0) >= 3);
    assert.deepEqual(weather.heard[0], [
      { msg: CUSTOM_SEND_ENVELOPE, data: 42 },
      { msg: CUSTOM_SEND_ENVELOPE, data: 'cold' },
      { msg: CUSTOM_SEND_ENVELOPE, data: { kind: 1, cell: 12 } },
      { msg: CUSTOM_SEND_ENVELOPE, data: [1, 2, 3] },
    ], 'in order from one sender, each as sent');
    assert.deepEqual(routing.heard.map((h) => h.map((e) => e.data)), [['a'], ['b'], ['to one']]);
  } finally {
    routes.unbind();
    weather.close();
    routing.close();
  }
  assert.equal(WeatherWorker.workerCount, 0, 'unbind clears each class\'s copies');
  assert.throws(() => routes.send(WeatherWorker, 1), /not in the running scene's static customWorkers/);
});

test('a thread without ports (spatial, particle, pre-render) warns once and sends nothing', () => {
  const rows = parseCustomWorkers([[WeatherWorker]], CustomWorker);
  const routes = new CustomWorkerRoutes();
  routes.bind(tableOf(rows), null);
  const original = console.warn;
  const lines = [];
  console.warn = (m) => lines.push(String(m));
  try {
    assert.equal(routes.send(WeatherWorker, 1), false);
    assert.equal(routes.send(WeatherWorker, 2), false);
  } finally {
    console.warn = original;
    routes.unbind();
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /hears the page, the logic workers and the custom workers/);
});

test('CustomWorker.send is the thread\'s routes: the page, a logic worker and another copy reach one copy in order each', async () => {
  const counters = new SharedArrayBuffer(4 * 2);
  const rows = parseCustomWorkers([[RoutingWorker, { count: 2 }]], CustomWorker);
  const ports = createCustomWorkerPorts(1, rows);
  // Copy 1 hears the page, logic0 and copy 0, each on a port of its own (copy 0's own port to itself is the host's).
  assert.equal(ports.copies[1].heard.length, 3);
  assert.equal(ports.copies[0].to.RoutingWorker[0], null);
  assert.equal(customPortsOf(ports.logic[0]).length, 2);
  const heard = [];
  for (const port of ports.copies[1].heard) port.onmessage = (e) => heard.push(e.data.data);
  const table = tableOf(rows, counters);
  customWorkerRoutes.bind(table, ports.page, () => RoutingWorker); // this realm plays the page
  const logic0 = new CustomWorkerRoutes();
  logic0.bind(table, ports.logic[0]);
  const copy0 = new CustomWorkerRoutes();
  copy0.bind(table, ports.copies[0].to);
  try {
    assert.equal(RoutingWorker.send('page 1', 1), true);
    assert.equal(logic0.send(RoutingWorker, 'logic 1', 1), true);
    assert.equal(copy0.send(RoutingWorker, 'copy0 1', 1), true);
    assert.equal(RoutingWorker.send('page 2', 1), true);
    assert.equal(logic0.send(RoutingWorker, 'logic 2', 1), true);
    assert.equal(copy0.send(RoutingWorker, 'copy0 2', 1), true);
    await portsDeliver(() => heard.length >= 6);
    const from = (who) => heard.filter((d) => d.startsWith(who));
    assert.deepEqual(from('page'), ['page 1', 'page 2']);
    assert.deepEqual(from('logic'), ['logic 1', 'logic 2']);
    assert.deepEqual(from('copy0'), ['copy0 1', 'copy0 2']);
    assert.equal(new Int32Array(counters)[1], 6, 'unfinished until the copy\'s onMessage returns');
  } finally {
    customWorkerRoutes.unbind();
    logic0.unbind();
    copy0.unbind();
    for (const c of ports.copies) for (const p of c.heard) p.close();
  }
});

test('send ports to entities: a custom worker copy gets one to each logic worker, which hears it', async () => {
  const ports = Messages.createPorts(2, 1);
  assert.equal(ports.custom.length, 1);
  assert.equal(ports.custom[0].length, 2);
  const heard = [];
  ports.logic[1].customs[0].onmessage = (e) => heard.push(e.data);
  ports.custom[0][1].postMessage('to logic1');
  await portsDeliver(() => heard.length >= 1);
  assert.deepEqual(heard, ['to logic1']);
  for (const port of [...ports.page, ...ports.custom[0]]) port.close();
});
