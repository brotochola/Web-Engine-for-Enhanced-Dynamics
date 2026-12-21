/**
 * WS-4: the animation-end pass's bench cases, browser-safe: animScanMicrobench.mjs runs them in Node, chrome/animScan.mjs
 * in Chrome (chromeKernel.mjs). One crowd of N entities of one kind (sprites, Adobe clips or .lpc actions) in a shared
 * wasm memory, as the engine block holds them (Transform, the kind's component, the logicScan region); a frame's step
 * re-arms the ones that end (not timed), then the pass (timed):
 *   js      the logic worker's loop as it is without the kernel (logicWorker.js _scanListAnimationEnds,
 *           _scanListAdobeEnds, _scanListLpcEnds and their _…EndAt)
 *   simd    the scan kernel, then the kept places' loop (logicWorker.js _scanEnds, _endKept…)
 * mix (each entity's role):
 *   main   the premise's: 94 % looping, 5 % playing once with their end ahead, 1 % played once and told (held)
 *   ends   94 % looping, 5 % playing once, 1 % ending every frame (the step moves each one's start back and forgets its
 *          end: an end told and the game's hook every 100 entities, the kernel's verdicts past it taken again)
 *   told   60 % looping, 40 % played once and told (lpcCrowdScene ?ends=1 once its shots and deaths are over)
 *   loop   all looping (the kernel leaves all out)
 *   once   all playing once, their end ahead (the kernel keeps all: its back-off)
 * order: ordered (the active list in spawn order: the kernel's runs of sixteen), gaps (in order, a tenth of the ids
 * missing: despawned), stride4 (a decimated type's bucket, every fourth id), shuffled. cold: a 32 MB sweep between the
 * step and the pass (the columns out of cache, as the logic worker finds them after its ticks). The checksum is the ends
 * told and the told column after the run: every side's must be equal.
 */
import { mulberry32 } from './benchMath.js';
import { Transform } from '../../src/components/transform.js';
import { DEFAULT_ANIMATION_RATE, DEFAULT_ANIMATION_SPEED, SpriteRenderer, setAnimationAt } from '../../src/components/spriteRenderer.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { CLIP_TIMING_WORDS, lpcPieceAsset } from '../../src/core/animationClips.js';
import { HAS_SPRITE } from '../../src/core/entityTypes.js';
import { clockUnits } from '../../src/util/animationClock.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { animScanKernelOf, writeAnimScanTable } from '../../src/core/animScanClient.js';
import { installAtlas } from '../helpers/atlas.mjs';

const KINDS = ['sprite', 'adobe', 'lpc'];
const COMPONENTS = [SpriteRenderer, AdobeAnimComponent, LpcAnimComponent];
const NOW = 100000;
const END_WINDOW = 64;
const END_TELLS_MAX = 16;
const SCAN_WAIT_MAX = 32;

function registerAssets() {
  AdobeAnimRegistry.clearForSceneUnload();
  const bounds = (v) => Float32Array.of(v, v);
  AdobeAnimRegistry.register('hero', {
    clipNames: ['kick', 'stand'],
    clipNameToId: { kick: 0, stand: 1 },
    clipFrameCount: Uint16Array.of(10, 1),
    clipFrameRate: Float32Array.of(10, 10),
    clipBoundsMinX: bounds(-10), clipBoundsMinY: bounds(-20), clipBoundsMaxX: bounds(10), clipBoundsMaxY: bounds(5),
    clipBoundsHalfW: bounds(10), clipBoundsHalfH: bounds(12.5),
    assetBoundsMinX: -10, assetBoundsMinY: -20, assetBoundsMaxX: 10, assetBoundsMaxY: 5,
  });
  const steps = [{ f: 'a', t: 100 }, { f: 'b', t: 100 }, { f: 'c', t: 100 }];
  AdobeAnimRegistry.register('mini', lpcPieceAsset('mini', {
    format: 'lpc-extended', version: 3, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] }, c: { layers: [] } },
    actions: {
      shoot: { loop: false, ground: { down: [32, 62] }, directions: { down: steps } },
      walk: { loop: true, ground: { down: [32, 62] }, directions: { down: steps } },
    },
  }));
  SpriteSheetRegistry.clearForSceneUnload();
  installAtlas({ sheets: { civil: { animations: { hurt: 4, walk: 4 } } } });
  // The plays start at the bench's now (the step moves the enders' back).
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(NOW);
}

/** Each mix's shares of the roles: looping, playing once (end ahead), ending every frame, told. */
const MIXES = {
  main: [0.94, 0.05, 0, 0.01],
  ends: [0.94, 0.05, 0.01, 0],
  told: [0.6, 0, 0, 0.4],
  loop: [1, 0, 0, 0],
  once: [0, 1, 0, 0],
};

