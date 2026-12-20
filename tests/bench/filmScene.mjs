#!/usr/bin/env node
/**
 * Films a scene in motion (CDP Page.startScreencast, about 55 fps headed) into an mp4, for render changes a still
 * capture cannot prove (a glow that pops in, a tail that vanishes, a flash's fade). With --vs, films the same scene
 * from that revision too and puts the two side by side (left: --vs, right: this tree or --hyp-rev). The two runs are
 * not frame-locked: time-driven motion matches closely, not exactly.
 *
 *   node tests/bench/filmScene.mjs --scene /tests/bench/stressScenes/lightMotionScene.js \
 *     --scene-export LightMotionScene --seconds 8 --out D:/tmp/films/motion.mp4 [--vs <rev>] [--query k=v]
 *
 * --query k=v (repeatable, both sides), --query-a / --query-b (one side), --warmup-ms (default 1500), --seconds
 * (default 6), --ffmpeg <path> (default ffmpeg on PATH, else D:/ffmpeg/ffmpeg.exe), --keep-frames. --full-rev: the
 * worktrees hold the whole revision, its scenes too, not only its src/ (an API change).
 * --overlay-a / --overlay-b <repo path>=<file> (repeatable): that file copied over the path in that side's worktree (an
 * asset the change needs, e.g. a .lpc with new data); side b needs --hyp-rev, so the working tree is never written.
 * --channel chromium: Playwright's Chromium (on this PC the integrated Radeon) instead of the installed Chrome (GTX 1650).
 * Audio is muted. Exit 1 on a page error.
 *
 * --jumps (on by default; --no-jumps skips it) counts one-frame jumps per side: a frame whose pixels differ from both
 * neighbours while the neighbours agree with each other (a sprite drawn in a wrong place, stale or missing for exactly
 * one frame). ffmpeg decodes each side's jpgs to gray 640x360; filmJumps.mjs drops duplicate frames (mean abs diff to
 * the last kept one < 0.05) and counts, per frame, the pixels that neither neighbour explains: brighter or darker by
 * >= --jump-threshold (default 48) than everything within --jump-radius px (default 8, the motion between two frames:
 * a pan moves every sprite a few px) in both neighbours, or missing the same way from a neighbour that the other
 * neighbour has within twice the radius. A band of --jump-margin px (default 8) at the border is not counted. A frame
 * with >= --jump-min-pixels (default 30) of them is a jump. Prints frames filmed / analysed, jump frames and the 5
 * worst per side and writes <out>.jumps.json; with --keep-frames, saves a PNG strip (prev | frame | next) of each
 * side's 3 worst frames next to the mp4.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { ensureRevWorktree } from './revWorktree.mjs';
import { JUMP_DEFAULTS, analyseJumps } from './filmJumps.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const VIEWPORT = { width: 1280, height: 720 };
const GRAY_W = 640;
const GRAY_H = 360;

function parseCli(argv) {
  const opts = { query: [], queryA: [], queryB: [], overlayA: [], overlayB: [], warmupMs: 1500, seconds: 6, keepFrames: false, jumps: true, jumpOptions: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--vs') opts.vs = next();
    else if (arg === '--hyp-rev') opts.hypRev = next();
    else if (arg === '--scene') opts.scene = next();
    else if (arg === '--scene-export') opts.sceneExport = next();
    else if (arg === '--query') opts.query.push(next());
    else if (arg === '--query-a') opts.queryA.push(next());
    else if (arg === '--query-b') opts.queryB.push(next());
    else if (arg === '--overlay-a') opts.overlayA.push(next());
    else if (arg === '--overlay-b') opts.overlayB.push(next());
    else if (arg === '--warmup-ms') opts.warmupMs = Number(next());
    else if (arg === '--seconds') opts.seconds = Number(next());
    else if (arg === '--out') opts.out = next();
    else if (arg === '--ffmpeg') opts.ffmpeg = next();
    else if (arg === '--keep-frames') opts.keepFrames = true;
    else if (arg === '--channel') opts.channel = next();
    else if (arg === '--full-rev') opts.fullRev = true;
    else if (arg === '--jumps') opts.jumps = true;
    else if (arg === '--no-jumps') opts.jumps = false;
    else if (arg === '--jump-radius') opts.jumpOptions.radius = Number(next());
    else if (arg === '--jump-margin') opts.jumpOptions.margin = Number(next());
    else if (arg === '--jump-threshold') opts.jumpOptions.jump = Number(next());
    else if (arg === '--jump-min-pixels') opts.jumpOptions.minPixels = Number(next());
    else throw new Error(`filmScene: unknown argument ${arg}`);
  }
  if (!opts.scene || !opts.sceneExport || !opts.out) throw new Error('filmScene: --scene, --scene-export and --out are required');
  if (opts.overlayA.length && !opts.vs) throw new Error('filmScene: --overlay-a needs --vs');
  if (opts.overlayB.length && !opts.hypRev) throw new Error('filmScene: --overlay-b needs --hyp-rev (the working tree is never written)');
  return opts;
}

function findFfmpeg(given) {
  if (given) return given;
  const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (probe.status === 0) return 'ffmpeg';
  return 'D:/ffmpeg/ffmpeg.exe';
}

/** Records one side's frames into `dir` (frame_00000.jpg …) and returns the frame count and the mean fps. */
async function film(browser, root, opts, sideQuery, dir) {
  const server = await createStaticBenchmarkServer(root);
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  try {
    const params = new URLSearchParams('src=1');
    for (const pair of [...opts.query, ...sideQuery]) {
      const [key, value = ''] = pair.split('=');
      params.set(key, value);
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, {
      waitUntil: 'networkidle',
    });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(
      ({ scene, sceneExport, size, ms }) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: ms,
          durationMs: 1000,
          sampleIntervalMs: 100,
          sceneModule: scene,
          sceneExport,
          canvasWidth: size.width,
          canvasHeight: size.height,
        }),
      { scene: opts.scene, sceneExport: opts.sceneExport, size: VIEWPORT, ms: opts.warmupMs },
    );
    await page.waitForTimeout(opts.warmupMs);
    fs.mkdirSync(dir, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    let n = 0;
    let first = NaN;
    let last = NaN;
    cdp.on('Page.screencastFrame', (frame) => {
      fs.writeFileSync(path.join(dir, `frame_${String(n).padStart(5, '0')}.jpg`), Buffer.from(frame.data, 'base64'));
      const t = frame.metadata?.timestamp;
      if (n === 0) first = t;
      last = t;
      n++;
      cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
    await page.waitForTimeout(opts.seconds * 1000);
    await cdp.send('Page.stopScreencast');
    const span = last - first;
    const fps = n > 1 && span > 0 ? (n - 1) / span : 30;
    return { frames: n, fps, errors };
  } finally {
    await page.close();
    await server.close();
  }
}

function encode(ffmpeg, dir, fps, out) {
  const r = spawnSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-framerate', fps.toFixed(3), '-i', path.join(dir, 'frame_%05d.jpg'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', out],
    { stdio: 'inherit' },
  );
  if (r.status !== 0) throw new Error(`filmScene: ffmpeg failed on ${dir}`);
}

