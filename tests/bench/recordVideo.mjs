/**
 * A video of a scene, one engine frame at a time: the scene runs in lockstep (config.manualStep), each frame stepped
 * with the same dt and captured before the next, so the video plays at its own rate (60 fps by default) however long a
 * frame took to make. The README's animation comes from here. Frames go straight into ffmpeg (no PNGs on the disk), or
 * with --stills into a folder as PNGs, to choose a view.
 *
 *   node tests/bench/recordVideo.mjs --scene /demos/buenosAiresScene/buenosAiresScene.js --export BuenosAiresScene
 *     --query "people=30000&hour=18.2" --config '{"lighting":{"resolution":1}}' --warmup 300 --frames 1200
 *     --out D:/tmp/barrio.avif
 *
 * Flags: --query (the scene's own URL parameters), --config (JSON merged over the scene's static config), --width,
 * --height (1920 x 1080), --fps (60: the step's dt is 1000 / fps), --warmup (frames stepped before the first captured,
 * 120), --frames (captured, 600), --every (frames stepped between two captured, 1), --out (.avif: an animated AVIF, AV1
 * at --crf 32; .mp4: H.264 at --crf 12), --stills <dir> (PNGs instead of a video), --preview <file.png> (the last frame,
 * written over every half second of video, to watch the run), --root <dir> (the folder served: a worktree of another
 * revision, to film the same view before and after a change; the repository's own by default), --channel (chrome;
 * chromium is Playwright's), --headed.
 * Holds tests/results/SITTING.lock while its browser runs, waiting for it when another run holds it (one browser at a
 * time on the owner's PC). ffmpeg: FFMPEG, else D:/ffmpeg/ffmpeg.exe, else the PATH's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const LOCK = path.join(repoRoot, 'tests', 'results', 'SITTING.lock');

function parseArgs(argv) {
  const parsed = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) parsed[key] = true;
    else { parsed[key] = next; i++; }
  }
  return parsed;
}

function ffmpegPath() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  if (fs.existsSync('D:/ffmpeg/ffmpeg.exe')) return 'D:/ffmpeg/ffmpeg.exe';
  return 'ffmpeg';
}

/**
 * What ffmpeg writes, by the file's extension: an animated AVIF (AV1, 10 bits: a dark gradient bands less; it loops, and
 * an <img> plays it, the README's), else an H.264 MP4 at CRF 12 (as good as the PNGs to the eye: a master to cut from).
 */
function encoderArgs(out, crf) {
  if (out.toLowerCase().endsWith('.avif')) {
    return ['-c:v', 'libsvtav1', '-preset', '4', '-crf', String(crf ?? 32), '-pix_fmt', 'yuv420p10le', '-f', 'avif', out];
  }
  return ['-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf ?? 12), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out];
}

/** An encoder fed PNGs on its stdin: write(png) waits while its pipe is full, close() waits for the file. */
function startEncoder(out, fps, crf) {
  const ffmpeg = spawn(ffmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
    ...encoderArgs(out, crf),
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
  });
  return {
    write: (png) => new Promise((resolve) => { if (ffmpeg.stdin.write(png)) resolve(); else ffmpeg.stdin.once('drain', resolve); }),
    close: () => { ffmpeg.stdin.end(); return done; },
  };
}

