#!/usr/bin/env node
/**
 * E-177: Pixi's pack of a y-sorted frame on Predator's shape (14 000 queue rows, all drawn in the painter's order; the
 * sprite rows' keys are entities of 42 600, ascending in the queue's order; 200 rows without a key; a twentieth of the
 * sprites change a static every frame, E-177 step 0), through gpuPack.wasm on one shared memory, as Pixi packs it (a
 * gather: Pixi's binding has no inverse, W9c):
 *   - keyed: E-177's, pack_sprites_keyed_rows (gathering in the painter's order; E-201: the instance is the slot's queue
 *            row, its pose read by row): the row and the slot in draw order (8 bytes a sprite), the statics compared with
 *            the key table and the changed ones listed as updates (64 bytes each). Its rows must be the painter's list.
 * Each frame changes its rows' textures outside the timed call. `order` is `random` (the painter's order unrelated to
 * the queue's, Predator's) or `near` (the queue's order with a tenth of the rows moved a little). E-189: `marked` also
 * sets the changed bit on each frame's changed rows (clearing the frame before's), as pre-render's emit marks a sprite
 * whose texture moved, so the keyed pack lists them as updates (without it only the keyless rows go up). `marked:
 * 'texture'` marks them for their texture alone (with the texture-only bit, preRenderEmit.c KEY_TEX_ONLY) and gives the
 * pack room for texture updates: a tree whose pack knows them sends 8 bytes a row, one that does not sends the row whole
 * (its key reads as one without a key), so the two trees' times compare what a texture-only change costs each.
 * E-387: `gbuf` also times the instances' G-buffer words (gbufWord.js), from each entity's SpriteRenderer.gbufFlags,
 * ShadowCaster.selfShadow and (`gbuf: 'bands'`, the painter's zIndex bands) SpriteRenderer.zIndex, columns of the memory
 * as the scene keeps them there:
 *   - keyedWords: the keyed pack, then the words in JavaScript from the key column (writeGbufWords: Pixi's frame today);
 *   - keyedGbuf: the keyed pack writing them itself, then their copy out of the memory (commitGbuf's), where the tree's
 *            pack takes the columns (it says so in keyed.gbufWritten). Its words must be keyedWords'.
 *   - keyedGbufKept: E-455's, keyedGbuf with the copy only when the pack says a slot's words changed (keyed.gbufChanged,
 *            as commitGbuf takes it; a tree whose pack does not say copies every frame). The frames change textures,
 *            not the words' columns, so a tree whose pack says copies none after the first.
 *   - keyedGbufStatics: E-455 step 3's, without bands: each slot's word in its statics update, none a drawn instance,
 *            nothing to copy (keyed.gbufStatics, where the tree's pack has the form: it says so in keyed.gbufInStatics).
 * E-193: `particles` (a fraction of the rows, 0 for none) makes the queue's last rows CPU particles as Predator emits
 * them since E-492: keyed by slot (keys past the sprites', ascending), every one marked every frame, a third of them a
 * new alpha each frame (the rest send nothing, their statics held). Predator crowd 2.5 by night draws about 2 000 of
 * 9 000 rows so (`--rows 9000 --particles 0.22 --dirty 0.04 --marked texture`), light3d about 5 000 of 41 000.
 * The keyed pack gets its marks (E-193's scratch, a bit a row), which a tree without them ignores.
 * E-361: `evict` (MB, 0 for none) walks a buffer of that size between frames (outside the timed call, a word a 64-byte
 * line), so a frame finds the memory's lines where Pixi's frame finds them, out of the caches, and not where the frame
 * before left them: the held words (48 bytes a key) a texture-only mark reads are then a miss each, as in the scene
 * (keyedPackProbe --mode texalternate: 0.33-0.49 ms a call for 3 300-3 700 marks in Predator crowd 2.5 light3d). Predator
 * light3d's shape: `--rows 44000 --entities 90000 --dirty 0.08 --marked texture --particles 0.12 --evict 16`. The keyed
 * pack also gets the held texture words (one u32 a key, after the rest), which a tree without them ignores.
 *
 *   node tests/bench/gpuPackKeyedMicrobench.mjs [--rows 14000] [--entities 42600] [--dirty 0.05] [--order random|near]
 *     [--marked [texture]] [--particles 0] [--particle-change 0.333] [--particle-held 1] [--gbuf [bands]] [--evict 0]
 *     [--frames 61]
 *     [--output path]
 * N-521: `--order queue` draws the queue's order with no index list (the particles stress scene's shape), and
 * `--particle-change` is the share of particles given a new alpha each frame (0: every marked particle holds still, so the
 * pack compares them all and sends none). `--particle-held 0` packs without the particles' short held words
 * (keyed.particleHeldByte 0), which a tree that has them compares four still particle rows at once against; the pack
 * gets its results' words (keyed.extraByte) and the held texture words as Pixi lays them out (two words a key).
 * `--change tint` makes each frame's changes flip a row's tint instead of its texture (keyedPackStressScene's churn: the
 * statics' colour word alone changes).
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/gpuPackKeyedMicrobench.mjs --args '{"order":"random"}'
 *
 * Reports the median ms of a pack, a checksum of the rows drawn (the painter's list) or of the words, and the keyed case's
 * updates a frame. Browser-safe (chromeKernel.mjs runs `run`); the Node helpers load only from the command line.
 */
