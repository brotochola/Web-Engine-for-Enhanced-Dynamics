#!/usr/bin/env node
/**
 * In which situations the lighting worker's step passes 16 ms. Each situation turns one knob of lightingLimitStressScene (the
 * lamps, the sprites, the walls) up until the median of its steps does, runs once more at the load the two runs around that
 * point give, and says the load there, the work in it (shadows packed, pairs of a lamp and a wall) and what the other
 * workers took at the same load: whether something else gives way first. The median, not the mean: a renderer that is behind
 * holds the rows' place, the step packs nothing and takes no time, and those pull the mean down when things are at their worst.
 *
 *   node tests/bench/lightingWorkerLimit.mjs [--only sprites,lamps] [--limit-ms 16] [--warmup-ms 5000] [--duration-ms 5000]
 *     [--out tests/results/lighting-limit]
 *
 * Headed, the installed Chrome, src/. About 15 s a run, 3 or 4 runs a situation. Without the detailed timers: they time every
 * tick() apart, 46 ms a frame with 100 000 sprites, and the logic worker would seem to give way first.
 */
import fs from 'node:fs';
import path from 'node:path';

import { repoRoot, runIntegratedWithRetry } from './measureLib.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { lightingField, lightingLoad } from './stressScenes/lightingLimit/lightingLimitField.js';

const SCENE = { path: '/tests/bench/stressScenes/lightingLimitStressScene.js', exportName: 'LightingLimitStressScene' };
/** More than any lamp has in reach: no shadow is left out. */
const EVERY_SHADOW = 3000;

/** `load`: the knobs that stay; `knob` goes from `start`, twice as much each run, to `max`. */
export const SITUATIONS = Object.freeze({
  sprites: {
    says: 'the engine\'s own light (20 lamps, 15 shadows each), more and more sprites in view',
    knob: 'sprites', start: 200000, max: 400000, load: { lamps: 20, walk: 0 },
  },
  lamps: {
    says: '20 000 sprites, more and more lamps, 15 shadows each',
    knob: 'lamps', start: 2000, max: 8000, load: { sprites: 20000 },
  },
  shadows: {
    says: '20 000 sprites, more and more lamps, every sprite in reach casts',
    knob: 'lamps', start: 150, max: 1200, load: { sprites: 20000, perLamp: EVERY_SHADOW },
  },
  crowd: {
    says: '20 lamps, every sprite in reach casts, more and more sprites',
    knob: 'sprites', start: 75000, max: 300000, load: { lamps: 20, perLamp: 60000, walk: 0 },
  },
  walls: {
    says: '1 000 walls, more and more lamps that sway',
    knob: 'lamps', start: 500, max: 4000, load: { sprites: 1000, shadows: 0, walls: 1000 },
  },
  denseWalls: {
    says: '4 000 walls (up to 512 a lamp), more and more lamps that sway',
    knob: 'lamps', start: 100, max: 800, load: { sprites: 1000, shadows: 0, walls: 4000, neighbours: 512 },
  },
  stillLamps: {
    says: '1 000 walls, more and more lamps that stand still',
    knob: 'lamps', start: 3200, max: 12800, load: { sprites: 1000, shadows: 0, walls: 1000, sway: 0 },
  },
  terrain: {
    says: '100 rings of 36 triangles (as pieces of terrain), more and more lamps that sway',
    knob: 'lamps', start: 50, max: 3200, load: { sprites: 1000, shadows: 0, walls: 100, wallKind: 'ring' },
  },
  both: {
    says: '20 000 sprites that all cast and 1 000 walls, more and more lamps',
    knob: 'lamps', start: 150, max: 1200, load: { sprites: 20000, perLamp: EVERY_SHADOW, walls: 1000 },
  },
});

/** The load at which the step takes `limitMs`, on the straight line (in logarithms) between a run under it and one over it. */
export function loadAtLimit(under, over, limitMs) {
  const slope = Math.log(over.median / under.median) / Math.log(over.load / under.load);
  return Math.round(under.load * Math.exp(Math.log(limitMs / under.median) / slope));
}

