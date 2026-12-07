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
// field; only initialize(), which runs before the loop, may add one.

/**
 * Fields `this.X =` writes in a class's methods other than the constructor and
 * initialize (and the methods in `bootMethods`, which also run before the frame
 * loop), from the source.
 */
function fieldsWrittenAfterBoot(file, className, bootMethods = []) {
  // A worker's file by its name (src/workers/), any other class's by its path under src/ (N-256's src/render/pixi/).
  const at = file.includes('/') ? `../../src/${file}` : `../../src/workers/${file}`;
  const lines = fs.readFileSync(new URL(at, import.meta.url), 'utf8').split('\n');
  const start = lines.findIndex((l) => new RegExp(`^(?:export )?class ${className}\\b`).test(l));
  assert.ok(start >= 0, `class ${className} in ${file}`);
  const indent = lines.slice(start + 1).find((l) => l.trim()).match(/^ */)[0].length;
  const header = new RegExp(`^ {${indent}}(?:static\\s+|async\\s+)*([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)\\s*\\{\\s*$`);
  const write = /this\.([A-Za-z_$][\w$]*)\s*(?:=(?!=)|\|\|=|\?\?=)/g;
  const comment = /^\s*(?:\/\/|\*|\/\*)/;
  const out = new Map();
  let method = null;
  for (let i = start + 1; i < lines.length && !/^}/.test(lines[i]); i++) {
    const m = lines[i].match(header);
    if (m && !/^(if|for|while|switch|catch)$/.test(m[1])) method = m[1];
    if (method === 'constructor' || method === 'initialize' || bootMethods.includes(method) || comment.test(lines[i])) continue;
    for (const w of lines[i].matchAll(write)) {
      if (!out.has(w[1])) out.set(w[1], `${method}, line ${i + 1}`);
    }
  }
  return out;
}

function quietly(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    fn();
  } finally {
    console.warn = warn;
  }
}

// E-250: spatial, particle and logic run per-frame methods on `this` too. A few of their fields are bound once by
// initialize (AbstractWorker's or a method it calls) as a typed array whose class follows the pool's or the entity
// id's width, Uint16Array or Uint32Array: declared before that, as null or a guessed class, V8 would type the field
// Any (E-71), so they are born in initialize, before the frame loop, and listed here.
const BOUND_BY_INITIALIZE = {
  ParticleWorker: ['activeParticlesData', 'visibleParticlesData', 'visibleDecorationsData', 'visibleBulletsData'],
  LogicWorker: ['_tickAllScratch'],
};
// E-350: AbstractWorker's own methods run on every worker too (the frame loop, pause, resume, a resize message), so
// each worker's check also scans them. These run before the frame loop, from the 'init' message: what they bind is
// born then, as initialize's is.
const ABSTRACT_BOOT_METHODS = ['initializeCommonBuffers', 'initializeAllComponents', 'registerCoreClasses', 'initSeededRandom', 'initializeWorkerPorts'];
const abstractWritten = fieldsWrittenAfterBoot('abstractWorker.js', 'AbstractWorker', ABSTRACT_BOOT_METHODS);
// N-256 PW-2: the renderer's initialize is a list of steps, each called from it alone, before the frame loop: what they
// write may be born there, as initialize's own writes may.
const INITIALIZE_STEPS = {
  PixiRenderer: [
    '_reportGpuInfo', '_fetchParticleShaders', '_readRendererConfig', '_bindRendererViews', '_loadAssets', '_initDecals',
    '_initRenderQueue', '_initCastedShadows', '_bindKernels', '_initEntitiesLayer', '_initLighting', '_initSun',
    '_initLayersAndPrograms',
  ],
};
for (const [file, selfKey, className, minFields] of [
  ['preRenderWorker.js', 'preRenderWorker', 'PreRenderWorker', 40],
  ['pixiWorker.js', 'pixiRenderer', 'PixiRenderer', 40],
  ['spatialWorker.js', 'spatialWorker', 'SpatialWorker', 10],
  ['particleWorker.js', 'particleWorker', 'ParticleWorker', 10],
  ['logicWorker.js', 'logicWorker', 'LogicWorker', 10],
  // DX-CUSTOMWORKER: the host of a game's own worker class runs AbstractWorker's frame loop and its own message path.
  ['customWorkerHost.js', 'customWorkerHost', 'CustomWorkerHost', 3],
]) {
  test(`${className}: every field a later path writes exists from the constructor`, async () => {
    const worker = await loadWorker(file, selfKey);
    const steps = INITIALIZE_STEPS[className] || [];
    if (steps.length) {
      // Each step is called once, by initialize: none runs on a frame path, where its writes would count.
      const source = fs.readFileSync(new URL(`../../src/workers/${file}`, import.meta.url), 'utf8');
      const init = source.slice(source.indexOf('  async initialize(data) {'), source.indexOf('\n  }\n', source.indexOf('  async initialize(data) {')));
      for (const step of steps) {
        assert.equal(source.split(`this.${step}(`).length - 1, 1, `${step} is called once`);
        assert.ok(init.includes(`this.${step}(`), `${step} is called by initialize`);
      }
    }
    const written = fieldsWrittenAfterBoot(file, className, steps);
    assert.ok(written.size > minFields, `the scan found the frame paths (${written.size} fields)`);
    assert.ok(abstractWritten.size > 5, `the scan found AbstractWorker's frame paths (${abstractWritten.size} fields)`);
    for (const [name, at] of abstractWritten) if (!written.has(name)) written.set(name, `AbstractWorker.${at}`);
    const bound = BOUND_BY_INITIALIZE[className] || [];
    const missing = [...written].filter(([name]) => !Object.hasOwn(worker, name) && !bound.includes(name));
    assert.deepEqual(
      missing.map(([name, at]) => `${name} (${at})`),
      [],
      'declare these in the constructor',
    );
  });
}

