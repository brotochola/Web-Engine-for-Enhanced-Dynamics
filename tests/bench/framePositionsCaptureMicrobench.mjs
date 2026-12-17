#!/usr/bin/env node
/**
 * FO-1's kernel for E-661's capture (FRAME_OVERLAP_PLAN.md, "The capture: tear-free positions"; FO-0 and FO-2 gate on
 * it: 0.3 ms or less at p95 for 56 000 entities): the copy the last logic worker to finish makes of the frame's
 * positions into a slot of a ring of five, before it rings the bell. Node, no browser.
 *
 * What it copies, 24 bytes an entity, bound here through the shipped classes (a column that changes type or place in
 * src/ moves the bench with it):
 *   Transform.x, y, rotC, rotS  Float32Array  the pose channels, one column of n each: Box2D's heap with physics, the
 *                                             Weed pose memory without (createWeedPosePayload, bindWeedPoseFields)
 *   Transform.z                 Float32Array  Transform's block (Component.initializeArrays)
 *   Transform.active            Uint8Array    the same block
 *   SpriteRenderer.active       Uint8Array    SpriteRenderer's block
 *   Messages.spawnGen           Uint16Array   a memory of its own (Messages.createBuffers)
 * The slot keeps the same eight columns in the same classes (a struct of arrays, each column on a 64-byte line), so its
 * readers point their columns at it. The ring is five slots in one SharedArrayBuffer, taken in turn (the oldest, as
 * FO-2's writer takes it when no pin holds it). The slot's header (frame, camera, sim time, latency stamp) is a few
 * words and is left out.
 *
 * Variants (each a function here: FO-2 has no shipped capture yet; once it lands, this calls it):
 *   columns     (a) every column's rows below the pool's high-water mark, by TypedArray.prototype.set of a subarray:
 *               eight copies and eight views a capture. FO-2 as written ("every entity in use", "the copy is of the
 *               rows in use") is this copy, so there is no separate (c).
 *   activeLoop  (b) the keys whole by set (Transform.active, SpriteRenderer.active, spawnGen: 4 bytes a row; a row freed
 *               since the slot's last use needs its 0 written), then one loop over the rows that copies the pose (20
 *               bytes) of those whose Transform.active is not 0.
 * Both write the same bytes: the fixture's free rows hold a pose of zeros (a scene's keep their last one, which no reader
 * reads past the row's active byte), and before timing, each size checks every variant's slot against `columns`' byte
 * for byte, and `columns`' against the source.
 *
 * Source states (--source):
 *   warm   copies back to back: the source and the ring stay in cache as far as they fit (from 56 000 entities on, the
 *          source and the five slots, 7.7 MB, pass the 4 MB L3 of the Ryzen 4800H's CCX), and with no gap between
 *          copies each one's stores meet the write-back of the one before: a copy once a frame has that gap
 *   cold   a 32 MB sweep before each copy (untimed): nothing in cache, the worst case
 *   other  a worker thread rewrites every source row (the same values) before each copy, as logic and physics write them
 *          on other cores in a scene: the closest of the three to the frame
 * The MB/s printed are of the rows in use (size × 24 bytes) a second at p50, whatever the variant writes.
 *
 * Fixture: rows [0, size) in use; active rows come in runs (mean --run rows, --active of the rows), 90 % of them with a
 * sprite. Each copy is timed alone (performance.now); p50 and p95 over --frames copies a case, in --rounds rounds whose
 * variant order rotates, after a normal compile on short calls (warmNormalCompile) and --warmup copies a variant.
 *
 *   node tests/bench/framePositionsCaptureMicrobench.mjs [--sizes 16000,56000,65536,262144]
 *     [--variants columns,activeLoop] [--source warm,cold,other] [--active 0.8] [--run 32]
 *     [--frames 1000] [--warmup 100] [--rounds 5] [--seed 661] [--output path]
 */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Messages } from '../../src/core/messages.js';
