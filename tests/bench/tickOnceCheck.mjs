#!/usr/bin/env node
/**
 * One tick a frame for every living entity, however many logic workers share its type (E-726). The scene
 * (checks/tickOnceScene.js) holds --n walkers, --churn of which die in one frame and are born in the next; the page stops
 * the workers, clears the counts, lets the game run --seconds and stops it again. An entity one worker ran has to have as
 * many ticks as that worker had frames, one that several ran no more and no less than theirs.
 *
 *   node tests/bench/tickOnceCheck.mjs [--logic 1,2,3] [--mode tickAll|tick|both] [--n 100000] [--churn 40]
 *     [--seconds 6] [--wait-ms 2500] [--headless] [--output result.json]
 *
 * Prints, for each number of workers and way of ticking, the workers' frames, the walkers with another count (`off`), the
 * fewest and the most ticks of one, and the walkers that more than one worker ticked. Exit 0 when none is off. It checks a
 * count, not a time: the frames may be of any length.
 */
import fs from 'node:fs';

import { parseCheckCli, verdict, withCheckBrowser } from './checks/checkLib.mjs';

const USAGE = 'node tests/bench/tickOnceCheck.mjs [--logic 1,2,3] [--mode tickAll|tick|both] [--n 100000] [--churn 40] [--seconds 6] [--wait-ms 2500] [--headless] [--output result.json]';

async function countIn({ browser, server }, query, opts) {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  try {
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${new URLSearchParams({ src: 1, ...query })}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(
      (waitMs) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: waitMs,
          durationMs: 1000,
          sceneModule: '/tests/bench/checks/tickOnceScene.js',
          sceneExport: 'TickOnceScene',
          canvasWidth: 800,
          canvasHeight: 450,
          collectDetailedStats: false,
        }),
      opts.waitMs,
    );
    await page.waitForTimeout(opts.waitMs);
    return { ...(await page.evaluate((ms) => window.scene.countTicks(ms), opts.seconds * 1000)), errors };
  } finally {
    await page.close();
  }
}

async function main() {
  const opts = parseCheckCli(process.argv.slice(2), {
    usage: USAGE,
    flags: { logic: '1,2,3', mode: 'both', n: 100_000, churn: 40, seconds: 6, output: '' },
  });
  const results = [];
  await withCheckBrowser(opts, async (ctx) => {
    for (const mode of opts.mode === 'both' ? ['tickAll', 'tick'] : [opts.mode]) {
      for (const logic of String(opts.logic).split(',').map(Number)) {
        const query = { logic, mode, n: opts.n, churn: opts.churn };
        const r = await countIn(ctx, query, opts);
        results.push({ ...query, ...r });
        verdict(
          `${logic} logic worker${logic === 1 ? '' : 's'}, ${mode}`,
          r.off === 0 && r.errors.length === 0,
          `${r.off} of ${r.walkers} walkers with another count than their worker's frames (${r.frames.join(', ')}); ` +
            `${r.fewest} to ${r.most} ticks; ${r.moved} ticked by more than one worker, the rest ${r.byWorker.join(' + ')}` +
            (r.errors.length ? `; page errors: ${r.errors.slice(0, 2).join(' | ')}` : ''),
        );
      }
    }
  });
  if (opts.output) fs.writeFileSync(opts.output, `${JSON.stringify(results, null, 1)}\n`);
}

await main();
