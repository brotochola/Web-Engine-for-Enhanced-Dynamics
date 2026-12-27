#!/usr/bin/env node
/**
 * Which places of the engine keep leaving V8's optimized code, in every scene. V8 compiles a hot loop while its function
 * runs. What the function does after the loop, when it has not run by then, is not in that code: the function leaves it
 * there, at every call, until it has code of its own (E-668, N-735).
 *
 * Chrome compiles the loop on another thread, so one run shows such a function and the next one does not: it is a matter of
 * when that thread is done. Here V8 compiles it at once (--no-concurrent-osr), and each shows in every run. The count says
 * which functions, not how often it happens to a player. --as-chrome leaves V8 as Chrome has it.
 *
 * Nothing is drawn, so a machine without a GPU will do (docs/internal/CI_MEASURE.md).
 *
 *   node tests/bench/ci/deoptScenes.mjs [--scenes boidsScene,ballsScene] [--shard 1/10] [--least 3] [--as-chrome]
 *     [--query k=v&k=v] [--warmup-ms 5000] [--duration-ms 5000] --output file.json
 *
 * The result has a row a scene: the places that one worker left --least times or more for one reason, with the line there,
 * the most times a worker did (`most`), how many of those in the measure window (`late`), and how many workers did (`workers`).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isCli, parseArgs } from '../microbenchHelpers.mjs';
import { repoRoot } from '../revWorktree.mjs';
import { parseCodeDeopt, readLogWindow, windowOfLog } from '../summarizeV8Deopt.mjs';
import { ALL_SCENE_PATHS, exportedScene, sceneName } from './sceneList.mjs';

const RUN_TIMEOUT_MS = 180000;
/** Loads whose first frames are long calls: the loops of a small scene are never compiled while they run. */
const QUERIES = Object.freeze({ bunnyMarkScene: 'bunnies=200000', predatorScene: 'crowd=2.5' });
/** V8 changing Maglev's code of a loop for TurboFan's: no lack of the function's. */
const HARMLESS = /prepare for on stack replacement/;

/**
 * The places `text`, one worker's V8 log, left optimized code at: "place | reason" → [times, those in the measured window].
 * @param {string} text
 * @param {{ from: number, to: number }} window µs on the log's clock (windowOfLog)
 */
export function deoptPlaces(text, window) {
  const places = new Map();
  for (const d of text.split('\n').map(parseCodeDeopt)) {
    if (!d || HARMLESS.test(d.reason) || !d.loc.startsWith('/src/')) continue;
    const key = `${d.loc} | ${d.reason}`;
    const n = places.get(key) ?? [0, 0];
    n[0]++;
    if (d.tsUs >= window.from && d.tsUs <= window.to) n[1]++;
    places.set(key, n);
  }
  return places;
}

/** The rows of a scene from its workers' maps (deoptPlaces), the most left place first. */
export function sceneDeopts(workers, least, lineAt) {
  const rows = new Map();
  for (const places of workers) {
    for (const [key, [times, late]] of places) {
      if (times < least) continue;
      const [where, reason] = key.split(' | ');
      const row = rows.get(key) ?? { where, reason, line: lineAt(where), most: 0, late: 0, workers: 0 };
      row.workers++;
      if (times > row.most) [row.most, row.late] = [times, late];
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.most - a.most || (a.where < b.where ? -1 : 1));
}

/** The source line of "/src/x.js:189:5" in this tree. */
function sourceLine(where) {
  const [, file, line] = /^(.*):(\d+):\d+$/.exec(where) ?? [];
  const full = file && path.join(repoRoot, file);
  if (!full || !fs.existsSync(full)) return '';
  return (fs.readFileSync(full, 'utf8').split('\n')[line - 1] ?? '').trim().slice(0, 110);
}

function runScene(file, o) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-deopts-'));
  try {
    const logs = path.join(dir, 'v8');
    fs.mkdirSync(logs);
    const query = o.query || QUERIES[sceneName(file)] || '';
    const flags = `${o.asChrome ? '' : '--no-concurrent-osr '}--log-deopt --log-code`;
    const r = spawnSync(process.execPath, [
      path.join(repoRoot, 'tests/bench/runIntegratedWorkerBenchmark.mjs'), '--src', '--no-draw', '--channel', 'chromium',
      '--no-collect-detailed-stats', '--scene', file.startsWith('/') ? file : `/${file}`, '--scene-export', exportedScene(repoRoot, file),
      '--warmup-ms', String(o.warmupMs), '--duration-ms', String(o.durationMs), '--output', path.join(dir, 'run.json'),
      '--js-flags', flags, '--v8-log-dir', logs, ...(query ? ['--query', query] : []),
    ], { cwd: repoRoot, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 256 << 20 });
    const files = fs.readdirSync(logs).filter((f) => f.endsWith('.log')).map((f) => path.join(logs, f));
    if (r.error || r.status !== 0 || files.length === 0) {
      const text = `${r.stderr || ''}\n${r.stdout || ''}`;
      const line = /^.*(?:Error|error:|failed).*$/m.exec(text)?.[0] || text.trim().split('\n').slice(-1)[0] || '';
      return { error: (r.error ? r.error.message : `exit ${r.status}, ${files.length} logs: ${line}`).slice(0, 240) };
    }
    const window = readLogWindow(logs);
    const workers = files.map((f) => deoptPlaces(fs.readFileSync(f, 'utf8'), windowOfLog(fs.statSync(f).birthtimeMs, window, o.warmupMs)));
    return { logs: files.length, deopts: sceneDeopts(workers, o.least, sourceLine) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const o = {
    least: Number(args.least ?? 3), asChrome: Boolean(args['as-chrome']), query: typeof args.query === 'string' ? args.query : '',
    warmupMs: Number(args['warmup-ms'] ?? 5000), durationMs: Number(args['duration-ms'] ?? 5000),
  };
  let scenes = [...ALL_SCENE_PATHS];
  if (typeof args.scenes === 'string') scenes = scenes.filter((f) => args.scenes.split(',').includes(sceneName(f)));
  if (typeof args.shard === 'string') {
    const [k, n] = args.shard.split('/').map(Number);
    scenes = scenes.filter((_, i) => i % n === k - 1);
  }
  const rows = [];
  for (const file of scenes) {
    const row = { scene: sceneName(file), ...runScene(file, o) };
    rows.push(row);
    console.log(`${row.scene}: ${row.error ? `FAILED ${row.error}` : `${row.logs} logs, ${row.deopts.length} places`}`);
    for (const d of row.deopts ?? []) console.log(`  ${d.most} (${d.late} late, ${d.workers} workers) ${d.where} ${d.reason} | ${d.line}`);
    // After every scene: a job that runs out of time leaves what it has.
    if (args.output) fs.writeFileSync(path.resolve(String(args.output)), `${JSON.stringify({ kind: 'deoptScenes', ...o, rows }, null, 1)}\n`);
  }
  if (rows.every((r) => r.error)) process.exitCode = 1;
}

if (isCli(import.meta.url)) main();
