/**
 * WS-6 (E-711) premise: the logic worker's pass that tells a .lpc action's step events (logicWorker.js
 * _scanListLpcEvents → _lpcEventsAt: a compare-exchange and a walk of the clip's steps for every playing character,
 * every frame) on N walking characters of a type that defines onAnimationEvent. The worker's own methods run on a fake
 * `this` (tests/bench/workerHarness.mjs), the hook counted instead of called.
 *
 *   node tests/bench/lpcEventsScanMicrobench.mjs [--n 100000] [--mode cold|warm|both] [--cases today,quiet,...]
 *     [--frames 60] [--reps 7] [--output path]
 *
 * The character (`walker`, built with lpcPieceAsset as tests/node/animationEnd.test.js builds its 'mini'): `walk`, eight
 * steps of 125 ms looping (lpcCrowdScene's m01 walk), a footfall event 'step' on steps 1 and 5; `stroll`, the same walk
 * without events (m01's own walk has none). Every character faces down, plays at a seeded rate of 0.8 to 1.2 (as
 * lpcCrowdScene deals them) from a seeded point of its loop, so about two events a second each, spread over the frames.
 * A frame is 1000/60 ms of the sim clock.
 *
 * Cases:
 *   today      the worker's _scanListLpcEvents on the `walk` crowd: what a game with onAnimationEvent pays today
 *   quiet      the same on the `stroll` crowd: no event to tell, the same work
 *   reject3    the scan's own tests alone (Transform.active, LpcAnimComponent.active, animationRate), no call: what a
 *              loop that reads those columns pays in JavaScript
 *   nextJs     WS-6's design in JavaScript, a model of it, not engine code: a next-event unit per character (a bench
 *              array, the column the design appends), the clock read in the scan; a character whose clock has not
 *              reached it gets today's compare-exchange as a plain store (eventUnits = units + 1, the one-worker
 *              form), the rest run today's _lpcEventsAt and then take their next-event unit
 *   nextJsCas  the same with today's compare-exchange (the several-workers form)
 * today, nextJs and nextJsCas must tell the same events in the same order and leave the same eventUnits: the run says
 * so (the checksums), and fails when cases run together disagree.
 *
 * Modes: cold (E-597's: a 32 MB sweep between frames, the columns out of cache as the logic worker finds them after
 * its ticks) and warm. Each: the pass alone timed, `reps` + 2 runs of `frames` frames, the first two dropped, the median
 * of the rest in ms a frame.
 */
import { Transform } from '../../src/components/transform.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { CLIP_TIMING_WORDS, lpcPieceAsset } from '../../src/core/animationClips.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { CLOCK_MASK, clockUnits } from '../../src/util/animationClock.js';
import { checksumInts, isCli, mulberry32, parseArgs, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { loadWorker, quietly } from './workerHarness.mjs';

const ALL_CASES = ['today', 'quiet', 'reject3', 'nextJs', 'nextJsCas'];
/** The cases that tell events and must agree on them. */
const TELLING = ['today', 'nextJs', 'nextJsCas'];
/** A character without a next event (the design's column holds the unit of the next step with one). */
const NONE = 0xffffffff;
/** The sim time of the first frame (ms): every character is well into its loop. */
const NOW0 = 100000;
/** The design's scan takes the list a chunk at a time (JS_TO_WASM_SIMD_PLAN.md, "The scan shape"). */
const CHUNK = 4096;

/** The walk: eight steps of 125 ms, a footfall on steps 1 and 5 (`events` false: none). */
function walkSteps(events) {
  return Array.from({ length: 8 }, (_, i) => ({ f: `w${i}`, t: 125, ...(events && (i === 1 || i === 5) ? { events: ['step'] } : {}) }));
}

/** The character, its four directions alike. */
function registerWalker() {
  AdobeAnimRegistry.clearForSceneUnload();
  const four = (steps) => ({ up: steps, left: steps, down: steps, right: steps });
  const frames = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`w${i}`, { layers: [] }]));
  return AdobeAnimRegistry.register('walker', lpcPieceAsset('walker', {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {}, frames,
    actions: {
      walk: { loop: true, directions: four(walkSteps(true)) },
      stroll: { loop: true, directions: four(walkSteps(false)) },
    },
  }));
}

/** N characters playing `action`, each at a seeded rate from a seeded point of its loop; the list holds them in order. */
function buildCrowd(n, action) {
  for (const C of [Transform, LpcAnimComponent]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(n)), n);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(0);
  registerWalker();
  const rand = mulberry32(0x5eed0006);
  for (let e = 0; e < n; e++) {
    Transform.active[e] = 1;
    LpcAnimComponent.active[e] = 1;
    LpcAnimComponent.setAsset(e, 'walker', action, { playbackRate: 0.8 + rand() * 0.4 });
    // Its clock started up to 2 s before the sim's 0 (30 bits, as the clock counts).
    LpcAnimComponent.animationStart[e] = ((0 - Math.floor(rand() * 2000)) & CLOCK_MASK) >>> 0;
  }
  const list = new Uint32Array(n + 1);
  list[0] = n;
  for (let e = 0; e < n; e++) list[1 + e] = e;
  return list;
}

