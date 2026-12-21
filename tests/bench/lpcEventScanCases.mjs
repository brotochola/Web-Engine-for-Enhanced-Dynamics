/**
 * WS-6: the .lpc step-event pass's bench cases, browser-safe: lpcEventScanMicrobench.mjs runs them in Node,
 * chrome/lpcEventScan.mjs in Chrome (chromeKernel.mjs). One crowd of N characters of a type that hears its steps' events
 * (onAnimationEvent), in a shared wasm memory as the engine block holds them (Transform, LpcAnimComponent, the
 * logicScan region). A frame is 1000/60 ms of the sim clock; its step (not timed) replays some characters (mix
 * `replay`), then the pass (timed):
 *   js      the logic worker's loop as it is without the kernel (logicWorker.js _scanListLpcEvents, _lpcEventsAt)
 *   simd    the event scan kernel, one logic worker's form, and the survivors' JavaScript (_scanEvents, _lpcEventsNext)
 *   shared  the same with the kernel's several-workers form (a compare-exchange where it moves a told range on)
 * mix (the action every character plays, at a seeded rate of 0.8 to 1.2, from a seeded point of its loop):
 *   walk    eight steps of 125 ms looping, a footfall 'step' on steps 1 and 5 (lpcCrowdScene's walk, the premise's)
 *   quiet   the same walk without events (m01's own walk: the hook defined, nothing to tell)
 *   shoot   six steps of 80 ms looping, 'fire' on step 1 and 'eject' on step 3 (lpcCrowdScene ?events=1: m16_shoot)
 *   replay  walk, and every frame one character in a hundred plays the other action of walk and shoot (a new play)
 * order: ordered (the active list in spawn order), gaps (a tenth of the ids missing: despawned), stride4 (a decimated
 * type's bucket, every fourth id), shuffled. cold: a 32 MB sweep between the step and the pass (the columns out of
 * cache, as the logic worker finds them after its ticks). The checksum is the events heard, in order, and the
 * eventStart and eventUnits columns after the run: every side's must be equal.
 */
import { mulberry32 } from './benchMath.js';
import { Transform } from '../../src/components/transform.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { CLIP_TIMING_WORDS, lpcNextEventUnit, lpcPieceAsset } from '../../src/core/animationClips.js';
import { CLOCK_MASK, clockUnits } from '../../src/util/animationClock.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { animScanKernelOf, writeEventScanTable } from '../../src/core/animScanClient.js';

/** The sim time of the first frame (ms): every character is well into its loop. */
const NOW0 = 100000;

function registerAssets() {
  AdobeAnimRegistry.clearForSceneUnload();
  const four = (steps) => ({ up: steps, left: steps, down: steps, right: steps });
  const walk = (events) => Array.from({ length: 8 }, (_, i) => ({ f: `w${i}`, t: 125, ...(events && (i === 1 || i === 5) ? { events: ['step'] } : {}) }));
  const shoot = Array.from({ length: 6 }, (_, i) => ({ f: `s${i}`, t: 80, ...(i === 1 ? { events: ['fire'] } : i === 3 ? { events: ['eject'] } : {}) }));
  const frames = Object.fromEntries([...Array.from({ length: 8 }, (_, i) => `w${i}`), ...Array.from({ length: 6 }, (_, i) => `s${i}`)]
    .map((f) => [f, { layers: [] }]));
  AdobeAnimRegistry.register('walker', lpcPieceAsset('walker', {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {}, frames,
    actions: {
      walk: { loop: true, directions: four(walk(true)) },
      stroll: { loop: true, directions: four(walk(false)) },
      shoot: { loop: true, directions: four(shoot) },
    },
  }));
}

const ACTION = { walk: 'walk', quiet: 'stroll', shoot: 'shoot', replay: 'walk' };

