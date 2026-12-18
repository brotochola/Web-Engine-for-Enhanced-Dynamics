// soundTable.js — the scene's sounds, each declared once in `static audios` (AU-2).
//
// `static audios = { name: url, name: { src, channel, volume, pitch, loop, minMsBetweenPlays } }`. `src` is one url or
// several: each play picks one, never the one before. The table is plain typed arrays the main thread builds at load and
// every worker copies at boot, so play(name, x, y, z) only looks the name up. AU-3: each sound's last play (when, how
// loud) is in shared memory, one word each, so its minimum time between plays holds across every thread.

import { onSceneResetStatics } from '../util/sceneReset.js';

/** The keys a declared sound takes: any other throws when the scene loads. */
const SOUND_KEYS = new Set(['src', 'channel', 'volume', 'pitch', 'loop', 'minMsBetweenPlays', 'radius']);
/** AU-4: how far (world px) a sound with a place is heard when it declares no radius. */
export const DEFAULT_SOUND_RADIUS = 3000;

/** Int32 fields of one sound: its first recording in `variants`, how many, its channel, loop (0/1), the last one picked. */
export const SOUND_START = 0;
export const SOUND_COUNT = 1;
export const SOUND_CHANNEL = 2;
export const SOUND_LOOP = 3;
export const SOUND_LAST = 4;
export const SOUND_INTS = 5;
/**
 * Float64 fields of one sound: volume, lowest pitch, highest pitch, minimum ms between plays (NaN: the default), radius
 * (world px: nothing is heard farther from the camera).
 */
export const SOUND_DOUBLES = 5;
/** A last play far enough in the past that the first play of every sound gets through. */
const LONG_AGO_MS = -0x40000000;

function fail(name, what) {
  throw new Error(`WeedJS: static audios.${name} ${what}`);
}

function positiveNumber(name, key, value) {
  if (typeof value !== 'number' || !(value >= 0) || !Number.isFinite(value)) {
    fail(name, `has ${key} ${JSON.stringify(value)}: it takes a finite number of 0 or more.`);
  }
  return value;
}

/**
 * The declarations of `manifest` checked: [{ name, srcs, channel (channel name or ''), volume, pitchLo, pitchHi, loop }].
 * A key, a src or a value that is not one throws, naming the sound.
 */
export function parseSoundDeclarations(manifest) {
  const out = [];
  if (!manifest) return out;
  if (typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('WeedJS: static audios is an object of name: url or name: { src, channel, volume, pitch, loop }.');
  }
  for (const name of Object.keys(manifest)) {
    const def = manifest[name];
    const sound = {
      name, srcs: null, channel: '', volume: 1, pitchLo: 1, pitchHi: 1, loop: 0, minMs: Number.NaN, radius: DEFAULT_SOUND_RADIUS,
    };
    if (typeof def === 'string') {
      sound.srcs = [def];
      out.push(sound);
      continue;
    }
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      fail(name, 'is a url or { src, channel, volume, pitch, loop }.');
    }
    for (const key of Object.keys(def)) {
      if (!SOUND_KEYS.has(key)) fail(name, `has the key "${key}": a sound takes ${[...SOUND_KEYS].join(', ')}.`);
    }
    const src = def.src;
    sound.srcs = typeof src === 'string' ? [src] : src;
    if (!Array.isArray(sound.srcs) || sound.srcs.length === 0 || sound.srcs.some((s) => typeof s !== 'string' || !s)) {
      fail(name, 'needs src: a url or an array of urls.');
    }
    if (def.channel !== undefined) {
      if (typeof def.channel !== 'string') {
        fail(name, `has channel ${JSON.stringify(def.channel)}: it takes the name of a channel in audio.channels.`);
      }
      sound.channel = def.channel;
    }
    if (def.volume !== undefined) sound.volume = positiveNumber(name, 'volume', def.volume);
    if (def.pitch !== undefined) {
      const p = def.pitch;
      if (Array.isArray(p)) {
        if (p.length !== 2) fail(name, 'has pitch as an array: it takes [lowest, highest].');
        sound.pitchLo = positiveNumber(name, 'pitch', p[0]);
        sound.pitchHi = positiveNumber(name, 'pitch', p[1]);
        if (sound.pitchLo > sound.pitchHi) fail(name, `has pitch [${p[0]}, ${p[1]}]: lowest first.`);
      } else {
        sound.pitchLo = sound.pitchHi = positiveNumber(name, 'pitch', p);
      }
    }
    if (def.radius !== undefined) {
      sound.radius = positiveNumber(name, 'radius', def.radius);
      if (!(sound.radius > 0)) fail(name, 'has radius 0: a sound with a place needs one above 0.');
    }
    if (def.minMsBetweenPlays !== undefined) sound.minMs = positiveNumber(name, 'minMsBetweenPlays', def.minMsBetweenPlays);
    if (def.loop !== undefined) {
      if (typeof def.loop !== 'boolean') fail(name, 'has loop that is not true or false.');
      sound.loop = def.loop ? 1 : 0;
    }
    out.push(sound);
  }
  return out;
}

