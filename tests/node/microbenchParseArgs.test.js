import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseArgs, pickNamed, watchOptions } from '../bench/microbenchHelpers.mjs';

// N-231: the bench tools' argument parser turned an all-digit git sha into a number, which lost its leading zero and
// named another revision (runPredatorAbab --vs 09443713 reached git as 9443713).
test('parseArgs keeps a value with a leading zero a string, and numbers numbers', () => {
  const a = parseArgs(['--vs', '09443713', '--pairs', '4', '--zero', '0', '--half', '0.5', '--neg', '-3', '--big', '12345678', '--flag']);
  assert.equal(a.vs, '09443713');
  assert.equal(a.pairs, 4);
  assert.equal(a.zero, 0);
  assert.equal(a.half, 0.5);
  assert.equal(a.neg, -3);
  assert.equal(a.big, 12345678);
  assert.equal(a.flag, true);
});

// 2026-12-11: kernelAb's --both-args "--variant wasm" was read as two flags, so both sides ran the kernel's default variant
// and the job read a tie.
test('parseArgs takes a value that starts with -- after an equals sign', () => {
  const a = parseArgs(['--both-args=--variant wasm --case bunny', '--a=09443713', '--rounds=5', '--empty=', '--last']);
  assert.equal(a['both-args'], '--variant wasm --case bunny');
  assert.equal(a.a, '09443713');
  assert.equal(a.rounds, 5);
  assert.equal(a.empty, '');
  assert.equal(a.last, true);
});

// 2026-12-19: a second --query replaced the first, so a sitting ran its scene without the first pair.
test('parseArgs keeps every --query, joined with &, and the last of any other key', () => {
  const a = parseArgs(['--query', 'parents=6000', '--query', 'children=8', '--query-a=x=1', '--query-a', 'y=2', '--pairs', '4', '--pairs', '6']);
  assert.equal(a.query, 'parents=6000&children=8');
  assert.equal(a['query-a'], 'x=1&y=2');
  assert.equal(a.pairs, 6);
  assert.equal(parseArgs(['--query', 'k=v']).query, 'k=v');
});

const HELPERS = new URL('../bench/microbenchHelpers.mjs', import.meta.url).href;

/** A tool that does `body`, run with `options`. */
function runTool(t, body, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-options-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'tool.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
/**
 * Counts pairs.
 *
 *   node tool.mjs --pairs 4
 */
import { parseArgs, refuseOption } from '${HELPERS}';
${body}
`);
  return spawnSync(process.execPath, [file, ...options], { encoding: 'utf8' });
}

// 2026-12-27: `runPredatorAbab.mjs --help` ran a sitting, beside another's.
test('a tool says which options nothing read, and with --help how it is used, without running', (t) => {
  const body = "const args = parseArgs();\nconsole.log('pairs', args.pairs ?? 4);";
  const asked = runTool(t, body, ['--pairs', '6']);
  assert.deepEqual([asked.status, asked.stdout, asked.stderr], [0, 'pairs 6\n', '']);
  const mistyped = runTool(t, body, ['--pair', '6', '--warmup-ms=9']);
  assert.deepEqual([mistyped.status, mistyped.stdout, mistyped.stderr], [0, 'pairs 4\n', 'WARNING: nothing here read --pair, --warmup-ms (--help)\n']);
  const twice = runTool(t, `${body}\nif (parseArgs().output) console.log('kept');`, ['--pairs', '6', '--output', 'f.json', '--al']);
  assert.deepEqual([twice.stdout, twice.stderr], ['pairs 6\nkept\n', 'WARNING: nothing here read --al (--help)\n']);
  const help = runTool(t, body, ['--help', '--pairs', '6']);
  assert.deepEqual([help.status, help.stdout, help.stderr], [0, 'Counts pairs.\n\n  node tool.mjs --pairs 4\n', '']);
});

test('a tool that knows its options one by one refuses the others', (t) => {
  const body = "for (const a of process.argv.slice(2)) if (a !== '--all') refuseOption(a);\nconsole.log('ran');";
  assert.equal(runTool(t, body, ['--all']).stdout, 'ran\n');
  const mistyped = runTool(t, body, ['--al']);
  assert.notEqual(mistyped.status, 0);
  assert.equal(mistyped.stdout, '');
  assert.match(mistyped.stderr, /unknown option --al \(--help\)/);
  assert.match(runTool(t, body, ['--help']).stdout, /^Counts pairs\./);
});

test('an option is a plain field from its first use on', () => {
  const args = watchOptions({ pairs: 4, name: 'a' });
  const plain = (value) => ({ value, writable: true, enumerable: true, configurable: true });
  assert.equal(args.pairs, 4);
  args.name = 'b';
  assert.deepEqual(Object.getOwnPropertyDescriptors(args), { pairs: plain(4), name: plain('b') });
});

test('pickNamed takes what --only names, and a name nobody has is an error', () => {
  const scenes = [{ id: 'balls' }, { id: 'boids' }, { id: 'predator' }];
  const id = (s) => s.id;
  assert.deepEqual(pickNamed(scenes, undefined, id), scenes);
  assert.deepEqual(pickNamed(scenes, [], id), scenes);
  assert.deepEqual(pickNamed(scenes, 'predator, balls', id).map(id), ['balls', 'predator']);
  assert.deepEqual(pickNamed(scenes, ['boids'], id).map(id), ['boids']);
  assert.deepEqual(pickNamed(['a', 'b'], 'b'), ['b']);
  assert.throws(() => pickNamed(scenes, 'balls,boid', id), /nothing here is named boid$/);
  // `--only` with nothing after it.
  assert.throws(() => pickNamed(scenes, true, id), /named true/);
});