import { GPU_INDEXED_SLOT_FLOATS, GPU_SPACE_WORLD, makePackContext } from '../../src/render/gpuQueueLayout.js';
import * as client from '../../src/render/gpuPackClient.js';
import { writeGbufWords } from '../../src/render/gbufWord.js';

const KEY_NONE = 0xffffffff;
const KEY_CHANGED = 0x80000000;
const KEY_TEX_ONLY = 0x40000000;
const KEYLESS = 200;
// The key table and the updates (gpuPack.c KEYED_ROW_WORDS), for a tree that has them.
const ROW_WORDS = 16;
// E-361 (DX-GPUANIM phase 4): the held texture words a key (gpuPackClient.js GPU_KEYED_HELD_TEX_WORDS).
const HELD_TEX_WORDS = 2;
// N-521: a particle's short held words (gpuPackClient.js GPU_KEYED_PARTICLE_HELD_WORDS).
const PARTICLE_HELD_WORDS = 4;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function setup(rows, entities, orderKind, particleRows = 0) {
  const keyRows = entities + rows;
  // E-492: and the held words (keyRows * 48 bytes); E-193: the marks; E-361: the held texture words (keyRows * 8);
  // DX-ONEPATH: the results' words; N-521: the particles' short held words (16 bytes a particle).
  const bytes = rows * 160 + keyRows * ROW_WORDS * 4 + rows * ROW_WORDS * 4 + entities * 4 + rows * 8 + keyRows * 48 + rows
    + keyRows * 8 + keyRows / 256 + particleRows * 16 + (2 << 20);
  const memory = new WebAssembly.Memory({ initial: Math.ceil(bytes / 65536) + 16, maximum: 32768, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const rng = mulberry32(177);
  const f32 = () => alloc(Float32Array, rows);
  const q = {
    count: rows, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, rows), textureId: alloc(Uint32Array, rows), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, rows), repeatY: alloc(Uint16Array, rows), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, rows), tileOffsetV: alloc(Uint32Array, rows),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, rows), key: alloc(Uint32Array, rows),
  };
  // The sprites' keys: distinct entities, ascending in the queue's order, as the emit writes them. E-193: the particle
  // rows (the queue's last) keyed past them by slot, marked.
  const spriteRows = rows - particleRows;
  const spriteKeys = entities - particleRows;
  const picked = new Uint8Array(entities);
  for (let left = Math.min(spriteRows, spriteKeys); left > 0;) {
    const e = (rng() * spriteKeys) | 0;
    if (picked[e] === 0) {
      picked[e] = 1;
      left--;
    }
  }
  let e = 0;
  for (let i = 0; i < rows; i++) {
    if (i < spriteRows) {
      while (e < spriteKeys && picked[e] === 0) e++;
      q.key[i] = e < spriteKeys ? e++ : KEY_NONE;
    } else {
      q.key[i] = (spriteKeys + i - spriteRows + KEY_CHANGED) >>> 0;
      q.type[i] = 1;
    }
    q.x[i] = rng() * 4000;
    q.y[i] = rng() * 3000;
    q.scaleX[i] = q.scaleY[i] = 0.5 + rng();
    q.rotC[i] = 1;
    q.rotS[i] = 0;
    q.alpha[i] = 1;
    q.tint[i] = 0xffffffff;
    q.textureId[i] = (rng() * 64) | 0;
    q.anchorX[i] = q.anchorY[i] = 0.5;
  }
  for (let m = 0; m < KEYLESS; m++) {
    const i = (rng() * rows) | 0;
    q.key[i] = KEY_NONE;
    q.type[i] = 1;
  }
  const order = alloc(Uint32Array, rows);
  for (let i = 0; i < rows; i++) order[i] = i;
  if (orderKind === 'random') {
    for (let i = rows - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
  } else if (orderKind !== 'queue') {
    for (let m = 0; m < rows / 10; m++) {
      const i = (rng() * rows) | 0;
      const j = Math.min(rows - 1, i + 1 + ((rng() * 64) | 0));
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
  }
  // E-201: each drawn instance's queue row, in draw order.
  const drawRows = alloc(Uint32Array, rows);
  const slots = alloc(Float32Array, rows * GPU_INDEXED_SLOT_FLOATS);
  const keyTable = alloc(Uint32Array, keyRows * ROW_WORDS);
  const stamps = alloc(Uint32Array, keyRows);
  const updates = alloc(Uint32Array, rows * ROW_WORDS);
  // E-189: the texture updates (gpuPack.c KEYED_TEX_WORDS each), for a tree whose pack writes them.
  const texUpdates = alloc(Uint32Array, rows * 2);
  // E-191: the slots' shadow terms, for a caller that asks the keyed pack for them (the tests).
  const shadow = alloc(Float32Array, rows * 3);
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += rows * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  // E-387: the entity columns the G-buffer words read and the words' region, after the rest (whose places stay as they
  // were), from a generator of their own (the queue stays the same); the batch's own copy of the words.
  const g = mulberry32(387);
  const gbufFlags = alloc(Uint8Array, entities);
  const selfShadow = alloc(Uint8Array, entities);
  const zIndex = alloc(Int16Array, entities);
  for (let x = 0; x < entities; x++) {
    gbufFlags[x] = (g() * 64) | 0;
    selfShadow[x] = (g() * 3) | 0;
    zIndex[x] = (g() * 4) | 0;
  }
  const gbufOut = alloc(Float32Array, rows * 3);
  const gbufData = new Float32Array(rows * 3);
  // E-492: the held words (gpuPack.c KEYED_HELD_WORDS a key), what the renderer's statics hold, for a tree whose pack
  // compares with them; after the rest, whose places stay as they were.
  const held = alloc(Uint32Array, keyRows * 12);
  // E-193: the keyed pack's marks, a bit a queue row (gpuPackClient.js keyedMarksBytes), for a tree that takes them.
  const marks = alloc(Uint32Array, (rows + 31) >>> 5);
  // E-361: the held texture words (one u32 a key: the texture word the statics hold), for a tree whose pack takes them;
  // after the rest, whose places stay as they were.
  const heldTex = alloc(Uint32Array, keyRows * HELD_TEX_WORDS);
  // DX-ONEPATH: the keyed pack's results' words (gpuPackClient.js keyedExtraWords), for a tree whose pack takes them.
  const extra = alloc(Uint32Array, 16 + Math.ceil(Math.ceil(keyRows / 1024) / 32));
  // N-521: the particles' short held words (their keys spriteKeys to entities), a bit a key and a state word after them,
  // for a tree whose pack takes them.
  const particleHeld = alloc(Uint32Array, Math.max(1, particleRows) * PARTICLE_HELD_WORDS + ((particleRows + 31) >>> 5) + 1);
  if (top > buf.byteLength) throw new Error('gpuPackKeyedMicrobench: the memory is too small');
  // Pixi's binding: no inverse, so every pack gathers in the painter's order.
  const b = await client.bindGpuPack(memory, {
    tableByte, tableSlots: 4, indexByte, indexCap: rows, particlesByte,
  });
  return {
    q, b, order, drawRows, slots, keyTable, stamps, updates, texUpdates, shadow, rng, gbufFlags, selfShadow,
    zIndex, gbufOut, gbufData, held, keyRows, marks, spriteRows, heldTex, extra, particleHeld, particleRows,
    particleKeyBase: spriteKeys,
  };
}

/** E-201: a checksum of the rows drawn, in their order. */
function rowSum(rows, n) {
  let s = 0;
  for (let k = 0; k < n; k++) s = (Math.imul(s, 31) + rows[k]) >>> 0;
  return s;
}

/** E-387: a checksum of the instances' words and bands. */
function wordSum(words, n) {
  let s = 0;
  for (let k = 0; k < n; k++) s += words[2 * k] + words[2 * k + 1] * 7;
  return s;
}

/** The median ms of `pack` over `frames` frames after `warm` more, each frame's change made before its timed call. */
export function framesMs(change, pack, frames, warm = 20) {
  for (let f = 0; f < warm; f++) {
    change();
    pack();
  }
  const times = [];
  for (let f = 0; f < frames; f++) {
    change();
    const t0 = performance.now();
    pack();
    times.push(performance.now() - t0);
  }
  times.sort((a, c) => a - c);
  return times[(times.length / 2) | 0];
}

export async function run({
  rows = 14000, entities = 42600, dirty = 0.05, order = 'random', frames = 61, marked = false, gbuf = false, particles = 0,
  evict = 0, particleChange = 1 / 3, particleHeld = 1, changeKind = 'texture',
} = {}) {
  const s = await setup(rows | 0, entities | 0, order, Math.round((rows | 0) * Math.max(0, Math.min(1, +particles))));
  // E-361: the buffer walked between frames (a word a 64-byte line), and where its sum goes.
  const evictWords = Math.max(0, Math.round(+evict * 262144));
  const evictBuf = new Uint32Array(evictWords);
  let evictSink = 0;
  const evictCaches = () => {
    let x = evictSink;
    for (let w = 0; w < evictWords; w += 16) {
      x = (x + evictBuf[w]) | 0;
      evictBuf[w] = x;
    }
    evictSink = x;
  };
  // N-521: `queue` draws the queue's own order with no index list (a scene without a painter or an entity list).
  const opts = order === 'queue' ? { space: GPU_SPACE_WORLD, type: s.q.type }
    : { space: GPU_SPACE_WORLD, indices: s.order, indexCount: rows, type: s.q.type };
  const ctx = () => makePackContext(s.q, opts, rows, {});
  const changes = Math.round(rows * dirty);
  // E-189: the rows the frame before marked, whose bit the next emit clears.
  const marks = new Uint32Array(changes);
  const markBits = marked === 'texture' ? (KEY_CHANGED | KEY_TEX_ONLY) >>> 0 : KEY_CHANGED;
  const change = () => {
    if (evictWords > 0) evictCaches();
    if (marked) for (let m = 0; m < changes; m++) if (s.q.key[marks[m]] !== KEY_NONE) s.q.key[marks[m]] = (s.q.key[marks[m]] & ~markBits) >>> 0;
    for (let m = 0; m < changes; m++) {
      const i = (s.rng() * rows) | 0;
      // N-521: `--change tint` flips the row's tint instead (keyedPackStressScene's churn: the statics' colour word alone).
      if (changeKind === 'tint') s.q.tint[i] = (s.q.tint[i] ^ 0x00ff00ff) >>> 0;
      else s.q.textureId[i] = (s.q.textureId[i] + 1) & 63;
      if (marked && s.q.key[i] !== KEY_NONE) s.q.key[i] = (s.q.key[i] | markBits) >>> 0;
      marks[m] = i;
    }
    // E-193: the particles, every one marked, a third (particleChange) with a new alpha.
    for (let i = s.spriteRows; i < rows; i++) {
      if (s.q.key[i] === KEY_NONE) continue;
      s.q.key[i] = ((s.q.key[i] & ~KEY_TEX_ONLY) | KEY_CHANGED) >>> 0;
      if (s.rng() < particleChange) s.q.alpha[i] = s.rng();
    }
  };
  const cases = {};
  // The rows the keyed pack must write: the painter's list (the frames change textures, not the order).
  const rowCheck = rowSum(s.order, rows);
  if (client.packKeyedRowsByRowWasm && s.b.spritesKeyedRows) {
    const keyed = {
      tableByte: s.keyTable.byteOffset, stampByte: s.stamps.byteOffset, keyBase: entities, epoch: 0,
      updatesByte: s.updates.byteOffset, updates: 0,
      texUpdatesByte: marked === 'texture' ? s.texUpdates.byteOffset : 0, texUpdates: 0,
      heldByte: s.held.byteOffset, heldKeys: s.keyRows, marksByte: s.marks.byteOffset, markRows: rows,
      // E-361: the held texture words, for a tree whose pack takes them.
      heldTexByte: s.heldTex.byteOffset,
      // DX-ONEPATH: the results' words; N-521: the particles' short held words (0: packed without them).
      extraByte: s.extra.byteOffset, recordLimit: 4294967295,
      particleHeldByte: particleHeld && s.particleRows > 0 ? s.particleHeld.byteOffset : 0,
      particleKeyBase: s.particleKeyBase, particleKeys: particleHeld ? s.particleRows : 0,
    };
    // The held words as Pixi starts them (zeros; N-521: the short ones none), for a tree that resets them.
    if (client.resetKeyedHeld) client.resetKeyedHeld(s.b.buffer, keyed);
    let updates = 0;
    let texUpdates = 0;
    let calls = 0;
    const pack = () => {
      keyed.epoch = (keyed.epoch + 1) >>> 0 || 1;
      const n = client.packKeyedRowsByRowWasm(s.b, s.q, ctx(), s.drawRows, s.slots, keyed, rows);
      updates += keyed.updates;
      texUpdates += keyed.texUpdates | 0;
      calls++;
      return n;
    };
    if (pack() !== rows) throw new Error('the keyed pack did not take the frame');
    updates = 0;
    calls = 0;
    texUpdates = 0;
    cases.keyed = {
      ms: framesMs(change, pack, frames), check: rowSum(s.drawRows, rows), updatesPerFrame: updates / calls,
      texUpdatesPerFrame: texUpdates / calls,
    };
    if (cases.keyed.check !== rowCheck) throw new Error('the keyed pack\'s rows are not the painter\'s list');
    if (gbuf) {
      // E-387: Pixi's keyed frame with its instances' G-buffer words, gathering in the painter's order.
      const zIndex = gbuf === 'bands' ? s.zIndex : null;
      const words = (n) => writeGbufWords(s.gbufData, n, s.order, null, null, s.q.key, entities, s.gbufFlags, s.selfShadow, zIndex);
      // The words' loop compiled by short calls first, as the game's frames compile it (warmNormalCompile, N-28).
      for (let c = 0; c < 3000; c++) words(64);
      const packAndWords = () => {
        pack();
        words(rows);
      };
      cases.keyedWords = { ms: framesMs(change, packAndWords, frames), check: wordSum(s.gbufData, rows) };
      keyed.gbufOut = s.gbufOut;
      keyed.gbufFlags = s.gbufFlags;
      keyed.gbufSelf = s.selfShadow;
      keyed.gbufZ = zIndex || new Int16Array(0);
      pack();
      if (keyed.gbufWritten === true) {
        const packAndCopy = () => {
          pack();
          s.gbufData.set(s.gbufOut.subarray(0, rows * 3));
        };
        cases.keyedGbuf = { ms: framesMs(change, packAndCopy, frames), check: wordSum(s.gbufData, rows) };
        const packAndKeep = () => {
          pack();
          if (keyed.gbufChanged !== false) s.gbufData.set(s.gbufOut.subarray(0, rows * 3));
        };
        cases.keyedGbufKept = { ms: framesMs(change, packAndKeep, frames), check: wordSum(s.gbufData, rows) };
        const got = Uint32Array.from(new Uint32Array(s.gbufData.buffer, 0, rows * 3));
        words(rows);
        const want = new Uint32Array(s.gbufData.buffer, 0, rows * 3);
        for (let w = 0; w < rows * 2; w++) {
          if (got[w] !== want[w]) throw new Error(`the keyed pack's G-buffer float ${w} is not writeGbufWords'`);
        }
      }
      // E-455 step 3: without bands, the words in the slots' statics updates (keyed.gbufStatics) and none a drawn
      // instance: nothing to copy, where the tree's pack has the form (it says so in keyed.gbufInStatics).
      if (!zIndex) {
        keyed.gbufStatics = true;
        pack();
        if (keyed.gbufInStatics === true) {
          cases.keyedGbufStatics = { ms: framesMs(change, pack, frames), check: rowSum(s.drawRows, rows) };
        }
        keyed.gbufStatics = false;
      }
      keyed.gbufOut = null;
      keyed.gbufFlags = null;
      keyed.gbufSelf = null;
      keyed.gbufZ = null;
    }
  }
  return {
    feature: 'gpu-pack-keyed', rows, entities, dirty, order, frames, marked: marked || false, gbuf: gbuf || false,
    particles: +particles || 0, particleChange, particleHeld: particleHeld ? 1 : 0, evict: +evict || 0, change: changeKind, cases,
  };
}

const fromCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (fromCli) {
  const { parseArgs, writeReport } = await import('./microbenchHelpers.mjs');
  const args = parseArgs();
  const report = await run({
    rows: Number(args.rows ?? 14000),
    entities: Number(args.entities ?? 42600),
    dirty: Number(args.dirty ?? 0.05),
    order: String(args.order ?? 'random'),
    frames: Number(args.frames ?? 61),
    marked: args.marked === 'texture' ? 'texture' : Boolean(args.marked),
    gbuf: args.gbuf === 'bands' ? 'bands' : Boolean(args.gbuf),
    particles: Number(args.particles ?? 0),
    evict: Number(args.evict ?? 0),
    particleChange: Number(args['particle-change'] ?? 1 / 3),
    particleHeld: Number(args['particle-held'] ?? 1),
    changeKind: args.change === 'tint' ? 'tint' : 'texture',
  });
  for (const [name, c] of Object.entries(report.cases)) {
    const extra = c.updatesPerFrame !== undefined ? `, ${c.updatesPerFrame.toFixed(0)} updates a frame` : '';
    console.log(`${name.padEnd(6)} ${c.ms.toFixed(3)} ms a pack (check ${c.check.toFixed(1)}${extra})`);
  }
  if (args.output) writeReport(String(args.output), report);
}