import { bindWeedPoseFields, createWeedPosePayload } from '../../src/box2d/box2dHotFields.js';
import {
  bindEntityIdWidth,
  ENTITY_ID_WIDTH_16,
  ENTITY_ID_WIDTH_32,
  MAX_ENTITIES_U16,
} from '../../src/util/entityIdWidth.js';
import { checksumInts, isCli, mulberry32, parseArgs, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { machineState } from './wasmKernelHelpers.mjs';

const RING_SLOTS = 5;
const BYTES_PER_ENTITY = 24;
/** FO-0's and FO-2's gate on the capture. */
const GATE = { entities: 56000, p95Ms: 0.3 };
/** Of the active rows, those with a SpriteRenderer. */
const SPRITE_SHARE = 0.9;

/** The capture's columns in the slot's order (the source object has the same names, in the same order). */
const COLUMNS = [
  ['x', Float32Array],
  ['y', Float32Array],
  ['rotC', Float32Array],
  ['rotS', Float32Array],
  ['z', Float32Array],
  ['spawnGen', Uint16Array],
  ['tActive', Uint8Array],
  ['srActive', Uint8Array],
];

/** One shape for the source and every slot, so the copies see one map. */
function columnSet(x, y, rotC, rotS, z, spawnGen, tActive, srActive) {
  return { x, y, rotC, rotS, z, spawnGen, tActive, srActive };
}

// ─── The copies ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** (a) every column's rows below the high-water mark `hw`, one set of a subarray each. */
function captureColumns(src, dst, hw) {
  dst.x.set(src.x.subarray(0, hw));
  dst.y.set(src.y.subarray(0, hw));
  dst.rotC.set(src.rotC.subarray(0, hw));
  dst.rotS.set(src.rotS.subarray(0, hw));
  dst.z.set(src.z.subarray(0, hw));
  dst.spawnGen.set(src.spawnGen.subarray(0, hw));
  dst.tActive.set(src.tActive.subarray(0, hw));
  dst.srActive.set(src.srActive.subarray(0, hw));
}

/** (b) the keys whole, then the pose of the rows whose Transform.active is not 0. */
function captureActive(src, dst, hw) {
  dst.spawnGen.set(src.spawnGen.subarray(0, hw));
  dst.tActive.set(src.tActive.subarray(0, hw));
  dst.srActive.set(src.srActive.subarray(0, hw));
  const active = src.tActive;
  const sx = src.x;
  const sy = src.y;
  const sc = src.rotC;
  const ss = src.rotS;
  const sz = src.z;
  const dx = dst.x;
  const dy = dst.y;
  const dc = dst.rotC;
  const ds = dst.rotS;
  const dz = dst.z;
  for (let i = 0; i < hw; i++) {
    if (active[i] === 0) continue;
    dx[i] = sx[i];
    dy[i] = sy[i];
    dc[i] = sc[i];
    ds[i] = ss[i];
    dz[i] = sz[i];
  }
}

const VARIANTS = { columns: captureColumns, activeLoop: captureActive };

// ─── The fixture ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The shipped columns for `n` entities, as a scene without physics binds them. */
function bindSource(n) {
  bindEntityIdWidth(n > MAX_ENTITIES_U16 ? ENTITY_ID_WIDTH_32 : ENTITY_ID_WIDTH_16);
  bindWeedPoseFields(createWeedPosePayload(n));
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(n)), n);
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(n)), n);
  Messages.bind(Messages.createBuffers(1, 16, n), false);
  const src = columnSet(
    Transform.x, Transform.y, Transform.rotC, Transform.rotS, Transform.z,
    Messages.spawnGen, Transform.active, SpriteRenderer.active,
  );
  for (const [name, Type] of COLUMNS) {
    if (!(src[name] instanceof Type) || src[name].length < n) {
      throw new Error(`${name}: ${src[name]?.constructor?.name} of ${src[name]?.length}, the bench copies a ${Type.name} of ${n}`);
    }
  }
  return src;
}

