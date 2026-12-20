import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SoundManager } from '../../src/core/soundManager.js';
import { Camera } from '../../src/core/camera.js';

// AU-5, living voices: the mixer works out a voice's volume and pan from the ear every block (AU-4's curve, the
// host's twin), follows an entity, fades a stop, and an old voice does nothing.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RATE = 48000;
const BLOCK = 128;
const W = 1280;
const H = 720;

/** The worklet's class, and its voiceGain (exposed for the parity test). */
function loadMixer() {
  const src = fs.readFileSync(path.join(repoRoot, 'src', 'workers', 'audioMixerProcessor.js'), 'utf8');
  const saved = { r: globalThis.registerProcessor, p: globalThis.AudioWorkletProcessor };
  let cls = null;
  let voiceGain = null;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = { onmessage: null, postMessage() {} };
    }
  };
  globalThis.registerProcessor = (_n, c) => {
    cls = c;
  };
  try {
    voiceGain = new Function(`${src}\n;return voiceGain;`)();
  } finally {
    globalThis.registerProcessor = saved.r;
    globalThis.AudioWorkletProcessor = saved.p;
  }
  return { Mixer: cls, voiceGain };
}

const { Mixer, voiceGain } = loadMixer();

function bootCamera(rot = 0, zoom = 1) {
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(Infinity, Infinity);
  data[0] = zoom;
  data[5] = zoom;
  data[1] = 1000 - W / (2 * zoom);
  data[2] = 500 - H / (2 * zoom);
  Camera.setAngle(rot);
  globalThis.Camera = Camera;
}

/**
 * A camera word written as the camera's own writes are, under its lock, so every reader's view of the camera sees it
 * (the screen helpers and the ear cache the view on the lock's count), without a setter's clamp or centre-keeping.
 */
function writeCameraWord(index, value) {
  Camera._followWriteBegin();
  Camera._data[index] = value;
  Camera._followWriteEnd();
}

/** SoundManager with voices, one channel, and a mixer on its buffers; `tone` (asset 'tone') is a constant 0.5. */
function boot(slots = 8) {
  globalThis.sampleRate = RATE;
  SoundManager.setEnabled(true);
  SoundManager._muted = false;
  SoundManager._nameToId.clear();
  SoundManager._idToName.length = 0;
  SoundManager._clearAssets();
  SoundManager._makeSlotSab(slots);
  SoundManager.setMixGain(1);
  SoundManager.setMasterVolume(1);
  SoundManager.configureChannels({ sfx: { volume: 1, pan: 0, maxVoices: slots } });
  SoundManager._ensureLevelsSab();
  const id = SoundManager._assignId('tone');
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
  send({ type: 'load', id, channels: [new Float32Array(RATE).fill(0.5)], length: RATE });
  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);
  const run = () => {
    mixer.process([], [[L, R]]);
    return { L, R };
  };
  return { id, mixer, send, run, channel: SoundManager._resolveChannel('sfx') };
}

/** A play of the tone through the path play() takes, at a place (x, y; NaN: none) and with a loop or not. */
function playTone(id, channel, { x = Number.NaN, y = Number.NaN, z = Number.NaN, volume = 1, loop = 1, radius = 3000 } = {}) {
  const f = SoundManager._playArgs;
  f[3] = volume;
  f[4] = 1;
  f[5] = 1;
  f[6] = x;
  f[7] = y;
  f[9] = z;
  f[11] = radius;
  const voice = SoundManager._playAssetIn(id, loop, channel, -1);
  // The play starts at once (no spread), so the block's first frame is heard.
  if (voice >= 0) SoundManager._f64[cursorWord(voice)] = 0;
  return voice;
}

/** Where a voice's cursor is in SoundManager._f64: its slot's words +8 and +9 (SLOT_CURSOR). */
function cursorWord(voice) {
  return (SoundManager.HEADER_SIZE + (voice & 8191) * SoundManager.SLOT_SIZE + 8) >> 1;
}