// N-256: the renderer's subsystems that moved out of pixiWorker.js into classes of their own (src/render/pixi/) keep the
// rule there: a field one of their methods writes exists from their constructor.
/** Fields a subsystem's method writes by name (`this[key]`), which the scan cannot see (PW-8's keyed columns passes). */
const BY_NAME_FIELDS = { PixiShadowMaps: ['sunMapKeyedColumns', 'lampMapKeyedColumns'] };
for (const [file, className, minFields, make] of [
  ['render/pixi/assets.js', 'PixiAssets', 15, async () => new (await import('../../src/render/pixi/assets.js')).PixiAssets({})],
  ['render/pixi/scenery.js', 'PixiScenery', 5, async () => new (await import('../../src/render/pixi/scenery.js')).PixiScenery({})],
  ['render/pixi/meshLayers.js', 'PixiMeshLayers', 3, async () => new (await import('../../src/render/pixi/meshLayers.js')).PixiMeshLayers({})],
  ['render/pixi/customLayers.js', 'PixiCustomLayers', 5, async () => new (await import('../../src/render/pixi/customLayers.js')).PixiCustomLayers({})],
  ['render/pixi/lookShaders.js', 'PixiLookShaders', -1, async () => new (await import('../../src/render/pixi/lookShaders.js')).PixiLookShaders({})],
  ['render/pixi/lookPasses.js', 'PixiLookPasses', -1, async () => new (await import('../../src/render/pixi/lookPasses.js')).PixiLookPasses({})],
  ['render/pixi/glowLayer.js', 'PixiGlowLayer', 4, async () => new (await import('../../src/render/pixi/glowLayer.js')).PixiGlowLayer({})],
  ['render/pixi/shadowMaps.js', 'PixiShadowMaps', 8, async () => new (await import('../../src/render/pixi/shadowMaps.js')).PixiShadowMaps({})],
  ['render/pixi/lampMap.js', 'PixiLampMap', 15, async () => new (await import('../../src/render/pixi/lampMap.js')).PixiLampMap({})],
  ['render/pixi/lighting.js', 'PixiLighting', 20, async () => new (await import('../../src/render/pixi/lighting.js')).PixiLighting({})],
  ['render/pixi/floorNormalPass.js', 'PixiFloorNormals', 3, async () => new (await import('../../src/render/pixi/floorNormalPass.js')).PixiFloorNormals({})],
  ['render/pixi/lightTick.js', 'PixiLightTick', 8, async () => new (await import('../../src/render/pixi/lightTick.js')).PixiLightTick({})],
  ['render/pixi/decalTiles.js', 'PixiDecalTiles', 1, async () => new (await import('../../src/render/pixi/decalTiles.js')).PixiDecalTiles({})],
  ['render/pixi/screenLayers.js', 'PixiScreenLayers', 1, async () => new (await import('../../src/render/pixi/screenLayers.js')).PixiScreenLayers({})],
]) {
  test(`${className}: every field its methods write exists from the constructor`, async () => {
    const subsystem = await make();
    const written = fieldsWrittenAfterBoot(file, className);
    assert.ok(written.size > minFields, `the scan found its methods (${written.size} fields)`);
    const missing = [...written].filter(([name]) => !Object.hasOwn(subsystem, name));
    assert.deepEqual(missing.map(([name, where]) => `${name} (${where})`), [], 'declare these in the constructor');
    // A method that picks its field by name (`this[key] = …`) is out of the scan's sight: its fields, listed, too.
    const source = fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
    const dynamic = BY_NAME_FIELDS[className] || [];
    assert.equal(/this\[[^\]]+\]\s*=(?!=)/.test(source), dynamic.length > 0, 'a field written by name is listed in BY_NAME_FIELDS');
    assert.deepEqual(dynamic.filter((name) => !Object.hasOwn(subsystem, name)), [], 'declare these in the constructor');
  });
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
