#!/usr/bin/env node
/**
 * A kernel under Bun (JavaScriptCore, Safari's engine) beside Node (V8), N-572: how JSC takes our code. Each kernel
 * runs from source in its own Bun process with its own --output, and with --node in a Node process right after it;
 * every `opsPerSec` the kernel reports is collected by its path in the report and set side by side.
 *
 *   WEED_BUN=D:/perf-tools/bun/bun-windows-x64/bun.exe \
 *   node tests/bench/bun/runBun.mjs --kernels tests/bench/setterMicrobench.mjs+--n+1024,tests/bench/x.mjs \
 *        [--node] [--rounds 1] [--out dir] [--output result.json]
 *
 * A kernel's own arguments follow it, joined by '+' (as runD8's). $WEED_BUN names the exe, else `bun` on the PATH.
 * --rounds: Bun then Node, alternated, that many times; the medians are reported.
 * A gap between Bun and Node says nothing about Chrome until d8 (../d8/runD8.mjs --release) has run the kernel: Node's
 * V8 is older than Chrome's (R-2436).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs } from '../microbenchHelpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');
const RUN_TIMEOUT_MS = 20 * 60000;

/**
 * Every numeric `opsPerSec` in a report, keyed by its path ('cases.moving'); a case under `cases` that reports only
 * `ms` (one op's time, gpuPackKeyedMicrobench's) counts as 1000 / ms.
 */
export function collectOps(node, prefix = '', out = {}) {
  if (!node || typeof node !== 'object') return out;
  if (/(^|\.)cases\.[^.]+$/.test(prefix) && typeof node.opsPerSec !== 'number' && node.ms > 0) out[prefix] = 1000 / node.ms;
  for (const [key, value] of Object.entries(node)) {
    const at = prefix ? `${prefix}.${key}` : key;
    if (key === 'opsPerSec' && typeof value === 'number') out[prefix || key] = value;
    else if (value && typeof value === 'object') collectOps(value, at, out);
  }
  return out;
}

function median(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function runOnce(exe, kernel, kernelArgs, reportPath) {
  fs.rmSync(reportPath, { force: true });
  const t0 = performance.now();
  const r = spawnSync(exe, [kernel, ...kernelArgs, '--output', reportPath],
    { cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 256 << 20 });
  const run = { seconds: +((performance.now() - t0) / 1000).toFixed(1), status: r.status ?? r.signal ?? String(r.error) };
  if (fs.existsSync(reportPath)) run.ops = collectOps(JSON.parse(fs.readFileSync(reportPath, 'utf8')));
  if (run.status !== 0 || !run.ops || !Object.keys(run.ops).length) {
    run.error = (r.stderr || r.stdout || String(r.error || '')).trim().split('\n').slice(-5).join(' | ').slice(0, 600);
  }
  return run;
}

function bunVersion(exe) {
  const r = spawnSync(exe, ['--version'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${exe}: ${r.error || r.stderr}`);
  return r.stdout.trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const exe = process.env.WEED_BUN || 'bun';
  const version = bunVersion(exe);
  const withNode = Boolean(args.node);
  const rounds = Math.max(1, Number(args.rounds ?? 1));
  const outDir = path.resolve(String(args.out ?? (args.output ? path.join(path.dirname(String(args.output)), 'bun') : 'tests/results/bun')));
  const result = { kind: 'bun', version, node: withNode ? process.version : undefined, rounds, arch: os.arch(), rows: [] };
  console.log(`bun ${version} ${exe}${withNode ? ` | node ${process.version}` : ''}`);
  for (const spec of String(args.kernels).split(',')) {
    const [kernel, ...kernelArgs] = spec.split('+');
    const name = path.basename(kernel, '.mjs');
    const dir = path.join(outDir, name);
    fs.mkdirSync(dir, { recursive: true });
    const row = { kernel, name, args: kernelArgs };
    result.rows.push(row);
    const runs = { bun: [], node: [] };
    for (let i = 0; i < rounds; i++) {
      runs.bun.push(runOnce(exe, kernel, kernelArgs, path.join(dir, `bun-${i}.json`)));
      if (withNode) runs.node.push(runOnce(process.execPath, kernel, kernelArgs, path.join(dir, `node-${i}.json`)));
    }
    for (const side of withNode ? ['bun', 'node'] : ['bun']) {
      const list = runs[side];
      const failed = list.find((run) => run.error);
      const ops = {};
      for (const key of Object.keys(list[0].ops || {})) ops[key] = median(list.map((run) => run.ops?.[key]));
      row[side] = { seconds: median(list.map((run) => run.seconds)), status: list.map((run) => run.status), ops };
      if (failed) row[side].error = failed.error;
    }
    if (withNode && row.bun.ops && row.node.ops) {
      row.ratio = {};
      for (const key of Object.keys(row.bun.ops)) {
        if (row.node.ops[key] > 0) row.ratio[key] = +(row.bun.ops[key] / row.node.ops[key]).toFixed(2);
      }
    }
    const err = row.bun.error || row.node?.error;
    console.log(`${name}: bun ${row.bun.seconds} s${withNode ? `, node ${row.node.seconds} s` : ''}${err ? ` ERROR ${err}` : ''}`);
    for (const key of Object.keys(row.bun.ops)) {
      const b = row.bun.ops[key];
      const n = row.node?.ops?.[key];
      console.log(`  ${key}: bun ${Math.round(b)}${withNode ? ` node ${Math.round(n)} = ${row.ratio?.[key]}x` : ''}`);
    }
  }
  if (args.output) fs.writeFileSync(path.resolve(String(args.output)), `${JSON.stringify(result, null, 1)}\n`);
}

if (isCli(import.meta.url)) await main();