function takeLock(what) {
  try {
    fs.writeFileSync(LOCK, `recordVideo ${new Date().toTimeString().slice(0, 8)} ${what}\n`, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const scene = args.scene;
  const exportName = args.export;
  if (!scene || !exportName) throw new Error('--scene /path/scene.js and --export ClassName are required');
  const width = Number(args.width) || 1920;
  const height = Number(args.height) || 1080;
  const fps = Number(args.fps) || 60;
  const warmup = Number(args.warmup ?? 120) | 0;
  const frames = Number(args.frames ?? 600) | 0;
  const every = Math.max(1, Number(args.every) || 1);
  const stills = typeof args.stills === 'string' ? path.resolve(args.stills) : '';
  // --preview <file.png>: the last frame captured, written over every half second of the video, to watch a long run.
  const preview = typeof args.preview === 'string' ? path.resolve(args.preview) : '';
  const previewEvery = Math.max(1, Math.round(fps / 2));
  const out = typeof args.out === 'string' ? path.resolve(args.out) : '';
  if (!stills && !out) throw new Error('--out file.avif (or .mp4) or --stills <dir>');
  if (stills) fs.mkdirSync(stills, { recursive: true });

  // Another run's browser first: wait for its lock to go, as tests/results' takeLock scripts do.
  for (let waited = false; !takeLock(path.basename(scene)); waited = true) {
    if (!waited) {
      const holder = fs.existsSync(LOCK) ? fs.readFileSync(LOCK, 'utf8').trim() : '?';
      console.log(`waiting for ${LOCK} (${holder}) ${new Date().toTimeString().slice(0, 8)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  console.log(`lock taken ${new Date().toTimeString().slice(0, 8)}`);
  const server = await createStaticBenchmarkServer(typeof args.root === 'string' ? path.resolve(args.root) : repoRoot, 0);
  let browser = null;
  try {
    const query = new URLSearchParams(typeof args.query === 'string' ? args.query : '');
    query.set('module', scene);
    query.set('export', exportName);
    query.set('width', String(width));
    query.set('height', String(height));
    if (typeof args.config === 'string') query.set('config', JSON.stringify(JSON.parse(args.config)));
    const url = `http://127.0.0.1:${server.port}/tests/bench/recordVideo.html?${query}`;

    browser = await chromium.launch({
      headless: !args.headed,
      channel: typeof args.channel === 'string' ? args.channel : 'chrome',
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist', '--force-device-scale-factor=1'],
    });
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
    page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') console.log(`[${message.type()}] ${message.text()}`); });
    const loadStart = Date.now();
    await page.goto(url);
    await page.waitForFunction(() => window.__weedRecordReady === true, null, { timeout: 600000, polling: 500 });
    console.log(`loaded in ${((Date.now() - loadStart) / 1000).toFixed(1)} s on ${await page.evaluate(() => window.__weedRecord.gpu)}`);

    const dtMs = 1000 / fps;
    const step = (count) => page.evaluate(([n, dt]) => window.__weedRecord.step(n, dt), [count, dtMs]);
    const warmStart = Date.now();
    for (let done = 0; done < warmup; done += 60) await step(Math.min(60, warmup - done));
    console.log(`warmed up ${warmup} frames in ${((Date.now() - warmStart) / 1000).toFixed(1)} s, hour ${(await page.evaluate(() => window.__weedRecord.hour())).toFixed(2)}`);

    const canvasBox = await page.locator('canvas').first().boundingBox();
    const clip = { x: canvasBox.x, y: canvasBox.y, width, height };
    const encoder = out ? startEncoder(out, fps, args.crf === undefined ? undefined : Number(args.crf)) : null;
    const captureStart = Date.now();
    for (let frame = 0; frame < frames; frame++) {
      await step(every);
      const png = await page.screenshot({ type: 'png', clip });
      if (encoder) await encoder.write(png);
      else fs.writeFileSync(path.join(stills, `frame-${String(frame).padStart(5, '0')}.png`), png);
      if (preview && frame % previewEvery === 0) {
        // Written beside and renamed over, so a viewer never reads half a file.
        fs.writeFileSync(`${preview}.tmp`, png);
        fs.renameSync(`${preview}.tmp`, preview);
      }
      if ((frame + 1) % 60 === 0 || frame + 1 === frames) {
        const elapsed = (Date.now() - captureStart) / 1000;
        const left = (elapsed / (frame + 1)) * (frames - frame - 1);
        const ms = await page.evaluate(() => window.__weedRecord.stepMs());
        const hour = await page.evaluate(() => window.__weedRecord.hour());
        console.log(`frame ${frame + 1}/${frames}  ${(elapsed / (frame + 1) * 1000).toFixed(0)} ms a frame  ` +
          `${Math.round(left)} s left  hour ${hour.toFixed(2)}  renderer ${ms.renderer.toFixed(1)} ms`);
      }
    }
    if (encoder) await encoder.close();
    console.log(`wrote ${out || stills}`);
  } finally {
    await browser?.close().catch(() => {});
    await server.close();
    fs.rmSync(LOCK, { force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
