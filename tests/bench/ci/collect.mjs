#!/usr/bin/env node
/**
 * A request's jobs in one page: <dir>/<job>/{job.json, result.json} → <dir>/summary.json and <dir>/summary.md.
 * Runs at the end of the workflow, and here on a fetched result: node tests/bench/ci/collect.mjs <dir>
 *
 * kernelAb: each VM is one observation of a kernel, ln(median of side B / median of side A), so a VM's CPU cancels. Per
 * machine and kernel: the VMs' mean difference and their median, its standard deviation and the detection limit
 * (t x sd / sqrt(VMs), t the Student's t of VMs - 1 degrees of freedom at the cover 2.5 sd gives a normal: HOW_WE_MEASURE's
 * 2.5 when the VMs are many, wider when they are few), in percent.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expandRequest } from './request.mjs';

const median = (v) => {
  const s = [...v].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2;
};
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v) => (v.length < 2 ? NaN : Math.sqrt(v.reduce((a, b) => a + (b - mean(v)) ** 2, 0) / (v.length - 1)));
// Student's t (DX-CI): 2.5 sd is a normal's 98.76 %, two-sided; with few VMs the sd is itself a guess, so the factor
// is t's at the same cover (2 VMs: 51.3, 4: 5.4, 8: 3.3, 30: 2.67).
const COVER_P = 0.012419330651552318; // 2 (1 - Phi(2.5))

function logGamma(x) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += g[j] / ++y;
  return -t + Math.log((2.5066282746310005 * ser) / x);
}

function betaFraction(a, b, x) {
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < 1e-300) d = 1e-300;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return h;
}

/** The regularized incomplete beta I_x(a, b). */
function incompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaFraction(a, b, x)) / a : 1 - (front * betaFraction(b, a, 1 - x)) / b;
}

const tFactors = new Map();

/** The detection limit's factor for n VMs: Student's t, n - 1 degrees of freedom, at 2.5 sd's normal cover. */
export function limitFactor(n) {
  const df = n - 1;
  if (!(df >= 1)) return NaN;
  let t = tFactors.get(df);
  if (t !== undefined) return t;
  let lo = 0;
  let hi = 1000;
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (incompleteBeta(df / (df + mid * mid), df / 2, 0.5) > COVER_P) lo = mid;
    else hi = mid;
  }
  t = 0.5 * (lo + hi);
  tFactors.set(df, t);
  return t;
}

/** The detection limit of n VMs' differences, in their logarithm. */
export const limitOf = (d) => (d.length > 1 ? (limitFactor(d.length) * sd(d)) / Math.sqrt(d.length) : NaN);

/** A difference of logarithms (what the VMs are averaged in) as the percent it is. */
const pct = (log) => +(100 * Math.expm1(log)).toFixed(2);
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

export function readJobs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => {
    const job = readJson(path.join(dir, e.name, 'job.json')) || { id: e.name, status: 'no job.json' };
    return { ...job, result: readJson(path.join(dir, e.name, 'result.json')) };
  }).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Per machine, label and kernel: what the VMs read between the sides. */
