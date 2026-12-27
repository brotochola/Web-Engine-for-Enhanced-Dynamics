#!/usr/bin/env node
/**
 * Scenes of two revisions against each other on this machine, A B B A, without drawing (runIntegratedWorkerBenchmark
 * --no-draw: every WebGL call is taken and no pixel is made), so a machine without a GPU times the workers: each one's own
 * time a frame (STEP_MS less its waits, over every frame of the window), Pixi's calls among it. Each side is its whole
 * revision (its scenes too) served by this tree's runner. The loads are small: the machines have 4 threads, and a frame's
 * workers already share them.
 *
 *   node tests/bench/ci/sceneAb.mjs --a <rev> --b <rev> [--pairs 3] [--scenes predator,boids | --set all] [--query k=v&k=v] [--mode shell] [--draw] [--channel chrome]
 *     [--bundle weed.prod.bundle.esm.min.js [--bundle-side a|b]] [--profile]
 *     [--warmup-ms 6000] [--duration-ms 8000] [--shard 1/2] --output file.json
 *
 * A pair is one observation of a worker's time: ln(B / A). What a scene draws, the GPU's time and the frames on the screen
 * are not here. --set all: every scene both revisions have (sceneList.mjs), instead of the eight below. --mode: how Chromium
 * is started (runScene; frameProbe found no difference once nothing is drawn). --channel chrome: the installed Chrome (on a
 * laptop with two GPUs Playwright's Chromium may take the integrated one). Each run says the frames each worker ran: a
 * worker that ran a few, cold, has no time to read. One run of each side is thrown away first (a VM's first runs are
 * cold). --bundle <file>: each side runs its own revision's dist/<file> (what it shipped; built on the VM when npm does not
 * have its version) instead of its sources, its rows named <scene>@bundle (N-172: a bundle's build can cost what its sources do
 * not); with --bundle-side, that side alone (rows <scene>@bundle-a or -b), so one revision's bundle runs against its sources.
 * --profile: each run under Chrome's CPU profiler, its threads' hottest functions in the run's `profile` (the profiler's
 * cost is in its times too, the same on both sides).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isCli, parseArgs, pickNamed } from '../microbenchHelpers.mjs';
import { ensureRevWorktree, repoRoot } from '../revWorktree.mjs';
import { scenesOfBoth, changedModules } from './sceneList.mjs';
import { publishedDist } from './publishedDist.mjs';
import { BUILD_INPUTS_FILE, BUILD_STAMP_FILE, bundleInputsHash } from '../../../scripts/distVersion.js';
import { predatorMetrics } from '../runPredatorAbab.mjs';

const RUN_TIMEOUT_MS = 180000;
/**
 * Scenes both a release and the one before have, at loads four threads carry. Predator pins `lightInterval=1`: its
 * default is 2 since N-508, and v0.16.0 has no knob (it computes the light every frame), so both sides of an A/B, and
 * the history, compute the light at one rate.
 */
export const SCENES = Object.freeze([
  { key: 'bunnyMark', path: '/demos/bunnyMarkScene/bunnyMarkScene.js', exportName: 'BunnyMarkScene', query: 'bunnies=60000' },
  { key: 'predator', path: '/demos/predatorScene/predatorScene.js', exportName: 'PredatorScene', query: 'crowd=0.4&lightInterval=1' },
  // A crowd (about 57 000 entities): where the logic, spatial and misc workers' per-entity code is most of the frame
  // (N-172's esbuild bundle read 26 % more logic there and level at crowd 0.4).
  { key: 'predatorCrowd', path: '/demos/predatorScene/predatorScene.js', exportName: 'PredatorScene', query: 'crowd=2.5&lightInterval=1' },
  { key: 'boids', path: '/demos/boidsScene/boidsScene.js', exportName: 'BoidsScene', query: '' },
  { key: 'balls', path: '/demos/ballsScene/ballsScene.js', exportName: 'BallsScene', query: '' },
  { key: 'littleCity', path: '/demos/littleCity/littleCityScene.js', exportName: 'LittleCityScene', query: '' },
  { key: 'particleEmit', path: '/tests/bench/stressScenes/particleEmitStressScene.js', exportName: 'ParticleEmitStressScene', query: '' },
  { key: 'decals', path: '/tests/bench/stressScenes/decalStampStressScene.js', exportName: 'DecalStampStressScene', query: '' },
  { key: 'ray', path: '/tests/bench/stressScenes/rayStressScene.js', exportName: 'RayStressScene', query: '' },
]);
const KINDS = ['logic', 'spatial', 'physics', 'renderer', 'misc', 'preRender', 'lighting'];

/**
 * One run of `scene` of the tree at `root` (o: mode, warmupMs, durationMs, draw): each worker's own ms a frame and
 * the frames it ran. o.mode: shell (Playwright's headless shell), headless (Chromium's own), window (on Linux in a virtual
 * screen).
 */
