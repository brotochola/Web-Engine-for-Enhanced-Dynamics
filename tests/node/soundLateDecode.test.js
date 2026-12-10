import test from 'node:test';
import assert from 'node:assert/strict';

import { SoundManager } from '../../src/core/soundManager.js';

/**
 * What a sound load leaves behind when it ends late or badly. unloadAll (every scene change) hands the sound ids out
 * from 0 again, so a decode that ends after it must not land on the next scene's id. And a mixer module that could not
 * be fetched must not leave a context with no mixer, which every later scene would take for a working one.
 */

const posted = [];
let moduleFails = false;

class StubContext {
  constructor() {
    this.destination = {};
    this.state = 'running';
    this.audioWorklet = { addModule: async () => { if (moduleFails) throw new Error('no network'); } };
  }
  async decodeAudioData(buffer) {
    const bytes = new Uint8Array(buffer);
    const samples = new Float32Array(bytes.length).fill(bytes[0]);
    return { numberOfChannels: 1, length: samples.length, sampleRate: 48000, duration: 1, getChannelData: () => samples };
  }
  async resume() {}
  async close() { this.state = 'closed'; }
}

class StubNode {
  constructor() { this.port = { postMessage: (m) => posted.push(m) }; }
  connect() {}
  disconnect() {}
}

/** Every fetch waits until its url is answered with a byte, or with null for a 404. */
const waiting = new Map();
function answer(url, byte) {
  const done = waiting.get(url);
  waiting.delete(url);
  done(byte === null ? new Response('', { status: 404 }) : new Response(new Uint8Array([byte, byte]), { status: 200 }));
}

async function until(test) {
  for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(test(), 'it never happened');
}

async function boot(t) {
  const before = {};
  for (const [name, value] of Object.entries({
    AudioContext: StubContext, AudioWorkletNode: StubNode, window: globalThis, document: { addEventListener() {}, removeEventListener() {} },
    fetch: (url) => new Promise((resolve) => waiting.set(String(url), resolve)),
    // The mixer's module as a bundle carries it: run on a bundle (test:node:bundle), this file has no module beside it.
    WEED: { AudioWorkletSource: '// the mixer' },
  })) {
    before[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  posted.length = 0;
  waiting.clear();
  moduleFails = false;
  t.after(async () => {
    await SoundManager.dispose();
    for (const name of Object.keys(before)) {
      if (before[name]) Object.defineProperty(globalThis, name, before[name]);
      else delete globalThis[name];
    }
  });
}

const loadsPosted = () => posted.filter((m) => m.type === 'load').map((m) => [m.id, m.channels[0][0]]);

test('a decode that ends after the scene changed does not replace the next scene\'s sound', { concurrency: false }, async (t) => {
  await boot(t);
  await SoundManager.initializeAudioWorklet(4);
  const old = SoundManager.loadManifest({ wind: '/wind.mp3' });
  await until(() => waiting.has('/wind.mp3'));

  SoundManager.reset();
  const next = SoundManager.loadManifest({ shot: '/shot.mp3' });
  await until(() => waiting.has('/shot.mp3'));
  answer('/shot.mp3', 2);
  await next;
  answer('/wind.mp3', 1);
  await old;

  assert.deepEqual(loadsPosted(), [[0, 2]], 'only the shot went to the mixer');
});

test('a sound that fails after the scene changed does not mark the next scene\'s as failed', { concurrency: false }, async (t) => {
  await boot(t);
  await SoundManager.initializeAudioWorklet(4);
  const old = SoundManager.loadManifest({ wind: '/wind.mp3' });
  await until(() => waiting.has('/wind.mp3'));
  SoundManager.reset();
  const next = SoundManager.loadManifest({ shot: '/shot.mp3' });
  await until(() => waiting.has('/shot.mp3'));
  answer('/shot.mp3', 2);
  await next;
  answer('/wind.mp3', null);
  await assert.rejects(old);
  assert.equal(SoundManager._assetById.get(0).state, 'ready');
});

test('a mixer module that fails to load is asked for again by the next scene', { concurrency: false }, async (t) => {
  await boot(t);
  moduleFails = true;
  await assert.rejects(SoundManager.initializeAudioWorklet(4));
  moduleFails = false;
  assert.equal(await SoundManager.initializeAudioWorklet(4), true);
  assert.ok(SoundManager._workletNode, 'a scene after the failure has its mixer');
});
