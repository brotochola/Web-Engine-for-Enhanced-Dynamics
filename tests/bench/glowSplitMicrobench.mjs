#!/usr/bin/env node
/**
 * Kernel (E-456): the glow split Pixi runs on its entity queue every frame when it packs with lighting on
 * (pixiWorker.js: splitGlow), through the shipped packSpriteLayer: one read of the queue's types writes the entity list
 * and the glow list (splitGlowQueueIndices). The sprites' pack (writeSprites) is the wasm keyed pack in the engine; here
 * it returns its row count, so an op is the split's JS alone. The queue is keyedPackStressScene's (`n=250000`): `--rows`
 * sprite rows (type 0) in a Uint8Array on a SharedArrayBuffer (the render-queue memory), with `--glow` type-3 rows
 * spread over it (a few lights' glows; 0: the scene as it is); the two lists are Uint32Arrays as Pixi makes them without a
 * painter (no ySort). The spec object has the shape PixiLayerBatches gives entityPack.
 *
 * Candidates (copies, never src/), on the same queue and lists, each checked against the shipped lists:
 *   twoFills   a filtered read of the queue for each list (the split before E-456);
 *   fused      the shipped pass alone (shipped minus this: packSpriteLayer's own);
 *   fusedFlat  the same pass with the stores unconditional and the counters stepped by compares (no branch a row);
 *   copyOnly   the floor of a pass: the entity list's identity (what a split with no glow row writes), no type read.
 * Every case's lists must match the first case's; the checksum folds them. Time a comparison with one case a process
 * (`--cases shipped`, then `--cases twoFills`, alternating).
 *
 *   node tests/bench/glowSplitMicrobench.mjs [--rows 250000] [--glow 24] [--cases shipped,fused]
 *   node tests/bench/glowSplitMicrobench.mjs --output path
 */
