import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { summarize } from '../bench/ci/collect.mjs';
import { expandRequest, scriptOf } from '../bench/ci/request.mjs';

test('a request\'s script is one of ours, with its own arguments apart from the job\'s', () => {
  const args = { script: 'tests/bench/kernelTierAudit.mjs', browser: 'chromium', words: ['angularSweep'], jobs: 4 };
  assert.deepEqual(scriptOf('script', args), { script: 'tests/bench/kernelTierAudit.mjs', args: { jobs: 4 }, words: ['angularSweep'] });
  const [job] = expandRequest({ jobs: [{ task: 'script', machines: ['linux'], args }] });
  assert.equal(job.browsers, 'chromium');
  for (const script of [undefined, 'src/index.js', '../elsewhere.mjs', 'tests/bench/../../elsewhere.mjs', 'https://example.com/x.mjs']) {
    assert.throws(() => expandRequest({ jobs: [{ task: 'script', machines: ['linux'], args: { script } }] }), /no script of/);
  }
});

test('a task of its own keeps every argument', () => {
  assert.deepEqual(scriptOf('sceneAb', { pairs: 6 }), { script: 'tests/bench/ci/sceneAb.mjs', args: { pairs: 6 }, words: [] });
});

test('a word of a job that nobody reads is an error', () => {
  const job = { task: 'sceneAb', machines: ['linux'], vm: 8 };
  assert.throws(() => expandRequest({ jobs: [job] }), /job sceneAb: nobody reads vm$/);
});

test('the summary names the jobs that were asked for and left no result, and the options that a script never read', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = (id, more = {}) => {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'job.json'), JSON.stringify({ id, task: 'tests', status: 0, ...more }));
  };
  fs.writeFileSync(path.join(dir, 'ci-request.json'), JSON.stringify({ name: 'two', jobs: [{ task: 'tests', machines: ['linux', 'mac'] }] }));
  job('tests-linux-1');
  assert.match(summarize(dir).md, /no result came: tests-mac-1\./);
  job('tests-mac-1');
  assert.doesNotMatch(summarize(dir).md, /no result came|never read/);
  job('sceneAb-linux-1', { unread: ['--pair'] });
  assert.match(summarize(dir).md, /never read: sceneAb-linux-1 --pair\./);
});