/** Active rows in runs (mean `runMean`), free runs between them so `activeShare` of the rows are active. */
function fillSource(src, n, rnd, activeShare, runMean) {
  const freeMean = activeShare >= 1 ? 0 : (runMean * (1 - activeShare)) / activeShare;
  let active = activeShare > 0;
  let activeRows = 0;
  let sprites = 0;
  let i = 0;
  while (i < n) {
    const mean = active ? runMean : freeMean;
    const end = Math.min(n, i + Math.max(1, Math.round(-Math.log(1 - rnd()) * mean)));
    for (; i < end; i++) {
      // A despawn moves the generation too: free rows have one.
      src.spawnGen[i] = 1 + ((rnd() * 65534) | 0);
      if (active) {
        src.tActive[i] = 1;
        const sprite = rnd() < SPRITE_SHARE ? 1 : 0;
        src.srActive[i] = sprite;
        sprites += sprite;
        src.x[i] = 1 + rnd() * 8191;
        src.y[i] = 1 + rnd() * 8191;
        const a = rnd() * 6.283185307179586;
        src.rotC[i] = Math.cos(a);
        src.rotS[i] = Math.sin(a);
        src.z[i] = 0.5 + rnd() * 63;
        activeRows++;
      } else {
        src.tActive[i] = 0;
        src.srActive[i] = 0;
        src.x[i] = 0;
        src.y[i] = 0;
        src.rotC[i] = 0;
        src.rotS[i] = 0;
        src.z[i] = 0;
      }
    }
    if (activeShare > 0 && activeShare < 1) active = !active;
  }
  return { activeRows, sprites };
}

const align64 = (n) => (n + 63) & ~63;

/**
 * Bytes before each slot column. The Weed pose memory's columns are n * 4 bytes apart, a multiple of 4 KB at 65 536 and
 * 262 144 rows: slot columns laid end to end would sit at the same 4 KB page offsets as the source's, and a row's loads
 * would wait on the stores of the row before (4K aliasing: activeLoop's p50 at 65 536 rows, warm, read 0.76 ms with the
 * columns end to end, 0.40 staggered; columns' did not move). FO-2 chooses its slot's layout; this one avoids it.
 */
const SLOT_STAGGER = 320;

/** Five slots of `n` rows in one SharedArrayBuffer. */
function makeRing(n) {
  const at = {};
  let bytes = 0;
  for (const [name, Type] of COLUMNS) {
    bytes += SLOT_STAGGER;
    at[name] = bytes;
    bytes = align64(bytes + n * Type.BYTES_PER_ELEMENT);
  }
  const sab = new SharedArrayBuffer(bytes * RING_SLOTS);
  const slots = [];
  for (let s = 0; s < RING_SLOTS; s++) {
    const base = s * bytes;
    slots.push(columnSet(
      new Float32Array(sab, base + at.x, n),
      new Float32Array(sab, base + at.y, n),
      new Float32Array(sab, base + at.rotC, n),
      new Float32Array(sab, base + at.rotS, n),
      new Float32Array(sab, base + at.z, n),
      new Uint16Array(sab, base + at.spawnGen, n),
      new Uint8Array(sab, base + at.tActive, n),
      new Uint8Array(sab, base + at.srActive, n),
    ));
  }
  return { sab, slotBytes: bytes, slots, cursor: 0 };
}

const slotBytesOf = (ring, s) => new Uint8Array(ring.sab, s * ring.slotBytes, ring.slotBytes);
const columnBytes = (v, n) => new Uint8Array(v.buffer, v.byteOffset, n * v.BYTES_PER_ELEMENT);

/** Every variant's slot against `columns`', byte for byte, and `columns`' against the source; the slot's checksum. */
function checkSlots(src, ring, n, names) {
  const slot = ring.slots[0];
  const bytes = slotBytesOf(ring, 0);
  bytes.fill(0);
  captureColumns(src, slot, n);
  for (const [name] of COLUMNS) {
    if (Buffer.compare(columnBytes(slot[name], n), columnBytes(src[name], n)) !== 0) {
      throw new Error(`columns: the slot's ${name} differs from the source`);
    }
  }
  const want = bytes.slice();
  const checksum = checksumInts(new Uint32Array(ring.sab, 0, ring.slotBytes >> 2));
  for (const name of names) {
    bytes.fill(0);
    VARIANTS[name](src, slot, n);
    if (Buffer.compare(bytes, want) !== 0) {
      let at = 0;
      while (bytes[at] === want[at]) at++;
      throw new Error(`${name}: its slot differs from columns' at byte ${at} of ${ring.slotBytes}`);
    }
  }
  return checksum;
}

// ─── Source states ──────────────────────────────────────────────────────────────────────────────────────────────────

/** --source cold: past the last-level cache (4 MB a CCX on the Ryzen 4800H), a word written a line. */
const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

const GO = 1;
const DONE = 2;
const STOP = 3;

