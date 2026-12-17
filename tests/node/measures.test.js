// The measures kept (scripts/measures.mjs, DX-MEASURES): what a fetched measure:all leaves, and two sides compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MEASURES_DIR, compareKernels, compareScenes, listMeasures, measureOf, measureOfCurves } from '../../scripts/measures.mjs';

function ciOut(jobs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-measures-'));
  for (const [id, machineKey, cpu, result] of jobs) {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'job.json'), JSON.stringify({ id, machineKey, machine: { cpu, threads: 4 }, started: '2026-11-25T01:00:00Z' }));
    fs.writeFileSync(path.join(dir, id, 'result.json'), JSON.stringify(result));
  }
  return dir;
}
const sweep = (a, b) => ({
  kind: 'sweep',
  rows: [{
    type: 'revs', label: 'ray', kernel: 'rayMicrobench',
    metrics: { 'cases.x.opsPerSec': { higher: true, a: [a, a, a], b: [b, b, b] }, 'cases.y.nsPerOp': { higher: false, a: [100, 100, 100], b: [50, 50, 50] } },
  }, { type: 'revs', label: 'dead', error: 'exit 1' }],
});

test('a measure keeps every round and pair of both sides, by VM, and nothing of the jobs that timed nothing', () => {
  const scene = { scene: 'boids', query: '', changed: [], a: [{ ms: { logic: 1.23456 }, frames: { logic: 480 } }], b: [{ ms: { logic: 1.1 }, frames: { logic: 479 } }] };
  const dir = ciOut([
    ['k-linux-1-s1', 'linux', 'Xeon', sweep(100.12345, 120)],
    ['s-linux-1', 'linux', 'Xeon', { kind: 'sceneAb', mode: 'window', rows: [scene, { scene: 'gone', error: 'x' }] }],
    ['t-linux-1', 'linux', 'Xeon', { kind: 'tests', suites: {} }],
  ]);
  try {
    const m = measureOf('x', '2026-11-25', dir, { a: 'aaaa', b: 'bbbb', factsA: { bytes: 1 }, factsB: { bytes: 2 } });
    assert.deepEqual(Object.keys(m.vms), ['k-linux-1-s1', 's-linux-1']);
    assert.deepEqual(Object.keys(m.kernels), ['ray']);
    assert.deepEqual(m.kernels.ray.cases['cases.x.opsPerSec'], { higher: true, vms: { 'k-linux-1-s1': { a: [100.1, 100.1, 100.1], b: [120, 120, 120] } } });
    assert.deepEqual(m.scenes, { boids: { query: '', changed: [], workers: { logic: { 's-linux-1': { a: [1.235], b: [1.1], framesA: [480], framesB: [479] } } } } });
    assert.equal(m.mode, 'window');
    assert.deepEqual(m.exact, { a: { bytes: 1 }, b: { bytes: 2 } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two measures are compared on the CPU models both saw', () => {
  const one = ciOut([['k-linux-1-s1', 'linux', 'Xeon', sweep(100, 100)]]);
  const two = ciOut([['k-linux-1-s1', 'linux', 'Xeon', sweep(1, 110)], ['k-linux-2-s1', 'linux', 'EPYC', sweep(1, 999)]]);
  try {
    const a = { file: 'a', ...measureOf('a', 'd', one, null) };
    const b = { file: 'b', ...measureOf('b', 'd', two, null) };
    const rows = compareKernels(a, 'b', b, 'b');
    const x = rows.find((r) => r.case === 'cases.x.opsPerSec');
    assert.deepEqual([x.cpu, x.vms], ['Xeon', [1, 1]]);
    assert.ok(Math.abs(x.log - Math.log(1.1)) < 1e-6, `${x.log}`);
    // The same measure's two sides: in the same VM, and a lower time is a higher rate.
    const own = compareKernels(a, 'a', a, 'b').find((r) => r.case === 'cases.y.nsPerOp');
    assert.ok(Math.abs(own.log - Math.log(2)) < 1e-6);
  } finally {
    fs.rmSync(one, { recursive: true, force: true });
    fs.rmSync(two, { recursive: true, force: true });
  }
});

test('the kept measures read, each with both sides\' revisions and its VMs\' CPUs', () => {
  for (const m of listMeasures()) {
    assert.match(m.file, /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.json$/);
    // A one-sided measure (this PC's scaling curves) has no side a.
    assert.match(`${m.a ?? 'none'} ${m.b}`, /^([0-9a-f]{40}|none) [0-9a-f]{40}$/, m.file);
    assert.ok(Object.values(m.vms).every((v) => v.cpu), m.file);
  }
  assert.ok(fs.existsSync(MEASURES_DIR));
});

test('a scene worker of a measure: its VMs\' own differences, whether they agree, and why it is not to be read', () => {
  const run = (ms, frames) => ({ ms: { logic: ms }, frames: { logic: frames } });
  const scene = (a, b, frames) => ({ kind: 'sceneAb', mode: 'shell', rows: [{ scene: 'boids', query: '', changed: ['demos/x.js'], a: [run(a, 480)], b: [run(b, frames)] }] });
  const one = ciOut([['s-linux-1', 'linux', 'Xeon', scene(1, 2, 470)], ['s-linux-2', 'linux', 'EPYC', scene(2, 3.8, 470)]]);
  const two = ciOut([['s-linux-1', 'linux', 'Xeon', scene(1, 2, 12)], ['s-linux-2', 'linux', 'EPYC', scene(2, 1.5, 12)]]);
  try {
    const a = { file: 'a', ...measureOf('a', 'd', one, null) };
    const [row] = compareScenes(a, 'a', a, 'b');
    assert.deepEqual([row.x, row.y, row.agree, row.doubt, row.changed, row.vms], [1.5, 2.9, true, null, ['demos/x.js'], [2, 2]]);
    assert.ok(Math.abs(row.log - (Math.log(2) + Math.log(1.9)) / 2) < 1e-6);
    const b = { file: 'b', ...measureOf('b', 'd', two, null) };
    const [cold] = compareScenes(b, 'a', b, 'b');
    assert.deepEqual([cold.agree, cold.doubt], [false, 'few frames']);
  } finally {
    fs.rmSync(one, { recursive: true, force: true });
    fs.rmSync(two, { recursive: true, force: true });
  }
});

test('a measure of a revision before the misc worker\'s rename (its worker \'particle\') pairs with today\'s', () => {
  const vms = { v1: { machine: 'linux', cpu: 'Xeon' } };
  const measure = (worker, ms) => ({ file: worker, vms, scenes: { boids: { workers: { [worker]: { v1: { a: [ms], b: [ms], framesA: [480], framesB: [480] } } } } } });
  const [row] = compareScenes(measure('particle', 1), 'b', measure('misc', 2), 'b');
  assert.deepEqual([row.worker, row.x, row.y], ['misc', 1, 2]);
});

test('scaling curves kept as a one-sided measure: a scene a load, each worker once, and compared on side b only', () => {
  const vm = { id: 'pc-1', machine: 'pc', cpu: 'Ryzen, GTX', threads: 16, node: 'v22', v8: '12' };
  const curve = (ms) => ({ scene: 'S', knob: 'n', points: [
    { load: 2000, entities: 2000, workers: [{ id: 'spatial', meanMs: 2 * ms, frames: 300 }, { id: 'logic', meanMs: null, frames: 0 }] },
    { load: 1000, entities: 1000, workers: [{ id: 'spatial', meanMs: ms, frames: 301 }] },
  ] });
  const x = { file: 'x', ...measureOfCurves('x', 'd', 'f'.repeat(40), [curve(1)], vm) };
  const y = { file: 'y', ...measureOfCurves('y', 'd', 'e'.repeat(40), [curve(1.5)], vm) };
  assert.deepEqual(Object.keys(x.scenes), ['S n=1000', 'S n=2000']);
  assert.deepEqual(x.scenes['S n=2000'], { query: 'n=2000', changed: null, workers: { spatial: { 'pc-1': { a: [], b: [2], framesA: [], framesB: [300] } } } });
  assert.equal(x.a, null);
  const rows = compareScenes(x, 'b', y, 'b');
  assert.deepEqual(rows.map((r) => [r.scene, r.x, r.y]), [['S n=1000', 1, 1.5], ['S n=2000', 2, 3]]);
  assert.deepEqual(compareScenes(x, 'a', y, 'b'), []);
});