/**
 * The crowd in a fresh shared memory: n entities of `kind` (0 sprite, 1 Adobe, 2 .lpc), each one's role by `mix`
 * (0 loops, 1 plays once, its end ahead, 2 ends every frame, 3 played once and told); its list, the enders and the
 * kernel's slice byte.
 */
function crowd(n, kind, mix, order, seed) {
  const C = COMPONENTS[kind];
  const sizes = [Transform, C].map((K) => K.getBufferSize(n));
  const total = sizes[0] + sizes[1] + logicScanBytes(1) + 64 * 8;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, n, place(sizes[0]));
  C.initializeArrays(memory.buffer, n, place(sizes[1]));
  const scanByte = place(logicScanBytes(1));
  registerAssets();
  const sheet = SpriteSheetRegistry.getSpritesheetId('civil');
  const rand = mulberry32(seed);
  const enders = [];
  for (let i = 0; i < n; i++) {
    Transform.active[i] = 1;
    const r = rand();
    const shares = MIXES[mix];
    const role = r < shares[0] ? 0 : r < shares[0] + shares[1] ? 1 : r < shares[0] + shares[1] + shares[2] ? 2 : 3;
    if (kind === 0) {
      SpriteRenderer.active[i] = 1;
      SpriteRenderer.spritesheetId[i] = sheet;
      SpriteRenderer.animationState[i] = 255;
      SpriteRenderer.isAnimated[i] = 1;
      SpriteRenderer.animationSpeed[i] = DEFAULT_ANIMATION_SPEED;
      SpriteRenderer.animationRate[i] = DEFAULT_ANIMATION_RATE;
      setAnimationAt(i, HAS_SPRITE, role === 0 ? 'walk' : 'hurt', role === 0);
    } else if (kind === 1) {
      AdobeAnimComponent.active[i] = 1;
      AdobeAnimComponent.setAsset(i, 'hero', 'kick', { loop: role === 0 });
    } else {
      LpcAnimComponent.active[i] = 1;
      LpcAnimComponent.setAsset(i, 'mini', role === 0 ? 'walk' : 'shoot');
    }
    // Every play from the bench's now: a play once ends 300 ms to a second later (the enders' step moves theirs back); a
    // told one started long ago and its end was told.
    C.animationStart[i] = role === 3 ? 0 : NOW;
    C.animationEndSeen[i] = role === 3 ? 1 : 0;
    if (role === 2) enders.push(i);
  }
  let ids = Array.from({ length: n }, (_, i) => i);
  if (order === 'gaps') ids = ids.filter(() => rand() >= 0.1);
  else if (order === 'stride4') ids = [0, 1, 2, 3].flatMap((p) => ids.filter((i) => (i & 3) === p));
  else if (order === 'shuffled') {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = ids[i];
      ids[i] = ids[j];
      ids[j] = t;
    }
  }
  const list = new Uint32Array(ids.length + 1);
  list[0] = ids.length;
  list.set(ids, 1);
  return { memory, scanByte, list, enders: Int32Array.from(enders) };
}

/** A frame's re-arm of the enders: each one's play started long ago, its end not told. */
function step(C, enders) {
  const start = C.animationStart;
  const seen = C.animationEndSeen;
  for (let k = 0; k < enders.length; k++) {
    start[enders[k]] = 0;
    seen[enders[k]] = 0;
  }
}

/** The ends told (logicWorker.js _deliverAnimationEnd: the game's hook). */
const told = { count: 0, hash: 0x811c9dc5 };
function deliver(e, id) {
  told.count++;
  told.hash = Math.imul(told.hash ^ (e * 31 + id), 0x01000193);
}

// logicWorker.js _animationEndAt, _adobeEndAt, _lpcEndAt (1: an end told).
function spriteEndAt(e, now) {
  const rate = SpriteRenderer.animationRate[e];
  if (!(rate > 0)) return 0;
  const start = SpriteRenderer.animationStart[e];
  const seen = SpriteRenderer.animationEndSeen;
  const was = seen[e];
  if (was === start + 1) return 0;
  const state = SpriteRenderer.animationState[e];
  const frames = SpriteSheetRegistry.frameCountOf(SpriteRenderer.spritesheetId[e], state);
  if (frames <= 0 || clockUnits(now, start, rate) < frames) return 0;
  if (Atomics.compareExchange(seen, e, was, start + 1) !== was) return 0;
  deliver(e, state);
  return 1;
}