/**
 * The design's next-event unit: the first unit at or after `u` where clip `clip` of `asset` starts a step with an event,
 * as _lpcEventsAt counts the passes (the first pass at stepTime; pass k of a loop at duration + (k - 1) · period +
 * stepTime - loopStart); NONE when no step ahead has one.
 */
function nextEventUnit(asset, clip, loop, u) {
  const at = clip * CLIP_TIMING_WORDS;
  const duration = asset.clipTiming[at + 2];
  const loopStart = asset.clipTiming[at + 3];
  const s0 = asset.clipFrameStart[clip];
  const n = asset.clipFrameCount[clip];
  const stepTime = asset.stepTime;
  const bits = asset.frameEvents;
  let best = NONE;
  for (let i = 0; i < n; i++) {
    const t = stepTime[s0 + i];
    if (bits[s0 + i] !== 0 && t >= u && t < best) best = t;
  }
  if (loop === 0 || duration <= loopStart) return best;
  const period = duration - loopStart;
  const k0 = u <= duration ? 1 : 1 + Math.floor((u - duration) / period);
  for (let k = k0; k <= k0 + 1; k++) {
    const base = duration + (k - 1) * period - loopStart;
    for (let i = 0; i < n; i++) {
      const st = stepTime[s0 + i];
      if (st < loopStart || bits[s0 + i] === 0) continue;
      const t = base + st;
      if (t >= u && t < best) best = t;
    }
  }
  return best;
}

/** reject3: the scan's tests alone; how many characters passed them. */
function rejectPass(list, from, to) {
  const active = Transform.active;
  const lpc = LpcAnimComponent.active;
  const rate = LpcAnimComponent.animationRate;
  let playing = 0;
  for (let idx = from; idx < to; idx++) {
    const e = list[1 + idx];
    if (active[e] === 0 || lpc[e] === 0 || !(rate[e] > 0)) continue;
    playing++;
  }
  return playing;
}

/**
 * nextJs's scan of one chunk: the characters with something to tell (a new play, or a clock at or past their next
 * event) into `out`, in list order; the others' told range moved on as today's compare-exchange moves it, by a plain
 * store. Returns how many it kept.
 */
function nextScanChunk(list, from, to, now, next, out) {
  const L = LpcAnimComponent;
  const active = Transform.active;
  const lpc = L.active;
  const rate = L.animationRate;
  const start = L.animationStart;
  const eventStart = L.eventStart;
  const eventUnits = L.eventUnits;
  let kept = 0;
  for (let idx = from; idx < to; idx++) {
    const e = list[1 + idx];
    const r = rate[e];
    if (active[e] === 0 || lpc[e] === 0 || !(r > 0)) continue;
    const s = start[e];
    if (eventStart[e] === s + 1) {
      const units = clockUnits(now, s, r);
      if (units < eventUnits[e]) continue;
      if (units < next[e]) {
        eventUnits[e] = units + 1;
        continue;
      }
    }
    out[kept++] = e;
  }
  return kept;
}

/** nextJsCas's chunk: nextScanChunk with today's compare-exchange. */
function nextScanChunkCas(list, from, to, now, next, out) {
  const L = LpcAnimComponent;
  const active = Transform.active;
  const lpc = L.active;
  const rate = L.animationRate;
  const start = L.animationStart;
  const eventStart = L.eventStart;
  const eventUnits = L.eventUnits;
  let kept = 0;
  for (let idx = from; idx < to; idx++) {
    const e = list[1 + idx];
    const r = rate[e];
    if (active[e] === 0 || lpc[e] === 0 || !(r > 0)) continue;
    const s = start[e];
    if (eventStart[e] === s + 1) {
      const units = clockUnits(now, s, r);
      const told = eventUnits[e];
      if (units < told) continue;
      if (units < next[e]) {
        Atomics.compareExchange(eventUnits, e, told, units + 1);
        continue;
      }
    }
    out[kept++] = e;
  }
  return kept;
}

/** The kept characters: today's _lpcEventsAt, then the next step with an event after what it told. */
function tellKept(w, out, kept, now, next) {
  const L = LpcAnimComponent;
  for (let k = 0; k < kept; k++) {
    const e = out[k];
    w._lpcEventsAt(e, now);
    const asset = AdobeAnimRegistry.getAsset(L.assetId[e]);
    next[e] = asset === null ? 0 : nextEventUnit(asset, L.clipId[e], L.loop[e], L.eventUnits[e]);
  }
}

/** A buffer past the last-level cache, written a word a line (E-597's --cold). */
const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

