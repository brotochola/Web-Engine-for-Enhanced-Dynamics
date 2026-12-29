#!/usr/bin/env node
// film.mjs: films ?mode=film (film.js) into an MP4, a frame at a time and with its sound, however long each frame takes.
//
//   node demos/warScene/tools/film.mjs --out D:/tmp/war.mp4
//
// The page is tests/bench/recordVideo.html's: the scene in lockstep, a picture after each step. The sound goes in step too: the
// engine's own mixer (src/workers/audioMixerProcessor.js) runs on the page instead of on the audio thread, a frame of sound after
// each frame of the war. Where the war goes slow the sound does, and lower.
//
// --seconds (84) and --from (0) of film; --fps (60); --width, --height (1920 x 1080); --crf (15); --query, more of the page's
// parameters; --config, JSON over the scene's; --preview <file.png>, the last frame, written over each second, to watch it go.
// ffmpeg: FFMPEG, else D:/ffmpeg/ffmpeg.exe, else the PATH's. One browser at a time on the owner's PC: take tests/results' lock.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../tests/bench/benchChromium.mjs';
import { parseArgs } from '../../../tests/bench/microbenchHelpers.mjs';
import { createStaticBenchmarkServer } from '../../../tests/helpers/createStaticBenchmarkServer.mjs';

const root = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const FFMPEG = process.env.FFMPEG ?? (fs.existsSync('D:/ffmpeg/ffmpeg.exe') ? 'D:/ffmpeg/ffmpeg.exe' : 'ffmpeg');
/** Samples a second; and s of the scene before the film begins (film.js, `BEFORE`). */
const RATE = 48000;
const BEFORE = 4;
/** What a film can afford and a game cannot: the light at every pixel, every frame, and more smoke. */
const CONFIG = {
  lighting: { resolution: 1, shadowResolution: 1, updateInterval: 1, maxFlashes: 256 },
  particle: { decalsResolution: 1 },
  layers: { vapour: { maxParticlesPerThread: 131072 }, sparks: { maxParticlesPerThread: 131072 } },
};

const args = parseArgs();
const out = path.resolve(args.out ?? 'war.mp4');
const [width, height] = [Number(args.width) || 1920, Number(args.height) || 1080];
const fps = Number(args.fps) || 60;
const from = Number(args.from) || 0;
const frames = Math.round((Number(args.seconds) || 84) * fps);
const seconds = frames / fps;

/**
 * What the game has no sound for, made here and low under its own: wind all along, and motors where the tanks are near (the
 * beginning, and film.js's flank). `since`: the second of the film it begins at.
 */
function bed(since) {
  const near = `(1-smoothstep(t,8,14))+smoothstep(t,46,50)*(1-smoothstep(t,57,61))`
    .replace(/smoothstep\(t,(\d+),(\d+)\)/g, (_, a, b) => `clip((t+${since}-${a})/${b - a},0,1)`);
  const motor = (hz, beat) => `(mod(${hz}*t,1)-0.5)*(0.7+0.3*sin(2*PI*${beat}*t))`;
  return [
    `anoisesrc=color=brown:amplitude=0.6:sample_rate=${RATE}:seed=7,highpass=f=70,lowpass=f=520,tremolo=f=0.13:d=0.55,volume=0.4,aformat=channel_layouts=stereo[wind]`,
    `aevalsrc='${motor(29, 7.3)}+${motor(36.7, 9.1)}|${motor(31.3, 8.2)}+${motor(36.7, 9.1)}':s=${RATE},lowpass=f=210,lowpass=f=260,volume='0.16*(${near})':eval=frame[motors]`,
  ];
}

/** On the page, before anything of it: the mixer, where the engine thinks its audio thread is. */
function mixHere(rate) {
  window.sampleRate = rate;
  const Context = window.AudioContext;
  window.AudioContext = class extends Context {
    constructor(options) {
      super({ ...options, sampleRate: rate });
    }
  };
  const said = [];
  let mixer = null;
  const tell = (data) => (mixer ? mixer.port.onmessage({ data }) : said.push(data));
  window.AudioWorkletNode = class {
    port = { postMessage: tell };
    connect() {}
    disconnect() {}
  };
  const [left, right] = [new Float32Array(128), new Float32Array(128)];
  // What was mixed and is not in the film yet: the film reads it at the war's pace.
  let mixed = [];
  let at = 0;
  let film = [];
  window.filmSound = {
    async load() {
      const source = await (await fetch('/src/workers/audioMixerProcessor.js')).text();
      let Mixer = null;
      new Function('AudioWorkletProcessor', 'registerProcessor', source)(class { port = {}; }, (_name, kind) => { Mixer = kind; });
      mixer = new Mixer();
      said.splice(0).forEach(tell);
    },
    /** A frame of the film: `count` samples. */
    frame(count) {
      const { SoundManager, Time } = window.WEED;
      SoundManager._writeEar();
      const pace = 0.45 + 0.55 * Math.min(1, Time.scale);
      while (mixed.length / 2 < at + count * pace + 2) {
        mixer.process([], [[left, right]]);
        for (let k = 0; k < 128; k++) mixed.push(left[k], right[k]);
      }
      for (let k = 0; k < count; k++, at += pace) {
        const n = Math.floor(at);
        const part = at - n;
        for (let c = 0; c < 2; c++) film.push(mixed[2 * n + c] * (1 - part) + mixed[2 * n + 2 + c] * part);
      }
      mixed = mixed.slice(2 * Math.floor(at));
      at -= Math.floor(at);
    },
    /** What there is, as base64 of float32, and it is forgotten. */
    take() {
      const bytes = new Uint8Array(new Float32Array(film).buffer);
      film = [];
      let text = '';
      for (let k = 0; k < bytes.length; k += 32768) text += String.fromCharCode(...bytes.subarray(k, k + 32768));
      return btoa(text);
    },
  };
}

