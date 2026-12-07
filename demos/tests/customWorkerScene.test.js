import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

// DX-CUSTOMWORKER's demo (demos/customWorkerScene/): its declaration, and each worker's work on its own. The engine's
// side (the host, the routes) is tested in tests/node/customWorker*.test.js.

const WEED = (await import('../../src/index.js')).default;
const { CustomWorkerScene } = await import('../customWorkerScene/customWorkerScene.js');
const { HeatWorker } = await import('../customWorkerScene/heatWorker.js');
const { SlowMathWorker } = await import('../customWorkerScene/slowMathWorker.js');
const { Dot, COPY_COLORS } = await import('../customWorkerScene/dot.js');
const { HeatGrid, HEAT_COLS, HEAT_ROWS, heatCellAt, WORLD_W, WORLD_H } = await import('../customWorkerScene/heatGrid.js');

test('the scene declares three worker copies: HeatWorker at 10 steps a second, two SlowMathWorkers without update', () => {
  const log = console.log;
  console.log = () => {};
  let scene;
  try {
    scene = new CustomWorkerScene({});
  } finally {
    console.log = log;
  }
  assert.deepEqual(scene.customWorkerCopies.map((c) => c.workerName), ['HeatWorker0', 'SlowMathWorker0', 'SlowMathWorker1']);
  assert.deepEqual(scene.customWorkerRowNames, ['HeatWorker', 'SlowMathWorker #0', 'SlowMathWorker #1']);
  assert.equal(scene.customWorkerRows[0].fixedFps, 10);
  assert.ok(HeatWorker.prototype instanceof WEED.CustomWorker && SlowMathWorker.prototype instanceof WEED.CustomWorker);
  assert.equal(typeof HeatWorker.prototype.update, 'function');
  assert.equal(SlowMathWorker.prototype.update, undefined, 'it runs on messages alone');
});

test('HeatWorker writes a warm spot into HeatGrid: 1 at its centre, falling off around it', () => {
  HeatGrid.initialize(new SharedArrayBuffer(WEED.SharedResource.getBufferSize(HeatGrid.schema)), HeatGrid.schema);
  const worker = new HeatWorker();
  worker.update(1, 100);
  const heat = Array.from(HeatGrid.heat);
  assert.equal(heat.length, HEAT_COLS * HEAT_ROWS);
  assert.ok(heat.every((h) => h >= 0 && h <= 1));
  const peak = heat.indexOf(Math.max(...heat));
  assert.ok(heat[peak] > 0.9, `the spot's cell: ${heat[peak]}`);
  assert.ok(Math.min(...heat) < 0.01, 'cold far from it');
  assert.equal(heatCellAt(WORLD_W - 1, WORLD_H - 1), HEAT_COLS * HEAT_ROWS - 1);
  assert.equal(heatCellAt(-5, -5), 0, 'clamped to the grid');
});

test('SlowMathWorker works about 100 ms, then answers the dot with its copy and the scene with an object', () => {
  const worker = new SlowMathWorker();
  worker.workerIndex = 1;
  const fast = [];
  const toScene = [];
  const sendFast = Object.getOwnPropertyDescriptor(Dot, 'sendFast');
  const sceneSend = Object.getOwnPropertyDescriptor(WEED.Scene, 'send');
  Object.defineProperty(Dot, 'sendFast', { value: (numbers, i) => fast.push([numbers, i]), configurable: true, writable: true });
  Object.defineProperty(WEED.Scene, 'send', { value: (data) => toScene.push(data), configurable: true, writable: true });
  const start = performance.now();
  try {
    worker.onMessage({ dot: 7, n: 3 });
  } finally {
    if (sendFast) Object.defineProperty(Dot, 'sendFast', sendFast);
    else delete Dot.sendFast;
    if (sceneSend) Object.defineProperty(WEED.Scene, 'send', sceneSend);
    else delete WEED.Scene.send;
  }
  const took = performance.now() - start;
  assert.ok(took >= 99 && took < 1000, `${took} ms`);
  assert.deepEqual(fast, [[1, 7]]);
  assert.equal(toScene.length, 1);
  assert.equal(toScene[0].answeredBy, 1);
  assert.equal(toScene[0].dot, 7);
  assert.equal(typeof toScene[0].result, 'number');
});

test('a dot flashes in the colour of the copy that answered it', () => {
  const dot = { dotFlash: { frames: 0, tint: 0 } };
  Dot.prototype.onMessage.call(dot, 1);
  assert.equal(dot.dotFlash.tint, COPY_COLORS[1]);
  assert.ok(dot.dotFlash.frames > 0);
});
