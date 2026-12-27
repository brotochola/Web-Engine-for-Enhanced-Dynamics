import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { summarize } from '../bench/ci/collect.mjs';

test('the summary names the jobs that were asked for and left no result', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = (id) => {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'job.json'), JSON.stringify({ id, task: 'tests', status: 0 }));
  };
  fs.writeFileSync(path.join(dir, 'ci-request.json'), JSON.stringify({ name: 'two', jobs: [{ task: 'tests', machines: ['linux', 'mac'] }] }));
  job('tests-linux-1');
  assert.match(summarize(dir).md, /no result came: tests-mac-1\./);
  job('tests-mac-1');
  assert.doesNotMatch(summarize(dir).md, /no result came/);
});