/** The crowd in a fresh shared memory, its list and the kernel's slice byte. */
function crowd(n, mix, order, seed) {
  const sizes = [Transform, LpcAnimComponent].map((K) => K.getBufferSize(n));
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
  LpcAnimComponent.initializeArrays(memory.buffer, n, place(sizes[1]));
  const scanByte = place(logicScanBytes(1));
  registerAssets();
  const rand = mulberry32(seed);
  for (let i = 0; i < n; i++) {
    Transform.active[i] = 1;
    LpcAnimComponent.active[i] = 1;
    LpcAnimComponent.setAsset(i, 'walker', ACTION[mix], { playbackRate: 0.8 + rand() * 0.4 });
    // Its clock started up to 2 s before the first frame (30 bits, as the clock counts).
    LpcAnimComponent.animationStart[i] = ((NOW0 - Math.floor(rand() * 2000)) & CLOCK_MASK) >>> 0;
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
  return { memory, scanByte, list };
}

/** A frame's replays (mix replay): one character in a hundred, from a seeded stream, plays the other action. */
function replay(rand, n) {
  const L = LpcAnimComponent;
  const asset = AdobeAnimRegistry.getAsset(L.assetId[0]);
  for (let k = n / 100; k > 0; k--) {
    const e = Math.floor(rand() * n);
    L.play(e, asset.lpcActions[L.actionId[e]] === 'walk' ? 'shoot' : 'walk');
  }
}

/** The events heard (logicWorker.js _deliverAnimationEvent: the game's hook), counted and hashed in order. */
const heard = { count: 0, hash: 0x811c9dc5 };
function tell(e, asset, bits) {
  const names = asset.eventNames;
  for (let b = 0; b < names.length; b++) {
    if ((bits >>> b) & 1) {
      heard.count++;
      heard.hash = Math.imul(heard.hash ^ e ^ (b << 24), 0x01000193) >>> 0;
    }
  }
}

/** logicWorker.js _lpcEventsAt, as it is. */
function lpcEventsAt(e, now) {
  const L = LpcAnimComponent;
  const asset = AdobeAnimRegistry.getAsset(L.assetId[e]);
  if (asset === null || !asset.stepTime || !asset.clipTiming) return;
  const start = L.animationStart[e];
  const units = clockUnits(now, start, L.animationRate[e]);
  const fresh = L.eventStart[e] !== start + 1;
  const from = fresh ? 0 : L.eventUnits[e];
  if (units < from) return;
  const told = L.eventUnits[e];
  if (Atomics.compareExchange(L.eventUnits, e, told, units + 1) !== told) return;
  if (fresh) L.eventStart[e] = start + 1;
  const clip = L.clipId[e];
  const at = clip * CLIP_TIMING_WORDS;
  if (at + CLIP_TIMING_WORDS > asset.clipTiming.length) return;
  const duration = asset.clipTiming[at + 2];
  const loopStart = asset.clipTiming[at + 3];
  const s0 = asset.clipFrameStart[clip];
  const n = asset.clipFrameCount[clip];
  const stepTime = asset.stepTime;
  const bits = asset.frameEvents;
  if (from <= duration) {
    for (let i = 0; i < n; i++) {
      const t = stepTime[s0 + i];
      if (t >= from && t <= units && bits[s0 + i] !== 0) tell(e, asset, bits[s0 + i]);
    }
  }
  if (L.loop[e] === 0 || duration <= loopStart || units < duration) return;
  const period = duration - loopStart;
  let k0 = from <= duration ? 1 : 1 + Math.floor((from - duration) / period);
  const k1 = 1 + Math.floor((units - duration) / period);
  if (k1 - k0 > 1) k0 = k1 - 1;
  for (let k = k0; k <= k1; k++) {
    const base = duration + (k - 1) * period - loopStart;
    for (let i = 0; i < n; i++) {
      const st = stepTime[s0 + i];
      if (st < loopStart || bits[s0 + i] === 0) continue;
      const t = base + st;
      if (t >= from && t <= units) tell(e, asset, bits[s0 + i]);
    }
  }
}

/** logicWorker.js _scanListLpcEvents, as it is. */
function jsPass(list, from, to, now) {
  const active = Transform.active;
  const lpc = LpcAnimComponent.active;
  const rate = LpcAnimComponent.animationRate;
  for (let idx = from; idx < to; idx++) {
    const e = list[1 + idx];
    if (active[e] === 0 || lpc[e] === 0 || !(rate[e] > 0)) continue;
    lpcEventsAt(e, now);
  }
}

/** logicWorker.js _lpcEventStepsAt: lpcEventsAt over the clip's steps with an event alone (asset.eventSteps). */
function eventStepsAt(e, now, asset) {
  const L = LpcAnimComponent;
  const start = L.animationStart[e];
  const units = clockUnits(now, start, L.animationRate[e]);
  const fresh = L.eventStart[e] !== start + 1;
  const from = fresh ? 0 : L.eventUnits[e];
  if (units < from) return;
  const told = L.eventUnits[e];
  if (Atomics.compareExchange(L.eventUnits, e, told, units + 1) !== told) return;
  if (fresh) L.eventStart[e] = start + 1;
  const clip = L.clipId[e];
  const at = clip * CLIP_TIMING_WORDS;
  if (at + CLIP_TIMING_WORDS > asset.clipTiming.length) return;
  const duration = asset.clipTiming[at + 2];
  const loopStart = asset.clipTiming[at + 3];
  const j0 = asset.clipEventStart[clip];
  const j1 = asset.clipEventStart[clip + 1];
  const steps = asset.eventSteps;
  const stepTime = asset.stepTime;
  const bits = asset.frameEvents;
  if (from <= duration) {
    for (let j = j0; j < j1; j++) {
      const s = steps[j];
      const t = stepTime[s];
      if (t >= from && t <= units) tell(e, asset, bits[s]);
    }
  }
  if (L.loop[e] === 0 || duration <= loopStart || units < duration) return;
  const period = duration - loopStart;
  let k0 = from <= duration ? 1 : 1 + Math.floor((from - duration) / period);
  const k1 = 1 + Math.floor((units - duration) / period);
  if (k1 - k0 > 1) k0 = k1 - 1;
  for (let k = k0; k <= k1; k++) {
    const base = duration + (k - 1) * period - loopStart;
    for (let j = j0; j < j1; j++) {
      const s = steps[j];
      const st = stepTime[s];
      if (st < loopStart) continue;
      const t = base + st;
      if (t >= from && t <= units) tell(e, asset, bits[s]);
    }
  }
}

/** logicWorker.js _lpcEventsNext. */
function eventsNext(e, now) {
  const L = LpcAnimComponent;
  const seen = L.eventNext[e];
  const asset = AdobeAnimRegistry.getAsset(L.assetId[e]);
  if (asset !== null && asset.stepTime && asset.clipTiming) eventStepsAt(e, now, asset);
  const next = lpcNextEventUnit(AdobeAnimRegistry.getAsset(L.assetId[e]), L.clipId[e], L.loop[e], L.eventUnits[e]);
  Atomics.compareExchange(L.eventNext, e, seen, next);
}

/** logicWorker.js _scanEvents; `counts` the kernel's calls. */
function scanPass(k, scan, table, ids, skip, from, to, now, counts) {
  const chunk = k.ids;
  for (let pos = from; pos < to; pos += SCAN_CHUNK) {
    const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
    const n = end - pos;
    chunk.set(ids.subarray(skip + pos, skip + end));
    let at = scan(table, 0, n, now);
    counts.calls++;
    while (at < n) {
      eventsNext(chunk[at], now);
      at = scan(table, at + 1, n, now);
      counts.calls++;
    }
  }
}

const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

function checksum(n) {
  let h = heard.hash;
  const a = LpcAnimComponent.eventStart;
  const b = LpcAnimComponent.eventUnits;
  for (let i = 0; i < n; i++) h = Math.imul(Math.imul(h ^ a[i], 0x01000193) ^ b[i], 0x01000193);
  return h >>> 0;
}

/**
 * One case: per side, the median ms a frame of the pass over `reps` reps of `frames` frames (after two warm-up reps,
 * the first with every character's first scan), ns a character, the events heard and kernel calls a frame, and the
 * checksum. `wasmBytes` the scan kernel's module (tests/fixtures/wasm/animScan.wasm).
 */
export async function benchEvents(wasmBytes, {
  n = 100000, mix = 'walk', order = 'ordered', cold = true, frames = 60, reps = 7, sides = ['js', 'simd'], seed = 0x5eed0006,
} = {}) {
  if (!(mix in ACTION)) throw new Error(`lpcEventScanCases: mix ${mix}`);
  const module = await WebAssembly.compile(wasmBytes);
  const result = { n, mix, order, cold, frames, reps };
  for (const side of sides) {
    Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
    Time._setSimNow(NOW0);
    const w = crowd(n, mix, order, seed);
    heard.count = 0;
    heard.hash = 0x811c9dc5;
    const counts = { calls: 0 };
    const len = w.list[0];
    let pass;
    if (side === 'js') {
      pass = (now) => jsPass(w.list, 0, len, now);
    } else if (side === 'simd' || side === 'shared') {
      const instance = await WebAssembly.instantiate(module, { env: { memory: w.memory } });
      const kernel = animScanKernelOf(instance.exports, w.memory, { logicScanByte: w.scanByte, entities: n }, 0);
      const L = LpcAnimComponent;
      const table = writeEventScanTable(kernel, 0, Transform.active, L.active, L.animationRate, L.animationStart, L.eventStart,
        L.eventUnits, L.eventNext);
      if (table < 0) throw new Error('lpcEventScanCases: a column outside the memory');
      const scan = side === 'shared' ? kernel.eventScanShared : kernel.eventScan;
      pass = (now) => scanPass(kernel, scan, table, w.list, 1, 0, len, now, counts);
    } else throw new Error(`lpcEventScanCases: side ${side}`);
    const rand = mulberry32(seed ^ 0x9e3779b9);
    let frame = 0;
    const perRep = [];
    for (let r = 0; r < reps + 2; r++) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        const now = (NOW0 + Math.floor((frame++ * 1000) / 60)) >>> 0;
        Time._setSimNow(now);
        if (mix === 'replay') replay(rand, n);
        if (cold) evict();
        const t0 = performance.now();
        pass(now);
        ms += performance.now() - t0;
      }
      if (r >= 2) perRep.push(ms / frames);
    }
    Time.unbind();
    const sorted = perRep.slice().sort((a, b) => a - b);
    const ms = sorted[reps >> 1];
    result[side] = {
      msPerFrame: ms, nsPerCharacter: (ms * 1e6) / n, min: sorted[0], max: sorted[reps - 1],
      eventsPerFrame: heard.count / frame, callsPerFrame: counts.calls / frame, checksum: checksum(n),
    };
  }
  const sums = sides.map((s) => result[s].checksum);
  result.same = sums.every((c) => c === sums[0]);
  return result;
}

/**
 * The plan's cases: the footfall crowd in order (the premise's), the same without events, the owner scene's shooting
 * loop, replays; the footfalls with gaps, as a decimated bucket and shuffled; the several-workers form; 400 000.
 */
export const EVENT_CASES = [
  { n: 100000, mix: 'walk', order: 'ordered' },
  { n: 100000, mix: 'quiet', order: 'ordered' },
  { n: 100000, mix: 'shoot', order: 'ordered' },
  { n: 100000, mix: 'replay', order: 'ordered' },
  { n: 100000, mix: 'walk', order: 'gaps' },
  { n: 100000, mix: 'walk', order: 'stride4' },
  { n: 100000, mix: 'walk', order: 'shuffled' },
  { n: 100000, mix: 'walk', order: 'ordered', sides: ['js', 'shared'] },
  { n: 400000, mix: 'walk', order: 'ordered' },
];