function adobeEndAt(e, now) {
  const rate = AdobeAnimComponent.animationRate[e];
  if (!(rate > 0)) return 0;
  const start = AdobeAnimComponent.animationStart[e];
  const seen = AdobeAnimComponent.animationEndSeen;
  const was = seen[e];
  if (was === start + 1) return 0;
  const clip = AdobeAnimComponent.clipId[e];
  const frames = AdobeAnimRegistry.getClipFrameCount(AdobeAnimComponent.assetId[e], clip);
  if (frames <= 0 || clockUnits(now, start, rate) < frames) return 0;
  if (Atomics.compareExchange(seen, e, was, start + 1) !== was) return 0;
  deliver(e, clip);
  return 1;
}

function lpcEndAt(e, now) {
  const rate = LpcAnimComponent.animationRate[e];
  if (!(rate > 0)) return 0;
  const start = LpcAnimComponent.animationStart[e];
  const seen = LpcAnimComponent.animationEndSeen;
  const was = seen[e];
  if (was === start + 1) return 0;
  const asset = AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[e]);
  if (asset === null || !asset.clipTiming) return 0;
  const at = LpcAnimComponent.clipId[e] * CLIP_TIMING_WORDS + 2;
  if (at >= asset.clipTiming.length || clockUnits(now, start, rate) < asset.clipTiming[at]) return 0;
  if (Atomics.compareExchange(seen, e, was, start + 1) !== was) return 0;
  deliver(e, LpcAnimComponent.actionId[e]);
  return 1;
}

// logicWorker.js _scanBucketAnimationEnds, _scanBucketAdobeEnds, _scanBucketLpcEnds (a list from entry 1 is ids from 1).
function jsSprites(ids, from, to, now) {
  const active = Transform.active;
  const loop = SpriteRenderer.loop;
  const animated = SpriteRenderer.isAnimated;
  for (let k = from; k < to; k++) {
    const e = ids[k];
    if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
    spriteEndAt(e, now);
  }
}

function jsAdobe(ids, from, to, now) {
  const active = Transform.active;
  const adobe = AdobeAnimComponent.active;
  const loop = AdobeAnimComponent.loop;
  for (let k = from; k < to; k++) {
    const e = ids[k];
    if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
    adobeEndAt(e, now);
  }
}

function jsLpc(ids, from, to, now) {
  const active = Transform.active;
  const lpc = LpcAnimComponent.active;
  const loop = LpcAnimComponent.loop;
  for (let k = from; k < to; k++) {
    const e = ids[k];
    if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
    lpcEndAt(e, now);
  }
}

// logicWorker.js _endKeptSprites, _endKeptAdobe, _endKeptLpc.
function keptSprites(chunk, out, kept, now) {
  const active = Transform.active;
  const loop = SpriteRenderer.loop;
  const animated = SpriteRenderer.isAnimated;
  for (let j = 0; j < kept; j++) {
    const p = out[j];
    const e = chunk[p];
    if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
    if (spriteEndAt(e, now) !== 0) return p;
  }
  return -1;
}

function keptAdobe(chunk, out, kept, now) {
  const active = Transform.active;
  const adobe = AdobeAnimComponent.active;
  const loop = AdobeAnimComponent.loop;
  for (let j = 0; j < kept; j++) {
    const p = out[j];
    const e = chunk[p];
    if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
    if (adobeEndAt(e, now) !== 0) return p;
  }
  return -1;
}

function keptLpc(chunk, out, kept, now) {
  const active = Transform.active;
  const lpc = LpcAnimComponent.active;
  const loop = LpcAnimComponent.loop;
  for (let j = 0; j < kept; j++) {
    const p = out[j];
    const e = chunk[p];
    if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
    if (lpcEndAt(e, now) !== 0) return p;
  }
  return -1;
}

/** logicWorker.js _scanEnds, its back-off in `type` (scanSkip, scanWait). */
function scanPass(k, kind, table, ids, skip, from, to, now, type) {
  const chunk = k.ids;
  const out = k.out;
  const scan = kind === 0 ? k.spriteScan : k.clipScan;
  for (let pos = from; pos < to; pos += SCAN_CHUNK) {
    const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
    if (type.scanSkip > 0) {
      type.scanSkip--;
      if (kind === 0) jsSprites(ids, skip + pos, skip + end, now);
      else if (kind === 1) jsAdobe(ids, skip + pos, skip + end, now);
      else jsLpc(ids, skip + pos, skip + end, now);
      continue;
    }
    const n = end - pos;
    chunk.set(ids.subarray(skip + pos, skip + end));
    let first = 0;
    let window = n;
    let tells = 0;
    let quiet = true;
    while (first < n) {
      const last = first + window < n ? first + window : n;
      const kept = scan(table, first, last);
      if (first === 0 && kept * 2 > n) {
        quiet = false;
        type.scanSkip = type.scanWait;
        type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
      }
      const at = kind === 0 ? keptSprites(chunk, out, kept, now)
        : kind === 1 ? keptAdobe(chunk, out, kept, now) : keptLpc(chunk, out, kept, now);
      if (at < 0) {
        first = last;
        window += window;
      } else if (++tells < END_TELLS_MAX) {
        first = at + 1;
        window = END_WINDOW;
      } else {
        if (quiet) {
          quiet = false;
          type.scanSkip = type.scanWait;
          type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
        }
        if (kind === 0) jsSprites(chunk, at + 1, n, now);
        else if (kind === 1) jsAdobe(chunk, at + 1, n, now);
        else jsLpc(chunk, at + 1, n, now);
        break;
      }
    }
    if (quiet) type.scanWait = 1;
  }
}

