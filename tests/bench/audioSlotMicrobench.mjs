#!/usr/bin/env node
/**
 * Kernel: SoundManager._writeSlot (the slot claim behind every play()) on the
 * shipped class with its own slot SAB, 2048 slots like Predator.
 *
 * The Predator fixture caught all 2048 slots busy: every play() scanned every
 * slot and dropped the sound. Cases: 0, 50, 90 and 100 % occupancy. Between
 * calls the "worklet" frees the slot just claimed so occupancy stays put.
 *
 *   node tests/bench/audioSlotMicrobench.mjs
 *   node tests/bench/audioSlotMicrobench.mjs --output out.json
 */
import { SoundManager } from '../../src/core/soundManager.js';
import { isCli, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

// Shipped claim. `channellist` keeps a per-channel slot list and the two quietest
// voices so a full channel does not walk every other channel's slots.
const originalWriteSlot = SoundManager._writeSlot.bind(SoundManager);

/** A claim for a play of (volume, pitch, pan): _writeSlot reads them from SoundManager._playArgs, which play() fills (E-542). */
function writeSlot(audioId, volume, pitch, pan, loop, channel = 0) {
  const f = SoundManager._playArgs;
  f[0] = volume;
  f[1] = pitch;
  f[2] = pan;
  return SoundManager._writeSlot(audioId, loop, channel);
}
let channelListOn = false;
let channelLists = null;
let channelVoiceCount = null;
let quietSlot = null;
let quietVol = null;
let secondSlot = null;
let secondVol = null;
let listPos = null;

function resetChannelLists() {
  const chI = SoundManager._channelI32;
  channelLists = new Array(SoundManager.MAX_CHANNELS);
  channelVoiceCount = new Int32Array(SoundManager.MAX_CHANNELS);
  quietSlot = new Int32Array(SoundManager.MAX_CHANNELS);
  secondSlot = new Int32Array(SoundManager.MAX_CHANNELS);
  quietVol = new Float64Array(SoundManager.MAX_CHANNELS);
  secondVol = new Float64Array(SoundManager.MAX_CHANNELS);
  for (let channel = 0; channel < SoundManager.MAX_CHANNELS; channel++) {
    const maxV = chI[SoundManager.CHANNEL_HEADER + channel * SoundManager.CHANNEL_STRIDE + 2] >> 8;
    channelLists[channel] = new Int32Array(maxV > 0 ? maxV : 1);
    quietSlot[channel] = -1;
    secondSlot[channel] = -1;
    quietVol[channel] = Infinity;
    secondVol[channel] = Infinity;
  }
  listPos = new Int32Array(SoundManager._maxSlots);
  listPos.fill(-1);
}

function noteFreed(slot) {
  const i32 = SoundManager._i32;
  const H = SoundManager.HEADER_SIZE;
  const S = SoundManager.SLOT_SIZE;
  const b = H + slot * S;
  const channel = i32[b + 7] & 0xff;
  Atomics.store(i32, b, SoundManager.STATE_FREE);
  const idx = listPos[slot];
  if (idx < 0) return;
  const list = channelLists[channel];
  const last = channelVoiceCount[channel] - 1;
  const moved = list[last];
  list[idx] = moved;
  if (moved !== slot) {
    listPos[moved] = idx;
    const mb = H + moved * S;
    i32[mb + 7] = (i32[mb + 7] & 0xff) | (idx << 8);
  }
  listPos[slot] = -1;
  channelVoiceCount[channel] = last;
  if (quietSlot[channel] === slot) {
    quietSlot[channel] = secondSlot[channel];
    quietVol[channel] = secondSlot[channel] >= 0 ? secondVol[channel] : Infinity;
    secondSlot[channel] = -1;
    secondVol[channel] = Infinity;
  } else if (secondSlot[channel] === slot) {
    secondSlot[channel] = -1;
    secondVol[channel] = Infinity;
  }
}

function publishQuiet(channel) {
  const list = channelLists[channel];
  const n = channelVoiceCount[channel];
  const f32 = SoundManager._f32;
  const H = SoundManager.HEADER_SIZE;
  const S = SoundManager.SLOT_SIZE;
  let qS = -1;
  let qV = Infinity;
  let sS = -1;
  let sV = Infinity;
  for (let i = 0; i < n; i++) {
    const slot = list[i];
    const vol = f32[H + slot * S + 4];
    if (qS < 0 || vol < qV || (vol === qV && slot < qS)) {
      sS = qS;
      sV = qV;
      qS = slot;
      qV = vol;
    } else if (vol < sV || (vol === sV && (sS < 0 || slot < sS))) {
      sS = slot;
      sV = vol;
    }
  }
  quietSlot[channel] = qS;
  quietVol[channel] = qV;
  secondSlot[channel] = sS;
  secondVol[channel] = sV;
}

function rememberVoice(channel, slot, volume) {
  if (quietSlot[channel] < 0) {
    if (channelVoiceCount[channel] === 1) {
      quietSlot[channel] = slot;
      quietVol[channel] = volume;
    }
    return;
  }
  const qS = quietSlot[channel];
  const qV = quietVol[channel];
  if (volume < qV || (volume === qV && slot < qS)) {
    secondSlot[channel] = qS;
    secondVol[channel] = qV;
    quietSlot[channel] = slot;
    quietVol[channel] = volume;
    return;
  }
  // A new voice is the second-quietest only when it is the other voice on the
  // channel, or when it beats a second we already measured. Guessing it after the
  // second was cleared skips quieter voices still on the channel.
  if (channelVoiceCount[channel] === 2) {
    secondSlot[channel] = slot;
    secondVol[channel] = volume;
    return;
  }
  const sS = secondSlot[channel];
  if (sS < 0) return;
  const sV = secondVol[channel];
  if (volume < sV || (volume === sV && slot < sS)) {
    secondSlot[channel] = slot;
    secondVol[channel] = volume;
  }
}

function retuneStolen(channel, slot, volume) {
  const sS = secondSlot[channel];
  const sV = secondVol[channel];
  if (sS >= 0 && volume < sV) {
    quietSlot[channel] = slot;
    quietVol[channel] = volume;
    return;
  }
  if (sS >= 0) {
    quietSlot[channel] = sS;
    quietVol[channel] = sV;
  } else {
    quietSlot[channel] = -1;
    quietVol[channel] = Infinity;
  }
  secondSlot[channel] = -1;
  secondVol[channel] = Infinity;
}

function writeSlotChannelList(audioId, loop, channelIndex = 0) {
  const volume = SoundManager._playArgs[0];
  const i32 = SoundManager._i32;
  const f32 = SoundManager._f32;
  if (!i32 || !f32) return -1;
  const chI = SoundManager._channelI32;
  if (!chI) return originalWriteSlot(audioId, loop, channelIndex);

  const H = SoundManager.HEADER_SIZE;
  const S = SoundManager.SLOT_SIZE;
  const max = SoundManager._maxSlots;
  const FREE = SoundManager.STATE_FREE;
  const PLAYING = SoundManager.STATE_PLAYING;
  const channel = channelIndex | 0;
  let maxV = chI[SoundManager.CHANNEL_HEADER + channel * SoundManager.CHANNEL_STRIDE + 2] >> 8;
  if (maxV < 1) maxV = SoundManager.maxVoicesPerChannel;

  const claim = (slot, from) => {
    const b = H + slot * S;
    if (Atomics.compareExchange(i32, b, from, SoundManager.STATE_CLAIMING) !== from) return -1;
    SoundManager._fillSlot(b, audioId, loop, channel);
    const stored = f32[b + 4];
    if (from === FREE) {
      const idx = channelVoiceCount[channel];
      channelLists[channel][idx] = slot;
      listPos[slot] = idx;
      channelVoiceCount[channel] = idx + 1;
      i32[b + 7] = channel | (idx << 8);
      rememberVoice(channel, slot, stored);
    } else {
      const idx = listPos[slot];
      if (idx >= 0) i32[b + 7] = channel | (idx << 8);
      retuneStolen(channel, slot, stored);
    }
    SoundManager._raiseHighWater(slot);
    return slot;
  };

  if (channelVoiceCount[channel] >= maxV) {
    if (quietSlot[channel] < 0 || (volume > quietVol[channel] && secondSlot[channel] < 0)) publishQuiet(channel);
    if (!(volume > quietVol[channel])) {
      Atomics.add(i32, SoundManager.HEADER_DROPPED, 1);
      return -1;
    }
    const got = claim(quietSlot[channel], PLAYING);
    if (got >= 0) return got;
    publishQuiet(channel);
    if (!(volume > quietVol[channel])) {
      Atomics.add(i32, SoundManager.HEADER_DROPPED, 1);
      return -1;
    }
    const again = claim(quietSlot[channel], PLAYING);
    if (again >= 0) return again;
    Atomics.add(i32, SoundManager.HEADER_DROPPED, 1);
    return -1;
  }

  let hw = Atomics.load(chI, 5);
  if (hw < 0) hw = 0;
  if (hw > max) hw = max;
  const scan = hw < max ? hw : max;
  let free = -1;
  for (let s = 0; s < scan; s++) {
    if (Atomics.load(i32, H + s * S) === FREE) {
      free = s;
      break;
    }
  }
  if (free >= 0) {
    const got = claim(free, FREE);
    if (got >= 0) return got;
  } else if (hw < max) {
    const got = claim(hw, FREE);
    if (got >= 0) return got;
  }
  if (quietSlot[channel] < 0) publishQuiet(channel);
  if (quietSlot[channel] >= 0 && volume > quietVol[channel]) {
    const got = claim(quietSlot[channel], PLAYING);
    if (got >= 0) return got;
  }
  Atomics.add(i32, SoundManager.HEADER_DROPPED, 1);
  return -1;
}

const VARIANTS = {
  base: () => {
    channelListOn = false;
    SoundManager._writeSlot = originalWriteSlot;
  },
  channellist: () => {
    channelListOn = true;
    SoundManager._writeSlot = writeSlotChannelList;
  },
};

/**
 * Contention: `threads` worker_threads (the 3 logic workers) call _writeSlot
 * on one saturated SAB at once. Returns total calls per second.
 * go[0] starts them; go[1] counts the contenders past their warm-up, and the timer starts when all of them are
 * (N-293: a fixed 300 ms wait timed the start-up of workers not ready yet on a slow disk, R-1481).
 */
async function contended(variant, maxSlots, threads, callsPerThread) {
  const { Worker } = await import('node:worker_threads');
  const sab = new SharedArrayBuffer((SoundManager.HEADER_SIZE + maxSlots * SoundManager.SLOT_SIZE) * 4);
  const i32 = new Int32Array(sab);
  for (let s = 0; s < maxSlots; s++) i32[SoundManager.HEADER_SIZE + s * SoundManager.SLOT_SIZE] = SoundManager.STATE_PLAYING;
  const go = new Int32Array(new SharedArrayBuffer(8));
  const workers = [];
  const done = [];
  for (let t = 0; t < threads; t++) {
    const w = new Worker(new URL(import.meta.url), {
      workerData: { role: 'contender', variant, sab, maxSlots, calls: callsPerThread, go: go.buffer },
    });
    workers.push(w);
    done.push(new Promise((res, rej) => {
      w.once('message', res);
      w.once('error', rej);
    }));
  }
  const readyBy = performance.now() + 60000;
  while (Atomics.load(go, 1) < threads) {
    if (performance.now() > readyBy) throw new Error(`audioSlotMicrobench: ${Atomics.load(go, 1)} of ${threads} contenders ready after 60 s`);
    await new Promise((r) => setTimeout(r, 1));
  }
  const t0 = performance.now();
  Atomics.store(go, 0, 1);
  Atomics.notify(go, 0);
  await Promise.all(done);
  const ms = performance.now() - t0;
  for (const w of workers) await w.terminate();
  return { ms, opsPerSec: ((threads * callsPerThread) / ms) * 1000, iterations: threads * callsPerThread, threads };
}

async function contenderMain(data) {
  const { parentPort } = await import('node:worker_threads');
  VARIANTS[data.variant]();
  SoundManager.initializeSlotSAB({ sab: data.sab, maxSlots: data.maxSlots });
  const go = new Int32Array(data.go);
  for (let i = 0; i < 200; i++) writeSlot(7, 0.5, 1, 0, false);
  Atomics.add(go, 1, 1);
  Atomics.wait(go, 0, 0);
  for (let i = 0; i < data.calls; i++) writeSlot(7, 0.5, 1, 0, false);
  parentPort.postMessage('done');
}

function setupSlots(maxSlots, occupancy, seed) {
  const sab = new SharedArrayBuffer((SoundManager.HEADER_SIZE + maxSlots * SoundManager.SLOT_SIZE) * 4);
  SoundManager.initializeSlotSAB({ sab, maxSlots });
  const i32 = SoundManager._i32;
  const rng = mulberry32(seed);
  const busy = Math.round(maxSlots * occupancy);
  const order = Array.from({ length: maxSlots }, (_, i) => i);
  for (let i = maxSlots - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let k = 0; k < busy; k++) {
    Atomics.store(i32, SoundManager.HEADER_SIZE + order[k] * SoundManager.SLOT_SIZE, SoundManager.STATE_PLAYING);
  }
  return i32;
}

function releaseSlot(slot) {
  if (channelListOn) noteFreed(slot);
  else Atomics.store(SoundManager._i32, SoundManager.HEADER_SIZE + slot * SoundManager.SLOT_SIZE, SoundManager.STATE_FREE);
}

const STORM_CAPS = [128, 256, 128, 64];
const STORM_VOLS = [0.35, 0.5, 0.65, 0.8];
const STORM_CHANNELS = [1, 2, 3];
const _volBits = new Float32Array(1);
const _volU32 = new Uint32Array(_volBits.buffer);

function hashMix(h, x) {
  return Math.imul(h ^ (x >>> 0), 16777619) >>> 0;
}

function setupStorm() {
  const maxSlots = 2048;
  const sab = new SharedArrayBuffer((SoundManager.HEADER_SIZE + maxSlots * SoundManager.SLOT_SIZE) * 4);
  SoundManager.initializeSlotSAB({ sab, maxSlots });
  SoundManager._f32[SoundManager.HEADER_MIX_GAIN] = 1;
  SoundManager._f32[SoundManager.HEADER_MASTER_VOL] = 1;
  SoundManager.configureChannels({
    loops: { volume: 1, pan: 0, maxVoices: STORM_CAPS[0] },
    sfx: { volume: 1, pan: 0, maxVoices: STORM_CAPS[1] },
    hits: { volume: 1, pan: 0, maxVoices: STORM_CAPS[2] },
    voice: { volume: 1, pan: 0, maxVoices: STORM_CAPS[3] },
  });
  if (channelListOn) resetChannelLists();
  for (let channel = 0; channel < STORM_CAPS.length; channel++) {
    for (let i = 0; i < STORM_CAPS[channel]; i++) {
      const slot = writeSlot(i + 1, STORM_VOLS[i & 3], 1, 0, 0, channel);
      if (slot < 0) throw new Error(`storm fill failed channel ${channel} at ${i}`);
    }
  }
}

function lowestPlaying(channel) {
  const i32 = SoundManager._i32;
  const H = SoundManager.HEADER_SIZE;
  const S = SoundManager.SLOT_SIZE;
  const max = SoundManager._maxSlots;
  for (let s = 0; s < max; s++) {
    const b = H + s * S;
    if (Atomics.load(i32, b) === SoundManager.STATE_PLAYING && (i32[b + 7] & 0xff) === channel) return s;
  }
  return -1;
}

function stormSignature(drops) {
  const i32 = SoundManager._i32;
  const f32 = SoundManager._f32;
  const H = SoundManager.HEADER_SIZE;
  const S = SoundManager.SLOT_SIZE;
  const max = SoundManager._maxSlots;
  const rows = [[], [], [], []];
  for (let s = 0; s < max; s++) {
    const b = H + s * S;
    if (Atomics.load(i32, b) !== SoundManager.STATE_PLAYING) continue;
    const channel = i32[b + 7] & 0xff;
    if (channel > 3) continue;
    _volBits[0] = f32[b + 4];
    rows[channel].push((i32[b + 1] * 1315423911) ^ _volU32[0]);
  }
  let h = drops >>> 0;
  for (let channel = 0; channel < 4; channel++) {
    rows[channel].sort((a, b) => a - b);
    h = hashMix(h, rows[channel].length);
    for (let i = 0; i < rows[channel].length; i++) h = hashMix(h, rows[channel][i]);
  }
  return h;
}

function stormScript() {
  const trace = [];
  let drops = 0;
  for (let n = 0; n < 240; n++) {
    const channel = STORM_CHANNELS[n % 3];
    const vol = STORM_VOLS[n & 3];
    const slot = writeSlot(1000 + n, vol, 1, 0, 0, channel);
    if (slot < 0) drops++;
    let freed = -1;
    if ((n & 7) === 7) {
      const victim = lowestPlaying(STORM_CHANNELS[(n >> 3) % 3]);
      if (victim >= 0) {
        freed = victim;
        releaseSlot(victim);
      }
    }
    if (process.env.STORM_TRACE) trace.push([n, channel, slot, freed]);
  }
  return {
    hash: stormSignature(drops + Atomics.load(SoundManager._i32, SoundManager.HEADER_DROPPED)),
    drops,
    counter: Atomics.load(SoundManager._i32, SoundManager.HEADER_DROPPED),
    trace,
  };
}

function stormHot() {
  for (let i = 0; i < 8; i++) {
    writeSlot(7, STORM_VOLS[i & 3], 1, 0, 0, STORM_CHANNELS[i % 3]);
  }
  const victim = lowestPlaying(STORM_CHANNELS[0]);
  if (victim >= 0) releaseSlot(victim);
}

async function main() {
  const args = parseArgs();
  const variant = String(args.variant || 'base');
  if (!VARIANTS[variant]) throw new Error(`unknown variant ${variant}`);
  VARIANTS[variant]();
  const maxSlots = Number(args.slots ?? 2048);
  const seed = 0xa0d10;
  const cases = {};
  const regimes = {};
  let checksum = 0;
  if (!process.env.STORM_TRACE) {
  for (const occ of [0, 0.5, 0.9, 1]) {
    const i32 = setupSlots(maxSlots, occ, seed);
    const H = SoundManager.HEADER_SIZE;
    const S = SoundManager.SLOT_SIZE;
    let claimed = 0;
    let dropped = 0;
    const call = () => {
      const s = writeSlot(7, 0.5, 1, 0, false);
      if (s >= 0) {
        claimed++;
        Atomics.store(i32, H + s * S, SoundManager.STATE_FREE);
      } else dropped++;
    };
    for (let i = 0; i < 2000; i++) call();
    // Occupancy is unchanged by the loop (each claim is freed), so the outcome
    // per call is fixed: claim when a slot is free, drop when none is.
    regimes[`occ${Math.round(occ * 100)}`] = { claimed, dropped };
    checksum = (checksum * 31 + claimed * 7 + dropped) >>> 0;
    const name = `occ${Math.round(occ * 100)}`;
    cases[name] = timeIt(`_writeSlot ${variant} ${name} (${maxSlots} slots)`, (iters) => {
      for (let i = 0; i < iters; i++) call();
    }, { iterations: 2000 });
  }
  }
  setupStorm();
  const storm = stormScript();
  const stormHash = storm.hash;
  checksum = (checksum * 31 + stormHash) >>> 0;
  regimes.storm = { checksum: stormHash, drops: storm.drops, counter: storm.counter };
  if (process.env.STORM_TRACE) {
    const fs = await import('node:fs');
    fs.writeFileSync(`tests/results/audio-kernels/storm-trace-${variant}.json`, JSON.stringify(storm.trace));
    console.log('drops', storm.drops, 'counter', storm.counter, 'hash', stormHash);
    return;
  }
  cases.storm = timeIt(`_writeSlot ${variant} storm`, (iters) => {
    for (let i = 0; i < iters; i++) stormHot();
  }, { iterations: 400 });
  // Predator regime: saturated slots, 3 logic workers claiming at once.
  const reps = [];
  for (let r = 0; r < 5; r++) reps.push(await contended(variant, maxSlots, 3, 400));
  reps.sort((a, b) => a.opsPerSec - b.opsPerSec);
  cases.occ100x3 = reps[2];
  console.log(`_writeSlot ${variant} occ100x3: ${Math.round(cases.occ100x3.opsPerSec)} calls/s (3 threads)`);
  const report = {
    feature: 'audio-slot-claim',
    functions: ['SoundManager._writeSlot'],
    variant,
    n: maxSlots,
    seed,
    regimes,
    checksum,
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  else console.log(JSON.stringify(regimes));
}

const { isMainThread, workerData } = await import('node:worker_threads');
if (!isMainThread && workerData?.role === 'contender') await contenderMain(workerData);
else if (isCli(import.meta.url)) await main();