import { packSpriteLayer } from '../../src/render/packSpriteLayer.js';
import { checksumInts, isCli, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

const SHORT_ROWS = 512;

/** The render queue's type column and Pixi's two slot lists. */
export function buildQueue(rows, glow) {
  const type = new Uint8Array(new SharedArrayBuffer(rows));
  // Glow rows spread evenly, as each light's glow row sits where its light's entity was collected; the first one at
  // row 7, so the warm-up's short frames (SHORT_ROWS) have one and compile the glow store as the long frames run it.
  for (let g = 0; g < glow; g++) type[(Math.floor((g * rows) / glow) + 7) % rows] = 3;
  return { type, idxE: new Uint32Array(rows), idxG: new Uint32Array(rows) };
}

/** Pixi's entityPack (PixiLayerBatches): built with two fields, the rest written each frame in pixiWorker's order. */
function pixiSpec() {
  const writeSprites = (opts) => opts.indexCount | 0;
  return { timeGlowSort: true, writeSprites };
}

function setFrame(spec, q, count, opts) {
  spec.count = count;
  spec.type = q.type;
  spec.opts = opts;
  spec.splitGlow = true;
  spec.idxEntity = q.idxE;
  spec.idxGlow = q.idxG;
  spec.painter = null;
  spec.keysU32 = null;
  spec.dense = false;
  spec.writeEmptyGlow = true;
  spec.glowIncludeType = -1;
  spec.addSortMs = null;
  spec.writeGlow = null;
}

/** E-456's one pass: entity list and glow list together. */
function fusedSplit(typeArr, count, idxE, idxG, out) {
  const cap = idxE.length < idxG.length ? idxE.length : idxG.length;
  const limit = count < cap ? count : cap;
  let ne = 0;
  let ng = 0;
  for (let i = 0; i < limit; i++) {
    if (typeArr[i] === 3) idxG[ng++] = i;
    else idxE[ne++] = i;
  }
  out[0] = ne;
  out[1] = ng;
}

/** The same pass without a branch a row: each list's slot is written every row, its count steps by the compare. */
function fusedFlatSplit(typeArr, count, idxE, idxG, out) {
  const cap = idxE.length < idxG.length ? idxE.length : idxG.length;
  const limit = (count < cap ? count : cap) | 0;
  let ne = 0;
  let ng = 0;
  for (let i = 0; i < limit; i++) {
    const g = (typeArr[i] === 3) | 0;
    idxE[ne] = i;
    idxG[ng] = i;
    ne += 1 - g;
    ng += g;
  }
  out[0] = ne;
  out[1] = ng;
}

/** The rows of one kind (`glow`: the light glows; else every other row) into `outIdx`: the split's two reads before E-456. */
function fillRows(typeArr, count, glow, outIdx) {
  const limit = count < outIdx.length ? count : outIdx.length;
  let n = 0;
  if (glow) {
    for (let i = 0; i < limit; i++) if (typeArr[i] === 3) outIdx[n++] = i;
  } else {
    for (let i = 0; i < limit; i++) if (typeArr[i] !== 3) outIdx[n++] = i;
  }
  return n;
}

/** A pass's floor: the identity into the entity list, no type read. */
function copyOnly(count, idxE, out) {
  const limit = count < idxE.length ? count : idxE.length;
  for (let i = 0; i < limit; i++) idxE[i] = i;
  out[0] = limit;
  out[1] = 0;
}

/** A case's frame function over queue `q` (its lists its own), and how many rows it covers. */
export function makeCase(name, q) {
  const out = new Int32Array(2);
  if (name === 'shipped') {
    const spec = pixiSpec();
    const opts = { sortKey: null, indices: null, indexCount: 0 };
    let count = q.type.length;
    const run = () => {
      setFrame(spec, q, count, opts);
      const r = packSpriteLayer(spec);
      out[0] = r.sprite;
      out[1] = 0;
    };
    // The glow list's count: packSpriteLayer returns only the sprites (writeGlow is null here, as in a
    // scene whose glow batch is off), so the kernel counts it from the queue.
    return { run, out, setCount: (c) => (count = c) };
  }
  let count = q.type.length;
  const fns = {
    twoFills: () => {
      out[0] = fillRows(q.type, count, false, q.idxE);
      out[1] = fillRows(q.type, count, true, q.idxG);
    },
    fused: () => fusedSplit(q.type, count, q.idxE, q.idxG, out),
    fusedFlat: () => fusedFlatSplit(q.type, count, q.idxE, q.idxG, out),
    copyOnly: () => copyOnly(count, q.idxE, out),
  };
  if (!fns[name]) throw new Error(`unknown case ${name} (shipped, ${Object.keys(fns).join(', ')})`);
  return { run: fns[name], out, setCount: (c) => (count = c) };
}

/** The lists a case wrote: the entity list and its count, and the glow list (glowRows < 0: none). */
function listsChecksum(q, out, glowRows) {
  let h = checksumInts(q.idxE, out[0]);
  h = Math.imul(h ^ out[0], 16777619) >>> 0;
  if (glowRows >= 0) h = Math.imul(h ^ checksumInts(q.idxG, glowRows), 16777619) >>> 0;
  return h >>> 0;
}

async function main() {
  const args = parseArgs();
  const rows = Number(args.rows ?? 250000);
  const glow = Number(args.glow ?? 24);
  const names = String(args.cases ?? 'shipped,twoFills,fused,fusedFlat,copyOnly').split(',');
  const cases = {};
  const lists = {};
  let glowRows = 0;
  for (const name of names) {
    const q = buildQueue(rows, glow);
    if (name === names[0]) for (let i = 0; i < rows; i++) glowRows += q.type[i] === 3 ? 1 : 0;
    const c = makeCase(name, q);
    // Normal compiles from short frames (SHORT_ROWS rows), then the whole queue.
    c.setCount(SHORT_ROWS);
    warmNormalCompile(c.run);
    c.setCount(rows);
    c.run();
    // copyOnly writes no glow list.
    lists[name] = listsChecksum(q, c.out, name === 'copyOnly' ? -1 : glowRows);
    cases[name] = timeIt(`${name} (${rows} rows, ${glowRows} glow)`, c.run, { iterations: 20, warmup: 20 });
    cases[name].lists = lists[name];
    cases[name].nsPerRow = (cases[name].ms * 1e6) / cases[name].iterations / rows;
  }
  const ref = names[0];
  for (const name of names) {
    if (name === 'copyOnly' || name === ref) continue;
    if (lists[name] !== lists[ref]) throw new Error(`${name}: lists ${lists[name]} != ${ref} ${lists[ref]}`);
  }
  let checksum = 2166136261;
  for (const name of names) checksum = Math.imul(checksum ^ lists[name], 16777619) >>> 0;
  const report = {
    feature: 'glow-split',
    functions: ['packSpriteLayer', 'splitGlowQueueIndices'],
    rows,
    glow: glowRows,
    checksum,
    tier: 'TurboFan normal compile (warmNormalCompile on 512-row frames)',
    note: 'writeSprites returns its row count: an op is the split alone.',
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  else {
    for (const name of names) console.log(`${name}: ${cases[name].nsPerRow.toFixed(3)} ns a row, ${(cases[name].ms / cases[name].iterations).toFixed(3)} ms a frame`);
    console.log(`checksum ${checksum}`);
  }
}

if (isCli(import.meta.url)) await main();