/** What a run's JSON says: the mean step of each kind of worker (the slowest of a kind), the lighting worker's median and p95. */
function readRun(report, load) {
  const run = { load, drawn: 0 };
  for (const worker of report.workers) {
    const kind = worker.type.replace(/\d+$/, '').replace('pixi', 'renderer');
    const { exact } = worker;
    if (!exact) continue;
    run[kind] = Math.max(run[kind] ?? 0, exact.workMs);
    if (kind === 'renderer') run.drawn = exact.frames / (report.measurementDurationMs / 1000);
    if (kind !== 'lighting') continue;
    Object.assign(run, { median: exact.p50Ms, p95: exact.p95Ms, steps: exact.frames });
  }
  return run;
}

function sayRun(run) {
  const ms = (v) => (Number.isFinite(v) ? v.toFixed(2) : '-');
  const others = ['logic', 'spatial', 'physics', 'preRender', 'renderer'].map((k) => `${k} ${ms(run[k])}`).join(', ');
  const own = `lighting ${ms(run.median).padStart(6)} ms (mean ${ms(run.lighting)}, p95 ${ms(run.p95)}; ${run.steps} steps)`;
  return `${String(run.load).padStart(7)}  ${own}  |  ${others}  |  ${ms(run.drawn)} drawn a second`;
}

function findLimit(name, options) {
  const { says, knob, start, max, load: fixed } = SITUATIONS[name];
  const measure = (load) => {
    const query = Object.entries({ ...fixed, [knob]: load }).map(([k, v]) => `${k}=${v}`).join('&');
    const result = runIntegratedWithRetry(SCENE, path.join(options.out, `${name}-${load}.json`), {
      warmupMs: options.warmupMs, durationMs: options.durationMs, headed: true, query,
    });
    if (!result.ok) return { load, error: result.error };
    const knobs = { sprites: 5000, lamps: 20, walls: 0, reach: 350, perLamp: 15, shadows: 1, ...fixed, [knob]: load };
    return { ...readRun(result.report, load), ...lightingLoad(lightingField(knobs), knobs) };
  };
  const runs = [];
  for (let load = start; load <= max; load *= 2) {
    const run = measure(load);
    runs.push(run);
    if (run.error || run.median >= options.limitMs) break;
  }
  const under = runs.filter((r) => r.median < options.limitMs).at(-1);
  const over = runs.find((r) => r.median >= options.limitMs);
  let at = null;
  if (under && over) {
    // Once more where the two runs say the limit is, and the answer from the pair closest to it.
    const middle = measure(loadAtLimit(under, over, options.limitMs));
    runs.push(middle);
    if (!middle.error) {
      at = middle.median < options.limitMs
        ? loadAtLimit(middle, over, options.limitMs)
        : loadAtLimit(under, middle, options.limitMs);
    }
  }
  return { name, says, knob, at, runs };
}

function main(argv) {
  const args = parseArgs(argv);
  const options = {
    limitMs: Number(args['limit-ms'] ?? 16),
    warmupMs: Number(args['warmup-ms'] ?? 5000),
    durationMs: Number(args['duration-ms'] ?? 5000),
    out: path.resolve(repoRoot, args.out ?? 'tests/results/lighting-limit'),
  };
  fs.mkdirSync(options.out, { recursive: true });
  const names = args.only ? String(args.only).split(',') : Object.keys(SITUATIONS);
  const unknown = names.filter((n) => !SITUATIONS[n]);
  if (unknown.length > 0) throw new Error(`No situation ${unknown.join(', ')}: there are ${Object.keys(SITUATIONS).join(', ')}`);
  const lines = [];
  for (const name of names) {
    const found = findLimit(name, options);
    fs.writeFileSync(path.join(options.out, `${name}.json`), JSON.stringify(found, null, 2));
    lines.push(`\n${name}: ${found.says}`);
    lines.push(`  ${options.limitMs} ms at ${found.at === null ? `no load up to ${found.runs.at(-1).load}` : `${found.at}`} ${found.knob}`);
    for (const run of found.runs) {
      lines.push(run.error
        ? `${String(run.load).padStart(7)}  ${run.error}`
        : `${sayRun(run)}  |  ${run.shadows} shadows, ${run.wallPairs} lamp-wall pairs`);
    }
  }
  console.log(`\n======== the lighting worker at ${options.limitMs} ms ========${lines.join('\n')}`);
}

if (isCli(import.meta.url)) main(process.argv.slice(2));