test('AU-5: the mixer hears a voice from the ear with the host\'s curve (parity, any turn and zoom)', () => {
  for (const [rot, zoom] of [[0, 1], [Math.PI / 2, 1], [1, 0.5]]) {
    bootCamera(rot, zoom);
    try {
      boot();
      SoundManager._writeEar();
      const e = SoundManager._earBase;
      const f32 = SoundManager._f32;
      const v = SoundManager._voiceBase;
      const out = new Float32Array(1);
      const f = SoundManager._playArgs;
      for (const [x, y, z, r] of [[1000, 500, 0, 3000], [1300, 400, 40, 3000], [200, 900, 0, 1500], [1000, 2400, 0, 3000]]) {
        f[6] = x;
        f[7] = y;
        f[9] = z;
        f[11] = r;
        SoundManager._computeSpatial();
        f32[v + 2] = x;
        f32[v + 3] = y;
        f32[v + 4] = z;
        f32[v + 5] = r;
        const g = voiceGain(f32, v, e, out);
        assert.ok(Math.abs(g - f[8]) < 1e-5, `turn ${rot} zoom ${zoom} at ${x},${y}: mixer ${g}, host ${f[8]}`);
        assert.ok(Math.abs(out[0] - f[2]) < 1e-4, `pan at ${x},${y}: mixer ${out[0]}, host ${f[2]}`);
      }
    } finally {
      delete globalThis.Camera;
    }
  }
});