export function runScene(root, scene, o, out) {
  fs.rmSync(out, { force: true });
  const argv = [path.join(repoRoot, 'tests/bench/runIntegratedWorkerBenchmark.mjs'), '--src', '--root', root, ...(o.draw ? [] : ['--no-draw']),
    '--channel', o.channel ?? 'chromium', ...(o.mode === 'window' ? ['--headed'] : o.mode === 'headless' ? ['--new-headless'] : []),
    '--no-collect-detailed-stats', '--scene', scene.path, '--scene-export', scene.exportName,
    '--warmup-ms', String(o.warmupMs), '--duration-ms', String(o.durationMs), '--output', out, ...(scene.query ? ['--query', scene.query] : []),
    ...(o.profile ? ['--trace-cpu'] : [])];
  const virtual = o.mode === 'window' && process.platform === 'linux' && !process.env.DISPLAY;
  const command = virtual ? 'xvfb-run' : process.execPath;
  const full = virtual ? ['-a', '--server-args=-screen 0 2048x1280x24', process.execPath, ...argv] : argv;
  const r = spawnSync(command, full, { cwd: repoRoot, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 64 << 20 });
  if (r.error || r.status !== 0 || !fs.existsSync(out)) {
    const text = `${r.stderr || ''}\n${r.stdout || ''}`;
    const line = /^.*(?:Error|error:|failed).*$/m.exec(text)?.[0] || text.trim().split('\n').slice(-1)[0] || '';
    return { error: (r.error ? r.error.message : `exit ${r.status}: ${line}`).slice(0, 240) };
  }
  const m = predatorMetrics(JSON.parse(fs.readFileSync(out, 'utf8')));
  const ms = {};
  const frames = {};
  for (const kind of KINDS) {
    const v = m[`${kind}_STEP_MS_EXACT`];
    if (v > 0) ms[kind] = +v.toPrecision(5);
    if (m[`${kind}_FRAMES`] > 0) frames[kind] = m[`${kind}_FRAMES`];
  }
  const got = { ms, frames, entities: m.VISIBLE_ENTITIES ?? null, queue: m.RENDER_QUEUE_SIZE ?? null, particles: m.VISIBLE_PARTICLES ?? null };
  if (o.profile) got.profile = profileOf(path.join(path.dirname(out), 'engine_trace.json'), o.warmupMs, root);
  return got;
}

/**
 * --profile: the run's CPU trace summed up per thread after the warm-up (summarizeChromeCpuTrace.mjs): each thread's busy
 * ms a second and its 20 hottest functions by self ms. `root`: the tree that ran. The trace itself is deleted: it weighs tens of MB.
 */