const server = await createStaticBenchmarkServer(root, 0);
const browser = await chromium.launch({
  headless: true, channel: 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist', '--force-device-scale-factor=1'],
});
const silent = `${out}.silent.mp4`;
const raw = `${out}.f32`;
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) console.log(`[${message.type()}] ${message.text().slice(0, 240)}`); });
  await page.addInitScript(mixHere, RATE);
  const query = new URLSearchParams(`mode=film&grass=200000&physicsfps=0&${args.query ?? ''}`);
  const config = { ...CONFIG, ...JSON.parse(args.config ?? '{}') };
  for (const [key, value] of Object.entries({ module: '/demos/warScene/warScene.js', export: 'WarScene', width, height, config: JSON.stringify(config) })) query.set(key, value);
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/recordVideo.html?${query}`);
  await page.waitForFunction(() => window.__weedRecordReady === true, null, { timeout: 300000, polling: 300 });
  await page.evaluate(() => window.filmSound.load());
  console.log(`loaded on ${await page.evaluate(() => window.__weedRecord.gpu)}`);

  const count = RATE / fps;
  const step = (n) => page.evaluate(async ([steps, dt, samples]) => {
    for (let k = 0; k < steps; k++) {
      await window.__weedRecord.step(1, dt);
      window.filmSound.frame(samples);
    }
  }, [n, 1000 / fps, count]);
  for (let left = Math.round((BEFORE + from) * fps); left > 0; left -= 60) await step(Math.min(60, left));
  await page.evaluate(() => window.filmSound.take());

  const ffmpeg = spawn(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(args.crf ?? 15), '-pix_fmt', 'yuv420p',
    '-vf', `fade=t=in:st=0:d=0.7,fade=t=out:st=${Math.max(0, seconds - 1.8)}:d=1.8,scale=out_color_matrix=bt709:out_range=tv`,
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', silent,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg: ${code}`)))));
  fs.writeFileSync(raw, '');
  const devtools = await page.context().newCDPSession(page);
  const began = Date.now();
  for (let frame = 1; frame <= frames; frame++) {
    await step(1);
    const { data } = await devtools.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    const png = Buffer.from(data, 'base64');
    if (!ffmpeg.stdin.write(png)) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    if (frame % fps !== 0 && frame !== frames) continue;
    fs.appendFileSync(raw, Buffer.from(await page.evaluate(() => window.filmSound.take()), 'base64'));
    if (args.preview) fs.writeFileSync(args.preview, png);
    const each = (Date.now() - began) / frame;
    if (frame % (fps * 5) === 0 || frame === frames) console.log(`${(frame / fps).toFixed(0)} s of ${seconds.toFixed(0)}: ${each.toFixed(0)} ms a frame, ${Math.round((each * (frames - frame)) / 1000)} s left`);
  }
  ffmpeg.stdin.end();
  await done;
  // As loud as a video is; the picture goes in as it is.
  const joined = spawnSync(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', silent, '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', raw,
    '-filter_complex', [
      `[1:a]loudnorm=I=-15:TP=-1.2:LRA=14,aresample=${RATE}[war]`, ...bed(from),
      `[war][wind][motors]amix=inputs=3:normalize=0:duration=first,alimiter=limit=0.89:level=0,afade=t=in:d=0.7,afade=t=out:st=${Math.max(0, seconds - 2.2)}:d=2.2[all]`,
    ].join(';'),
    '-map', '0:v', '-map', '[all]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-shortest', out,
  ], { stdio: 'inherit' });
  if (joined.status !== 0) throw new Error(`ffmpeg: ${joined.status}`);
  fs.rmSync(silent);
  fs.rmSync(raw);
  console.log(`wrote ${out}: ${(fs.statSync(out).size / 1e6).toFixed(0)} MB`);
} finally {
  await browser.close().catch(() => {});
  await server.close();
}