export function kernelTable(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    if (job.result?.kind !== 'kernelAb') continue;
    const label = job.id.replace(/-[^-]+-\d+(-s\d+)?$/, '');
    for (const row of job.result.rows) {
      const key = `${label} ${job.machineKey} ${row.id}`;
      const g = groups.get(key) || { label, machine: job.machineKey, id: row.id, opsKey: row.opsKey, informational: row.informational,
        vms: [], runMs: [], errors: [], checksums: 0 };
      if (row.error) g.errors.push(row.error);
      const ok = row.a.length > 0 && row.a.length === row.b.length && !row.a.includes(null) && !row.b.includes(null);
      if (ok) {
        const d = Math.log(median(row.b) / median(row.a));
        g.vms.push({ d: row.higherBetter ? d : -d, cpu: job.machine?.cpu, ops: median([...row.a, ...row.b]) });
        g.runMs.push(row.runMs);
        if (row.aChecksum !== null && row.aChecksum !== row.bChecksum) g.checksums++;
      }
      groups.set(key, g);
    }
  }
  return [...groups.values()].map((g) => {
    const d = g.vms.map((v) => v.d);
    const n = d.length;
    const spread = sd(d);
    return {
      label: g.label, machine: g.machine, id: g.id, informational: g.informational, n,
      meanPct: n ? pct(mean(d)) : null,
      medianPct: n ? pct(median(d)) : null,
      sdPct: n > 1 ? pct(spread) : null,
      limitPct: n > 1 ? pct(limitOf(d)) : null,
      worstPct: n ? pct(Math.max(...d.map(Math.abs))) : null,
      better: d.filter((x) => x > 0).length,
      runMs: g.runMs.length ? Math.round(median(g.runMs)) : null,
      ...(g.checksums ? { checksums: g.checksums } : {}),
      ...(g.errors.length ? { errors: [...new Set(g.errors)].slice(0, 2) } : {}),
      byCpu: Object.fromEntries([...new Set(g.vms.map((v) => v.cpu))].map((cpu) => {
        const own = g.vms.filter((v) => v.cpu === cpu);
        return [cpu, { n: own.length, meanPct: pct(mean(own.map((v) => v.d))), ops: Math.round(median(own.map((v) => v.ops))) }];
      })),
    };
  });
}

/**
 * A sweep's comparisons: per machine, comparison and rate, what the VMs read between the sides (B faster is +), as
 * kernelTable does, with the VMs of each CPU apart.
 */
export function sweepTable(jobs) {
  const groups = new Map();
  const failed = new Map();
  for (const job of jobs) {
    if (job.result?.kind !== 'sweep') continue;
    for (const row of job.result.rows) {
      const name = `${job.machineKey}|${row.label}|${row.kernel}|${row.commit || ''}`;
      if (row.error) {
        failed.set(name, row.error);
        continue;
      }
      if (row.type === 'dump') continue;
      for (const [rate, m] of Object.entries(row.metrics)) {
        const key = `${name}|${rate}`;
        const g = groups.get(key) || { machine: job.machineKey, label: row.label, kernel: row.kernel, commit: row.commit || '', type: row.type, rate, vms: [], checksums: 0 };
        const d = Math.log(median(m.b) / median(m.a));
        g.vms.push({ d: m.higher ? d : -d, cpu: job.machine?.cpu, within: sd(m.a.map((v) => Math.log(v / median(m.a)))) });
        if (!row.checksumsAgree) g.checksums++;
        groups.set(key, g);
      }
    }
  }
  const rows = [...groups.values()].map((g) => {
    const d = g.vms.map((v) => v.d);
    const n = d.length;
    return {
      machine: g.machine, label: g.label, kernel: g.kernel, commit: g.commit, type: g.type, rate: g.rate, n,
      meanPct: pct(mean(d)),
      medianPct: pct(median(d)),
      sdPct: n > 1 ? pct(sd(d)) : null,
      limitPct: n > 1 ? pct(limitOf(d)) : null,
      better: d.filter((x) => x > 0).length,
      ...(g.checksums ? { checksums: g.checksums } : {}),
      byCpu: Object.fromEntries([...new Set(g.vms.map((v) => v.cpu))].map((cpu) => {
        const own = g.vms.filter((v) => v.cpu === cpu).map((v) => v.d);
        return [cpu, { n: own.length, meanPct: pct(mean(own)) }];
      })),
    };
  });
  return { rows, failed: Object.fromEntries(failed) };
}

/**
 * sceneAb: per machine, scene and worker, each VM's median of ln(B / A) over its pairs (a worker's own time a frame: - is
 * less), and over the VMs the mean, the median and the limit (limitOf). A worker under 0.1 ms on both sides is left out.
 */
/** A worker runs at least this many frames a second, or its frames are cold ones and their time is not a game's. */
const READ_FPS = 15;

/**
 * Why a worker's time is not to be read, from the frames each side ran in the window (the fewest of a VM's runs): 'few
 * frames' under READ_FPS a second on either side, 'other frames' when one side ran a quarter more than the other; null when
 * it can be read.
 */