export function profileOf(trace, warmupMs, root) {
  if (!fs.existsSync(trace)) return { error: 'no trace' };
  const dir = path.join(path.dirname(trace), 'profile');
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/summarizeChromeCpuTrace.mjs'), trace, '--warmup-ms', String(warmupMs), '--out', dir, '--root', root],
    { cwd: repoRoot, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 64 << 20 });
  fs.rmSync(trace, { force: true });
  const file = path.join(dir, 'cpu-summary.json');
  if (r.status !== 0 || !fs.existsSync(file)) return { error: `summary exit ${r.status}` };
  const summary = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  if (summary.otherFiles.length > 0) return { error: `not the code that ran: ${summary.otherFiles.join(', ')}` };
  return summary.threads.map((t) => ({
    kind: t.kind, busyMsPerS: +t.busyMsPerS.toFixed(1), gcMs: t.gcMs, windowMs: Math.round(t.windowMs),
    self: t.self.slice(0, 20).map((f) => ({ key: f.key, ms: +f.ms.toFixed(1) })),
  }));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const o = {
    pairs: Number(args.pairs ?? 3), warmupMs: Number(args['warmup-ms'] ?? 6000), durationMs: Number(args['duration-ms'] ?? 8000),
    mode: String(args.mode ?? 'shell'), draw: Boolean(args.draw), channel: typeof args.channel === 'string' ? args.channel : 'chromium',
    profile: Boolean(args.profile),
  };
  const sides = {
    a: ensureRevWorktree(String(args.a ?? 'HEAD'), { tag: 'a', srcOnly: false }),
    b: ensureRevWorktree(String(args.b ?? 'HEAD'), { tag: 'b', srcOnly: false }),
  };
  let scenes = args.set === 'all'
    ? scenesOfBoth(sides.a.root, sides.b.root)
    : SCENES.map((s) => ({ ...s, changed: changedModules(sides.a.root, sides.b.root, s.path) }));
  scenes = pickNamed(scenes, args.scenes, (s) => s.key);
  if (typeof args.query === 'string') scenes = scenes.map((s) => ({ ...s, query: args.query }));
  // --bundle-side a|b: that side alone runs its bundle, the other its sources (--a and --b one revision: what its build
  // costs against its own sources, in the same VM).
  const bundleSide = args['bundle-side'] === 'a' || args['bundle-side'] === 'b' ? args['bundle-side'] : null;
  const bundleFrom = {};
  if (typeof args.bundle === 'string') {
    // N-164: no revision holds dist/ in git; a released one's bundles come from npm, as they shipped. A revision npm does
    // not have is built here, by its own scripts/buildBundle.js (a minute or two on these VMs).
    for (const [label, side] of Object.entries(sides)) {
      if (bundleSide && label !== bundleSide) continue;
      if (fs.existsSync(path.join(side.root, 'dist', args.bundle))) {
        bundleFrom[label] = 'tree';
        continue;
      }
      const version = JSON.parse(fs.readFileSync(path.join(side.root, 'package.json'), 'utf8')).version;
      const dist = path.join(side.root, 'dist');
      if (publishedDist(version, dist)) {
        bundleFrom[label] = `npm ${version}`;
        // The runner's guard asks dist/ which sources built it. The release built this version's package from this
        // revision's sources (every commit bumps the version), so the stamp is their hash, and the version the page checks.
        fs.writeFileSync(path.join(dist, BUILD_INPUTS_FILE), `${bundleInputsHash(side.root)}\n`);
        fs.writeFileSync(path.join(dist, BUILD_STAMP_FILE), `${version}\n`);
        continue;
      }
      const t = performance.now();
      const built = spawnSync(process.execPath, ['scripts/buildBundle.js'], { cwd: side.root, encoding: 'utf8', timeout: 20 * 60000, maxBuffer: 64 << 20 });
      if (built.status !== 0 || !fs.existsSync(path.join(dist, args.bundle))) {
        const text = `${built.stderr || ''}\n${built.stdout || ''}`.trim().split('\n').slice(-3).join(' | ');
        throw new Error(`sceneAb: ${side.sha.slice(0, 8)}: npm has no ${version} and its build failed (${built.status}): ${text}`.slice(0, 400));
      }
      bundleFrom[label] = `built ${version} in ${((performance.now() - t) / 1000).toFixed(0)} s`;
      console.log(`${label}: ${bundleFrom[label]}`);
    }
    const bundle = `weedBundle=${args.bundle}`;
    const withBundle = (q) => (q ? `${q}&${bundle}` : bundle);
    scenes = scenes.map((s) => (bundleSide
      ? { ...s, key: `${s.key}@bundle-${bundleSide}`, bundleQuery: withBundle(s.query) }
      : { ...s, key: `${s.key}@bundle`, query: withBundle(s.query) }));
  }
  if (args.shard) {
    const [k, n] = String(args.shard).split('/').map(Number);
    scenes = scenes.filter((_, i) => i % n === k - 1);
  }
  const tmp = path.join(repoRoot, 'tests/results/ci-scenes');
  fs.mkdirSync(tmp, { recursive: true });
  const out = { kind: 'sceneAb', a: sides.a.sha, b: sides.b.sha, pairs: o.pairs, mode: o.mode, draw: o.draw, channel: o.channel, durationMs: o.durationMs, bundleFrom, rows: [] };
  const write = () => fs.writeFileSync(path.resolve(String(args.output ?? 'scene-ab.json')), `${JSON.stringify(out, null, 1)}\n`);
  const t0 = performance.now();
  // A VM's first runs are cold (2026-12-14, R-2829: the first read 17 % above the same side's others in 48 of 52 jobs), and
  // pair 0 of the first scene always starts with a: one run of each side is thrown away first. --throwaway false skips it.
  if (scenes.length && args.throwaway !== 'false') {
    const first = scenes[0];
    for (const label of ['a', 'b']) {
      let side = label === 'a' && first.exportNameA ? { ...first, exportName: first.exportNameA } : first;
      if (label === bundleSide) side = { ...side, query: first.bundleQuery };
      runScene(sides[label].root, side, { ...o, profile: false }, path.join(tmp, `throwaway-${label}.json`));
    }
    out.throwaway = true;
  }
  for (const [index, scene] of scenes.entries()) {
    const row = { scene: scene.key, query: scene.query, changed: scene.changed, a: [], b: [] };
    for (let p = 0; p < o.pairs && !row.error; p++) {
      for (const label of (p + index) % 2 === 0 ? ['a', 'b'] : ['b', 'a']) {
        let side = label === 'a' && scene.exportNameA ? { ...scene, exportName: scene.exportNameA } : scene;
        if (label === bundleSide) side = { ...side, query: scene.bundleQuery };
        const got = runScene(sides[label].root, side, o, path.join(tmp, `${scene.key}-${label}.json`));
        if (got.error) {
          row.error = `${label}: ${got.error}`;
          break;
        }
        row[label].push(got);
      }
    }
    out.rows.push(row);
    write();
    const med = (list, kind) => {
      const v = list.map((x) => x.ms[kind]).filter((x) => x > 0).sort((x, y) => x - y);
      return v.length ? v[v.length >> 1] : null;
    };
    console.log(`${((performance.now() - t0) / 60000).toFixed(1)} min  ${scene.key}${row.error ? ` FAILED ${row.error}` : `  ${KINDS
      .filter((k) => med(row.a, k) !== null && med(row.b, k) !== null).map((k) => `${k} ${med(row.a, k).toFixed(2)}>${med(row.b, k).toFixed(2)}`).join('  ')}`}`);
  }
  write();
}

if (isCli(import.meta.url)) main();
