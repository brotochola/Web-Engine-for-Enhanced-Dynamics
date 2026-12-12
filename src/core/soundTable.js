// soundTable.js — the scene's sounds, each declared once in `static audios` (AU-2).
//
// `static audios = { name: url, name: { src, channel, volume, pitch, loop, minMsBetweenPlays } }`. `src` is one url or
// several: each play picks one, never the one before. The table is plain typed arrays the main thread builds at load and
// every worker copies at boot, so play(name, x, y, z) only looks the name up. What every thread must see at once, when
// the sound last sounded and how loud (AU-3), is in a shared buffer they all hold.

/** The keys a declared sound takes: any other throws when the scene loads. */
const SOUND_KEYS = new Set(['src', 'channel', 'volume', 'pitch', 'loop', 'minMsBetweenPlays']);

/** Int32 fields of one sound: its first recording in `variants`, how many, its bus, loop (0/1), the last one picked. */
export const SOUND_START = 0;
export const SOUND_COUNT = 1;
export const SOUND_CHANNEL = 2;
export const SOUND_LOOP = 3;
export const SOUND_LAST = 4;
export const SOUND_INTS = 5;
/** Float64 fields of one sound: volume, lowest pitch, highest pitch, its minimum time between plays (NaN: not declared). */
export const SOUND_DOUBLES = 4;
export const SOUND_MIN_MS = 3;
/**
 * The shared words of one sound (AU-3): the output frame its last play started at (Int32, by the mixer's clock) and that
 * play's volume (Float32, -1 before the first). One pair for the whole game, so a play on any thread counts for every other.
 */
export const SOUND_LIVE_WORDS = 2;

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
 * The declarations of `manifest` checked: [{ name, srcs, channel (bus name or ''), volume, pitchLo, pitchHi, loop, minMs
 * (NaN when not declared) }].
 * A key, a src or a value that is not one throws, naming the sound.
 */
export function parseSoundDeclarations(manifest) {
  const out = [];
  if (!manifest) return out;
  if (typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('WeedJS: static audios is an object of name: url or name: { src, channel, volume, pitch, loop, minMsBetweenPlays }.');
  }
  for (const name of Object.keys(manifest)) {
    const def = manifest[name];
    const sound = { name, srcs: null, channel: '', volume: 1, pitchLo: 1, pitchHi: 1, loop: 0, minMs: Number.NaN };
    if (typeof def === 'string') {
      sound.srcs = [def];
      out.push(sound);
      continue;
    }
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      fail(name, 'is a url or { src, channel, volume, pitch, loop, minMsBetweenPlays }.');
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
      if (typeof def.channel !== 'string') fail(name, 'has a channel that is not a bus name.');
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
  /** SOUND_LIVE_WORDS a sound, over one SharedArrayBuffer every thread holds (AU-3). */
  static liveSab = new SharedArrayBuffer(0);
  static liveI32 = new Int32Array(0);
  static liveF32 = new Float32Array(0);

  /** From the checked declarations, their buses' indices and their recordings' asset ids (one array per sound). */
  static build(sounds, channelIndices, assetIds) {
    const n = sounds.length;
    let total = 0;
    for (let s = 0; s < n; s++) total += assetIds[s].length;
    this.index.clear();
    this.names = [];
    this.ints = new Int32Array(n * SOUND_INTS);
    this.doubles = new Float64Array(n * SOUND_DOUBLES);
    this.variants = new Int32Array(total);
    this._bindLive(new SharedArrayBuffer(n * SOUND_LIVE_WORDS * 4));
    for (let s = 0; s < n; s++) this.liveF32[s * SOUND_LIVE_WORDS + 1] = -1;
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
      this.doubles[d + SOUND_MIN_MS] = sound.minMs === undefined ? Number.NaN : sound.minMs;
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

  static _bindLive(sab) {
    this.liveSab = sab;
    this.liveI32 = new Int32Array(sab);
    this.liveF32 = new Float32Array(sab);
  }

  /** What a worker gets at boot (structured-clone friendly; `live` is shared, not copied). */
  static exportData() {
    return {
      names: this.names.slice(),
      ints: this.ints.slice(),
      doubles: this.doubles.slice(),
      variants: this.variants.slice(),
      live: this.liveSab,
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
    const n = this.names.length;
    if (data.live instanceof SharedArrayBuffer && data.live.byteLength >= n * SOUND_LIVE_WORDS * 4) {
      this._bindLive(data.live);
    } else {
      // An old table or none: this thread's own words (its plays do not count for the others').
      this._bindLive(new SharedArrayBuffer(n * SOUND_LIVE_WORDS * 4));
      for (let s = 0; s < n; s++) this.liveF32[s * SOUND_LIVE_WORDS + 1] = -1;
    }
  }
}