/** The table every thread reads: names to indices, then the sounds' numbers in typed arrays. */
export class SoundTable {
  static index = new Map();
  static names = [];
  static ints = new Int32Array(0);
  static doubles = new Float64Array(0);
  /** The recordings' asset ids, sound after sound. */
  static variants = new Int32Array(0);
  /** AU-3, shared by every thread: each sound's last play, on the mixer's clock (ms), and its volume. */
  static lastPlayMs = new Int32Array(0);
  static lastPlayVolume = new Float32Array(0);
  /**
   * AU-3, shared: 1 while the page's audio is stopped (before the first click); SoundManager._noteContextState. A plain
   * word until build() moves it into the table's shared memory: this module loads on a page that is not cross-origin
   * isolated yet (no SharedArrayBuffer), before weed-sw.js reloads it.
   */
  static contextStopped = new Int32Array(1);

  /** From the checked declarations, their channels' indices and their recordings' asset ids (one array per sound). */
  static build(sounds, channelIndices, assetIds) {
    const n = sounds.length;
    let total = 0;
    for (let s = 0; s < n; s++) total += assetIds[s].length;
    this.index.clear();
    this.names = [];
    this.ints = new Int32Array(n * SOUND_INTS);
    this.doubles = new Float64Array(n * SOUND_DOUBLES);
    this.variants = new Int32Array(total);
    const shared = new SharedArrayBuffer(n * 8 + 4);
    this.lastPlayMs = new Int32Array(shared, 0, n).fill(LONG_AGO_MS);
    this.lastPlayVolume = new Float32Array(shared, n * 4, n);
    const stopped = new Int32Array(shared, n * 8, 1);
    stopped[0] = Atomics.load(this.contextStopped, 0);
    this.contextStopped = stopped;
    let at = 0;
    for (let s = 0; s < n; s++) {
      const sound = sounds[s];
      const ids = assetIds[s];
      this.index.set(sound.name, s);
      this.names.push(sound.name);
      const b = s * SOUND_INTS;
      this.ints[b + SOUND_START] = at;
      this.ints[b + SOUND_COUNT] = ids.length;
      this.ints[b + SOUND_CHANNEL] = channelIndices[s];
      this.ints[b + SOUND_LOOP] = sound.loop;
      this.ints[b + SOUND_LAST] = -1;
      const d = s * SOUND_DOUBLES;
      this.doubles[d] = sound.volume;
      this.doubles[d + 1] = sound.pitchLo;
      this.doubles[d + 2] = sound.pitchHi;
      this.doubles[d + 3] = sound.minMs ?? Number.NaN;
      this.doubles[d + 4] = sound.radius ?? DEFAULT_SOUND_RADIUS;
      for (let k = 0; k < ids.length; k++) this.variants[at++] = ids[k];
    }
  }

  /** The sound's index, or -1. */
  static find(name) {
    const s = this.index.get(name);
    return s === undefined ? -1 : s;
  }

  /** A sound no longer plays: its recordings were unloaded (its name is not found, its index plays nothing). */
  static drop(s) {
    this.ints[s * SOUND_INTS + SOUND_COUNT] = 0;
    this.index.delete(this.names[s]);
  }

  static clear() {
    this.build([], [], []);
  }

  /** What a worker gets at boot (structured-clone friendly; the last plays' words are shared, not copied). */
  static exportData() {
    return {
      names: this.names.slice(),
      ints: this.ints.slice(),
      doubles: this.doubles.slice(),
      variants: this.variants.slice(),
      lastPlayMs: this.lastPlayMs,
      lastPlayVolume: this.lastPlayVolume,
      contextStopped: this.contextStopped,
    };
  }

  static importData(data) {
    this.index.clear();
    if (!data || !Array.isArray(data.names)) {
      this.clear();
      return;
    }
    this.names = data.names.slice();
    for (let s = 0; s < this.names.length; s++) this.index.set(this.names[s], s);
    this.ints = Int32Array.from(data.ints);
    this.doubles = Float64Array.from(data.doubles);
    this.variants = Int32Array.from(data.variants);
    this.lastPlayMs = data.lastPlayMs;
    this.lastPlayVolume = data.lastPlayVolume;
    this.contextStopped = data.contextStopped;
  }
}

// N-666: a kept worker's scene ends, and its table goes with it (every static back to its load value). Not on the page,
// whose contextStopped word says whether its audio is stopped, from one scene to the next (SoundManager.reset clears the
// page's table).
if (typeof window === 'undefined' && typeof self !== 'undefined') onSceneResetStatics(SoundTable);
