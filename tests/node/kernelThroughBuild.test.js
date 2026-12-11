// tests/bench/kernelThroughBuild.mjs: what it changes of a kernel's source, how it reads the reports and pairs the runs.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { dynamicEngineModules, kernelSource } from '../bench/d8/kernelSource.mjs';
import { comparePairs, reportNumbers } from '../bench/kernelThroughBuild.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const inRoot = (files) => files.map((f) => path.relative(root, f).split(path.sep).join('/')).sort();

test('a kernel keeps its own URL and its import() goes to the registry', () => {
  const out = kernelSource('isCli(import.meta.url); x = import.meta.dirname; await import(spec); a.import(b);', path.join(root, 'tests', 'bench', 'k.mjs'));
  assert.match(out, /isCli\("file:\/\/\/.*\/tests\/bench\/k\.mjs"\); x = ".*\/tests\/bench"; await globalThis\.__kernelImport\(spec\); a\.import\(b\);/);
});

test('the engine modules a kernel imports at run time are found, through its helpers too', () => {
  const of = (name) => inRoot(dynamicEngineModules(path.join(root, 'tests', 'bench', name), root));
  assert.deepEqual(of('setterMicrobench.mjs'), ['src/core/entityTypes.js', 'src/core/gameObject.js']);
  assert.deepEqual(of('decorationCollectMicrobench.mjs'), ['src/workers/preRenderWorker.js']);
  assert.deepEqual(of('rayLosCrowdMicrobench.mjs'), []);
});

test('speeds and checksums of a report, and a slower candidate reads positive', () => {
  const { speeds, checksums } = reportNumbers({ n: 4, cases: { a: { opsPerSec: 100, ms: 1, checksum: 7 }, b: { framesPerSec: 50 } } });
  assert.deepEqual(speeds, { 'cases.a': 100, 'cases.b': 50 });
  assert.deepEqual(checksums, { 'cases.a.checksum': 7 });
  assert.deepEqual(comparePairs([100, 100, 100, 90], [50, 80, 100, 100]), { pct: 12.5, slower: 2, pairs: 4 });
});
