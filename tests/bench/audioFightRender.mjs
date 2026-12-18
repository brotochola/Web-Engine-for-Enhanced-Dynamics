#!/usr/bin/env node
/**
 * AU-0: a fight rendered to a WAV in Node, through the real SoundManager (play, its slot table, its channels) and the real
 * mixer (src/workers/audioMixerProcessor.js, its channels and compressors). No browser, no speakers. It prints how much the
 * loudness repeats itself and how much of the frame rate is in it, the measures the audio steps (AUDIO_PLAN.md) are judged by.
 *
 * Today's gunfire: N guns, each firing `rate` shots a second from a random phase, every shot issued at the start of the
 * 60 Hz frame it falls in (as a logic worker does). The knobs then try what a later step would change.
 *
 *   node tests/bench/audioFightRender.mjs --guns 1500 --out /tmp/fight.wav
 *   node tests/bench/audioFightRender.mjs --guns 1500 --spread --pitch 0.8,1.25 --volume-jitter 0.5 --out /tmp/after.wav
 *
 * Options:
 *   --sound <file>        the recording (default Predator's machine gun, demos/audios/ametralladora_disparo.mp3); any
 *                         format ffmpeg reads, or a 16-bit or float WAV without it
 *   --guns <n>            guns firing (default 1500)
 *   --rate <shots/s>      shots a second a gun (default 5)
 *   --seconds <s>         length rendered (default 6); the first --skip seconds (default 1) are left out of the measures
 *   --fps <n>             logic frames a second (default 60)
 *   --spread              each shot starts at a random 128-sample block inside its frame instead of the frame's start
 *   --min-gap <ms>        at most one shot of the sound every this many ms (the others skipped; default 0, off)
 *   --engine              the shots go through SoundManager.play as a game's do (AU-3): the sound declared with
 *                         --min-gap as its minMsBetweenPlays (left out: the engine's default for a sound with a place),
 *                         each shot at a place, so the engine's minimum time and its starts spread in the frame apply
 *                         (--spread and the tool's own gap are not used)
 *   --pitch <lo,hi>       pitch range handed to play (default Predator's 0.9,1.1)
 *   --volume <v>          play volume (default Predator's 0.33); --volume-jitter <j> draws it in v*(1-j)..v
 *   --channel <json>      the sound's channel (default Predator's sfx: volume 0.7, maxVoices 128, compressor 0.5/15/0/0.12)
 *   --slots <n>           slot table size (default Predator's 2048)
 *   --mix-gain <g>        SoundManager mix gain (default 0.5)
 *   --seed <n>            the tool's own random numbers (default 1)
 *   --out <file.wav>      write the render (16-bit stereo); --match-rms <dBFS> scales it to that loudness first, so a
 *                         before and an after can be heard at the same level
 *   --json                print the measures as JSON
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { isCli } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE_RATE = 48000;
const BLOCK = 128;

/** The worklet's class, its port kept so SoundManager's messages reach it. */
function loadMixerClass() {
  const src = fs.readFileSync(path.join(repoRoot, 'src', 'workers', 'audioMixerProcessor.js'), 'utf8');
  class Processor {
    constructor() {
      this.port = { onmessage: null, postMessage() {} };
    }
  }
  const saved = {
    registerProcessor: globalThis.registerProcessor,
    AudioWorkletProcessor: globalThis.AudioWorkletProcessor,
  };
  let captured = null;
  globalThis.AudioWorkletProcessor = Processor;
  globalThis.registerProcessor = (_name, cls) => {
    captured = cls;
  };
  try {
    new Function(src)();
  } finally {
    globalThis.registerProcessor = saved.registerProcessor;
    globalThis.AudioWorkletProcessor = saved.AudioWorkletProcessor;
  }
  if (!captured) throw new Error('the mixer did not register');
  return captured;
}

/** A recording as Float32Array channels at 48 kHz: ffmpeg when it is installed, else a plain WAV. */
export function decodeRecording(file) {
  const probe = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-acodec', 'pcm_f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), '-'], {
    maxBuffer: 1 << 30,
  });
  if (!probe.error && probe.status === 0) {
    const raw = probe.stdout;
    const all = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
    const n = all.length >> 1;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      l[i] = all[2 * i];
      r[i] = all[2 * i + 1];
    }
    return [l, r];
  }
  if (!/\.wav$/i.test(file)) {
    throw new Error(`cannot decode ${file}: install ffmpeg, or give a WAV at ${SAMPLE_RATE} Hz`);
  }
  return readWav(fs.readFileSync(file));
}