export function framesDoubt(framesA, framesB, windowMs) {
  const least = (READ_FPS * windowMs) / 1000;
  if (framesA < least || framesB < least) return 'few frames';
  return Math.max(framesA, framesB) > 1.25 * Math.min(framesA, framesB) ? 'other frames' : null;
}

/** Every deoptScenes job's rows as one table: a line a place, with its scenes, the most left place first. */
export function deoptTable(results) {
  const byPlace = new Map();
  for (const r of results) {
    for (const scene of r.rows) {
      for (const d of scene.deopts ?? []) {
        const key = `${d.where} | ${d.reason}`;
        const row = byPlace.get(key) ?? { where: d.where, line: d.line, reason: d.reason, most: 0, scenes: [] };
        row.most = Math.max(row.most, d.most);
        if (!row.scenes.includes(scene.scene)) row.scenes.push(scene.scene);
        byPlace.set(key, row);
      }
    }
  }
  return [...byPlace.values()].sort((a, b) => b.scenes.length - a.scenes.length || b.most - a.most);
}

/**
 * The scenes' workers: per pair of revisions, machine, scene and worker, each VM's median pair and the VMs' mean and limit, the frames each side
 * ran, why the row is not to be read (`doubt`) and the scene's modules that are not the same on both sides (`changed`).
 */
export function sceneTable(jobs) {
  const groups = new Map();
  const failed = new Map();
  for (const job of jobs) {
    if (job.result?.kind !== 'sceneAb') continue;
    for (const row of job.result.rows) {
      if (row.error) {
        failed.set(`${job.machineKey}|${row.scene}`, row.error);
        continue;
      }
      const workers = [...new Set([...row.a, ...row.b].flatMap((x) => Object.keys(x.ms)))];
      const framesOf = (list, worker) => (list.every((x) => x.frames) ? Math.min(...list.map((x) => x.frames[worker] ?? 0)) : null);
      for (const worker of workers) {
        const of = (list) => list.map((x) => x.ms[worker]);
        const a = of(row.a);
        const b = of(row.b);
        if (a.some((v) => !(v > 0)) || b.some((v) => !(v > 0)) || (median(a) < 0.1 && median(b) < 0.1)) continue;
        const key = `${job.result.a}|${job.result.b}|${job.machineKey}|${row.scene}|${worker}`;
        const g = groups.get(key) || { a: job.result.a, b: job.result.b, machine: job.machineKey, scene: row.scene, worker, changed: row.changed ?? null, vms: [] };
        g.vms.push({
          d: median(a.map((v, i) => Math.log(b[i] / v))), a: median(a), b: median(b), cpu: job.machine?.cpu,
          framesA: framesOf(row.a, worker), framesB: framesOf(row.b, worker), windowMs: job.result.durationMs ?? 8000,
        });
        groups.set(key, g);
      }
    }
  }
  const rows = [...groups.values()].map((g) => {
    const d = g.vms.map((v) => v.d);
    const frames = g.vms.every((v) => v.framesA !== null && v.framesB !== null);
    const framesA = frames ? median(g.vms.map((v) => v.framesA)) : null;
    const framesB = frames ? median(g.vms.map((v) => v.framesB)) : null;
    return {
      a: g.a, b: g.b, machine: g.machine, scene: g.scene, worker: g.worker, n: d.length, changed: g.changed, framesA, framesB,
      doubt: frames ? framesDoubt(framesA, framesB, g.vms[0].windowMs) : null,
      aMs: +median(g.vms.map((v) => v.a)).toFixed(2), bMs: +median(g.vms.map((v) => v.b)).toFixed(2),
      log: mean(d), meanPct: pct(mean(d)), medianPct: pct(median(d)), limitPct: d.length > 1 ? pct(limitOf(d)) : null,
      limit: limitOf(d),
      more: d.filter((x) => x > 0).length,
    };
  });
  return { rows, failed: Object.fromEntries(failed) };
}