test('AU-5: a voice with a place follows the camera block by block, ramped', () => {
  bootCamera();
  try {
    const { id, channel, run } = boot();
    SoundManager._writeEar();
    const voice = playTone(id, channel, { x: 1000, y: 500 });
    assert.ok(voice >= 0);
    const near = run().L[BLOCK - 1];
    assert.ok(near > 0.3, `at the ear: ${near}`);
    // The camera moves 600 px away: half as loud, reached by the block's end, not at its start.
    writeCameraWord(1, Camera._data[1] + 600);
    SoundManager._writeEar();
    const { L } = run();
    assert.ok(Math.abs(L[0] - near) < 0.02, `the block starts where the last ended: ${L[0]} vs ${near}`);
    assert.ok(L[BLOCK - 1] < near * 0.75, `and ends quieter: ${L[BLOCK - 1]}`);
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-5: a stop fades and frees the slot; an old voice does nothing to the new play in its slot', () => {
  const { id, channel, run } = boot(1);
  const a = playTone(id, channel);
  const full = run().L[BLOCK - 1];
  assert.ok(full > 0.3);
  SoundManager.stopVoice(a);
  assert.equal(SoundManager.getActiveSlotCount(), 1, 'it fades first');
  const { L } = run();
  assert.ok(L[0] > full * 0.9 && L[BLOCK - 1] < full * 0.02, `the fade: ${L[0]} -> ${L[BLOCK - 1]}`);
  assert.equal(SoundManager.getActiveSlotCount(), 0);
  const b = playTone(id, channel);
  assert.notEqual(b, a, 'the same slot, another voice');
  SoundManager.stopVoice(a);
  SoundManager.setVoiceVolume(a, 0);
  run();
  assert.equal(SoundManager.getActiveSlotCount(), 1, 'the old voice stopped nothing');
});

test('AU-5: a loop out of earshot keeps its slot, silent and unmixed, and sounds when the camera comes', () => {
  bootCamera();
  try {
    const { id, channel, run } = boot();
    SoundManager._writeEar();
    assert.equal(playTone(id, channel, { x: 9000, y: 500, loop: 0 }), -1, 'a one-shot there is not played');
    const voice = playTone(id, channel, { x: 9000, y: 500 });
    assert.ok(voice >= 0, 'the loop keeps a slot');
    assert.ok(run().L.every((s) => s === 0));
    const cursor = SoundManager._f64[cursorWord(voice)];
    assert.equal(cursor, BLOCK, 'its place in the recording goes on');
    writeCameraWord(1, Camera._data[1] + 8000);
    SoundManager._writeEar();
    run();
    assert.ok(run().L[BLOCK - 1] > 0.3, 'heard once the camera is there');
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-5: a voice follows its entity, and when the entity despawns a loop fades out', () => {
  bootCamera();
  try {
    const { id, channel, run, send } = boot();
    SoundManager._writeEar();
    const x = new Float32Array(4).fill(1000);
    const y = new Float32Array(4).fill(500);
    const z = new Float32Array(4);
    const gen = new Uint16Array(4).fill(4);
    send({ type: 'entities', x, y, z, gen });
    const voice = playTone(id, channel, { x: 1000, y: 500 });
    SoundManager.follow(voice, 2);
    const v = SoundManager._voiceBase + (voice & 8191) * SoundManager.VOICE_STRIDE;
    SoundManager._i32[v + 8] = 4; // the generation the page's Messages would give (this test has none)
    x[2] = 1400;
    run();
    assert.equal(SoundManager._f32[v + 2], 1400, 'the mixer read the entity\'s x');
    const before = run().L[BLOCK - 1];
    x[2] = 1000;
    run();
    assert.ok(run().L[BLOCK - 1] > before, 'louder as it comes back to the ear');
    gen[2] = 8; // despawned
    run();
    assert.equal(SoundManager.getActiveSlotCount(), 0, 'the loop faded out');
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-5: setVoiceVolume and setVoicePitch change a playing voice', () => {
  const { id, channel, run } = boot();
  const voice = playTone(id, channel);
  const full = run().L[BLOCK - 1];
  SoundManager.setVoiceVolume(voice, 0.5);
  SoundManager.setVoicePitch(voice, 2);
  const { L } = run();
  assert.ok(Math.abs(L[BLOCK - 1] - full / 2) < 0.01, `half as loud: ${L[BLOCK - 1]} vs ${full}`);
  const cursor = SoundManager._f64[cursorWord(voice)];
  assert.equal(cursor, BLOCK + 2 * BLOCK, 'twice as fast');
});

test('AU-6: a paused channel fades out in about 10 ms, keeps its voices where they were, refuses plays, and fades back in', () => {
  const { id, channel, run } = boot();
  SoundManager.configureChannels({ sfx: { volume: 1, pan: 0, maxVoices: 8 }, ui: { volume: 1, pan: 0, maxVoices: 8 } });
  const sfx = SoundManager._resolveChannel('sfx');
  const voice = playTone(id, sfx);
  const full = run().L[BLOCK - 1];
  SoundManager.pauseAll({ except: ['ui'] });
  assert.equal(SoundManager.channel('sfx').paused, true);
  assert.equal(SoundManager.channel('ui').paused, false);
  assert.equal(playTone(id, sfx, { loop: 0 }), -1, 'no play on a paused channel');
  const first = run().L;
  assert.ok(first[BLOCK - 1] < full && first[BLOCK - 1] > 0, 'fading, not cut');
  for (let k = 0; k < 4; k++) run();
  const cursorAt = () => SoundManager._f64[cursorWord(voice)];
  const kept = cursorAt();
  assert.ok(run().L.every((v) => v === 0), 'silent once paused');
  assert.equal(cursorAt(), kept, 'its place kept');
  SoundManager.resumeAll();
  const back = run().L;
  assert.ok(back[0] < full * 0.5 && back[BLOCK - 1] > 0, 'fading back in');
  for (let k = 0; k < 4; k++) run();
  assert.ok(Math.abs(run().L[BLOCK - 1] - full) < 1e-3, 'full again');
  void channel;
});

/** The tone's high part: a 12 kHz sine at 0.5. Returns the block's peak after a few blocks. */
function sinePeak(run) {
  let peak = 0;
  for (let k = 0; k < 6; k++) {
    const { L } = run();
    if (k < 5) continue;
    for (const v of L) peak = Math.max(peak, Math.abs(v));
  }
  return peak;
}

test('AU-7: a channel\'s low-pass closes as the camera zooms out, and cutoffHz sets one at run time (the lower wins)', () => {
  bootCamera();
  try {
    const { run, send } = boot();
    SoundManager.configureChannels({ sfx: { volume: 1, pan: 0, maxVoices: 8, zoomedOutCutoffHz: 500 }, ui: { maxVoices: 8 } });
    const sine = new Float32Array(RATE);
    for (let i = 0; i < RATE; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * 12000 * i) / RATE);
    SoundManager._assignId('sine');
    const sineId = SoundManager._nameToId.get('sine');
    send({ type: 'load', id: sineId, channels: [sine], length: RATE });
    SoundManager._writeEar();
    const voice = playTone(sineId, SoundManager._resolveChannel('sfx'));
    const open = sinePeak(run);
    assert.ok(open > 0.3, `zoom 1: open (${open})`);
    writeCameraWord(0, 0.25);
    SoundManager._writeEar();
    const closed = sinePeak(run);
    assert.ok(closed < open * 0.05, `zoom 0.25: 12 kHz through a 500 Hz low-pass (${closed})`);
    writeCameraWord(0, 1);
    SoundManager._writeEar();
    SoundManager.channel('sfx').cutoffHz = 2000;
    assert.equal(SoundManager.channel('sfx').cutoffHz, 2000);
    const set = sinePeak(run);
    assert.ok(set < open * 0.1 && set > closed, `cutoffHz 2000 (${set})`);
    SoundManager.stopVoice(voice);
    assert.throws(() => SoundManager.configureChannels({ sfx: { zoomedOutCutoffHz: 5 } }), /zoomedOutCutoffHz/);
  } finally {
    delete globalThis.Camera;
  }
});

test('AU-8: a channel quieterUnder another goes down to its volume while that one is loud, and comes back over about a second', () => {
  const { id, run, send } = boot();
  SoundManager.configureChannels({
    sfx: { volume: 1, pan: 0, maxVoices: 8, compressor: false },
    music: { volume: 1, pan: 0, maxVoices: 8, compressor: false, quieterUnder: { channel: 'sfx', volume: 0.6 } },
  });
  send({ type: 'channels', channelCount: 2, maxVoices: [8, 8], voiceCap: SoundManager.voiceCap });
  SoundManager._writeEar(); // no camera: the ear is off, the room-making words are written all the same
  const music = SoundManager._resolveChannel('music');
  const sfx = SoundManager._resolveChannel('sfx');
  playTone(id, music, { volume: 0.2 });
  const blocks = (seconds) => Math.round((seconds * RATE) / BLOCK);
  let last = 0;
  for (let k = 0; k < blocks(0.1); k++) last = run().L[BLOCK - 1];
  const alone = last;
  const shot = playTone(id, sfx, { volume: 0.5 });
  for (let k = 0; k < blocks(0.5); k++) last = run().L[BLOCK - 1];
  assert.ok(Math.abs(last - (alone * 0.6 + 0.25 * Math.SQRT1_2)) < 0.01, `music at 60 % under the shots: ${last}`);
  SoundManager.stopVoice(shot);
  for (let k = 0; k < blocks(0.3); k++) last = run().L[BLOCK - 1];
  assert.ok(last < alone * 0.9, `still coming back after 0.3 s: ${last} vs ${alone}`);
  for (let k = 0; k < blocks(4); k++) last = run().L[BLOCK - 1];
  assert.ok(Math.abs(last - alone) < 1e-3, `back after the fight: ${last} vs ${alone}`);
  assert.throws(
    () => SoundManager.configureChannels({ a: { quieterUnder: { channel: 'nope', volume: 0.5 } } }),
    /quieterUnder/,
  );
});
