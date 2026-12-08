// tests/bench/ci/raceStress.mjs runs the engine's shipped cross-thread code in real threads. Most cases import it from
// src/; one lives in a closure and the stress copies its text (weedjsPost's child-links block, for publishChildList):
// when the shipped function reads a module variable the copy lacks, the case dies with a ReferenceError on GitHub's
// machines (N-516, v0.17.0: every race job stopped with no result). This starts that case for a moment, so a copy that no
// longer runs fails here, on the machine that changed the shipped code. A new case that copies source text belongs in
// TEXT_COPIES. What the cases count (`bad`) is not asserted: it depends on the CPU, and the job on ARM says it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CASES } from '../bench/ci/raceStress.mjs';

const SCRIPT = fileURLToPath(new URL('../bench/ci/raceStress.mjs', import.meta.url));
const TEXT_COPIES = ['childList'];

test('the race cases that copy shipped source text start, write and read', () => {
  for (const name of TEXT_COPIES) assert.ok(CASES[name], `${name} is a race case`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'race-stress-'));
  const output = path.join(dir, 'result.json');
  try {
    const run = spawnSync(process.execPath, [SCRIPT, '--seconds', '0.2',
      '--only', TEXT_COPIES.join(','), '--output', output], { encoding: 'utf8' });
    // The script exits 1 for a case that broke or accepted too few reads in this short a run: only a script that died
    // before its result is a failure here.
    assert.ok(fs.existsSync(output), `the race stress died before its result:\n${run.stderr}`);
    const { rows } = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.deepEqual(rows.map((r) => r.name).sort(), [...TEXT_COPIES].sort());
    for (const r of rows) {
      assert.ok(r.writes > 0, `${r.name}: the writer never wrote`);
      assert.ok(r.reads > 0, `${r.name}: the reader never read`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
