#!/usr/bin/env node
/**
 * E-224: a scaling curve. Each worker's own work a frame (STEP_MS - WAIT_MS, every frame of the window) against a scene's
 * load knob, the cost per 1000 entities between two loads, and the knee: the first step where that cost rises past
 * `--knee` times what the steps below it cost (a cache cliff, a cap, a worker that stops fitting its frame).
 *
 * One runIntegratedWorkerBenchmark a load (--src, detailed stats off), the scenes and knobs runCapacity knows
 * (`node tests/bench/runCapacity.mjs --list`), or any scene with --scene-path and --knob.
 *
 *   node tests/bench/runScalingCurve.mjs --scene boids --from 1000 --to 64000 [--points 7]
 *   node tests/bench/runScalingCurve.mjs --scene bunnyMark --loads 10000,20000,40000,80000
 *   node tests/bench/runScalingCurve.mjs --scene-path /tests/bench/stressScenes/x.js --scene-export X --knob n \
 *       --from 1000 --to 64000 [--query "a=1"]
 *
 * Options: --points N (geometric between --from and --to, default 7: 1k, 2k, ... 64k), --knee 1.5, --headless (the
 * cloud's check; numbers for the register come from a window on the GPU, headed, the default), --warmup-ms 6000,
 * --duration-ms 8000, --json <file>.
 */
import fs from 'node:fs';
import path from 'node:path';

import { fmtLoad, judgeRun, localStamp, resolveCapacityScene, sceneQuery, snapLoad } from './runCapacity.mjs';
import { repoRoot, runIntegratedWithRetry } from './measureLib.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';

/** The loads of a curve: the list given, or `points` geometric steps from `from` to `to`, snapped to the knob's step. Pure. */
export function curveLoads({ loads = null, from, to, points = 7 }, def = { min: -Infinity, max: Infinity, step: 0 }) {
  let list;
  if (loads && loads.length) list = loads.map(Number);
  else {
    if (!(from > 0) || !(to > from)) throw new Error('--from and --to: 0 < from < to');
    const n = Math.max(2, points | 0);
    list = [];
    for (let i = 0; i < n; i++) list.push(from * Math.pow(to / from, i / (n - 1)));
  }
  // runCapacity's min is where its search starts looking, not the scene's floor: a curve starts below it.
  const snapped = list.map((x) => snapLoad(x, { min: 0, max: def.max, step: def.step && x >= 10 * def.step ? def.step : x >= 100 ? 1 : 0 }));
  return [...new Set(snapped)].sort((a, b) => a - b);
}

/**
 * Per worker, from points [{ load, entities, workers: [{ id, meanMs }] }]: its ms at each load, the cost per 1000 entities
 * of each step (Δms / Δentities * 1000), and the knee: the first step whose cost is `knee` times or more the median of the
 * steps below it (the first step is only a baseline). Workers under 0.05 ms everywhere are left out. Pure.
 */
export function scalingCurve(points, { knee = 1.5 } = {}) {
  const sorted = [...points].sort((a, b) => a.entities - b.entities);
  const ids = [...new Set(sorted.flatMap((p) => p.workers.map((w) => w.id)))];
  const out = [];
  for (const id of ids) {
    const ms = sorted.map((p) => p.workers.find((w) => w.id === id)?.meanMs ?? null);
    if (!ms.some((v) => v !== null && v >= 0.05)) continue;
    const steps = [];
    for (let i = 1; i < sorted.length; i++) {
      const dn = sorted[i].entities - sorted[i - 1].entities;
      const ok = ms[i] !== null && ms[i - 1] !== null && dn > 0;
      steps.push({
        from: sorted[i - 1].load,
        to: sorted[i].load,
        per1000: ok ? Math.round(((ms[i] - ms[i - 1]) / dn) * 1000 * 1e4) / 1e4 : null,
      });
    }
    let kneeAt = null;
    for (let i = 1; i < steps.length && kneeAt === null; i++) {
      const below = steps.slice(0, i).map((s) => s.per1000).filter((v) => v !== null && v > 0);
      const here = steps[i].per1000;
      if (!below.length || here === null) continue;
      const s = [...below].sort((a, b) => a - b);
      const med = s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2;
      if (here >= knee * med) kneeAt = { from: steps[i].from, to: steps[i].to, per1000: here, before: med, ratio: Math.round((here / med) * 100) / 100 };
    }
    const last = ms.length - 1;
    out.push({
      id,
      ms,
      steps,
      per1000Overall: ms[0] !== null && ms[last] !== null && sorted[last].entities > sorted[0].entities
        ? Math.round(((ms[last] - ms[0]) / (sorted[last].entities - sorted[0].entities)) * 1000 * 1e4) / 1e4
        : null,
      knee: kneeAt,
    });
  }
  return { loads: sorted.map((p) => p.load), entities: sorted.map((p) => p.entities), workers: out };
}

