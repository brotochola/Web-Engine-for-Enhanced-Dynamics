#!/usr/bin/env node
/**
 * Reads stressScenes/fixedOwnerStressScene.js's counts (E-726): with one, two and more logic workers, does every living
 * entity get one tick a frame, on the worker that runs the rest of its code, and does every shot, letter and contact reach
 * the ones it is for, while thousands are born and die? The scene counts --seconds of play between two moments of rest.
 *
 *   node tests/bench/fixedOwnerCheck.mjs [--logic 1,2,3,4] [--mode tickAll|tick|both] [--query k=v]... [--seconds 6]
 *     [--wait-ms 2500] [--headless] [--channel chrome|chromium] [--output result.json]
 *
 * --query gives the scene a knob (its header lists them): --query churn=0, --query bullets=0... For each run it prints
 * the loads, then every count that is not zero. Exit 0 when all are. The hits lost on the boss are printed beside them:
 * those with a plain -= are the game's to lose, not a fault. It checks counts, not times: the frames may be of any length.
 */
import fs from 'node:fs';

import { parseCheckCli, verdict, withCheckBrowser } from './checks/checkLib.mjs';
import { pageFaults } from './pageFaults.mjs';

const USAGE = 'node tests/bench/fixedOwnerCheck.mjs [--logic 1,2,3,4] [--mode tickAll|tick|both] [--query k=v]... [--seconds 6] [--wait-ms 2500] [--headless] [--channel chrome|chromium] [--output result.json]';

/** What each count of the scene's `wrong` is of. */
const MEANS = {
  ticks: "entities with another number of ticks than their worker's frames",
  movedWorker: 'entities ticked by more than one worker',
  severalWorkers: 'fighters whose hooks and ticks ran on more than one worker',
  hooksOnSeveral: 'the same, their ticks apart: shots, contacts and letters of one fighter on more than one worker',
  atOnce: 'hooks that began while another of the same fighter ran',
  lostWrites: "writes of a fighter's own hooks to its own column, lost",
  shots: 'shots that hit and nobody was told of',
  letters: 'letters sent and not delivered',
  oneSidedEnters: 'the sum of the onCollisionEnter told to one fighter of the two (0: none)',
  oneSidedExits: 'the sum of the onCollisionExit told to one fighter of the two (0: none)',
  oneSidedHits: 'the sum of the onCollisionHit told to one fighter of the two (0: none)',
  strangers: 'contacts told to a fighter that cannot have been there: born in the slot of the one that touched',
  coinsUnheard: 'coins taken whose taker was not told',
  tornLists: 'lists out of order',
  movedLists: 'lists that changed inside a frame',
};

async function countIn({ browser, server }, query, opts) {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  const errors = await pageFaults(page);
  try {
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${new URLSearchParams({ src: 1, ...query })}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(
      (waitMs) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: waitMs,
          durationMs: 1000,
          sceneModule: '/tests/bench/stressScenes/fixedOwnerStressScene.js',
          sceneExport: 'FixedOwnerStressScene',
          canvasWidth: 800,
          canvasHeight: 450,
          collectDetailedStats: false,
        }),
      opts.waitMs,
    );
    await page.waitForTimeout(opts.waitMs);
    return { ...(await page.evaluate((ms) => window.scene.count(ms), opts.seconds * 1000)), errors };
  } finally {
    await page.close();
  }
}

async function main() {
  const opts = parseCheckCli(process.argv.slice(2), {
    usage: USAGE,
    flags: { logic: '1,2,3,4', mode: 'tickAll', seconds: 6, output: '' },
  });
  const knobs = Object.fromEntries(opts.query.map((kv) => kv.split(/=(.*)/s).slice(0, 2)));
  const results = [];
  await withCheckBrowser(opts, async (ctx) => {
    for (const mode of opts.mode === 'both' ? ['tickAll', 'tick'] : [opts.mode]) {
      for (const logic of String(opts.logic).split(',').map(Number)) {
        const query = { logic, mode, ...knobs };
        const r = await countIn(ctx, query, opts);
        results.push({ ...query, ...r });
        const off = Object.entries(r.wrong).filter(([, n]) => n !== 0);
        verdict(
          `${logic} logic worker${logic === 1 ? '' : 's'}, ${mode}`,
          off.length === 0 && r.errors.length === 0,
          `frames ${r.frames.join(', ')}; a frame: ${Object.entries(r.perFrame).map(([k, n]) => `${n} ${k}`).join(', ')}; ` +
            `lives on each worker ${r.of.share.join(' + ')}; ${r.of.coinsTaken} coins taken, ` +
            `${r.of.takersGone} by a ghost that died before it was told; ` +
            `${r.of.bornSinceLook} contacts told to a ghost born, on another worker, between the engine's look and the hook; ` +
            `the boss lost ${r.boss.lostPlain} of ${r.boss.hits} plain hits and ${r.boss.lostAtomic} atomic ones` +
            (r.errors.length ? `; page errors: ${r.errors.slice(0, 2).join(' | ')}` : ''),
        );
        for (const [name, n] of off) console.log(`      ${n} ${name}: ${MEANS[name]}`);
        if (r.far.contacts > 0) {
          console.log(`      ${r.far.contacts} contacts told when the two were far apart already (px apart, the most they can have gone; ms since the worker's last frame, since the ghost was born):`);
          for (const f of r.far.first) console.log(`        worker ${f.worker}: ${f.apart} of ${f.most} px; ${f.sinceFrame} ms, ${f.age} ms${f.bornSince ? '; born since the look' : ''}`);
        }
      }
    }
  });
  if (opts.output) fs.writeFileSync(opts.output, `${JSON.stringify(results, null, 1)}\n`);
}

await main();