// --source other: on each GO, a store of every source row's value back into it (the data stays, the lines' owner moves
// to the writer's core), column by column, then DONE.
const WRITER = `
const { workerData } = require('node:worker_threads');
const { control, columns } = workerData;
const flag = new Int32Array(control);
function rw32(v) { for (let i = 0; i < v.length; i++) v[i] = v[i]; }
function rw16(v) { for (let i = 0; i < v.length; i++) v[i] = v[i]; }
function rw8(v) { for (let i = 0; i < v.length; i++) v[i] = v[i]; }
const jobs = columns.map((c) => c.bytes === 4
  ? () => rw32(new Uint32Array(c.buffer, c.byteOffset, c.length))
  : c.bytes === 2 ? () => rw16(new Uint16Array(c.buffer, c.byteOffset, c.length))
  : () => rw8(new Uint8Array(c.buffer, c.byteOffset, c.length)));
for (;;) {
  let f;
  while ((f = Atomics.load(flag, 0)) !== ${GO} && f !== ${STOP}) Atomics.wait(flag, 0, f);
  if (f === ${STOP}) break;
  for (const job of jobs) job();
  Atomics.store(flag, 0, ${DONE});
  Atomics.notify(flag, 0);
}
`;

async function startWriter(src, n) {
  const control = new SharedArrayBuffer(64);
  const flag = new Int32Array(control);
  const columns = COLUMNS.map(([name]) => {
    const v = src[name];
    return { buffer: v.buffer, byteOffset: v.byteOffset, length: n, bytes: v.BYTES_PER_ELEMENT };
  });
  const worker = new Worker(WRITER, { eval: true, workerData: { control, columns } });
  await once(worker, 'online');
  return {
    rewrite() {
      Atomics.store(flag, 0, GO);
      Atomics.notify(flag, 0);
      let f;
      while ((f = Atomics.load(flag, 0)) !== DONE) Atomics.wait(flag, 0, f);
    },
    async stop() {
      const exited = once(worker, 'exit');
      Atomics.store(flag, 0, STOP);
      Atomics.notify(flag, 0);
      await exited;
    },
  };
}

// ─── Timing ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `frames` copies of `fn` into the ring's next slots, each timed alone after `prep` (untimed), into `out` from `at`. */
function timeCopies(fn, src, ring, n, frames, prep, out, at) {
  const slots = ring.slots;
  for (let f = 0; f < frames; f++) {
    if (prep !== null) prep();
    const slot = slots[ring.cursor];
    ring.cursor = ring.cursor === RING_SLOTS - 1 ? 0 : ring.cursor + 1;
    const t0 = performance.now();
    fn(src, slot, n);
    const ms = performance.now() - t0;
    if (out !== null) out[at + f] = ms;
  }
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

function summarize(samples) {
  const s = Float64Array.from(samples).sort();
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i];
  return { samples: s.length, p50Ms: pct(s, 0.5), p95Ms: pct(s, 0.95), meanMs: sum / s.length, minMs: s[0], maxMs: s[s.length - 1] };
}

/**
 * @param {{ sizes?: number[], variants?: string[], sources?: string[], active?: number, run?: number, frames?: number,
 *   warmup?: number, rounds?: number, seed?: number }} [opts]
 */
