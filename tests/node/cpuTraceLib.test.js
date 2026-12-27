// What a CPU trace says of each thread (tests/bench/cpuTraceLib.mjs), on made-up traces whose times are known.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeUrl, otherFilesText, readCpuTrace, summarizeCpuTrace, waitingFunctions } from '../bench/cpuTraceLib.mjs';
import { repoRoot } from '../bench/revWorktree.mjs';

const START = 5_000_000;
const node = (id, parent, functionName, url = '', lineNumber = -1) => ({ id, parent, callFrame: { functionName, url: url && `http://127.0.0.1:1${url}`, lineNumber } });

/** A trace of one thread: `samples` are [ms, node id, line] from the trace's start, each until the next. */
function traceOf(nodes, samples, marks = [], threadName = 'DedicatedWorker thread') {
  const timeDeltas = samples.map(([ms], i) => (ms - (i > 0 ? samples[i - 1][0] : 0)) * 1000);
  const lines = samples.map(([, , line]) => line ?? 0);
  return [
    { name: 'thread_name', pid: 1, tid: 7, args: { name: threadName } },
    { name: 'Profile', pid: 1, tid: 7, id: 'a', args: { data: { startTime: START } } },
    { name: 'ProfileChunk', pid: 1, tid: 7, id: 'a', args: { data: { cpuProfile: { nodes, samples: samples.map(([, id]) => id) }, timeDeltas, lines } } },
    // The page's own thread writes its marks after the workers' samples of the same time.
    ...marks.map(([name, ms]) => ({ name, cat: 'blink.user_timing', pid: 1, tid: 1, ts: START + ms * 1000 })),
  ];
}