/** The curve as a table: one row a worker, its ms at each load, its cost per 1000, its knee. Pure. */
export function formatCurve(def, curve) {
  const head = ['worker', ...curve.loads.map((l) => `${def.knob}=${fmtLoad(l)}`), 'ms / 1000', 'knee'];
  const rows = curve.workers.map((w) => [
    w.id,
    ...w.ms.map((v) => (v === null ? '-' : v.toFixed(2))),
    w.per1000Overall === null ? '-' : w.per1000Overall.toFixed(4),
    w.knee ? `${fmtLoad(w.knee.from)} -> ${fmtLoad(w.knee.to)}: x${w.knee.ratio}` : '-',
  ]);
  return [
    `Scaling curve, ${def.label}: STEP_MS - WAIT_MS a frame (ms) by ${def.knob}; entities ${curve.entities.map(fmtLoad).join(', ')}`,
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const def = resolveCapacityScene(args);
  const loads = curveLoads({
    loads: typeof args.loads === 'string' ? args.loads.split(',') : null,
    from: Number(args.from ?? def.min),
    to: Number(args.to ?? def.start ?? def.max),
    points: Number(args.points ?? 7),
  }, def);
  const headed = !args.headless;
  const runDir = path.join(repoRoot, 'tests', 'results', 'scaling-runs', `${localStamp()}-${def.key}`);
  fs.mkdirSync(runDir, { recursive: true });
  const points = [];
  for (const load of loads) {
    const out = path.join(runDir, `${def.key}-${def.knob}${load}.json`);
    const query = sceneQuery(def, load);
    console.log(`--- ${def.key} ${query}`);
    const res = runIntegratedWithRetry({ path: def.path, exportName: def.exportName }, out, {
      root: repoRoot,
      warmupMs: Number(args['warmup-ms'] ?? 6000),
      durationMs: Number(args['duration-ms'] ?? 8000),
      headed,
      detailedStats: false,
      query,
    });
    if (!res.ok) {
      console.log(`[scaling] ${def.knob}=${fmtLoad(load)}: run failed (${res.error}); left out`);
      continue;
    }
    const j = judgeRun(res.report);
    points.push({ load, entities: def.entities(load), workers: j.workers.map((w) => ({ id: w.id, meanMs: w.meanMs, frames: w.frames })) });
  }
  if (points.length < 2) throw new Error('fewer than two loads ran');
  const curve = scalingCurve(points, { knee: Number(args.knee ?? 1.5) });
  console.log(formatCurve(def, curve));
  if (!headed) console.log('(headless: software drawing on the same cores; read the shape, not the numbers)');
  if (args.json) {
    fs.mkdirSync(path.dirname(path.resolve(String(args.json))), { recursive: true });
    fs.writeFileSync(path.resolve(String(args.json)), JSON.stringify({ scene: def.key, knob: def.knob, headed, points, curve }, null, 2) + '\n');
  }
}


if (isCli(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exitCode = 1;
  });
}
