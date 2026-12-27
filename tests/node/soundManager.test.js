import test from 'node:test';
import assert from 'node:assert/strict';

import { SoundManager } from '../../src/core/soundManager.js';
import { SoundTable } from '../../src/core/soundTable.js';

/** The slot layer below the sound table (AU-2): one recording with the volume, pitch range, loop and channel given. */
function playAs(asset, volume, rateMin, rateMax, loop, x, y, channelName) {
  const f = SoundManager._playArgs;
  f[3] = volume;
  f[4] = rateMin;
  f[5] = rateMax;
  f[6] = x;
  f[7] = y;
  const channel = SoundManager._resolveChannel(channelName);
  if (channel < 0) return -1;
  return SoundManager._playAssetIn(SoundManager._nameToId.get(asset), loop ? 1 : 0, channel);
}

/** Where slot's cursor is in SoundManager._f64: the slot's words +8 and +9 (SLOT_CURSOR). */
function cursorWord(slot) {
  return (SoundManager.HEADER_SIZE + slot * SoundManager.SLOT_SIZE + 8) >> 1;
}

function boot({ slots = 8, channels } = {}) {
  SoundManager.setEnabled(true);
  SoundManager._nameToId.clear();
  SoundManager._idToName.length = 0;
  SoundManager._clearAssets();
  SoundManager._muted = false;
  SoundManager._savedMasterVolume = 1;
  delete globalThis.Camera;
  const sab = new SharedArrayBuffer((SoundManager.HEADER_SIZE + slots * SoundManager.SLOT_SIZE) * 4);
  SoundManager.initializeSlotSAB({ sab, maxSlots: slots });
  SoundManager._f32[SoundManager.HEADER_MIX_GAIN] = 1;
  SoundManager._f32[SoundManager.HEADER_MASTER_VOL] = 1;
  SoundManager.configureChannels(channels || {
    sfx: { volume: 1, pan: 0, maxVoices: slots },
  });
  SoundManager._ensureLevelsSab();
  SoundManager._levelsI32.fill(0);
  SoundManager._levelsReadIndex = -1;
  SoundManager._assignId('hit');
  SoundManager._assignId('quiet');
  SoundManager._assignId('loud');
  SoundManager._assignId('soft');
  SoundTable.clear();
}

/** Declare sounds as a scene's static audios does, without decoding (a worker's side of loadManifest). */
async function declare(audios) {
  const isWorker = SoundManager._isWorkerContext;
  SoundManager._isWorkerContext = () => true;
  try {
    await SoundManager.loadManifest(audios);
  } finally {
    SoundManager._isWorkerContext = isWorker;
  }
}

