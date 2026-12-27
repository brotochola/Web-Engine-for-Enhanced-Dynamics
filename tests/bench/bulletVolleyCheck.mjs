#!/usr/bin/env node
/**
 * Fires bulletVolleyStressScene's volleys in a browser and counts them: every hit a volley had to make is heard once, by the
 * bullet's own targets, however many times over the volley passes bullet.maxImpactsPerFrame. A few seconds a case.
 *
 *   node tests/bench/bulletVolleyCheck.mjs [--only <case>[,<case>]] [--duration-ms 4000] [--headed]
 *
 * Exit 1, with what is off, when a case lost a hit, told one twice or to somebody else, or finished fewer than MIN_VOLLEYS.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs } from './microbenchHelpers.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const MIN_VOLLEYS = 3;

/** By name: the scene's query (its header says what each knob is), and what the case takes to the limit. */
const CASES = {
  volley: { query: 'bullets=16384', why: 'four times the default cap' },
  wholePool: { query: 'bullets=65536', why: 'slots of 32 bits, 16 times the cap' },
  smallCap: { query: 'bullets=2048&cap=64', why: '32 times the cap' },
  longStep: { query: 'bullets=4096&step=512', why: 'the whole row in one step: the first of eight targets' },
  sway: { query: 'bullets=4096&cap=256&sway=4', why: 'targets that walk over waiting bullets' },
};

/** The counts of a report that must be 0, and what each one means. */
const NONE_OF = {
  lost: 'hits never told',
  twice: 'told again',
  wrong: 'told to a target the bullet should not have hit',
  astray: "told to another row's target",
  late: 'told after their volley was over',
  unfired: 'shots the pool refused',
};

/** The scene's probe after a run of `query`. */
function fire(query, durationMs, headed) {
  const output = path.join(os.tmpdir(), `bulletVolleyCheck-${process.pid}.json`);
  const run = spawnSync(process.execPath, [
    path.join(root, 'tests/bench/runIntegratedWorkerBenchmark.mjs'), '--src', '--no-collect-detailed-stats',
    '--scene', '/tests/bench/stressScenes/bulletVolleyStressScene.js', '--scene-export', 'BulletVolleyStressScene',
    '--query', query, '--warmup-ms', '1000', '--duration-ms', String(durationMs), '--output', output, ...(headed ? ['--headed'] : []),
  ], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`the run failed (exit ${run.status}):\n${(run.stdout + run.stderr).slice(-2000)}`);
  const report = JSON.parse(fs.readFileSync(output, 'utf8')).metadata.sceneProbe;
  fs.rmSync(output, { force: true });
  return report;
}

/** What is off in a report, in words; empty when nothing is. */
function whatIsOff(report) {
  const off = [];
  if (report.volleys < MIN_VOLLEYS) off.push(`only ${report.volleys} volleys ended`);
  for (const [count, meaning] of Object.entries(NONE_OF)) {
    if (report[count] !== 0) off.push(`${report[count]} ${meaning}`);
  }
  if (report.hits !== report.expected) off.push(`${report.hits} hits heard of ${report.expected}`);
  return off;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const only = args.only ? String(args.only).split(',') : null;
  const durationMs = Number(args['duration-ms'] ?? 4000);
  let failed = 0;
  for (const [name, { query, why }] of Object.entries(CASES)) {
    if (only !== null && !only.includes(name)) continue;
    const report = fire(query, durationMs, Boolean(args.headed));
    const off = whatIsOff(report);
    if (off.length > 0) failed++;
    console.log(
      `${off.length > 0 ? 'FAIL' : 'ok  '} ${name} (?${query}: ${why}): ${report.volleys} volleys, ${report.hits} of ${report.expected} hits, ` +
        `the last ${report.framesToLand.toFixed(1)} frames after the first (${report.worstFramesToLand} at most)` +
        (off.length > 0 ? `\n     ${off.join('; ')}` : ''),
    );
  }
  process.exitCode = failed > 0 ? 1 : 0;
}

main();
