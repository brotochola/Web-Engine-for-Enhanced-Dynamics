#!/usr/bin/env node
/**
 * Fires bulletVolleyStressScene's volleys in a browser and counts them: every hit a volley had to make is heard once, by the
 * bullet's own targets, however many times over the volley passes bullet.maxImpactsPerFrame. A few seconds a case.
 *
 *   node tests/bench/bulletVolleyCheck.mjs [--only <case>[,<case>]] [--duration-ms 4000] [--headed]
 *
 * Exit 1, with what is off, when a case lost a hit, told one twice or to somebody else, finished fewer than MIN_VOLLEYS, or
 * did not do what it is there for (no bullet waited half way, nobody died).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs } from './microbenchHelpers.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const MIN_VOLLEYS = 3;

/**
 * By name: the scene's query (its header says what each knob is), and what the case takes to the limit. `halfWay`: bullets
 * must be seen waiting in the middle of their rows; `dies`: targets must die, each at its hit.
 */
const CASES = {
  volley: { query: 'bullets=16384', why: 'four times the default cap' },
  wholePool: { query: 'bullets=65536', why: 'slots of 32 bits, 16 times the cap' },
  smallCap: { query: 'bullets=2048&cap=64', why: '32 times the cap' },
  longStep: { query: 'bullets=4096&step=512', why: 'the whole row in one step: the first of eight targets' },
  sway: { query: 'bullets=4096&cap=256&sway=3.5', why: 'targets that walk over waiting bullets' },
  halfTheCrowd: { query: 'bullets=16384&hits=0.5', why: 'one target in two in a layer they fly through' },
  pierceInAStep: { query: 'bullets=4096&step=512&pierce=3', why: 'four hits a bullet, all in one step', halfWay: true },
  pierceHalfWay: { query: 'bullets=4096&cap=512&step=64&pierce=7&spread=8', why: 'half way through their rows when others take the cap', halfWay: true },
  pierceAll: { query: 'bullets=2048&cap=512&pierce=255&sway=3.5', why: 'every target of a row that walks, the bullets waiting among them', halfWay: true },
  pierceWholePool: { query: 'bullets=65536&hits=0.5&pierce=2', why: '196 608 hits a volley, 48 times the cap', halfWay: true },
  pierceTheReborn: {
    query: 'bullets=768&targets=3072&columns=3&cap=128&step=4&pierce=5&die=1',
    why: 'each target dies at its hit, and its slot stands again three places ahead of the same bullet', halfWay: true, dies: true,
  },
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

/** What is off in a case's report, in words; empty when nothing is. */
function whatIsOff(report, { halfWay, dies }) {
  const off = [];
  if (report.volleys < MIN_VOLLEYS) off.push(`only ${report.volleys} volleys ended`);
  for (const [count, meaning] of Object.entries(NONE_OF)) {
    if (report[count] !== 0) off.push(`${report[count]} ${meaning}`);
  }
  if (report.hits !== report.expected) off.push(`${report.hits} hits heard of ${report.expected}`);
  if (halfWay && report.takesHitsAndPierce && report.mostHalfWay === 0) off.push('no bullet waited half way');
  if (dies && (report.deaths < report.hits || report.sameSlot === 0)) {
    off.push(`${report.deaths} deaths of ${report.hits} hits, ${report.sameSlot} slots used again at once`);
  }
  return off;
}

/** A finished case's line. */
function told(name, { query, why }, report, off) {
  const halfWay = report.mostHalfWay > 0 ? `, ${report.mostHalfWay} bullets waiting half way at most` : '';
  const deaths = report.deaths > 0 ? `, ${report.deaths} deaths, ${report.sameSlot} of them in a slot used again at once` : '';
  return `${off.length > 0 ? 'FAIL' : 'ok  '} ${name} (?${query}: ${why}): ${report.volleys} volleys, ${report.hits} of ${report.expected} hits, ` +
    `the last ${report.framesToLand.toFixed(1)} frames after the first (${report.worstFramesToLand} at most)${halfWay}${deaths}` +
    (off.length > 0 ? `\n     ${off.join('; ')}` : '');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const only = args.only ? String(args.only).split(',') : null;
  const durationMs = Number(args['duration-ms'] ?? 4000);
  let failed = 0;
  for (const [name, volley] of Object.entries(CASES)) {
    if (only !== null && !only.includes(name)) continue;
    const report = fire(volley.query, durationMs, Boolean(args.headed));
    const off = whatIsOff(report, volley);
    if (off.length > 0) failed++;
    console.log(told(name, volley, report, off));
  }
  process.exitCode = failed > 0 ? 1 : 0;
}

main();