test('play, stop, stopVoice, and stopAll own the slot table', { concurrency: false }, () => {
  boot();
  const slot = playAs('hit', 0.5, 1, 1, 1, Number.NaN, Number.NaN, 'sfx');
  assert.equal(slot, 0);
  assert.equal(SoundManager.getActiveSlotCount(), 1);
  const voices = SoundManager.readPlayingVoices([]);
  assert.equal(voices.length, 1);
  assert.equal(voices[0].name, 'hit');
  assert.equal(voices[0].loop, 1);
  assert.equal(voices[0].cursor, 0);
  // N-659: the cursor is the slot's Float64 (words +8 and +9): a place past 2^22 reads back to the sample's fraction.
  SoundManager._f64[cursorWord(slot)] = 2 ** 22 + 0.3;
  assert.equal(SoundManager.readPlayingVoices([])[0].cursor, 2 ** 22 + 0.3);
  assert.equal(voices[0].channelName, 'sfx');
  assert.equal(voices[0].channel, 0);
  assert.ok(Math.abs(voices[0].volume - 0.5) < 1e-5);

  SoundManager.stopVoice(slot);
  assert.equal(SoundManager.getActiveSlotCount(), 0);

  playAs('hit', 1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  playAs('quiet', 1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  SoundManager.stop('hit');
  const left = SoundManager.readPlayingVoices([]);
  assert.equal(left.length, 1);
  assert.equal(left[0].name, 'quiet');

  playAs('loud', 1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  SoundManager.stopAll();
  assert.equal(SoundManager.getActiveSlotCount(), 0);
});

test('channel volume, pan, mute, master, and mix gain write the shared buffers', { concurrency: false }, () => {
  boot();
  const channel = SoundManager.channel('sfx');
  channel.volume = 0.4;
  channel.pan = -0.5;
  assert.ok(Math.abs(channel.volume - 0.4) < 1e-6);
  assert.ok(Math.abs(channel.pan + 0.5) < 1e-6);
  channel.muted = true;
  assert.equal(channel.muted, true);
  channel.muted = false;
  assert.equal(channel.muted, false);

  SoundManager.setMixGain(0.25);
  assert.equal(SoundManager.getMixGain(), 0.25);
  SoundManager.setMasterVolume(0.8);
  assert.equal(SoundManager.getMasterVolume(), 0.8);
  SoundManager.setMuted(true);
  assert.equal(SoundManager.isMuted(), true);
  assert.equal(SoundManager._f32[SoundManager.HEADER_MASTER_VOL], 0);
  SoundManager.setMuted(false);
  assert.ok(Math.abs(SoundManager._f32[SoundManager.HEADER_MASTER_VOL] - 0.8) < 1e-6);
});

test('a channel at its cap still accepts a play after those slots were freed', { concurrency: false }, () => {
  boot({
    slots: 2,
    channels: { sfx: { volume: 1, pan: 0, maxVoices: 1 } },
  });
  const held = playAs('loud', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(held, 0);
  assert.equal(audioThreadRelease(held), SoundManager.STATE_PLAYING);
  const next = playAs('soft', 0.1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(next, 0);
  assert.equal(SoundManager.getActiveSlotCount(), 1);
  const voices = SoundManager.readPlayingVoices([]);
  assert.equal(voices.length, 1);
  assert.equal(voices[0].name, 'soft');
});

test('a full channel drops a quieter voice and counts it', { concurrency: false }, () => {
  boot({
    slots: 4,
    channels: { sfx: { volume: 1, pan: 0, maxVoices: 1 } },
  });
  const quiet = playAs('quiet', 0.2, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(quiet, 0);
  const loud = playAs('loud', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(loud, 0);
  assert.equal(SoundManager.getActiveSlotCount(), 1);
  const replaced = SoundManager.readPlayingVoices([]);
  assert.equal(replaced[0].name, 'loud');
  const dropped = playAs('soft', 0.1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(dropped, -1);
  assert.equal(Atomics.load(SoundManager._i32, SoundManager.HEADER_DROPPED), 1);
  assert.equal(SoundManager.getActiveSlotCount(), 1);
});

// The audio thread frees a voice with a CAS 1 -> 0 and never touches the channels' voice lists
// (audioMixerProcessor.js releaseVoice). The old channel keeps the slot in its list until
// its next play. If another channel re-claims that slot first, the old entry must not be
// read as a live voice of the old channel. A won CAS also bumps the release counter, which
// tells the host its lists may hold dead entries (E-46).
function audioThreadRelease(slot) {
  const b = SoundManager.HEADER_SIZE + slot * SoundManager.SLOT_SIZE;
  const was = Atomics.compareExchange(SoundManager._i32, b, SoundManager.STATE_PLAYING, SoundManager.STATE_FREE);
  if (was === SoundManager.STATE_PLAYING) Atomics.add(SoundManager._channelI32, SoundManager.CHANNEL_RELEASED, 1);
  return was;
}

function twoChannels() {
  boot({
    slots: 4,
    channels: {
      ui: { volume: 1, pan: 0, maxVoices: 1 },
      sfx: { volume: 1, pan: 0, maxVoices: 4 },
    },
  });
}

test('a slot freed by the audio thread and re-claimed by another channel is not counted by its old channel', { concurrency: false }, () => {
  twoChannels();
  const click = playAs('hit', 0.5, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  assert.equal(click, 0);
  assert.equal(audioThreadRelease(click), SoundManager.STATE_PLAYING);
  const boom = playAs('loud', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(boom, 0, 'sfx takes the lowest free slot, the one ui used to hold');

  const next = playAs('quiet', 0.1, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  assert.notEqual(next, -1, 'ui holds no voice, so a quiet click must not be dropped');
  assert.equal(Atomics.load(SoundManager._i32, SoundManager.HEADER_DROPPED), 0);
  const names = SoundManager.readPlayingVoices([]).map((v) => `${v.name}:${v.channelName}`).sort();
  assert.deepEqual(names, ['loud:sfx', 'quiet:ui']);
});

test('a channel never steals a voice that another channel re-claimed', { concurrency: false }, () => {
  twoChannels();
  const click = playAs('hit', 0.2, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  audioThreadRelease(click);
  const boom = playAs('loud', 0.3, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(boom, 0);

  // Louder than the stale cached quietest ui voice (0.2): the old code stole slot 0.
  const louder = playAs('soft', 0.8, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  assert.notEqual(louder, boom, 'the sfx voice on slot 0 must survive');
  const voices = SoundManager.readPlayingVoices([]);
  const onSlot0 = voices.find((v) => v.slot === 0);
  assert.ok(onSlot0, 'slot 0 is still playing');
  assert.equal(onSlot0.name, 'loud');
  assert.equal(onSlot0.channelName, 'sfx');
  assert.equal(voices.length, 2);
});

test('a steal that loses the race to another channel hands the slot back untouched', { concurrency: false }, () => {
  twoChannels();
  const H = SoundManager.HEADER_SIZE;
  const i32 = SoundManager._i32;
  const quiet = playAs('quiet', 0.2, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  assert.equal(quiet, 0);
  const sfxChannel = SoundManager._channelNameToIndex.get('sfx');
  const hitId = SoundManager._nameToId.get('hit');

  // ui is full, so a louder ui play steals its cached quietest voice (slot 0). Right at
  // that CAS, the audio thread frees slot 0 and an sfx play re-claims it: PLAYING again.
  const realCas = Atomics.compareExchange;
  let raced = false;
  Atomics.compareExchange = function (ta, index, expected, replacement) {
    if (!raced && ta === i32 && index === H && expected === SoundManager.STATE_PLAYING && replacement === SoundManager.STATE_CLAIMING) {
      raced = true;
      realCas.call(Atomics, i32, H, SoundManager.STATE_PLAYING, SoundManager.STATE_FREE);
      i32[H + 1] = hitId;
      i32[H + 7] = sfxChannel;
      Atomics.store(i32, H, SoundManager.STATE_PLAYING);
    }
    return realCas.call(Atomics, ta, index, expected, replacement);
  };
  let got;
  try {
    got = playAs('loud', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'ui');
  } finally {
    Atomics.compareExchange = realCas;
  }
  assert.ok(raced, 'the interleaving ran');
  assert.equal(Atomics.load(i32, H), SoundManager.STATE_PLAYING, 'slot 0 is not left in CLAIMING');
  assert.equal(i32[H + 1], hitId, 'the sfx voice was not overwritten');
  assert.equal(i32[H + 7] & 0xff, sfxChannel);
  assert.equal(got, 1, 'ui lost its only voice, so it takes a free slot instead of dropping');
  assert.equal(Atomics.load(i32, SoundManager.HEADER_DROPPED), 0);
});

test('a channel that re-claims its own freed slot keeps one list entry for it', { concurrency: false }, () => {
  boot({ slots: 4, channels: { sfx: { volume: 1, pan: 0, maxVoices: 2 } } });
  const a = playAs('hit', 0.5, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  const b = playAs('quiet', 0.6, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.deepEqual([a, b], [0, 1]);
  audioThreadRelease(a);
  const c = playAs('loud', 0.7, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(c, 0);
  // The channel is now full with b and c; a quieter play drops, a louder one replaces b (0.6).
  assert.equal(playAs('soft', 0.1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx'), -1);
  const d = playAs('soft', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.equal(d, 1);
  const names = SoundManager.readPlayingVoices([]).map((v) => v.name).sort();
  assert.deepEqual(names, ['loud', 'soft']);
});

test('sampleOutputLevels reuses one object and clears the clip flag', { concurrency: false }, () => {
  boot();
  const i32 = SoundManager._levelsI32;
  const f32 = SoundManager._levelsF32;
  const ring = SoundManager.LEVEL_RING;
  const base = SoundManager.LEVEL_HEADER;
  f32[base] = 0.5;
  f32[base + ring] = 0.25;
  f32[base + ring * 2] = 0.04;
  Atomics.store(i32, 1, 1);
  Atomics.store(i32, 0, 1);
  const first = SoundManager.sampleOutputLevels();
  assert.equal(first.clip, true);
  assert.equal(first.count, 1);
  assert.ok(Math.abs(first.peakL - 0.5) < 1e-6);
  assert.ok(Math.abs(first.peakR - 0.25) < 1e-6);
  assert.ok(Math.abs(first.rms - 0.2) < 1e-5);
  const second = SoundManager.sampleOutputLevels();
  assert.equal(first, second);
  assert.equal(second.clip, false);
  assert.equal(second.count, 0);
});

test('getMetrics fills the object it is given', { concurrency: false }, () => {
  boot();
  const out = { activeSlots: -1 };
  assert.equal(SoundManager.getMetrics(out), out);
  assert.equal(out.activeSlots, 0);
  assert.equal(out.maxSlots, 8);
  assert.equal(out.state, 'closed');
});

test('an undeclared channel warns once after configure', { concurrency: false }, () => {
  boot();
  const warns = [];
  const orig = console.warn;
  console.warn = (msg) => warns.push(String(msg));
  try {
    SoundManager.channel('sfx');
    SoundManager.channel('missing');
    SoundManager.channel('missing');
  } finally {
    console.warn = orig;
  }
  assert.equal(warns.length, 1);
  assert.match(warns[0], /missing/);
});

test('N-733: a sound nobody declared is silent and says so once, with the name it looks like', { concurrency: false }, async () => {
  boot();
  await declare({ footstep: 'a.mp3', explosion: 'b.mp3' });
  SoundManager._soundWarned.clear();
  const warnings = [];
  const orig = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    for (let k = 0; k < 3; k++) assert.equal(SoundManager.play('fotstep'), -1);
    assert.deepEqual(warnings.splice(0), [
      '[SoundManager] play("fotstep"): static audios declares no such sound (did you mean "footstep"?)',
    ]);
    assert.equal(SoundManager.play('trumpet'), -1);
    assert.deepEqual(warnings.splice(0), ['[SoundManager] play("trumpet"): static audios declares no such sound']);
    // What getSoundId gives for a name that is not there, and a key that is undefined.
    assert.equal(SoundManager.play(SoundManager.getSoundId('fotstep')), -1);
    assert.equal(SoundManager.play(undefined), -1);
    assert.equal(warnings.splice(0).length, 2);

    assert.ok(SoundManager.play('footstep') >= 0, 'a declared one plays');
    SoundManager.unload('explosion');
    assert.equal(SoundManager.play('explosion'), -1, 'an unloaded one is silent');
    assert.deepEqual(warnings, [], 'and neither says a word');

    SoundTable.clear();
    assert.equal(SoundManager.play('explosion'), -1);
    assert.deepEqual(warnings, ['[SoundManager] play("explosion"): the scene declares no static audios, or they are still loading']);
  } finally {
    console.warn = orig;
    SoundManager._soundWarned.clear();
  }
});

test('a sound far outside the camera takes no slot', { concurrency: false }, () => {
  boot();
  globalThis.Camera = {
    _data: new Float32Array([1, 0, 0]),
    _drawnView: () => ({ zoom: 1, x: 0, y: 0, rotation: 0 }), // zoom 1, the view at 0, 0
    canvasWidth: 100,
    canvasHeight: 100,
    worldToScreenInPlace() {}, // screen = world
  };
  const slot = playAs('hit', 1, 1, 1, 0, 10000, 10000, 'sfx');
  assert.equal(slot, -1);
  assert.equal(SoundManager.getActiveSlotCount(), 0);
  delete globalThis.Camera;
});

test('E-46: a voice stopped from the host frees its place on a full channel', { concurrency: false }, () => {
  boot({
    slots: 4,
    channels: { sfx: { volume: 1, pan: 0, maxVoices: 2 } },
  });
  const a = playAs('loud', 0.9, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  const b = playAs('loud', 0.8, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.ok(a >= 0 && b >= 0);
  SoundManager.stopVoice(a);
  // The list still names the stopped slot. The stop bumped the release counter, so
  // the next play walks the list, finds the room and takes it instead of dropping.
  const quiet = playAs('quiet', 0.1, 1, 1, 0, Number.NaN, Number.NaN, 'sfx');
  assert.notEqual(quiet, -1, 'the channel has room for a quiet voice');
  assert.equal(Atomics.load(SoundManager._i32, SoundManager.HEADER_DROPPED), 0);
  assert.equal(SoundManager.getActiveSlotCount(), 2);
});

test('a mute outlives the scene: the next one starts muted, at its own volume once it is lifted', { concurrency: false }, () => {
  boot();
  SoundManager.setMuted(true);
  SoundManager._makeSlotSab(8);
  SoundManager._setLevels(0.5, 0.8);
  assert.equal(SoundManager.isMuted(), true);
  assert.equal(SoundManager._f32[SoundManager.HEADER_MASTER_VOL], 0);
  SoundManager.setMuted(false);
  assert.equal(SoundManager._f32[SoundManager.HEADER_MASTER_VOL], Math.fround(0.8));
  assert.equal(SoundManager._f32[SoundManager.HEADER_MIX_GAIN], 0.5);
});

test('AU-1: a pitch drawn between two rates leaves the game\'s rng() as it was, near the camera or out of earshot', { concurrency: false }, async () => {
  const { seededRandom } = await import('../../src/util/utils.js');
  boot();
  const before = globalThis.rng;
  globalThis.rng = seededRandom(42);
  const reference = seededRandom(42);
  try {
    const rates = new Set();
    for (let k = 0; k < 6; k++) {
      const slot = playAs('hit', 1, 0.5, 2, 0, Number.NaN, Number.NaN, 'sfx');
      const rate = SoundManager.readPlayingVoices([]).find((v) => v.slot === slot).pitch;
      assert.ok(rate >= 0.5 && rate <= 2, `rate ${rate}`);
      rates.add(rate);
      SoundManager.stopVoice(slot);
    }
    assert.ok(rates.size > 1, 'the pitch still varies');
    assert.equal(globalThis.rng(), reference(), 'the game draws what it would have drawn');
  } finally {
    globalThis.rng = before;
  }
});

test('AU-2: play(name, x, y) takes the channel, volume, pitch and loop the sound declared', { concurrency: false }, async () => {
  boot({ channels: { sfx: { volume: 1, pan: 0, maxVoices: 8 }, ui: { volume: 1, pan: 0, maxVoices: 8 } } });
  await declare({ click: { src: '/click.mp3', channel: 'ui', volume: 0.4, pitch: 1.5, loop: true }, plain: '/plain.mp3' });
  const slot = SoundManager.play('click');
  const voice = SoundManager.readPlayingVoices([]).find((v) => v.slot === slot);
  assert.equal(voice.name, 'click');
  assert.equal(voice.channelName, 'ui');
  assert.ok(Math.abs(voice.volume - 0.4) < 1e-6, String(voice.volume));
  assert.ok(Math.abs(voice.pitch - 1.5) < 1e-6, String(voice.pitch));
  assert.equal(voice.loop, 1);
  const plainSlot = SoundManager.play('plain');
  const plain = SoundManager.readPlayingVoices([]).find((v) => v.slot === plainSlot);
  assert.equal(plain.channelName, 'sfx');
  assert.equal(plain.volume, 1);
  assert.equal(SoundManager.play('nothing'), -1);
  assert.equal(SoundManager.play(SoundManager.getSoundId('plain')) >= 0, true, 'its index plays it too');
  SoundManager.stop('click');
  assert.equal(SoundManager.readPlayingVoices([]).some((v) => v.name === 'click'), false);
});

test('AU-2: a sound of several recordings never plays the same one twice in a row, and draws nothing from rng()', { concurrency: false }, async () => {
  const { seededRandom } = await import('../../src/util/utils.js');
  boot({ slots: 64, channels: { sfx: { volume: 1, pan: 0, maxVoices: 64 } } });
  await declare({ dolor: { src: ['/a.mp3', '/b.mp3', '/c.mp3'] } });
  const before = globalThis.rng;
  globalThis.rng = seededRandom(7);
  const reference = seededRandom(7);
  try {
    const seen = new Set();
    let last = '';
    for (let k = 0; k < 40; k++) {
      const slot = SoundManager.play('dolor');
      const name = SoundManager.readPlayingVoices([]).find((v) => v.slot === slot).name;
      assert.notEqual(name, last, `play ${k} repeated ${name}`);
      last = name;
      seen.add(name);
      SoundManager.stopVoice(slot);
    }
    assert.deepEqual([...seen].sort(), ['dolor#0', 'dolor#1', 'dolor#2']);
    assert.equal(globalThis.rng(), reference());
  } finally {
    globalThis.rng = before;
  }
  SoundManager.stop('dolor');
  SoundManager.unload('dolor');
  assert.equal(SoundManager.play('dolor'), -1, 'an unloaded sound plays no more');
});

test('AU-2: a key, a channel or a value that is not one throws when the scene loads, naming the sound', { concurrency: false }, async () => {
  boot();
  await assert.rejects(declare({ shot: { src: '/s.mp3', volumen: 1 } }), /audios\.shot has the key "volumen"/);
  await assert.rejects(declare({ shot: { src: '/s.mp3', channel: 'musica' } }), /audios\.shot plays on channel "musica"/);
  await assert.rejects(declare({ shot: { src: '/s.mp3', channel: 2 } }), /audios\.shot has channel 2: it takes the name of a channel/);
  await assert.rejects(declare({ shot: { src: [] } }), /audios\.shot needs src/);
  await assert.rejects(declare({ shot: { src: '/s.mp3', pitch: [2, 1] } }), /audios\.shot has pitch \[2, 1\]/);
  await assert.rejects(declare({ shot: { src: '/s.mp3', loop: 1 } }), /audios\.shot has loop/);
  await assert.rejects(declare(['/s.mp3']), /static audios is an object/);
});

test('AU-2: a worker gets the table at boot and plays the same sounds', { concurrency: false }, async () => {
  boot({ channels: { sfx: { volume: 1, pan: 0, maxVoices: 8 }, ui: { volume: 1, pan: 0, maxVoices: 8 } } });
  await declare({ click: { src: '/click.mp3', channel: 'ui', volume: 0.5 }, dolor: { src: ['/a.mp3', '/b.mp3'] } });
  const table = structuredClone(SoundManager._exportSoundTable());
  SoundTable.clear();
  SoundManager._nameToId.clear();
  SoundManager._importSoundTable(table);
  const clickSlot = SoundManager.play('click');
  const voice = SoundManager.readPlayingVoices([]).find((v) => v.slot === clickSlot);
  assert.equal(voice.channelName, 'ui');
  assert.equal(voice.volume, 0.5);
  assert.ok(SoundManager.play('dolor') >= 0);
});

test('AU-3: a sound plays at most once in its minimum time, on the mixer clock, unless the new play is 1.5 times as loud', { concurrency: false }, async () => {
  boot({ slots: 16, channels: { sfx: { volume: 1, pan: 0, maxVoices: 16 } } });
  await declare({ shot: { src: '/s.mp3', minMsBetweenPlays: 100 }, click: '/c.mp3' });
  const clock = SoundManager._channelI32;
  Atomics.store(clock, SoundManager.CHANNEL_CLOCK_MS, 1000);
  assert.ok(SoundManager.play('shot') >= 0);
  assert.equal(SoundManager.play('shot'), -1, 'inside its minimum time');
  Atomics.store(clock, SoundManager.CHANNEL_CLOCK_MS, 1099);
  assert.equal(SoundManager.play('shot'), -1, 'still inside');
  SoundTable.lastPlayVolume[SoundManager.getSoundId('shot')] = 0.5;
  assert.ok(SoundManager.play('shot') >= 0, 'twice as loud as the last one: it gets through');
  Atomics.store(clock, SoundManager.CHANNEL_CLOCK_MS, 1199);
  assert.ok(SoundManager.play('shot') >= 0, 'its minimum time after the loud one');
  assert.ok(SoundManager.play('click') >= 0 && SoundManager.play('click') >= 0, 'a sound without a place has no default');
});

test('AU-3: a sound with a place waits 45 ms by default and starts within the next frame; one without starts at once', { concurrency: false }, async () => {
  boot({ slots: 32, channels: { sfx: { volume: 1, pan: 0, maxVoices: 32 } } });
  await declare({ step: '/step.mp3', pinned: { src: '/p.mp3', minMsBetweenPlays: 0 }, click: '/c.mp3' });
  const clock = SoundManager._channelI32;
  Atomics.store(clock, SoundManager.CHANNEL_CLOCK_MS, 0);
  assert.ok(SoundManager.play('step', 10, 10) >= 0);
  assert.equal(SoundManager.play('step', 10, 10), -1);
  Atomics.store(clock, SoundManager.CHANNEL_CLOCK_MS, 45);
  assert.ok(SoundManager.play('step', 10, 10) >= 0);
  const cursorOf = (slot) => SoundManager._f64[cursorWord(slot)];
  const starts = new Set();
  for (let k = 0; k < 12; k++) {
    const slot = SoundManager.play('pinned', 10, 10);
    const cursor = cursorOf(slot);
    assert.ok(cursor <= 0 && cursor > -800, `cursor ${cursor}`);
    starts.add(cursor);
    SoundManager.stopVoice(slot);
  }
  assert.ok(starts.size > 6, 'the starts are spread');
  assert.equal(cursorOf(SoundManager.play('click')), 0);
});

test('AU-3: before the first click a one-shot is refused on every thread and a loop still queues', { concurrency: false }, async () => {
  boot({ slots: 8, channels: { sfx: { volume: 1, pan: 0, maxVoices: 8 } } });
  await declare({ shot: '/s.mp3', wind: { src: '/w.mp3', loop: true } });
  const ctx = { state: 'suspended' };
  SoundManager._audioCtx = ctx;
  try {
    SoundManager._noteContextState();
    assert.equal(SoundManager.play('shot'), -1, 'a one-shot would start at the click with all the others');
    assert.ok(SoundManager.play('wind') >= 0, 'a loop waits for the click');
    ctx.state = 'running';
    SoundManager._noteContextState();
    assert.ok(SoundManager.play('shot') >= 0);
  } finally {
    SoundManager._audioCtx = null;
    Atomics.store(SoundTable.contextStopped, 0, 0);
  }
});

test('AU-3: two threads that read the same last play: only one moves it', { concurrency: false }, async () => {
  boot({ slots: 8, channels: { sfx: { volume: 1, pan: 0, maxVoices: 8 } } });
  await declare({ shot: { src: '/s.mp3', minMsBetweenPlays: 100 } });
  const s = SoundManager.getSoundId('shot');
  Atomics.store(SoundManager._channelI32, SoundManager.CHANNEL_CLOCK_MS, 1000);
  const real = Atomics.load;
  // The other thread's play lands between this one's read and its write.
  Atomics.load = function (arr, i) {
    const v = real(arr, i);
    if (arr === SoundTable.lastPlayMs && i === s) {
      Atomics.load = real;
      Atomics.store(arr, i, 1000);
    }
    return v;
  };
  try {
    assert.equal(SoundManager.play('shot'), -1);
  } finally {
    Atomics.load = real;
  }
  assert.equal(Atomics.load(SoundTable.lastPlayMs, s), 1000);
});