export async function runFramePositionsCapture({
  sizes = [16000, 56000, 65536, 262144],
  variants = Object.keys(VARIANTS),
  sources = ['warm', 'cold', 'other'],
  active = 0.8,
  run = 32,
  frames = 1000,
  warmup = 100,
  rounds = 5,
  seed = 661,
} = {}) {
  for (const v of variants) if (!VARIANTS[v]) throw new Error(`unknown variant ${v} (${Object.keys(VARIANTS).join(', ')})`);
  for (const s of sources) if (!['warm', 'cold', 'other'].includes(s)) throw new Error(`unknown source ${s} (warm, cold, other)`);
  if (!(active > 0 && active <= 1)) throw new Error(`--active ${active}: a share in (0, 1]`);
  const perRound = Math.ceil(frames / rounds);
  const cases = {};
  const fixtures = {};
  for (const n of sizes) {
    const src = bindSource(n);
    const fill = fillSource(src, n, mulberry32(seed ^ n), active, run);
    const ring = makeRing(n);
    const checksum = checkSlots(src, ring, n, variants);
    fixtures[n] = { ...fill, slotBytes: ring.slotBytes, ringBytes: ring.slotBytes * RING_SLOTS, checksum };
    console.log(`${n} entities: ${fill.activeRows} active (${fill.sprites} with a sprite), slot ${(ring.slotBytes / 1048576).toFixed(2)} MB, ring ${((ring.slotBytes * RING_SLOTS) / 1048576).toFixed(1)} MB; slots identical, checksum ${checksum}`);
    // A normal compile first, on short calls into the same columns (HOW_WE_MEASURE, "Which tier it timed").
    for (const name of variants) warmNormalCompile(() => VARIANTS[name](src, ring.slots[0], 256));
    for (const source of sources) {
      const writer = source === 'other' ? await startWriter(src, n) : null;
      if (writer !== null) {
        // The writer's pass, round trip: a time well above zero says its stores ran.
        const t = [];
        for (let k = 0; k < 21; k++) {
          const t0 = performance.now();
          writer.rewrite();
          t.push(performance.now() - t0);
        }
        fixtures[n].writerRoundTripMs = t.sort((a, b) => a - b)[10];
        console.log(`  other: the writer's pass and hand-back ${fixtures[n].writerRoundTripMs.toFixed(3)} ms (median of 21)`);
      }
      const prep = source === 'cold' ? evict : writer !== null ? writer.rewrite : null;
      const samples = {};
      for (const name of variants) {
        samples[name] = new Float64Array(perRound * rounds);
        timeCopies(VARIANTS[name], src, ring, n, warmup, prep, null, 0);
      }
      for (let r = 0; r < rounds; r++) {
        for (let k = 0; k < variants.length; k++) {
          const name = variants[(r + k) % variants.length];
          timeCopies(VARIANTS[name], src, ring, n, perRound, prep, samples[name], r * perRound);
        }
      }
      if (writer !== null) await writer.stop();
      for (const name of variants) {
        const st = summarize(samples[name]);
        const key = `${name}.${n}.${source}`;
        cases[key] = {
          variant: name,
          n,
          source,
          ...st,
          opsPerSec: 1000 / st.p50Ms,
          mbPerSec: (n * BYTES_PER_ENTITY) / 1048576 / (st.p50Ms / 1000),
          seed,
          checksum,
        };
        console.log(`  ${source.padEnd(5)} ${name.padEnd(10)} p50 ${st.p50Ms.toFixed(4)} ms  p95 ${st.p95Ms.toFixed(4)} ms  (mean ${st.meanMs.toFixed(4)}, min ${st.minMs.toFixed(4)}, max ${st.maxMs.toFixed(4)}; ${Math.round(cases[key].mbPerSec)} MB/s at p50)`);
      }
    }
  }
  const gate = {};
  for (const source of sources) {
    for (const name of variants) {
      const c = cases[`${name}.${GATE.entities}.${source}`];
      if (c) gate[`${name}.${source}`] = { p95Ms: c.p95Ms, pass: c.p95Ms <= GATE.p95Ms };
    }
  }
  return { cases, fixtures, gate };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const list = (v, d) => (v === undefined ? d : String(v).split(','));
  const opts = {
    sizes: list(args.sizes, ['16000', '56000', '65536', '262144']).map(Number),
    variants: list(args.variants, Object.keys(VARIANTS)),
    sources: list(args.source, ['warm', 'cold', 'other']),
    active: Number(args.active ?? 0.8),
    run: Number(args.run ?? 32),
    frames: Number(args.frames ?? 1000),
    warmup: Number(args.warmup ?? 100),
    rounds: Number(args.rounds ?? 5),
    seed: Number(args.seed ?? 661),
  };
  const machine = machineState();
  const result = await runFramePositionsCapture(opts);
  for (const [k, g] of Object.entries(result.gate)) {
    console.log(`gate ${GATE.entities} entities, p95 <= ${GATE.p95Ms} ms: ${k} ${g.p95Ms.toFixed(4)} ms ${g.pass ? 'pass' : 'FAIL'}`);
  }
  if (args.output) {
    writeReport(String(args.output), {
      kernel: 'framePositionsCapture',
      plan: 'FRAME_OVERLAP_PLAN.md: FO-1, gate of FO-0 and FO-2',
      bytesPerEntity: BYTES_PER_ENTITY,
      ringSlots: RING_SLOTS,
      gateRule: GATE,
      ...opts,
      machine,
      fixtures: result.fixtures,
      gate: result.gate,
      cases: result.cases,
    });
  }
}
