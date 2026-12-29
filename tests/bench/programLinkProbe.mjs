#!/usr/bin/env node
/**
 * The GPU programs the Pixi worker makes and its first frames (E-475, N-739), on a first visit: a fresh profile each scene,
 * so a cold shader cache. WebGL: which programs link, when, and how long each blocked the worker (the LINK_STATUS read:
 * right after linkProgram when Pixi links on first bind, or at the first bind of a program linked ahead), how long the ones
 * linked ahead took (the worker is ready when the last one is done), which of them nobody bound, the COMPLETION_STATUS_KHR
 * polls. WebGPU: the pipelines, made ahead (the Async call) or by a draw,
 * and the submits the GPU was latest with. On both the frames (requestAnimationFrame callbacks): the first one that drew,
 * the longest and the long ones in the 10 s after it, and the longest wait between two of them.
 *
 * LATE is what a player's first visit pays in play: a program linked on the spot, or a pipeline made by a draw, after the
 * worker said it was ready. The engine makes its own while the scene loads (pixiWorker _makeFirstUsePrograms and
 * _buildPipelinesAhead): one that is late is missing there. 'batch' is Pixi's, linked with the first plain sprite.
 *
 * The probe (programLinkProbeGl.js, programLinkProbeGpu.js) runs before the worker's own modules: this tree's server serves
 * programLinkProbeWorker.js in place of /src/workers/pixiWorker.js and the worker beside it. Serves the tree it is in,
 * so run it from a revision's worktree (revWorktree.mjs) to probe that revision. Headed.
 *
 *   node tests/bench/programLinkProbe.mjs --query "crowd=2.5&light3d=1&hour=22" [--ms 15000] [--output f.json]
 *     [--scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene] [--channel chrome|chromium] [--headless]
 *   node tests/bench/programLinkProbe.mjs --demos [--only boidsScene,warScene] [--query rendererBackend=webgpu] [--ms 12000]
 *
 * --demos: every scene of the start page (demos/menu.js), a line each with what is late in it; --only takes some of them.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs } from './benchWindow.mjs';
import { menuScenes } from './demoWarnings.mjs';
import { isCli, parseArgs, pickNamed } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** The probe's record of one scene, `ms` after it was asked for: what programLinkProbeGl.js and programLinkProbeGpu.js kept. */
async function probeScene(server, { scene, sceneExport, query, ms, channel, headless }) {
  const browser = await chromium.launch({ headless, channel: channel === 'chromium' ? undefined : channel, args: [
    '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', ...(os.platform() === 'win32' ? ['--disable-features=CalculateNativeWinOcclusion'] : []),
    ...(headless ? [] : benchWindowArgs()),
  ] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    let worker = null;
    page.on('worker', (w) => {
      if (worker === null && w.url().includes('/pixiWorker.js')) worker = w;
    });
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${query ? `&${query}` : ''}`);
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
    const pageOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
      sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: scene, e: sceneExport });
    await page.waitForTimeout(ms);
    if (worker === null) throw new Error('no Pixi worker');
    const probe = await worker.evaluate(() => self.__programLinkProbe || null);
    if (probe === null) throw new Error('the probe did not run in the Pixi worker');
    return { query, ms, scene, sceneExport, pageOrigin, ...probe };
  } finally {
    await browser.close();
  }
}

/** A link nobody started ahead: its LINK_STATUS was read right after, so that read waited for all of it. */
const onTheSpot = (link) => link.readAt >= 0 && link.readAt - link.linkAt <= link.blockedMs + 5;

/** What a probe's record says: the late programs and the first 10 s of frames (times on the page's clock, since navigation). */
export function readProbe(result) {
  const shift = result.timeOrigin - result.pageOrigin;
  const at = (t) => +((t + shift) / 1000).toFixed(2);
  const { links, pipelines, submits, frames: f, readyAt } = result;
  const inPlay = (t) => readyAt >= 0 && t > readyAt;
  const late = [
    ...links.filter((l) => onTheSpot(l) && inPlay(l.linkAt)).map((l) => ({ name: l.name, atS: at(l.linkAt), ms: Math.round(l.blockedMs) })),
    ...pipelines.filter((p) => !p.ahead && inPlay(p.at)).map((p) => ({ name: p.name, atS: at(p.at) })),
  ];
  const summary = {
    links: links.length, blockedMs: Math.round(links.reduce((s, l) => s + Math.max(0, l.blockedMs), 0)),
    ahead: links.filter((l) => !onTheSpot(l)).length, unread: links.filter((l) => l.readAt < 0).length,
    pipelines: pipelines.length, readyS: at(readyAt), late,
  };
  let first = 0;
  while (first < f.length && !(f[first + 2] > 0)) first += 3;
  if (first >= f.length) return summary;
  const start = f[first];
  const firstEnd = start + f[first + 1];
  const drawn = { frames10s: 0, longestMs: 0, longestAtS: 0, over16: 0, over50: 0, over100: 0, longestWaitMs: 0, longestWaitAtS: 0 };
  for (let i = first; i < f.length && f[i] < firstEnd + 10000; i += 3) {
    const ms = f[i + 1];
    drawn.frames10s++;
    if (ms > drawn.longestMs) Object.assign(drawn, { longestMs: +ms.toFixed(1), longestAtS: at(f[i]) });
    if (ms >= 16.7) drawn.over16++;
    if (ms >= 50) drawn.over50++;
    if (ms >= 100) drawn.over100++;
    const wait = i + 3 < f.length ? f[i + 3] - f[i] : 0;
    if (wait > drawn.longestWaitMs) Object.assign(drawn, { longestWaitMs: +wait.toFixed(1), longestWaitAtS: at(f[i]) });
  }
  Object.assign(summary, { firstFrameEndS: at(firstEnd), firstFrameMs: +f[first + 1].toFixed(1), firstDrawS: at(result.firstDrawAt), ...drawn });
  if (submits.length > 0) {
    let latest = 0;
    let latestAt = 0;
    for (let i = 0; i < submits.length; i += 2) {
      if (submits[i] < start || submits[i] > firstEnd + 10000 || submits[i + 1] < 0) continue;
      const ms = submits[i + 1] - submits[i];
      if (ms > latest) { latest = ms; latestAt = submits[i]; }
    }
    Object.assign(summary, { latestSubmitMs: Math.round(latest), latestSubmitAtS: at(latestAt) });
  }
  return summary;
}

const lateText = (late) => (late.length === 0 ? 'none late' : `LATE ${late.map((l) => `${l.name} at ${l.atS} s${l.ms === undefined ? '' : ` (${l.ms} ms)`}`).join(', ')}`);
const framesText = (s) => (s.firstFrameMs === undefined ? 'no frame drew'
  : `first drawn frame ${s.firstFrameMs} ms, ended ${s.firstFrameEndS} s after navigation start (ready at ${s.readyS} s); 10 s from it: ` +
    `${s.frames10s} frames, longest ${s.longestMs} ms at ${s.longestAtS} s, ${s.over16} of 16.7 ms or more, ${s.over50} of 50, ${s.over100} of ` +
    `100; longest wait between two ${s.longestWaitMs} ms at ${s.longestWaitAtS} s` +
    `${s.latestSubmitMs === undefined ? '' : `; the GPU's latest submit ${s.latestSubmitMs} ms at ${s.latestSubmitAtS} s`}`);

function report(result, summary) {
  const at = (t) => ((t + result.timeOrigin - result.pageOrigin) / 1000).toFixed(2);
  const { links } = result;
  if (links.length > 0) {
    console.log(`${links.length} links, ${summary.blockedMs} ms blocked on LINK_STATUS; ${summary.ahead} linked ahead ` +
      `(${summary.unread} never bound); ${result.polls} COMPLETION_STATUS polls, ${result.pollMs.toFixed(1)} ms`);
  }
  for (const l of links) {
    const done = l.doneAt < 0 ? '' : `done in ${(l.doneAt - l.linkAt).toFixed(0)} ms, `;
    const read = l.readAt < 0 ? 'never bound' : `read ${at(l.readAt)} s, blocked ${l.blockedMs.toFixed(1)} ms`;
    console.log(`  link ${at(l.linkAt)} s  ${done}${read}  ${l.name}`);
  }
  for (const p of result.pipelines) console.log(`  pipeline ${at(p.at)} s  ${p.ahead ? `ahead, ${p.ms.toFixed(0)} ms` : 'by a draw'}  ${p.name}`);
  console.log(framesText(summary));
  console.log(lateText(summary.late));
  console.log(`summary ${JSON.stringify(summary)}`);
}

async function main() {
  const args = parseArgs();
  const query = typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '';
  const options = { query, channel: String(args.channel || 'chrome'), headless: args.headless === true };
  const server = await createStaticBenchmarkServer(repoRoot, 0, {
    files: {
      '/src/workers/pixiWorker.js': 'tests/bench/programLinkProbeWorker.js',
      '/src/workers/pixiWorkerReal.js': 'src/workers/pixiWorker.js',
    },
  });
  const results = [];
  try {
    if (args.demos) {
      const nameOf = ({ file }) => path.basename(file, '.js');
      for (const demo of pickNamed(menuScenes(repoRoot), args.only, nameOf)) {
        const result = await probeScene(server, { ...options, scene: demo.file, sceneExport: demo.exportName, ms: Number(args.ms || 12000) });
        const summary = readProbe(result);
        results.push({ summary, ...result });
        console.log(`${nameOf(demo)}: ${lateText(summary.late)}\n    ${framesText(summary)}`);
      }
    } else {
      const result = await probeScene(server, {
        ...options, scene: String(args.scene || '/demos/predatorScene/predatorScene.js'),
        sceneExport: String(args['scene-export'] || 'PredatorScene'), ms: Number(args.ms || 15000),
      });
      const summary = readProbe(result);
      results.push({ summary, ...result });
      report(result, summary);
    }
  } finally {
    await server.close();
  }
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(args.demos ? results : results[0], null, 1));
}

if (isCli(import.meta.url)) await main();
