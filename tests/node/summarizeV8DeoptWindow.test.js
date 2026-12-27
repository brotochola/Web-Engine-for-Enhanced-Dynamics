// What counts as steady in V8's deopt log, and whose deopt it is (tests/bench/summarizeV8Deopt.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { functionAt, windowOfLog } from '../bench/summarizeV8Deopt.mjs';
import { repoRoot } from '../bench/revWorktree.mjs';

test('the measured window, on the clock of a log that starts when its worker does', () => {
  assert.deepEqual(windowOfLog(10_000, { begin: 16_000, end: 24_000 }, 6000), { from: 6e6, to: 14e6 });
  assert.deepEqual(windowOfLog(12_500, { begin: 16_000, end: 24_000 }, 6000), { from: 3.5e6, to: 11.5e6 }, 'a worker born later');
  assert.deepEqual(windowOfLog(10_000, null, 6000), { from: 6e6, to: Infinity }, 'logs without it: what came after the warm-up');
  assert.throws(() => windowOfLog(0, { begin: 16_000, end: 24_000 }, 6000), /birth time/);
});

test('a place is in the last function that starts before it, of all V8 compiled', () => {
  const at = (name, line, col) => [`${line}:${col}`, { name, url: '/src/a.js', line, col }];
  const starts = new Map([['/src/a.js', new Map([at('second', 20, 3), at('first', 1, 1), at('inline', 20, 30)])]]);
  assert.equal(functionAt('/src/a.js:5:9', starts).name, 'first');
  assert.equal(functionAt('/src/a.js:20:12', starts).name, 'second');
  assert.equal(functionAt('/src/a.js:21:1', starts).name, 'inline');
  assert.equal(functionAt('/src/b.js:5:9', starts), null);
});

test('a worker that logs nothing after it started has no steady deopt; the most repeated come first, with their function', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v8deopt-'));
  try {
    const url = 'http://127.0.0.1:1';
    const deopt = (ms, where) => `code-deopt,${ms * 1000},128,0x7ff600001000,-1,3210,deopt-eager,<${url}${where}>,wrong map`;
    const fn = (name, where) => `code-creation,Function,10,1000,0x10,96,${name} ${url}${where},0x1,~`;
    // The quiet worker's last line is a second after its start; the run went on for eight more.
    fs.writeFileSync(path.join(dir, 'isolate-0x1-7-v8.log'), [fn('update', '/src/workers/spatialWorker.js:10:9'), deopt(1000, '/src/workers/spatialWorker.js:12:3')].join('\n'));
    fs.writeFileSync(path.join(dir, 'isolate-0x2-7-v8.log'), [
      fn('update', '/src/workers/logicWorker.js:10:9'), fn('hot', '/src/util/a.js?copy=1:1:9'), fn('cold', '/src/util/a.js:30:9'),
      deopt(4000, '/src/util/a.js:33:5'), deopt(5000, '/src/util/a.js:33:5'), deopt(6000, '/src/util/a.js:2:5'), deopt(9500, '/src/util/a.js:2:5'),
    ].join('\n'));
    const born = Math.max(...fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).birthtimeMs));
    fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ begin: born + 2000, end: born + 9000 }));
    const cpu = path.join(dir, 'cpu-summary.json');
    fs.writeFileSync(cpu, JSON.stringify({ kinds: { logic: { self: [{ key: 'hot /src/util/a.js:1', ms: 70 }] } } }));
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/summarizeV8Deopt.mjs'), dir, '--cpu', cpu], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const { rankedSteadyDeopts: rows, deoptLines } = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
    assert.equal(deoptLines, 5);
    assert.deepEqual(rows.map((x) => [x.fn, x.steadyCount, x.selfMs, x.workers]), [
      ['cold /src/util/a.js:30', 2, 0, 'logic 2'],
      ['hot /src/util/a.js:1', 1, 70, 'logic 1'],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