function readWav(buf) {
  let at = 12;
  let fmt = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(at + 8), channels: buf.readUInt16LE(at + 10), rate: buf.readUInt32LE(at + 12), bits: buf.readUInt16LE(at + 22) };
    } else if (id === 'data' && fmt) {
      if (fmt.rate !== SAMPLE_RATE) throw new Error(`the WAV is at ${fmt.rate} Hz, not ${SAMPLE_RATE}`);
      const step = fmt.bits >> 3;
      const n = Math.floor(size / (step * fmt.channels));
      const out = [];
      for (let c = 0; c < fmt.channels; c++) out.push(new Float32Array(n));
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < fmt.channels; c++) {
          const p = at + 8 + (i * fmt.channels + c) * step;
          out[c][i] = fmt.format === 3 ? buf.readFloatLE(p) : buf.readInt16LE(p) / 32768;
        }
      }
      return out;
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('not a WAV with a fmt and a data chunk');
}

/** 16-bit stereo WAV bytes. */
export function wavBytes(L, R) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, L[i]));
    const r = Math.max(-1, Math.min(1, R[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 46 + i * 4);
  }
  return buf;
}

/** The tool's own numbers (mulberry32): never the game's rng(). */
function makeRandom(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The measures of a render, from `skip` seconds on: the loudness (RMS a millisecond) correlated with itself between 0.1 and
 * 1 s (`repeat`, 1 = the same every `repeatMs`), and the share of its variation that sits at the frame rate (`fpsShare`,
 * the fps ± 1 Hz band over 1..500 Hz) beside the mean share of a band as wide around it (`aroundShare`, fps ± 2..10 Hz).
 */
export function measureRender(L, R, { skip = 1, fps = 60 } = {}) {
  const per = SAMPLE_RATE / 1000;
  const start = Math.floor(skip * SAMPLE_RATE);
  const n = Math.floor((L.length - start) / per);
  if (n < 1200) throw new Error('need more than 1.2 s after the skip to measure');
  const env = new Float64Array(n);
  let mean = 0;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (let i = start + k * per, end = i + per; i < end; i++) {
      const m = 0.5 * (L[i] + R[i]);
      sum += m * m;
    }
    env[k] = Math.sqrt(sum / per);
    mean += env[k];
  }
  mean /= n;
  let variance = 0;
  for (let k = 0; k < n; k++) {
    env[k] -= mean;
    variance += env[k] * env[k];
  }

  let repeat = 0;
  let repeatMs = 0;
  if (variance > 0) {
    for (let lag = 100; lag <= 1000 && lag < n - 200; lag++) {
      let c = 0;
      for (let k = 0; k + lag < n; k++) c += env[k] * env[k + lag];
      c /= variance * ((n - lag) / n);
      if (c > repeat) {
        repeat = c;
        repeatMs = lag;
      }
    }
  }

  // The envelope's power a 1/T Hz bin from 1 to 500 Hz (T = n ms).
  const df = 1000 / n;
  const bins = Math.floor(500 / df);
  const power = new Float64Array(bins + 1);
  let total = 0;
  for (let b = Math.ceil(1 / df); b <= bins; b++) {
    const w = (2 * Math.PI * b) / n;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let re = 0;
    let im = 0;
    let c = 1;
    let s = 0;
    for (let k = 0; k < n; k++) {
      re += env[k] * c;
      im -= env[k] * s;
      const c2 = c * cw - s * sw;
      s = s * cw + c * sw;
      c = c2;
    }
    power[b] = re * re + im * im;
    total += power[b];
  }
  const band = (lo, hi) => {
    let p = 0;
    for (let b = Math.max(1, Math.ceil(lo / df)); b <= Math.min(bins, Math.floor(hi / df)); b++) p += power[b];
    return total > 0 ? p / total : 0;
  };
  const fpsShare = band(fps - 1, fps + 1);
  let around = 0;
  let count = 0;
  for (let d = 2; d + 1 <= 10; d += 2) {
    around += band(fps - d - 1, fps - d + 1) + band(fps + d - 1, fps + d + 1);
    count += 2;
  }
  let rmsSum = 0;
  let peak = 0;
  for (let i = start; i < L.length; i++) {
    rmsSum += 0.5 * (L[i] * L[i] + R[i] * R[i]);
    const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(rmsSum / (L.length - start));
  return {
    repeat: Math.round(repeat * 100) / 100,
    repeatMs,
    fpsShare: Math.round(fpsShare * 1000) / 1000,
    aroundShare: Math.round((around / count) * 1000) / 1000,
    rmsDb: Math.round(20 * Math.log10(rms || 1e-12) * 10) / 10,
    peak: Math.round(peak * 1000) / 1000,
  };
}

const PREDATOR_SFX = { volume: 0.7, pan: 0, maxVoices: 128, compressor: { threshold: 0.5, ratio: 15, attack: 0, release: 0.12 } };
const PREDATOR_MASTER = { threshold: 0.85, ratio: 12, attack: 0.005, release: 0.12 };

/**
 * Renders the fight and returns { L, R, stats }. `recording` is the sound's channels; without one, a 0.42 s decaying noise
 * burst stands in for the gun.
 */
/** The sound table module, loaded with SoundManager (--engine). */
const SOUND_TABLE = { SoundTable: null };

export async function renderFight(options = {}) {
  const {
    guns = 1500,
    rate = 5,
    seconds = 6,
    fps = 60,
    spread = false,
    minGapMs = 0,
    engine = false,
    pitch = [0.9, 1.1],
    volume = 0.33,
    volumeJitter = 0,
    channel = PREDATOR_SFX,
    masterCompressor = PREDATOR_MASTER,
    slots = 2048,
    mixGain = 0.5,
    seed = 1,
  } = options;
  const random = makeRandom(seed);
  let recording = options.recording;
  if (!recording) {
    const n = Math.floor(0.42 * SAMPLE_RATE);
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) ch[i] = (random() * 2 - 1) * Math.exp(-i / (0.06 * SAMPLE_RATE));
    recording = [ch];
  }

  const { SoundManager } = await import('../../src/core/soundManager.js');
  SOUND_TABLE.SoundTable = (await import('../../src/core/soundTable.js')).SoundTable;
  const savedRng = globalThis.rng;
  const savedSampleRate = globalThis.sampleRate;
  const savedCamera = globalThis.Camera;
  globalThis.sampleRate = SAMPLE_RATE;
  // Before AU-1 SoundManager drew its pitch from the game's rng(): the tool's own numbers stand in for it.
  globalThis.rng = makeRandom(seed ^ 0x5eed);
  delete globalThis.Camera;
  try {
    SoundManager.setEnabled(true);
    SoundManager._muted = false;
    SoundManager._nameToId.clear();
    SoundManager._idToName.length = 0;
    SoundManager._clearAssets();
    SoundManager._makeSlotSab(slots);
    SoundManager.setMixGain(mixGain);
    SoundManager.setMasterVolume(1);
    SoundManager.configureChannels({ sfx: channel }, masterCompressor);
    SoundManager._ensureLevelsSab();
    const id = SoundManager._assignId('gun');

    // A new mixer's clock starts at 0: so does the word it writes it to (the buffer outlives an earlier render).
    Atomics.store(SoundManager._channelI32, SoundManager.CHANNEL_CLOCK_MS, 0);
    const Mixer = loadMixerClass();
    const mixer = new Mixer();
    const send = (data) => mixer.port.onmessage({ data });
    send({
      type: 'init',
      sab: SoundManager._sab,
      maxSlots: SoundManager._maxSlots,
      processMsSab: null,
      levelsSab: SoundManager._levelsSab,
      channelSab: SoundManager._channelSab,
      channelCount: SoundManager._channelCount,
      maxVoices: SoundManager._channelMaxVoices.slice(0, SoundManager.MAX_CHANNELS),
      voiceCap: SoundManager.voiceCap,
    });
    send({ type: 'load', id, channels: recording, length: recording[0].length });

    const total = Math.floor(seconds * SAMPLE_RATE / BLOCK) * BLOCK;
    const L = new Float32Array(total);
    const R = new Float32Array(total);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    const out = [[outL, outR]];
    const next = new Float64Array(guns);
    for (let g = 0; g < guns; g++) next[g] = random() / rate;
    const pending = []; // [sampleAt, volume] of the shots spread inside their frame
    const lo = pitch[0];
    const hi = pitch[1];
    const frameSamples = SAMPLE_RATE / fps;
    let frame = 0;
    let lastShot = -Infinity;
    const stats = { shots: 0, played: 0, gapped: 0, refused: 0, maxVoices: 0, minMasterGain: 1, minChannelGain: 1 };
    const chF = SoundManager._channelF32;
    const channelGainAt = SoundManager.CHANNEL_HEADER + 3;
    const sfxChannel = SoundManager._resolveChannel('sfx');

    if (engine) {
      SOUND_TABLE.SoundTable.build(
        [{ name: 'gun', volume, pitchLo: lo, pitchHi: hi, loop: 0, minMs: options.minGapMs ?? Number.NaN }],
        [sfxChannel],
        [[id]],
      );
    }
    const play = (vol, atSample) => {
      if (engine) {
        // The jitter stands in for each gun's distance: the declared volume for this shot.
        SOUND_TABLE.SoundTable.doubles[0] = vol;
        if (SoundManager.play('gun', 0, 0) >= 0) stats.played++;
        else stats.gapped++;
        return;
      }
      if (minGapMs > 0 && (atSample - lastShot) * 1000 < minGapMs * SAMPLE_RATE) {
        stats.gapped++;
        return;
      }
      lastShot = atSample;
      // AU-2: play() takes the volume from the sound's declaration; the fight jitters it per shot, so it writes the
      // play's numbers itself and takes the path below the table.
      const f = SoundManager._playArgs;
      f[3] = vol;
      f[4] = lo;
      f[5] = hi;
      f[6] = Number.NaN;
      f[7] = Number.NaN;
      if (SoundManager._playAssetIn(id, 0, sfxChannel, -1) >= 0) stats.played++;
      else stats.refused++;
    };

    for (let t = 0; t < total; t += BLOCK) {
      while (frame * frameSamples <= t) {
        const now = frame / fps;
        for (let g = 0; g < guns; g++) {
          while (next[g] <= now + 1 / fps) {
            next[g] += 1 / rate;
            stats.shots++;
            const vol = volume * (1 - volumeJitter * random());
            if (spread && !engine) pending.push([t + Math.floor(random() * Math.ceil(frameSamples / BLOCK)) * BLOCK, vol]);
            else play(vol, t);
          }
        }
        frame++;
      }
      if (pending.length) {
        let keep = 0;
        for (let k = 0; k < pending.length; k++) {
          if (pending[k][0] <= t) play(pending[k][1], t);
          else pending[keep++] = pending[k];
        }
        pending.length = keep;
      }
      mixer.process([], out);
      L.set(outL, t);
      R.set(outR, t);
      const active = SoundManager.getActiveSlotCount();
      if (active > stats.maxVoices) stats.maxVoices = active;
      if (mixer._masterEnv < stats.minMasterGain) stats.minMasterGain = mixer._masterEnv;
      if (chF[channelGainAt] < stats.minChannelGain) stats.minChannelGain = chF[channelGainAt];
    }
    stats.minMasterGain = Math.round(stats.minMasterGain * 1000) / 1000;
    stats.minChannelGain = Math.round(stats.minChannelGain * 1000) / 1000;
    SoundManager.stopAll();
    return { L, R, stats };
  } finally {
    globalThis.sampleRate = savedSampleRate;
    globalThis.rng = savedRng;
    if (savedCamera !== undefined) globalThis.Camera = savedCamera;
  }
}

