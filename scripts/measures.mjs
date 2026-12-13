#!/usr/bin/env node
/**
 * The measures kept (DX-MEASURES): every measure:all of a release or of a merged performance commit, as it came, against
 * nothing. docs/internal/measures/<date>-<name>.json holds both sides' raw values by VM: each kernel case's rounds, each
 * scene worker's pairs with the frames behind them, the VM's CPU, and the exact numbers (bytes, lines, tests). Anything is
 * compared later.
 *
 *   node scripts/measures.mjs save <name> [--date 2026-11-25] [--from <dir with ci-out>]   a fetched measure:all kept
 *   node scripts/measures.mjs save-curves <name> <curve.json>... --rev <sha> --cpu "<CPU, GPU>"   this PC's scaling curves
 *   node scripts/measures.mjs list                              (the page: npm run dev, then /docs/internal/measures.html)
 *   node scripts/measures.mjs compare <measure>[:a|:b] <measure>[:a|:b] [--bar 5] [--all]
 *
 * compare: two sides, of the same measure (the same VMs: read it as measure:all's page) or of two. Across measures a case is
 * compared on each CPU model both saw: the same code on two days reads 0.5 to 0.7 % apart in the median case and nine in ten
 * within 5 %, so a difference under 10 % is the machines', not the engine's. The table says which CPUs it has.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compareKernels, compareScenes, median } from './measuresCompare.mjs';

export { compareKernels, compareScenes };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MEASURES_DIR = path.join(root, 'docs/internal/measures');

const short = (x) => (typeof x === 'number' ? Number(x.toPrecision(4)) : x);
const read = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

/** A measure from a fetched CI result: `dir` holds its ci-out, `numbers` what measure:all wrote beside its page. */
export function measureOf(name, date, dir, numbers) {
  const out = { name, date, a: numbers?.a ?? null, b: numbers?.b ?? null, exact: numbers ? { a: numbers.factsA, b: numbers.factsB } : null, vms: {}, kernels: {}, scenes: {} };
  for (const id of fs.readdirSync(dir).sort()) {
    const job = read(path.join(dir, id, 'job.json'));
    const result = read(path.join(dir, id, 'result.json'));
    if (!job || !result || (result.kind !== 'sweep' && result.kind !== 'sceneAb')) continue;
    const m = job.machine ?? {};
    out.vms[id] = { machine: job.machineKey, cpu: m.cpu, threads: m.threads, node: m.node, v8: m.v8, started: job.started };
    if (result.kind === 'sweep') {
      for (const row of result.rows) {
        if (row.type !== 'revs' || row.error) continue;
        const k = (out.kernels[row.label] ??= { kernel: row.kernel, cases: {} });
        for (const [name2, metric] of Object.entries(row.metrics)) {
          const c = (k.cases[name2] ??= { higher: metric.higher, vms: {} });
          c.vms[id] = { a: metric.a.map(short), b: metric.b.map(short) };
        }
      }
    } else {
      out.mode = result.mode ?? 'shell';
      for (const row of result.rows) {
        if (row.error) continue;
        const s = (out.scenes[row.scene] ??= { query: row.query ?? '', changed: row.changed ?? null, workers: {} });
        for (const worker of new Set([...row.a, ...row.b].flatMap((x) => Object.keys(x.ms)))) {
          const w = (s.workers[worker] ??= {});
          const of = (list, key) => list.map((x) => short(x[key]?.[worker] ?? null));
          w[id] = { a: of(row.a, 'ms'), b: of(row.b, 'ms'), framesA: of(row.a, 'frames'), framesB: of(row.b, 'frames') };
        }
      }
    }
  }
  return out;
}

/**
 * A measure from scaling curves on one machine (runScalingCurve.mjs --json, E-224): one side only, `b` at `rev`; a scene a
 * load ("<scene> <knob>=<load>"), each worker's ms a frame and its frames as that VM's single run. `vm`: { id, machine, cpu,
 * threads, node, v8 }. Pure.
 */
export function measureOfCurves(name, date, rev, curves, vm) {
  const out = { name, date, a: null, b: rev, mode: 'window', exact: null, vms: { [vm.id]: { machine: vm.machine, cpu: vm.cpu, threads: vm.threads, node: vm.node, v8: vm.v8, started: date } }, kernels: {}, scenes: {} };
  for (const c of curves) {
    for (const p of [...c.points].sort((x, y) => x.load - y.load)) {
      const s = (out.scenes[`${c.scene} ${c.knob}=${p.load}`] = { query: `${c.knob}=${p.load}`, changed: null, workers: {} });
      for (const w of p.workers) {
        if (!Number.isFinite(w.meanMs)) continue;
        s.workers[w.id] = { [vm.id]: { a: [], b: [short(w.meanMs)], framesA: [], framesB: [w.frames ?? null] } };
      }
    }
  }
  return out;
}