/** One case: its world, its warm-up, then each mode's timing. */
async function runCase(kase, n, modes, frames, reps) {
  const list = buildCrowd(n, kase === 'quiet' ? 'stroll' : 'walk');
  const logic = await quietly(() => loadWorker('logicWorker.js', 'logicWorker'));
  const w = Object.create(Object.getPrototypeOf(logic));
  // The hook counted: a hash of who heard what, in order.
  let told = 0;
  let hash = 2166136261;
  w._deliverAnimationEvent = (e, name) => {
    told++;
    hash = Math.imul(hash ^ e ^ (name.length << 24), 16777619) >>> 0;
  };
  const next = new Uint32Array(n);
  const out = new Uint32Array(CHUNK);
  let kept = 0;
  let playing = 0;
  const pass = {
    today: (from, to, now) => w._scanListLpcEvents(list, from, to, now),
    quiet: (from, to, now) => w._scanListLpcEvents(list, from, to, now),
    reject3: (from, to) => {
      playing += rejectPass(list, from, to);
    },
    nextJs: (from, to, now) => {
      for (let at = from; at < to; at += CHUNK) {
        const k = nextScanChunk(list, at, Math.min(at + CHUNK, to), now, next, out);
        kept += k;
        tellKept(w, out, k, now, next);
      }
    },
    nextJsCas: (from, to, now) => {
      for (let at = from; at < to; at += CHUNK) {
        const k = nextScanChunkCas(list, at, Math.min(at + CHUNK, to), now, next, out);
        kept += k;
        tellKept(w, out, k, now, next);
      }
    },
  }[kase];
  let frame = 0;
  const nowOf = (f) => NOW0 + Math.floor((f * 1000) / 60);
  // Short calls first (normal TurboFan code, not OSR's), on the first 64 characters, the clock moving as in a game.
  warmNormalCompile(() => pass(0, Math.min(64, n), nowOf(frame++)));
  // Two seconds of frames on everyone: each character's first scan tells from its play's start (a burst), then steady.
  for (let f = 0; f < 120; f++) pass(0, n, nowOf(frame++));
  const steadyTold = told;
  const steadyKept = kept;
  const steadyFrame = frame;
  const results = {};
  for (const mode of modes) {
    const perRep = [];
    for (let r = 0; r < reps + 2; r++) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        if (mode === 'cold') evict();
        const now = nowOf(frame++);
        const t0 = performance.now();
        pass(0, n, now);
        ms += performance.now() - t0;
      }
      if (r >= 2) perRep.push(ms / frames);
    }
    perRep.sort((a, b) => a - b);
    const msPerFrame = perRep[reps >> 1];
    results[mode] = { msPerFrame, min: perRep[0], max: perRep[reps - 1], nsPerCharacter: (msPerFrame * 1e6) / n };
  }
  const timedFrames = frame - steadyFrame;
  Time.unbind();
  return {
    results,
    told,
    hash,
    eventUnits: checksumInts(LpcAnimComponent.eventUnits, n),
    eventsPerFrame: (told - steadyTold) / timedFrames,
    keptPerFrame: (kept - steadyKept) / timedFrames,
    playing: kase === 'reject3' ? playing : undefined,
  };
}

export async function runLpcEventsScanMicrobench({ n = 100000, modes = ['cold', 'warm'], cases = ALL_CASES, frames = 60, reps = 7, output = null } = {}) {
  const report = { name: 'lpc-events-scan', n, frames, reps, cases: {} };
  for (const kase of cases) {
    if (!ALL_CASES.includes(kase)) throw new Error(`lpcEventsScanMicrobench: no case '${kase}' (${ALL_CASES.join(', ')})`);
    const r = await runCase(kase, n, modes, frames, reps);
    report.cases[kase] = r;
    for (const [mode, c] of Object.entries(r.results)) {
      console.log(`${kase.padEnd(9)} ${mode} ${c.msPerFrame.toFixed(3)} ms/frame for ${n} (${c.nsPerCharacter.toFixed(1)} ns each; `
        + `${c.min.toFixed(3)}..${c.max.toFixed(3)})`);
    }
    const kept = kase.startsWith('next') ? `, ${r.keptPerFrame.toFixed(0)} kept a frame` : '';
    console.log(`${kase.padEnd(9)} ${r.eventsPerFrame.toFixed(0)} events a frame${kept}; told ${r.told}, hash ${r.hash}, eventUnits ${r.eventUnits}`);
  }
  const telling = TELLING.filter((k) => k in report.cases);
  for (const k of telling.slice(1)) {
    const a = report.cases[telling[0]];
    const b = report.cases[k];
    if (a.told !== b.told || a.hash !== b.hash || a.eventUnits !== b.eventUnits) {
      throw new Error(`lpcEventsScanMicrobench: ${k} told ${b.told} (hash ${b.hash}, eventUnits ${b.eventUnits}) where ${telling[0]} `
        + `told ${a.told} (hash ${a.hash}, eventUnits ${a.eventUnits})`);
    }
  }
  if (output) writeReport(output, report);
  return report;
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const mode = String(args.mode ?? 'both');
  await runLpcEventsScanMicrobench({
    n: args.n ?? 100000,
    modes: mode === 'both' ? ['cold', 'warm'] : [mode],
    cases: args.cases ? String(args.cases).split(',') : ALL_CASES,
    frames: args.frames ?? 60,
    reps: args.reps ?? 7,
    output: args.output ? String(args.output) : null,
  });
}