function table(head, rows) {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`), ''].join('\n');
}

/** The jobs that <dir>/ci-request.json asked for and that left nothing: no machine came, or one died with its results. */
function missingJobs(dir, jobs) {
  const request = readJson(path.join(dir, 'ci-request.json'));
  const came = new Set(jobs.map((j) => j.id));
  return request ? expandRequest(request).map((e) => e.id).filter((id) => !came.has(id)) : [];
}

/** The end of a job's log: what a script says when it is done. */
function logTail(file, lines = 120) {
  if (!fs.existsSync(file)) return 'no log';
  return fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-lines).map((l) => l.slice(0, 300)).join('\n');
}

export function summarize(dir) {
  const jobs = readJobs(dir);
  const kernels = kernelTable(jobs);
  const md = ['# CI results', '', table(['job', 'machine', 'cpu', 'threads', 'status', 'min'],
    jobs.map((j) => [j.id, j.machine?.image || j.machine?.platform, j.machine?.cpu, j.machine?.threads, j.status, j.minutes]))];
  const missing = missingJobs(dir, jobs);
  if (missing.length) md.push(`**Asked for, and no result came: ${missing.join(', ')}.**`, '');
  const unread = jobs.filter((j) => j.unread);
  if (unread.length) md.push(`**Options that the script never read: ${unread.map((j) => `${j.id} ${j.unread.join(', ')}`).join('; ')}.**`, '');
  const tests = jobs.filter((j) => j.result?.kind === 'tests');
  if (tests.length) {
    md.push('## Tests', '', table(['job', 'suite', 'tests', 'pass', 'fail', 's'], tests.flatMap((j) => Object.entries(j.result.suites)
      .map(([name, s]) => [j.id, name, s.tests, s.pass, s.fail, s.seconds]))));
    for (const j of tests) {
      for (const [name, s] of Object.entries(j.result.suites)) {
        for (const f of s.failed) md.push(`- **${j.id}** ${name}: ${f.name} (${f.where}): ${f.error.replace(/\s+/g, ' ').slice(0, 300)}`);
      }
    }
    md.push('');
  }
  const race = jobs.filter((j) => Array.isArray(j.result?.rows) && j.result?.broken);
  if (race.length) {
    md.push('## Race stress (bad / accepted)', '');
    const names = [...new Set(race.flatMap((j) => j.result.rows.map((r) => r.name)))];
    const kind = new Map(race.flatMap((j) => j.result.rows.map((r) => [r.name, r.kind])));
    md.push(table(['case', 'kind', ...race.map((j) => j.id)], names.map((name) => [name, kind.get(name), ...race.map((j) => {
      const rows = j.result.rows.filter((r) => r.name === name);
      return `${rows.reduce((a, r) => a + r.bad, 0)} / ${rows.reduce((a, r) => a + r.accepted, 0)}`;
    })])));
  }
  const repeat = jobs.filter((j) => j.result?.kind === 'repeatTests');
  if (repeat.length) {
    md.push('## Repeated tests (failed / runs)', '');
    const files = [...new Set(repeat.flatMap((j) => j.result.rows.map((r) => r.file)))];
    md.push(table(['file', ...repeat.map((j) => j.id)], files.map((f) => [path.basename(f), ...repeat.map((j) => {
      const r = j.result.rows.find((x) => x.file === f);
      return r ? `${r.failed} / ${r.runs}` : '';
    })])));
  }
  const scenes = jobs.filter((j) => j.result?.kind === 'sceneSmoke');
  if (scenes.length) {
    md.push('## Scenes', '', table(['job', 'browser', 'WebGL', 'WebGPU', 'booted', 'with logs'], scenes.map((j) => [j.id,
      `${j.result.browser} ${j.result.version}`, j.result.gpu?.webgl, j.result.gpu?.webgpu,
      `${j.result.rows.filter((r) => r.booted).length}/${j.result.rows.length}`, j.result.rows.filter((r) => r.logs.length).length])));
    const names = [...new Set(scenes.flatMap((j) => j.result.rows.map((r) => r.scene)))];
    md.push('Renderer frames a second (dead: did not boot; *: logged something).', '');
    md.push(table(['scene', ...scenes.map((j) => j.id)], names.map((n) => [n, ...scenes.map((j) => {
      const r = j.result.rows.find((x) => x.scene === n);
      if (!r) return '';
      const fps = r.fps ? r.fps.renderer ?? r.fps.pixi ?? Object.values(r.fps)[0] : '?';
      return `${r.booted ? fps : 'dead'}${r.logs.length ? ' *' : ''}`;
    })])));
  }
  if (kernels.length) {
    md.push('## Kernels (B against A, ops/s in percent, + is better)', '', table(['label', 'machine', 'kernel', 'VMs', 'mean', 'sd', 'limit', 'worst', 'better', 'ms'],
      kernels.map((k) => [k.label, k.machine, k.id, k.n, k.meanPct, k.sdPct, k.limitPct, k.worstPct, k.n ? `${k.better}/${k.n}` : '',
        k.errors ? `FAILED ${k.errors[0].slice(0, 120)}` : k.runMs])));
  }
  const sceneAb = sceneTable(jobs);
  if (sceneAb.rows.length) {
    md.push('## Scenes, B against A (STEP_MS less WAIT_MS, a worker\'s own ms a frame, nothing drawn; - is better)', '', table(['A', 'B', 'machine', 'scene', 'worker', 'VMs', 'A ms', 'B ms', 'B against A', 'limit', 'VMs with more', 'frames', ''],
      sceneAb.rows.map((r) => [r.a?.slice(0, 8), r.b?.slice(0, 8), r.machine, r.scene, r.worker, r.n, r.aMs, r.bMs, `${r.meanPct} %`, r.limitPct, `${r.more}/${r.n}`,
        r.framesA === null ? '' : `${r.framesA} / ${r.framesB}`, [r.doubt, r.changed?.length ? 'scene changed' : null].filter(Boolean).join(', ')])));
    for (const [key, error] of Object.entries(sceneAb.failed)) md.push(`- ${key}: ${error.slice(0, 200)}`);
  }
  for (const asChrome of [false, true]) {
    const results = jobs.map((j) => j.result).filter((r) => r?.kind === 'deoptScenes' && Boolean(r.asChrome) === asChrome);
    if (!results.length) continue;
    const rows = results.flatMap((r) => r.rows);
    const failed = rows.filter((x) => x.error);
    md.push(`## Places of the engine that a worker keeps leaving its optimized code at, ${asChrome ? 'as Chrome compiles' : 'every hot loop compiled at once'}`, '',
      `${rows.length} runs of a scene, ${failed.length} failed; ${results[0].least} times or more in one worker.`, '',
      table(['place', 'line', 'reason', 'most', 'scenes'], deoptTable(results).map((d) => [d.where, `\`${d.line}\``, d.reason, d.most,
        `${d.scenes.length}: ${d.scenes.slice(0, 4).join(', ')}`])));
    for (const x of failed) md.push(`- ${x.scene}: ${x.error}`);
  }
  for (const j of jobs.filter((x) => x.task === 'script')) {
    md.push(`## ${j.id}: ${j.args?.script}`, '', '```', logTail(path.join(dir, j.id, 'log.txt')), '```', '');
  }
  const sweep = sweepTable(jobs);
  if (sweep.rows.length) {
    md.push('## Sweep', '', `${sweep.rows.length} rates of ${new Set(sweep.rows.map((r) => `${r.label}|${r.kernel}|${r.commit}`)).size} comparisons; ${Object.keys(sweep.failed).length} failed. All in summary.json.`, '');
  }
  return { jobs, kernels, sweep, sceneAb, md: md.join('\n') };
}

const dir = process.argv[2];
if (dir && process.argv[1]?.endsWith('collect.mjs')) {
  // The workflow's checkout holds the request; it goes with the results, for whoever reads them later.
  if (fs.existsSync('ci-request.json')) fs.copyFileSync('ci-request.json', path.join(dir, 'ci-request.json'));
  const s = summarize(dir);
  fs.writeFileSync(path.join(dir, 'summary.json'), `${JSON.stringify({ jobs: s.jobs.map((j) => (j.result?.kind === 'sweep' ? { ...j, result: { kind: 'sweep', rows: j.result.rows.length } } : j)), kernels: s.kernels, sweep: s.sweep, sceneAb: s.sceneAb }, null, 1)}\n`);
  fs.writeFileSync(path.join(dir, 'summary.md'), `${s.md}\n`);
  console.log(s.md.slice(0, 20000));
}