/** One line a VM's values, so the files' diffs stay small; keys sorted by how they came. */
function textOf(m) {
  const lines = (o, pad) => Object.entries(o).map(([k, v]) => `${pad}${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
  const kernels = Object.entries(m.kernels).map(([k, v]) => `  ${JSON.stringify(k)}: {"kernel": ${JSON.stringify(v.kernel)}, "cases": {\n${lines(v.cases, '   ')}\n  }}`).join(',\n');
  const scenes = Object.entries(m.scenes).map(([k, v]) => `  ${JSON.stringify(k)}: {"query": ${JSON.stringify(v.query)}, "changed": ${JSON.stringify(v.changed)}, "workers": {\n${lines(v.workers, '   ')}\n  }}`).join(',\n');
  const head = { name: m.name, date: m.date, a: m.a, b: m.b, mode: m.mode ?? null, exact: m.exact };
  return `{\n${lines(head, ' ')},\n "vms": {\n${lines(m.vms, '  ')}\n },\n "kernels": {\n${kernels}\n },\n "scenes": {\n${scenes}\n }\n}\n`;
}

/** The measures' files by name, for the page (docs/internal/measures.html), which cannot list a folder. */
function writeIndex() {
  const files = fs.readdirSync(MEASURES_DIR).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  fs.writeFileSync(path.join(MEASURES_DIR, 'index.json'), `[\n${files.map((f) => ` ${JSON.stringify(f)}`).join(',\n')}\n]\n`);
}

export function listMeasures(dir = MEASURES_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort().map((f) => ({ file: f, ...read(path.join(dir, f)) }));
}

function sideOf(text, all) {
  const [name, side = 'b'] = text.split(':');
  const hit = all.filter((m) => m.file === `${name}.json` || m.name === name || m.file.includes(name));
  if (hit.length !== 1) throw new Error(`measures: "${name}" names ${hit.length} measures (${all.map((m) => m.name).join(', ')})`);
  if (side !== 'a' && side !== 'b') throw new Error(`measures: side "${side}" is a or b`);
  return [hit[0], side];
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : null);
  if (cmd === 'save') {
    const name = rest[0];
    const from = opt('--from') ?? path.join(root, 'tests/results/ci', name, 'ci-out');
    const numbers = read(path.join(root, 'tests/results/measure-all', name, 'numbers.json')) ?? read(path.join(path.dirname(from), 'numbers.json'));
    const date = opt('--date') ?? new Date().toLocaleDateString('sv');
    const m = measureOf(name, date, from, numbers);
    fs.mkdirSync(MEASURES_DIR, { recursive: true });
    const file = path.join(MEASURES_DIR, `${date}-${name}.json`);
    fs.writeFileSync(file, textOf(m));
    writeIndex();
    console.log(`${file}: ${Object.keys(m.vms).length} VMs, ${Object.keys(m.kernels).length} kernels, ${Object.keys(m.scenes).length} scenes, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
  } else if (cmd === 'save-curves') {
    // save-curves <name> <curve.json>... --rev <sha> --cpu "<CPU, GPU (browser, window)>" [--date d]: this PC's own curves.
    const name = rest[0];
    const files = rest.slice(1).filter((f, i, all) => !f.startsWith('--') && !all[i - 1]?.startsWith('--'));
    const date = opt('--date') ?? new Date().toLocaleDateString('sv');
    const vm = { id: 'pc-1', machine: 'pc', cpu: opt('--cpu') ?? os.cpus()[0]?.model?.trim(), threads: os.cpus().length, node: process.version, v8: process.versions.v8 };
    const m = measureOfCurves(name, date, opt('--rev'), files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))), vm);
    fs.mkdirSync(MEASURES_DIR, { recursive: true });
    const file = path.join(MEASURES_DIR, `${date}-${name}.json`);
    fs.writeFileSync(file, textOf(m));
    writeIndex();
    console.log(`${file}: ${files.length} curves, ${Object.keys(m.scenes).length} scene loads, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
  } else if (cmd === 'list') {
    for (const m of listMeasures()) {
      console.log(`${m.file.padEnd(52)} ${(m.a ?? '').slice(0, 8)} ${(m.b ?? '').slice(0, 8)}  ${Object.keys(m.kernels).length} kernels, ${Object.keys(m.scenes).length} scenes, ${Object.keys(m.vms).length} VMs`);
    }
  } else if (cmd === 'compare') {
    const all = listMeasures();
    const [mx, sx] = sideOf(rest[0], all);
    const [my, sy] = sideOf(rest[1], all);
    const bar = Number(opt('--bar') ?? (mx.file === my.file ? 3 : 10));
    const rows = compareKernels(mx, sx, my, sy);
    const byCase = new Map();
    for (const r of rows) byCase.set(`${r.kernel} | ${r.case}`, [...(byCase.get(`${r.kernel} | ${r.case}`) ?? []), r]);
    const out = [...byCase].map(([key, list]) => ({ key, list, log: median(list.map((r) => r.log)) })).sort((p, q) => p.log - q.log);
    const pct = (log) => `${log >= 0 ? '+' : ''}${(100 * Math.expm1(log)).toFixed(1)} %`;
    console.log(`${my.name}:${sy} (${my[sy]?.slice(0, 8)}) against ${mx.name}:${sx} (${mx[sx]?.slice(0, 8)}): ${out.length} cases; ops/s, + is better`);
    for (const o of out) {
      if (!rest.includes('--all') && Math.abs(100 * Math.expm1(o.log)) < bar) continue;
      console.log(`${pct(o.log).padStart(9)}  ${o.key}  [${o.list.map((r) => `${pct(r.log)} ${r.cpu}`).slice(0, 5).join('; ')}]`);
    }
  } else {
    console.log('usage: measures.mjs save <name> | save-curves <name> <curve.json>... | list | compare <measure>[:a|:b] <measure>[:a|:b]');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
