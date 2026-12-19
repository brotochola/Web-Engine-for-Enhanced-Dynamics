// tests/bench/ci/raceStress.mjs runs the engine's shipped cross-thread code in real threads. Most cases import a
// function from src/; the child list boots the physics worker itself in its writer thread (tests/helpers'
// physicsWorkerVm.mjs, on the shipped WASM) and steps it. A case that dies stops the race job on GitHub's machines with no
// result (N-516, v0.17.0: every race job stopped, when this case still copied the glue's text). This starts those cases
// for a moment, so a change to the worker's init or step that the case no longer runs with fails here, on the machine
// that made it. A new case that boots a worker belongs in WORKER_CASES. What the cases count (`bad`) is not asserted:
// it depends on the CPU, and the job on ARM says it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CASES } from '../bench/ci/raceStress.mjs';

const SCRIPT = fileURLToPath(new URL('../bench/ci/raceStress.mjs', import.meta.url));
const WORKER_CASES = ['childList'];

test('the race cases that boot a worker start, write and read', () => {
  for (const name of WORKER_CASES) assert.ok(CASES[name], `${name} is a race case`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'race-stress-'));
  const output = path.join(dir, 'result.json');
  try {
    const run = spawnSync(process.execPath, [SCRIPT, '--seconds', '0.2',
      '--only', WORKER_CASES.join(','), '--output', output], { encoding: 'utf8' });
    // The script exits 1 for a case that broke or accepted too few reads in this short a run: only a script that died
    // before its result is a failure here.
    assert.ok(fs.existsSync(output), `the race stress died before its result:\n${run.stderr}`);
    const { rows } = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.deepEqual(rows.map((r) => r.name).sort(), [...WORKER_CASES].sort());
    for (const r of rows) {
      assert.ok(r.writes > 0, `${r.name}: the writer never wrote`);
      assert.ok(r.reads > 0, `${r.name}: the reader never read`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
