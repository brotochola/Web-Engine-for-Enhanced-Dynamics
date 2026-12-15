import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { loadWorker } from '../bench/workerHarness.mjs';
import { computeBufferSize, createViews } from '../../src/render/renderQueueLayout.js';

// N-32. A field a worker first writes after its frame loop starts changes the
// worker's hidden class, and V8 throws away every optimized method that
// checked the old one. The first "render queue full" warning did that in the
// particle-emit stress scene: one pre-render method then deoptimized every
// frame for ~8 s until V8 re-optimized it. The constructors now declare every
// field; only initialize(), which runs before the loop, may add one. The lint
// checks that on the source (weed/fields-in-constructor, eslint.config.js);
// the tests below check the shapes of running workers.

function quietly(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    fn();
  } finally {
    console.warn = warn;
  }
}

// E-350. A field whose first value is a Smi (0) and that later holds a fraction changes representation on its first
// fractional write, from Smi to double, which moves the object to a new map: a deopt of every method that saw the old
// one, once per worker. A field that holds fractions starts as a double: -0 (falsy, and equal to 0 in every comparison
// and sum) or NaN where it must read as "none".
/** A number V8 stores as a Smi: an integer in the 31-bit range, not -0 (a double). */
function isSmi(x) {
  return Number.isInteger(x) && !Object.is(x, -0) && x >= -(2 ** 30) && x < 2 ** 30;
}
/** The object's own number fields and those of the plain objects it holds, by dotted path. */
function numberFields(obj) {
  const out = new Map();
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') out.set(k, v);
    else if (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      for (const [g, x] of Object.entries(v)) if (typeof x === 'number') out.set(`${k}.${g}`, x);
    }
  }
  return out;
}
// The fields every worker's frame writes a fraction into (AbstractWorker's timing), and those a worker of its own
// writes a fraction into that the frame-timing run below does not reach (tests/bench/fieldTypeAudit.mjs lists them
// from a running scene).
const FRACTION_FIELDS = [
  'accumulatedTime', 'currentFPS', 'stepTimeThisFrame', 'messageTimeThisFrame', 'idleTimeThisFrame', '_lastFrameEndAt',
  '_injectedDeltaTime', '_timing.deltaTime', '_timing.dtRatio',
];
const FRACTION_FIELDS_BY_CLASS = {};
for (const [file, selfKey, className] of [
  ['preRenderWorker.js', 'preRenderWorker', 'PreRenderWorker'],
  ['lightingWorker.js', 'lightingWorker', 'LightingWorker'],
  ['pixiWorker.js', 'pixiRenderer', 'PixiRenderer'],
  ['spatialWorker.js', 'spatialWorker', 'SpatialWorker'],
  ['particleWorker.js', 'particleWorker', 'ParticleWorker'],
  ['logicWorker.js', 'logicWorker', 'LogicWorker'],
  ['customWorkerHost.js', 'customWorkerHost', 'CustomWorkerHost'],
]) {
  test(`${className}: fields that hold fractions start as doubles`, async () => {
    const worker = await loadWorker(file, selfKey);
    const birth = numberFields(worker);
    const listed = [...FRACTION_FIELDS, ...(FRACTION_FIELDS_BY_CLASS[className] || [])];
    const missing = listed.filter((f) => !birth.has(f));
    assert.deepEqual(missing, [], 'declared from the constructor');
    // A frame's timing on a fresh worker: a fractional wall delta writes fractions into whatever it times.
    worker.lastFrameTime = performance.now() - 16.3;
    worker.updateFrameTiming();
    const after = numberFields(worker);
    const timed = [...after].filter(([f, v]) => !Number.isInteger(v) && birth.has(f)).map(([f]) => f);
    assert.ok(timed.includes('currentFPS') && timed.includes('_timing.dtRatio'), `the timing ran (${timed.join(' ')})`);
    const smi = [...new Set([...listed, ...timed])].filter((f) => isSmi(birth.get(f)));
    assert.deepEqual(smi.map((f) => `${f} (${birth.get(f)})`), [], 'start these as doubles (-0, or NaN for "none")');
  });
}

test('pre-render: the first full-queue and missing-texture warnings keep the worker\'s shape', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const keys = Object.keys(pre);
  quietly(() => {
    // A fresh worker has renderQueueMaxItems 0, so the first row is an overflow.
    pre._writeRenderable(0, 1, 0);
    pre._warnMissingTexture('n32', 'missing');
  });
  assert.equal(pre._renderQueueOverflowWarned, true, 'the overflow path ran');
  assert.ok(pre._missingTextureWarns.has('n32'), 'the missing-texture path ran');
  assert.deepEqual(Object.keys(pre), keys);
});

test('pre-render: the emit ref declares every column emitSpriteQueue puts on it', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const src = fs.readFileSync(new URL('../../src/workers/preRenderWorker.js', import.meta.url), 'utf8');
  const written = new Set([...src.matchAll(/\bref\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((m) => m[1]));
  const missing = [...written].filter((name) => !Object.hasOwn(pre._emitRef, name));
  assert.deepEqual(missing, [], 'add these to the _emitRef literal');
});

// E-71. A column declared null has field type Any in V8, so optimized code
// checks the array's class before it indexes it. Declared as an empty array of
// the class its view will have, the field keeps that type.
test('pre-render: render-queue columns start as arrays of their view\'s class', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const views = createViews(new SharedArrayBuffer(computeBufferSize(4)), 4);
  // count stays null: it is written once a frame, and RENDER_QUEUE_SIZE reads 0 while it is.
  const columns = Object.keys(views).filter((name) => name !== 'count');
  assert.ok(columns.length >= 24, `the layout's columns (${columns.length})`);
  const wrong = columns
    .map((name) => [`renderQueue${name[0].toUpperCase()}${name.slice(1)}`, views[name].constructor])
    .filter(([field, Ctor]) => !(pre[field] instanceof Ctor))
    .map(([field, Ctor]) => `${field} (want ${Ctor.name})`);
  assert.deepEqual(wrong, []);
});
