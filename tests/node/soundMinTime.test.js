import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

import { SoundManager } from '../../src/core/soundManager.js';
import { SoundTable } from '../../src/core/soundTable.js';
import { decodeRecording, loadMixerClass, measureRender, renderFight } from '../bench/audioFightRender.mjs';

// AU-3: a minimum time between two plays of a sound (one for the whole game, on the mixer's clock), the louder one
// through, starts spread inside the frame, and nothing but loops kept while the AudioContext is stopped.

const RATE = 48000;

if (!isMainThread) {
  // Another logic worker: the boot payload's table and buffers, then one play of the shot with a place.
  SoundManager.initializeSlotSAB(workerData.slots);
  SoundManager.importChannelMap(workerData.channelMap);
  SoundManager.initializeChannelSAB(workerData.channelSab);
  SoundManager._importSoundTable(workerData.table);
  parentPort.postMessage(SoundManager.play('shot', 10, 10));
} else {
  function boot(slots = 64) {
    SoundManager.setEnabled(true);
    SoundManager._nameToId.clear();
    SoundManager._idToName.length = 0;
    SoundManager._clearAssets();
    SoundManager._muted = false;
    delete globalThis.Camera;
    SoundManager._makeSlotSab(slots);
    SoundManager._f32[SoundManager.HEADER_MIX_GAIN] = 1;
    SoundManager._f32[SoundManager.HEADER_MASTER_VOL] = 1;
    SoundManager.configureChannels({ sfx: { volume: 1, pan: 0, maxVoices: slots } });
    SoundManager._ensureLevelsSab();
    const live = SoundManager._liveBase();
    const chI = SoundManager._channelI32;
    chI.fill(0, live, live + SoundManager.LIVE_HEADER);
    chI[live + SoundManager.LIVE_RATE] = RATE;
    SoundTable.clear();
  }

  async function declare(audios) {
    const isWorker = SoundManager._isWorkerContext;
    SoundManager._isWorkerContext = () => true;
    try {
      await SoundManager.loadManifest(audios);
    } finally {
      SoundManager._isWorkerContext = isWorker;
    }
  }

  function setClock(blocks) {
    SoundManager._channelI32[SoundManager._liveBase() + SoundManager.LIVE_CLOCK] = blocks;
  }

  function cursorOf(slot) {
    return SoundManager._f32[SoundManager.HEADER_SIZE + slot * SoundManager.SLOT_SIZE + 6];
  }

  test('AU-3: a sound with a place plays once in 45 ms by default, counted in the mixer\'s blocks', { concurrency: false }, async () => {
    boot();
    await declare({ shot: '/shot.mp3' });
    setClock(1000);
    assert.ok(SoundManager.play('shot', 0, 0) >= 0);
    assert.equal(SoundManager.play('shot', 5, 5), -1, 'the same block');
    setClock(1016); // 42.7 ms later
    assert.equal(SoundManager.play('shot', 0, 0), -1);
    setClock(1017); // 45.3 ms later
    assert.ok(SoundManager.play('shot', 0, 0) >= 0);
    // Without a place (a button's click) the default does not apply.
    assert.ok(SoundManager.play('shot') >= 0);
    assert.ok(SoundManager.play('shot') >= 0);
  });

  test('AU-3: minMsBetweenPlays is the sound\'s own, with a place or without; 0 lets every play through', { concurrency: false }, async () => {
    boot();
    await declare({ click: { src: '/c.mp3', minMsBetweenPlays: 100 }, rain: { src: '/r.mp3', minMsBetweenPlays: 0 } });
    setClock(50);
    assert.ok(SoundManager.play('click') >= 0);
    setClock(50 + 37); // 98.7 ms
    assert.equal(SoundManager.play('click'), -1);
    setClock(50 + 38); // 101.3 ms
    assert.ok(SoundManager.play('click') >= 0);
    for (let k = 0; k < 5; k++) assert.ok(SoundManager.play('rain', k, k) >= 0, `rain ${k}`);
    await assert.rejects(declare({ shot: { src: '/s.mp3', minMsBetweenPlays: -5 } }), /audios\.shot has minMsBetweenPlays -5/);
  });

  test('AU-3: inside the minimum time a play 1.5 times as loud as the last one sounds anyway', { concurrency: false }, async () => {
    boot();
    await declare({ shot: { src: '/s.mp3', volume: 0.2 } });
    const d = SoundTable.find('shot') * 4;
    setClock(10);
    assert.ok(SoundManager.play('shot', 0, 0) >= 0);
    SoundTable.doubles[d] = 0.28; // 1.4 times
    assert.equal(SoundManager.play('shot', 0, 0), -1);
    SoundTable.doubles[d] = 0.32; // 1.6 times: a near shot after a far one
    assert.ok(SoundManager.play('shot', 0, 0) >= 0);
    SoundTable.doubles[d] = 0.4; // 1.25 times the louder one, now the last
    assert.equal(SoundManager.play('shot', 0, 0), -1);
  });

  test('AU-3: a sound with a place starts at a random moment of the next 16.7 ms; one without starts at once', { concurrency: false }, async () => {
    boot(512);
    await declare({ shot: { src: '/s.mp3', minMsBetweenPlays: 0, pitch: [0.5, 2] } });
    let low = 0;
    let high = -Infinity;
    for (let k = 0; k < 300; k++) {
      const slot = SoundManager.play('shot', k, 0);
      assert.ok(slot >= 0);
      const pitch = SoundManager._f32[SoundManager.HEADER_SIZE + slot * SoundManager.SLOT_SIZE + 2];
      const waitFrames = -cursorOf(slot) / pitch;
      assert.ok(waitFrames >= -1e-3 && waitFrames < RATE / 60 + 1e-3, `wait ${waitFrames}`);
      if (waitFrames > high) high = waitFrames;
      if (k === 0 || waitFrames < low) low = waitFrames;
      SoundManager.stopAll();
    }
    assert.ok(low < 40 && high > RATE / 60 - 40, `waits from ${low} to ${high}`);
    const slot = SoundManager.play('shot');
    assert.equal(cursorOf(slot), 0);
    // The debug UI's play of a recording alone starts at once too, and _writeSlot after a spread play starts at 0.
    SoundManager._playArgs[0] = 1;
    SoundManager._playArgs[1] = 1;
    SoundManager._playArgs[2] = 0;
    assert.equal(cursorOf(SoundManager._writeSlot(0, false, 0)), 0);
  });

  test('AU-3: the mixer counts a cursor below 0 up to 0 in silence, and counts its blocks on the clock', { concurrency: false }, () => {
    boot(8);
    globalThis.sampleRate = RATE;
    const Mixer = loadMixerClass();
    const mixer = new Mixer();
    mixer.port.onmessage({
      data: {
        type: 'init',
        sab: SoundManager._sab,
        maxSlots: SoundManager._maxSlots,
        processMsSab: null,
        levelsSab: SoundManager._levelsSab,
        channelSab: SoundManager._channelSab,
        channelCount: 1,
        maxVoices: [8],
        voiceCap: 8,
      },
    });
    const live = SoundManager._liveBase();
    assert.equal(mixer._live, live, 'the mixer finds the words SoundManager writes');
    const chI = SoundManager._channelI32;
    chI[live + SoundManager.LIVE_RATE] = 0;
    mixer.port.onmessage({ data: { type: 'init', sab: SoundManager._sab, maxSlots: 8, processMsSab: null, levelsSab: SoundManager._levelsSab, channelSab: SoundManager._channelSab, channelCount: 1, maxVoices: [8], voiceCap: 8 } });
    assert.equal(chI[live + SoundManager.LIVE_RATE], RATE);
    const dc = new Float32Array(4096).fill(0.5);
    mixer.port.onmessage({ data: { type: 'load', id: 0, channels: [dc], length: dc.length } });
    const f = SoundManager._playArgs;
    f[0] = 1;
    f[1] = 1;
    f[2] = 0;
    f[10] = -300;
    const slot = SoundManager._writeSlot(0, false, 0);
    f[10] = 0;
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    const clock0 = chI[live + SoundManager.LIVE_CLOCK];
    const heard = [];
    for (let block = 0; block < 3; block++) {
      mixer.process([], [[L, R]]);
      heard.push(L.findIndex((v) => v !== 0));
    }
    assert.deepEqual(heard, [-1, -1, 300 - 256]);
    assert.equal(chI[live + SoundManager.LIVE_CLOCK], clock0 + 3);
    assert.ok(cursorOf(slot) > 0);
  });

  test('AU-3: while the AudioContext is stopped (before the first click) only loops are kept', { concurrency: false }, async () => {
    boot();
    await declare({ shot: { src: '/s.mp3', minMsBetweenPlays: 0 }, motor: { src: '/m.mp3', loop: true } });
    SoundManager._audioCtx = { state: 'suspended' };
    try {
      SoundManager._noteContextState();
      assert.equal(SoundManager.play('shot', 0, 0), -1);
      assert.equal(SoundManager.play('shot'), -1);
      assert.ok(SoundManager.play('motor', 0, 0) >= 0);
      SoundManager._audioCtx.state = 'running';
      SoundManager._noteContextState();
      assert.ok(SoundManager.play('shot', 0, 0) >= 0);
    } finally {
      SoundManager._audioCtx = null;
      SoundManager._noteContextState();
    }
  });

  test('AU-3: a play on another thread counts for this one (one minimum time for the whole game)', { concurrency: false }, async () => {
    boot();
    await declare({ shot: '/shot.mp3' });
    setClock(500);
    const worker = new Worker(new URL(import.meta.url), {
      workerData: {
        slots: SoundManager.getSlotSABConfig(),
        channelMap: SoundManager.exportChannelMap(),
        channelSab: SoundManager.getChannelSAB(),
        table: SoundManager._exportSoundTable(),
      },
    });
    const slot = await new Promise((res, rej) => {
      worker.once('message', res);
      worker.once('error', rej);
    });
    await worker.terminate();
    assert.ok(slot >= 0, 'the worker\'s play sounds');
    assert.equal(SoundManager.play('shot', 0, 0), -1, 'this thread\'s, in the same block, does not');
  });

  test('AU-0 thresholds reached by AU-3: a dense fight through play(name, x, y) repeats itself under 0.3, and its 60 Hz under twice what is around it', { concurrency: false }, async () => {
    // Predator's machine gun (demos/audios/ametralladora_disparo.mp3 at 48 kHz): the plan's thresholds were measured on it.
    const recording = decodeRecording(new URL('../fixtures/audio/gunshot.wav', import.meta.url).pathname);
    const { L, R, stats } = await renderFight({ guns: 1500, place: true, seconds: 11, seed: 3, recording });
    const m = measureRender(L, R, { skip: 1 });
    assert.ok(stats.played > 50, `played ${stats.played}`);
    assert.ok(m.repeat < 0.3, `repeat ${m.repeat}`);
    assert.ok(m.fpsShare < 2 * m.aroundShare, `60 Hz ${m.fpsShare}, around ${m.aroundShare}`);
  });
}