async function summaryOf(events, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpu-trace-'));
  const file = path.join(dir, 'engine_trace.json');
  try {
    fs.writeFileSync(file, `{"traceEvents":[\n${events.map((e) => JSON.stringify(e)).join(',\n')}\n]}`);
    return summarizeCpuTrace(await readCpuTrace(file, opts));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const LOAD = 1;
const STEP = 2;
const HELP = 3;
const GC = 4;
const IDLE = 5;
const nodes = [
  node(LOAD, undefined, 'load', '/src/workers/spatialWorker.js', 99),
  node(STEP, undefined, 'step', '/src/workers/spatialWorker.js', 9),
  node(HELP, STEP, 'search', '/src/workers/nearestSearch.js', 3),
  node(GC, undefined, '(garbage collector)'),
  node(IDLE, undefined, '(idle)'),
];
// 4 s of load, then 10 ms of step, 60 of a helper, 20 of garbage collection and 10 idle; then the scene ends for 500 ms.
const samples = [[0, LOAD], [4000, STEP], [4010, HELP], [4070, GC], [4090, IDLE], [4100, LOAD], [4600, IDLE]];

test('only the window the page marked counts, not the scene\'s load nor its end', async () => {
  const s = await summaryOf(traceOf(nodes, samples, [['weed:window-begin', 4000], ['weed:window-end', 4100]]), { warmupMs: 3000 });
  assert.deepEqual(s.window, { fromMs: 4000, durationMs: 100, marked: true });
  const [t] = s.threads;
  assert.equal(t.windowMs, 100);
  assert.deepEqual(t.self.map((f) => [f.key, f.ms]), [
    ['search /src/workers/nearestSearch.js:4', 60], ['(garbage collector)', 20], ['step /src/workers/spatialWorker.js:10', 10],
  ]);
});

test('a trace without the marks begins warmupMs after it starts, and says it is not the measured window', async () => {
  const s = await summaryOf(traceOf(nodes, samples), { warmupMs: 3500 });
  assert.deepEqual([s.window.fromMs, s.window.marked], [3500, false]);
});

test('a thread is the worker whose entry file it runs, however busy a helper\'s file is', async () => {
  const s = await summaryOf(traceOf(nodes, samples), { fromMs: 4000, durationMs: 100 });
  assert.equal(s.threads[0].kind, 'spatial');
  assert.ok(s.kinds.spatial.self.some((f) => f.key === '(garbage collector)'), 'the kind\'s table keeps the collector');
  assert.ok(!s.threads[0].hotLines.some((h) => h.fn === '(garbage collector)'), 'it is no function with lines');
});

test('the time a thread waits for another is no work of the function that waits', async () => {
  const file = '/src/util/wordLock.js';
  const text = fs.readFileSync(path.join(repoRoot, file), 'utf8').split(/\r?\n/);
  const waitLine = text.findIndex((l) => l.includes('Atomics.wait(i32')) + 1;
  const box2d = '/src/box2d/box2dWasm.wasm';
  const [parked] = waitingFunctions(fs.readFileSync(path.join(repoRoot, box2d)));
  const frames = [
    node(1, undefined, 'lock', file, waitLine - 3), node(2, undefined, `wasm-function[${parked}]`, box2d, 0),
    node(3, undefined, `wasm-function[${parked + 1}]`, box2d, 0), node(4, undefined, '(idle)'),
  ];
  const s = await summaryOf(traceOf(frames, [[0, 1, 1], [10, 1, waitLine], [40, 2, 1], [80, 3, 1], [95, 4], [100, 4]]), { fromMs: 0, durationMs: 100 });
  const [t] = s.threads;
  assert.deepEqual([t.busyMs, Math.round(t.waitMsPerS)], [25, 700]);
  assert.deepEqual(t.self.map((f) => f.ms), [15, 10]);
  assert.deepEqual(t.waits.map((w) => w.ms), [40, 30]);
});

test('a trace of another tree is read in that tree\'s text; in this one\'s, its files are named', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'other-tree-'));
  const [older, wasm] = ['/src/util/wordLock.js', '/src/box2d/box2dWasm.wasm'];
  try {
    fs.mkdirSync(path.join(root, 'src/util'), { recursive: true });
    fs.writeFileSync(path.join(root, older), ['export function parks(i32) {', '  Atomics.wait(i32, 0, 0);', '}', 'export class Word {', '  constructor() {}', '}'].join('\n'));
    const frames = [
      node(1, undefined, 'parks', older, 0), node(2, undefined, 'Word', older, 4), node(3, undefined, '(anonymous)', older, 2),
      // What the runner adds to a file it serves, and a wasm file: no evidence.
      node(4, undefined, 'added', older, 90), node(5, undefined, 'wasm-function[1]', wasm, 0),
    ];
    const trace = traceOf(frames, [[0, 1, 2], [30, 2, 5], [35, 3, 3], [40, 4, 91], [50, 5, 1], [60, 1, 1]]);
    const window = { fromMs: 0, durationMs: 60 };
    const there = await summaryOf(trace, { ...window, root });
    assert.deepEqual(there.otherFiles, []);
    assert.equal(there.threads[0].waits[0].ms, 30);
    assert.equal(there.threads[0].hotLines.find((h) => h.fn.startsWith('Word ')).lines[0].text, 'constructor() {}');

    const here = await summaryOf(trace, window);
    assert.deepEqual(here.otherFiles, [older]);
    assert.equal(here.threads[0].waits.length, 0);
    assert.match(otherFilesText(here.otherFiles, 'D:/here'), /^NOT the code that ran, in D:\/here: \/src\/util\/wordLock\.js\. .*--root/);
    assert.equal(otherFilesText(there.otherFiles, root), '');

    fs.rmSync(path.join(root, older));
    fs.mkdirSync(path.join(root, 'src/workers'));
    fs.writeFileSync(path.join(root, 'src/workers/spatialWorker.js'), 'export {};');
    assert.deepEqual((await summaryOf(traceOf(nodes, samples), { fromMs: 0, root })).otherFiles, ['/src/workers/nearestSearch.js'], 'a file it has not');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the functions of a wasm file that hold a wait instruction', () => {
  const section = (id, ...bytes) => [id, bytes.length, ...bytes];
  const body = (...code) => [code.length + 2, 0, ...code, 0x0b];
  const wasm = Uint8Array.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, 1, 0x60, 0, 0), // one type: () -> ()
    ...section(2, 1, 1, 0x61, 1, 0x62, 0, 0), // one import, so the bodies are functions 1, 2 and 3
    ...section(3, 3, 0, 0, 0),
    ...section(5, 1, 3, 1, 1), // a shared memory
    ...section(10, 3,
      ...body(0x41, 0, 0x41, 1, 0xfe, 0x00, 2, 0, 0x1a), // memory.atomic.notify
      ...body(0x41, 0, 0x41, 0, 0x42, 0x7f, 0xfe, 0x01, 2, 0, 0x1a), // memory.atomic.wait32
      ...body(0x41, 0, 0x42, 0, 0x42, 0x7f, 0xfe, 0x02, 3, 0, 0x1a)), // memory.atomic.wait64
  ]);
  assert.ok(WebAssembly.validate(wasm));
  assert.deepEqual([...waitingFunctions(wasm)], [2, 3]);
});

test('the main thread is the page\'s, not that of a page of the browser\'s own', async () => {
  const kindOf = async (url) => (await summaryOf(traceOf([node(1, undefined, 'f', url, 0)], [[0, 1], [10, 1]], [], 'CrRendererMain'), { fromMs: 0 })).threads[0].kind;
  assert.equal(await kindOf('/src/core/scene.js'), 'main');
  const own = traceOf([{ id: 1, callFrame: { functionName: 'f', url: 'chrome://resources/lit.js', lineNumber: 0 } }], [[0, 1], [10, 1]], [], 'CrRendererMain');
  assert.equal((await summaryOf(own, { fromMs: 0 })).threads[0].kind, 'other');
});

test('a path keeps its line and loses its query', () => {
  assert.equal(normalizeUrl('http://127.0.0.1:8/src/a.js?v=3'), '/src/a.js');
  assert.equal(normalizeUrl('http://127.0.0.1:8/src/a.js?copy=2&b=1:3:19'), '/src/a.js:3:19');
  assert.equal(normalizeUrl('/src/a.js:3:19'), '/src/a.js:3:19');
});
