#!/usr/bin/env node
/**
 * A kernel through a real build, in d8 (DX-ESBUILD, EB-0): the kernels import src/, so none of them sees what a bundler
 * does to the engine's code. This builds each kernel as one more worker entry of the production build (kernelBuilds.mjs),
 * so an engine module lands where it lands in the product and is reached the same way, and runs webpack's output against
 * the candidates' in alternated rounds, one process a run.
 *
 *   WEED_D8=<d8.exe> node tests/bench/kernelThroughBuild.mjs --build webpack,esbuild-chunks
 *     --kernels tests/bench/setterMicrobench.mjs,tests/bench/rayLosCrowdMicrobench.mjs+--soldiers+2000
 *     [--rounds 8] [--out dir] [--output result.json] [--build-only]
 *
 * --build: the candidates, each against webpack's build; `webpack` among them is the A/A. A name of kernelBuilds.mjs, or
 *   a module's path whose default export is such a function.
 * --kernels: a kernel's arguments follow it after `+`. A kernel must write its report with writeReport (--output), since a
 *   production build drops console calls, and give its speeds as `…PerSec`.
 * Reported per case: the median time of the candidate against webpack's, pair by pair (+: the candidate is slower), and
 * how many pairs it was slower in. A `checksum` of the report that differs between two builds fails the run.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { median } from './benchMath.js';
import { d8Prelude } from './d8/shims.mjs';
import { BUILDS, REPORT_MARK } from './kernelBuilds.mjs';
import { repoRoot } from './measureLib.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';

// N-235: without these two d8 16 starved its background threads on the 4800H.
const D8_FLAGS = ['--concurrent-maglev-high-priority-threads', '--single-threaded-gc'];
const RUN_TIMEOUT_MS = 5 * 60000;

/** The speeds (`…PerSec`) and checksums of a report, by their path in it. */
export function reportNumbers(report) {
  const speeds = {};
  const checksums = {};
  const walk = (value, at) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      const here = at ? `${at}.${key}` : key;
      if (typeof v === 'number' && /PerSec$/.test(key)) speeds[at || key] = v;
      else if (/^checksum/.test(key) && typeof v !== 'object') checksums[here] = v;
      else walk(v, here);
    }
  };
  walk(report, '');
  return { speeds, checksums };
}

/** The candidate's time over webpack's, pair by pair: the median in %, and the pairs it was slower in. */
export function comparePairs(webpackSpeeds, speeds) {
  const ratios = webpackSpeeds.map((w, i) => w / speeds[i] - 1);
  return { pct: median(ratios) * 100, slower: ratios.filter((r) => r > 0).length, pairs: ratios.length };
}

function runInD8(exe, prelude, files) {
  const r = spawnSync(exe, [...D8_FLAGS, prelude, ...files.flatMap((f) => (f.endsWith('.mjs') ? ['--module', f] : [f]))],
    { cwd: repoRoot, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 1 << 28 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith(REPORT_MARK));
  if (r.status !== 0 || !line) throw new Error(`${files.at(-1)}: exit ${r.status}, ${line ? 'a' : 'no'} report\n${`${r.stdout || ''}${r.stderr || ''}`.slice(-1500)}`);
  return reportNumbers(JSON.parse(JSON.parse(line.slice(REPORT_MARK.length))));
}

/** The prelude of a run: d8's shims, the worker global the harness would make, and importScripts as d8's load(). */
function writePrelude(dir, { name, file, args }) {
  const out = path.join(dir, `${name}.prelude.js`);
  fs.writeFileSync(out, `${d8Prelude({ entry: file, args: [...args, '--output', 'report.json'], repo: repoRoot })}
globalThis.self = { __weedHarness: true, postMessage() {}, addEventListener() {}, removeEventListener() {}, onmessage: null, location: { origin: '' } };
globalThis.importScripts = (...urls) => { for (const u of urls) load(decodeURIComponent(String(u).replace('file:///', ''))); };
`);
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const exe = process.env.WEED_D8;
  if (!exe) throw new Error('WEED_D8: the path of a d8 of Chrome\'s V8');
  const outDir = path.resolve(String(args.out ?? path.join(repoRoot, 'tests/results/kernelThroughBuild')));
  const rounds = Number(args.rounds ?? 8);
  const kernels = String(args.kernels).split(',').map((spec) => {
    const [file, ...kernelArgs] = spec.split('+');
    return { name: path.basename(file, '.mjs'), file: path.resolve(repoRoot, file), args: kernelArgs };
  });
  const candidates = String(args.build ?? 'webpack').split(',');

  const files = {}; // build → kernel → the files d8 loads
  for (const build of new Set(['webpack', ...candidates])) {
    const dir = path.join(outDir, path.basename(build, '.mjs'));
    fs.mkdirSync(dir, { recursive: true });
    const run = BUILDS[build] ?? (await import(pathToFileURL(path.resolve(build)).href)).default;
    const t0 = performance.now();
    files[build] = await run({ kernels, dir });
    console.log(`built ${build} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
  if (args['build-only']) return;

  const rows = [];
  for (const kernel of kernels) {
    const prelude = writePrelude(outDir, kernel);
    const sides = [{ build: 'webpack', runs: [] }, ...candidates.map((build) => ({ build, runs: [] }))];
    for (let r = 0; r < rounds; r++) {
      for (let k = 0; k < sides.length; k++) {
        const side = sides[(k + r) % sides.length];
        side.runs.push(runInD8(exe, prelude, files[side.build][kernel.name]));
      }
    }
    const [base, ...others] = sides;
    const sums = JSON.stringify(base.runs[0].checksums);
    for (const side of sides) for (const run of side.runs) {
      if (JSON.stringify(run.checksums) !== sums) throw new Error(`${kernel.name}: ${side.build}'s checksums differ from webpack's: ${JSON.stringify(run.checksums)} against ${sums}`);
    }
    for (const name of Object.keys(base.runs[0].speeds)) {
      const speeds = (side) => side.runs.map((run) => run.speeds[name]);
      const row = { kernel: kernel.name, case: name, webpackPerSec: median(speeds(base)), builds: {} };
      others.forEach((side, i) => { row.builds[side.build] = { ...comparePairs(speeds(base), speeds(side)), perSec: speeds(side), webpack: i === 0 ? speeds(base) : undefined }; });
      rows.push(row);
      console.log(`${kernel.name} ${name}  ${others.map((s) => {
        const c = row.builds[s.build];
        return `${s.build === 'webpack' ? 'A/A' : path.basename(s.build, '.mjs')} ${c.pct >= 0 ? '+' : ''}${c.pct.toFixed(1)} % (${c.slower}/${c.pairs})`;
      }).join('  ')}`);
    }
  }
  if (args.output) fs.writeFileSync(path.resolve(String(args.output)), `${JSON.stringify({ kind: 'kernelThroughBuild', rounds, rows }, null, 1)}\n`);
}

if (isCli(import.meta.url)) await main();
