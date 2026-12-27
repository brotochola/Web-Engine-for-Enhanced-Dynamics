#!/usr/bin/env node
/**
 * E-597's first count: in Predator, how many entities facing their velocity keep it bit for bit from one frame to the
 * next, stand (speed 4 px/s or under: resolveFacing's early way out), and keep their direction. Read from the page's
 * component columns, one sample a requestAnimationFrame (not the logic worker's frame), 30 samples.
 *
 *   node tests/bench/facingStillCount.mjs [--query k=v ...] [--wait-ms 30000] [--headed]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const argv = process.argv.slice(2);
const params = new URLSearchParams('src=1&crowd=2.5');
let waitMs = 30000;
let headless = true;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--query') {
    const pair = argv[++i];
    const at = pair.indexOf('=');
    params.set(at < 0 ? pair : pair.slice(0, at), at < 0 ? '' : pair.slice(at + 1));
  } else if (a === '--wait-ms') waitMs = Number(argv[++i]);
  else if (a === '--headed') headless = false;
  else refuseOption(a);
}

const server = await createStaticBenchmarkServer(repoRoot);
const browser = await chromium.launch({ channel: 'chrome', headless, args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.error('[page error]', String(e)));
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
  await page.evaluate(() => window.__WEED_BENCHMARK__.prepare({ warmupMs: 1000, durationMs: 1000, sampleIntervalMs: 100, canvasWidth: 1280, canvasHeight: 720, sceneModule: '/demos/predatorScene/predatorScene.js', sceneExport: 'PredatorScene', collectDetailedStats: false }));
  await page.waitForTimeout(waitMs);
  const r = await page.evaluate(async () => {
    const { default: WEED } = await import('/src/index.js');
    const comps = [WEED.LpcAnimComponent, WEED.DirectionalSprite].filter((C) => C && C.facingFrom);
    const out = [];
    const frame = () => new Promise((res) => requestAnimationFrame(() => res()));
    for (const C of comps) {
      const n = C.facingFrom.length;
      const pick = [];
      for (let i = 0; i < n; i++) if (WEED.Transform.active[i] && C.facingFrom[i] === 1 && (C.assetId ? C.assetId[i] !== 0 : true)) pick.push(i);
      let samples = 0, sameV = 0, still = 0, sameDir = 0, sameBoth = 0;
      let pvx = Float32Array.from(pick, (i) => WEED.RigidBody.vx[i]);
      let pvy = Float32Array.from(pick, (i) => WEED.RigidBody.vy[i]);
      let pd = Uint16Array.from(pick, (i) => C.directionIndex[i]);
      for (let f = 0; f < 30; f++) {
        await frame();
        for (let k = 0; k < pick.length; k++) {
          const i = pick[k];
          const vx = WEED.RigidBody.vx[i], vy = WEED.RigidBody.vy[i], d = C.directionIndex[i];
          samples++;
          const sv = vx === pvx[k] && vy === pvy[k];
          if (sv) sameV++;
          if (vx * vx + vy * vy <= 16) still++;
          if (d === pd[k]) sameDir++;
          if (sv && d === pd[k]) sameBoth++;
          pvx[k] = vx; pvy[k] = vy; pd[k] = d;
        }
      }
      out.push({ comp: C.name, entities: pick.length, samples, sameVelocity: sameV / samples, still: still / samples, sameDirection: sameDir / samples, sameBoth: sameBoth / samples });
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 1));
} finally {
  await browser.close();
  await server.close();
}
