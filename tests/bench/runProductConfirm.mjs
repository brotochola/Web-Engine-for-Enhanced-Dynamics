#!/usr/bin/env node
/**
 * Headed product confirm: a baseline rev (default main 0695a8d, plus always-on
 * load counts inside its worktree) versus the working tree.
 *
 * The baseline is a worktree (revWorktree.mjs); the working tree is never written.
 *
 *   node tests/bench/runProductConfirm.mjs
 *   node tests/bench/runProductConfirm.mjs --runs 5 --vs main
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DURATION_MS, DEFAULT_WARMUP_MS } from './benchmarkDefaults.mjs';
import { pctDelta, writeJson } from './featureTournamentLib.mjs';
import { measureSceneSide, renderCompareTable, workloadOk } from './measureLib.mjs';
import { ensureRevWorktree } from './revWorktree.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const outRoot = path.join(repoRoot, 'tests/results/product-confirm');
let MAIN_REV = '0695a8d';

const KEEP_IDS = ['HASH', 'P2', 'P6', 'HYGIENE', 'COLLIDE'];
const PRODUCT_WORKERS = [
  'physics_STEP_MS',
  'logic0_STEP_MS',
  'misc_STEP_MS',
  'spatialMax_STEP_MS',
  'pixi_STEP_MS',
];

const SCENES = {
  balls: {
    key: 'balls',
    path: '/demos/ballsScene/ballsScene.js',
    exportName: 'BallsScene',
    headed: true,
    workload: ['BODY_COUNT'],
  },
  predator: {
    key: 'predator',
    path: '/demos/predatorScene/predatorScene.js',
    exportName: 'PredatorScene',
    headed: true,
    workload: ['BODY_COUNT', 'VISIBLE_PARTICLES'],
  },
};

function parseArgs(argv) {
  const out = {
    runs: 5,
    warmupMs: DEFAULT_WARMUP_MS,
    durationMs: DEFAULT_DURATION_MS,
    skipScenes: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs' && argv[i + 1]) out.runs = Math.max(1, parseInt(argv[++i], 10) || 5);
    else if (a === '--warmup-ms' && argv[i + 1]) out.warmupMs = parseInt(argv[++i], 10) || DEFAULT_WARMUP_MS;
    else if (a === '--duration-ms' && argv[i + 1]) out.durationMs = parseInt(argv[++i], 10) || DEFAULT_DURATION_MS;
    else if (a === '--skip-scenes') out.skipScenes = true;
    else if (a === '--vs' && argv[i + 1]) out.vs = String(argv[++i]);
    else refuseOption(a);
  }
  return out;
}

function measureScene(tag, scene, args, baseRoot) {
  const dir = path.join(outRoot, tag);
  fs.mkdirSync(dir, { recursive: true });
  const measureArgs = {
    runs: args.runs,
    stressRuns: args.runs,
    warmupMs: args.warmupMs,
    durationMs: args.durationMs,
    stressWarmupMs: args.warmupMs,
    stressDurationMs: args.durationMs,
    headlessAll: false,
  };

  console.log(`\n======== ${tag} BASE (${args.runs} × ${args.warmupMs}/${args.durationMs}ms) ========`);
  const base = measureSceneSide(`${tag}-BASE`, scene, measureArgs, dir, scene.key, baseRoot);
  if (!base.ok) return { ok: false, error: base.error, scene: scene.key };

  console.log(`\n======== ${tag} KEEP (${args.runs} × ${args.warmupMs}/${args.durationMs}ms) ========`);
  const hyp = measureSceneSide(`${tag}-KEEP`, scene, measureArgs, dir, scene.key);
  if (!hyp.ok) return { ok: false, error: hyp.error, scene: scene.key };

  return {
    ok: true,
    scene: scene.key,
    base: base.summary,
    hyp: hyp.summary,
    workload: workloadOk(base.summary, hyp.summary, scene.workload),
    baseRows: base.rows,
    hypRows: hyp.rows,
  };
}

function decideProduct(scenes) {
  const reasons = [];
  let ballsBody = scenes.balls?.base?.BODY_COUNT?.median;
  if (scenes.balls?.ok && !(ballsBody > 0)) {
    return {
      verdict: 'FAIL',
      fasterThanMain: false,
      reasons: [`Balls median BODY_COUNT is ${ballsBody}. The report is invalid.`],
    };
  }

  const workerHits = [];
  for (const scene of Object.values(scenes)) {
    if (!scene || scene.skipped) continue;
    if (!scene.ok) {
      reasons.push(`${scene.scene} failed: ${scene.error || 'unknown'}`);
      continue;
    }
    if (!scene.workload.ok) {
      reasons.push(
        `${scene.scene} load not comparable: ${scene.workload.drifts
          .map((d) => (d.pct == null ? `${d.key} (${d.reason})` : `${d.key} ${d.pct.toFixed(1)}%`))
          .join(', ')}`
      );
      continue;
    }
    for (const metric of PRODUCT_WORKERS) {
      const b = scene.base[metric]?.median;
      const h = scene.hyp[metric]?.median;
      const d = pctDelta(h, b);
      if (d == null) continue;
      workerHits.push({ scene: scene.scene, metric, base: b, hyp: h, deltaPct: d });
    }
  }

  const loadFailed = reasons.some((r) => r.includes('load not comparable') || r.includes('BODY_COUNT is'));
  if (loadFailed) {
    return {
      verdict: 'NOT_FASTER',
      fasterThanMain: false,
      reasons: [
        'Product confirm requires comparable load on every gameplay scene. At least one scene failed that gate, so the pair does not exist.',
        ...reasons,
      ],
      workerHits,
    };
  }

  if (!workerHits.length) {
    return { verdict: 'NA', fasterThanMain: false, reasons: reasons.length ? reasons : ['no comparable workers'], workerHits };
  }

  const wins = workerHits.filter((p) => p.deltaPct <= -3);
  const regress = workerHits.filter((p) => p.deltaPct >= 3);
  const fasterThanMain = wins.length > 0 && regress.length === 0;
  return {
    verdict: fasterThanMain ? 'FASTER' : regress.length ? 'NOT_FASTER' : 'NOT_FASTER',
    fasterThanMain,
    reasons: [
      fasterThanMain
        ? `Load OK. At least one primary worker is 3% cheaper (${wins.map((p) => `${p.scene} ${p.metric}`).join(', ')}) and none is 3% worse.`
        : regress.length
          ? `Not faster than main: ${regress.map((p) => `${p.scene} ${p.metric} +${p.deltaPct.toFixed(1)}%`).join(', ')}`
          : `Load OK but no primary worker is 3% cheaper.`,
      ...reasons,
    ],
    workerHits,
    wins,
    regress,
  };
}

function writeReport(payload) {
  const { args, scenes, decision } = payload;
  const lines = [];
  lines.push('# Product confirm: keep set versus main');
  lines.push('');
  lines.push('This report is written in prose. The hypothesis is: this branch\'s keep set (HASH, P2, P6, HYGIENE, COLLIDE; no PACT and no LIGHT), with load counts always visible, is faster than `main` `' + MAIN_REV + '` on the demos that run that code.');
  lines.push('');
  lines.push('## Setup');
  lines.push('');
  lines.push('- Layers: headed gameplay scenes (Balls and Predator).');
  lines.push(`- Runs: ${args.runs}. Warmup ${args.warmupMs} ms. Measure ${args.durationMs} ms.`);
  lines.push('- Visible window. Detailed stats off. Playwright retry: 1.');
  lines.push(`- Baseline: \`${MAIN_REV}\` plus the load-count patch (same counts, main's speed).`);
  lines.push(`- Treatment: the current keep tree. IDs: ${KEEP_IDS.join(', ')}.`);
  lines.push('- Load is valid if `BODY_COUNT` (Balls) and `BODY_COUNT` plus `VISIBLE_PARTICLES` (Predator) stay within ±5% and each load key\'s cv is under 50%. If Balls has a median `BODY_COUNT` of 0, the report fails.');
  lines.push('');
  lines.push('## Numbers');
  lines.push('');
  for (const key of ['balls', 'predator']) {
    const row = scenes[key];
    lines.push(`### ${key}`);
    lines.push('');
    if (!row) {
      lines.push('Not measured.');
      lines.push('');
      continue;
    }
    if (!row.ok) {
      lines.push(`Failed: ${row.error || 'unknown error'}`);
      lines.push('');
      continue;
    }
    const keys = ['BODY_COUNT', 'VISIBLE_PARTICLES', ...PRODUCT_WORKERS];
    lines.push(renderCompareTable(row.base, row.hyp, keys));
    lines.push('');
    lines.push(row.workload.ok
      ? 'Load matches (within 5%).'
      : `Load does not match: ${row.workload.drifts.map((d) => d.key).join(', ')}.`);
    lines.push('');
  }
  lines.push('## Verdict');
  lines.push('');
  lines.push(decision.fasterThanMain
    ? 'Yes: faster than main under the product rules.'
    : 'No: this branch cannot be claimed faster than main.');
  lines.push('');
  for (const r of decision.reasons) lines.push(`- ${r}`);
  lines.push('');
  lines.push('## What we learned');
  lines.push('');
  lines.push('The counts have to be written, and the fast physics path has to call writePhysicsStats. If a gameplay scene does not close load within ±5%, the product is not "faster than main" even when another scene wins.');
  lines.push('');
  const md = lines.join('\n');
  fs.writeFileSync(path.join(outRoot, 'report.md'), md);
  return md;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.vs) MAIN_REV = args.vs;
  fs.mkdirSync(outRoot, { recursive: true });
  const baseline = ensureRevWorktree(MAIN_REV);
  console.log(`baseline worktree ${baseline.root} (${baseline.sha.slice(0, 8)})`);
  const scenes = {};
  if (!args.skipScenes) {
    scenes.balls = measureScene('balls', SCENES.balls, args, baseline.root);
    scenes.predator = measureScene('predator', SCENES.predator, args, baseline.root);
  }

  const decision = decideProduct(scenes);
  const payload = {
    main: MAIN_REV,
    keepIds: KEEP_IDS,
    protocol: {
      runs: args.runs,
      warmupMs: args.warmupMs,
      durationMs: args.durationMs,
      headed: true,
      collectDetailedStats: false,
      workloadPct: 5,
      thresholdPct: 3,
    },
    scenes,
    decision,
    args,
  };
  writeJson(path.join(outRoot, 'summary.json'), payload);
  const report = writeReport(payload);
  console.log('\n======== PRODUCT CONFIRM ========');
  console.log(decision.verdict);
  for (const r of decision.reasons) console.log(`- ${r}`);
  console.log(`\nWrote ${path.join(outRoot, 'report.md')}`);
  console.log(report.split('\n').slice(0, 8).join('\n'));
}

main();