const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

function checksum(C, n) {
  let h = told.hash;
  const seen = C.animationEndSeen;
  for (let i = 0; i < n; i++) h = Math.imul(h ^ seen[i], 0x01000193);
  return h >>> 0;
}

/**
 * One case: per side, the median ms a frame of the pass over `reps` reps of `frames` frames (after two warm-up reps),
 * ns an entity, the ends told a frame, and the checksum.
 */
export async function benchEnds(wasmBytes, {
  n = 100000, kind = 'sprite', mix = 'main', order = 'ordered', cold = true, frames = 60, reps = 7,
  sides = ['js', 'simd'], seed = 0x4e9d,
} = {}) {
  const k = KINDS.indexOf(kind);
  if (k < 0) throw new Error(`animScanCases: kind ${kind}`);
  const C = COMPONENTS[k];
  const module = await WebAssembly.compile(wasmBytes);
  const result = { n, kind, mix, order, cold, frames, reps };
  for (const side of sides) {
    const w = crowd(n, k, mix, order, seed);
    told.count = 0;
    told.hash = 0x811c9dc5;
    let pass;
    if (side === 'js') {
      const len = w.list[0];
      pass = k === 0 ? () => jsSprites(w.list, 1, 1 + len, NOW) : k === 1 ? () => jsAdobe(w.list, 1, 1 + len, NOW)
        : () => jsLpc(w.list, 1, 1 + len, NOW);
    } else {
      const instance = await WebAssembly.instantiate(module, { env: { memory: w.memory } });
      const kernel = animScanKernelOf(instance.exports, w.memory, { logicScanByte: w.scanByte, entities: n }, 0);
      const table = writeAnimScanTable(kernel, 0, C.loop, C.animationRate, C.animationStart, C.animationEndSeen);
      if (table < 0) throw new Error('animScanCases: a column outside the memory');
      const type = { scanSkip: 0, scanWait: 1 };
      const len = w.list[0];
      pass = () => scanPass(kernel, k, table, w.list, 1, 0, len, NOW, type);
    }
    const perRep = [];
    for (let r = 0; r < reps + 2; r++) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        step(C, w.enders);
        if (cold) evict();
        const t0 = performance.now();
        pass();
        ms += performance.now() - t0;
      }
      if (r >= 2) perRep.push(ms / frames);
    }
    const sorted = perRep.slice().sort((a, b) => a - b);
    const ms = sorted[reps >> 1];
    result[side] = {
      msPerFrame: ms, nsPerEntity: (ms * 1e6) / n, min: sorted[0], max: sorted[reps - 1],
      endsPerFrame: told.count / ((reps + 2) * frames), checksum: checksum(C, n),
    };
  }
  const sums = sides.map((s) => result[s].checksum);
  result.same = sums.every((c) => c === sums[0]);
  return result;
}

/**
 * The plan's cases: each kind on the main mix (the premise's: 94 % looping, 5 % once, 1 % told), ordered; the main mix
 * with gaps, as a decimated bucket and shuffled; all looping, told-heavy, an end every 100 entities every frame, all
 * playing once (the kernel keeps all: must not be slower), and 400 000.
 */
export const END_CASES = [
  { n: 100000, kind: 'sprite', mix: 'main', order: 'ordered' },
  { n: 100000, kind: 'adobe', mix: 'main', order: 'ordered' },
  { n: 100000, kind: 'lpc', mix: 'main', order: 'ordered' },
  { n: 100000, kind: 'lpc', mix: 'main', order: 'gaps' },
  { n: 100000, kind: 'sprite', mix: 'main', order: 'stride4' },
  { n: 100000, kind: 'sprite', mix: 'main', order: 'shuffled' },
  { n: 100000, kind: 'lpc', mix: 'loop', order: 'ordered' },
  { n: 100000, kind: 'lpc', mix: 'told', order: 'ordered' },
  { n: 100000, kind: 'lpc', mix: 'ends', order: 'ordered' },
  { n: 100000, kind: 'lpc', mix: 'once', order: 'ordered' },
  { n: 400000, kind: 'lpc', mix: 'main', order: 'ordered' },
];