function parseArgs(argv) {
  const o = { sound: path.join(repoRoot, 'demos', 'audios', 'ametralladora_disparo.mp3'), skip: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === '--sound') o.sound = v();
    else if (a === '--guns') o.guns = +v();
    else if (a === '--rate') o.rate = +v();
    else if (a === '--seconds') o.seconds = +v();
    else if (a === '--skip') o.skip = +v();
    else if (a === '--fps') o.fps = +v();
    else if (a === '--spread') o.spread = true;
    else if (a === '--min-gap') o.minGapMs = +v();
    else if (a === '--engine') o.engine = true;
    else if (a === '--pitch') o.pitch = v().split(',').map(Number);
    else if (a === '--volume') o.volume = +v();
    else if (a === '--volume-jitter') o.volumeJitter = +v();
    else if (a === '--channel') o.channel = JSON.parse(v());
    else if (a === '--slots') o.slots = +v();
    else if (a === '--mix-gain') o.mixGain = +v();
    else if (a === '--seed') o.seed = +v();
    else if (a === '--out') o.out = v();
    else if (a === '--match-rms') o.matchRms = +v();
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  o.recording = decodeRecording(o.sound);
  const { L, R, stats } = await renderFight(o);
  const m = measureRender(L, R, { skip: o.skip, fps: o.fps || 60 });
  if (o.out) {
    if (Number.isFinite(o.matchRms)) {
      const k = Math.pow(10, (o.matchRms - m.rmsDb) / 20);
      for (let i = 0; i < L.length; i++) {
        L[i] *= k;
        R[i] *= k;
      }
    }
    fs.writeFileSync(o.out, wavBytes(L, R));
  }
  const result = { ...m, ...stats };
  if (o.json) {
    console.log(JSON.stringify(result));
    return;
  }
  console.log(
    `repeats ${m.repeat} every ${m.repeatMs} ms; ${Math.round(m.fpsShare * 100)} % at ${o.fps || 60} Hz ` +
      `(${Math.round(m.aroundShare * 100)} % around it); ${m.rmsDb} dBFS RMS, peak ${m.peak}`
  );
  console.log(
    `${stats.shots} shots, ${stats.played} played, ${stats.gapped} under the minimum gap, ${stats.refused} refused by play ` +
      `(its channel full, no voice quieter); at most ${stats.maxVoices} voices; ` +
      `compressor gain down to ${stats.minChannelGain} (channel), ${stats.minMasterGain} (master)` +
      (o.out ? `; wrote ${o.out}` : '')
  );
}

if (isCli(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