/** Decodes every frame_XXXXX.jpg of `dir` to gray GRAY_W x GRAY_H through ffmpeg, as one Uint8Array per frame. */
function decodeGray(ffmpeg, dir, count) {
  const size = GRAY_W * GRAY_H;
  const r = spawnSync(
    ffmpeg,
    ['-loglevel', 'error', '-start_number', '0', '-i', path.join(dir, 'frame_%05d.jpg'), '-frames:v', String(count),
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${GRAY_W}x${GRAY_H}`, '-'],
    { maxBuffer: size * count + (1 << 20), stdio: ['ignore', 'pipe', 'inherit'] },
  );
  if (r.status !== 0) throw new Error(`filmScene: ffmpeg gray decode failed on ${dir}`);
  const out = r.stdout;
  const frames = [];
  for (let i = 0; i + size <= out.length; i += size) frames.push(new Uint8Array(out.buffer, out.byteOffset + i, size));
  return frames;
}

/** A PNG strip of frame `index` between its kept neighbours (original frame numbers), prev | frame | next. */
function writeStrip(ffmpeg, dir, prev, index, next, file) {
  const jpg = (n) => path.join(dir, `frame_${String(n).padStart(5, '0')}.jpg`);
  const scale = `scale=${GRAY_W}:${GRAY_H}`;
  const r = spawnSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-i', jpg(prev), '-i', jpg(index), '-i', jpg(next), '-filter_complex',
      `[0:v]${scale}[a];[1:v]${scale}[b];[2:v]${scale}[c];[a][b][c]hstack=inputs=3`, '-frames:v', '1', file],
    { stdio: 'inherit' },
  );
  if (r.status !== 0) console.log(`strip failed: ${file}`);
}

/** Counts one side's one-frame jumps; prints them and returns the record for the json. */
function countJumps(ffmpeg, side, frames, opts) {
  const result = analyseJumps(decodeGray(ffmpeg, side.dir, frames), GRAY_W, GRAY_H, opts.jumpOptions);
  const record = {
    side: side.name,
    fps: side.fps,
    filmed: frames,
    decoded: result.filmed,
    analysed: result.analysed,
    jumpFrames: result.jumpFrames.length,
    worst: result.worst,
    jumpList: result.jumpFrames,
  };
  const worst = result.worst.map((w) => `#${w.index}:${w.pixels}px`).join(' ');
  console.log(
    `side ${side.name} jumps: ${frames} filmed, ${result.analysed} analysed, ${result.jumpFrames.length} jump frames; worst ${worst || 'none'}`,
  );
  if (opts.keepFrames) {
    const base = opts.out.slice(0, opts.out.length - path.extname(opts.out).length);
    result.worst.slice(0, 3).forEach((w, rank) => {
      const file = `${base}.jump-${side.name}${rank + 1}-f${w.index}.png`;
      writeStrip(ffmpeg, side.dir, result.prevIndex.get(w.index), w.index, result.nextIndex.get(w.index), file);
      console.log(`  strip ${file}`);
    });
  }
  return record;
}

/** Copies each `<repo path>=<file>` of `list` over that path in the worktree at `root`. */
function applyOverlays(root, list) {
  for (const pair of list) {
    const at = pair.indexOf('=');
    if (at <= 0) throw new Error(`filmScene: an overlay is <repo path>=<file>, not ${pair}`);
    const to = path.join(root, pair.slice(0, at));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(pair.slice(at + 1), to);
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const ffmpeg = findFfmpeg(opts.ffmpeg);
  const work = fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'weed-film-'));
  const sides = [];
  const wt = { srcOnly: !opts.fullRev };
  if (opts.vs) sides.push({ name: 'a', root: ensureRevWorktree(opts.vs, wt).root, query: opts.queryA });
  sides.push({
    name: 'b',
    root: opts.hypRev ? ensureRevWorktree(opts.hypRev, { ...wt, tag: 'hyp' }).root : repoRoot,
    query: opts.queryB,
  });
  if (opts.vs) applyOverlays(sides[0].root, opts.overlayA);
  if (opts.hypRev) applyOverlays(sides[sides.length - 1].root, opts.overlayB);
  const browser = await chromium.launch({
    headless: false,
    channel: opts.channel === 'chromium' ? undefined : 'chrome',
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--enable-unsafe-webgpu', '--mute-audio'],
  });
  const errors = [];
  try {
    for (const side of sides) {
      side.dir = path.join(work, side.name);
      const res = await film(browser, side.root, opts, side.query, side.dir);
      side.fps = res.fps;
      side.frames = res.frames;
      errors.push(...res.errors);
      console.log(`side ${side.name}: ${res.frames} frames, ${res.fps.toFixed(1)} fps`);
    }
  } finally {
    await browser.close();
  }
  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  if (sides.length === 1) {
    encode(ffmpeg, sides[0].dir, sides[0].fps, opts.out);
  } else {
    for (const side of sides) {
      side.mp4 = path.join(work, `${side.name}.mp4`);
      encode(ffmpeg, side.dir, side.fps, side.mp4);
    }
    const r = spawnSync(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-i', sides[0].mp4, '-i', sides[1].mp4, '-filter_complex', 'hstack=inputs=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', opts.out],
      { stdio: 'inherit' },
    );
    if (r.status !== 0) throw new Error('filmScene: ffmpeg hstack failed');
  }
  if (opts.jumps) {
    const records = sides.map((side) => countJumps(ffmpeg, side, side.frames, opts));
    const thresholds = { ...JUMP_DEFAULTS, ...opts.jumpOptions };
    fs.writeFileSync(`${opts.out}.jumps.json`, JSON.stringify({ scene: opts.scene, thresholds, sides: records }, null, 2));
  }
  if (!opts.keepFrames) fs.rmSync(work, { recursive: true, force: true });
  else console.log(`frames kept in ${work}`);
  console.log(`${errors.length ? 'FAIL' : 'OK'} ${opts.out}${errors.length ? `; page errors: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  process.exitCode = errors.length ? 1 : 0;
}

await main();
