#!/usr/bin/env node
/**
 * Kernel: the neighbour aggregates' work (E-199, E-564), the kernels alone on a real frame's rows.
 *
 * setupSpatialKernel (spatialWorkerMicrobench.mjs) runs the shipped spatial workers on the Boids layout (`--types boids`,
 * the default: one class ticking every 30 frames, points with a visualRange of 100 in a 4000 px square, the scene's
 * spatial settings) or the Predator one (`--types predator`), the classes asking for the aggregates their demos read
 * (AGGREGATES, with the Boid's velocity average). After the frames that publish every list, it saves FRAMES frames of
 * work and then times each case over them, a frame at a time:
 * - publish: publish_batch over the rows each spatial worker published that frame (the plain publish);
 * - publishAgg: publish_batch_agg over the same rows (E-199: the publish that writes the aggregates too), when the
 *   engine module has it;
 * - aggregate: aggregate_batch over the entities whose logic ticks that frame (each type's tick bucket, as
 *   LogicWorker._rebuildTickBuckets lays them out), one call a type (E-564: the logic workers' kernel), when the engine
 *   module has it;
 * - aggregateInCellOrder: the same, each batch first copied and put in home-cell order by order_batch_by_cell (on the
 *   spatial poses, as the publish orders its batch, E-299), the ordering timed with it.
 * The aggregates' cost a frame is publishAgg - publish where the publish writes them, aggregate where logic does.
 * Positions and velocities are columns of the publish memory, as Transform's and RigidBody's are in Box2D's block.
 *
 *   node tests/bench/neighborAggregatesMicrobench.mjs
 *   node tests/bench/neighborAggregatesMicrobench.mjs --n 100000 --types boids --output tests/results/agg.json
 * `--wasm <file>` times the kernels of another build of the engine module (or of one kernel's module), a variant.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { entityIdBytes } from '../../src/util/entityIdWidth.js';
import { tickBucketPhase } from '../../src/util/logicOwner.js';
import { writeNeighborAggregateTable } from '../../src/util/neighborAggregatesSpec.js';
import { createSpatialPublishMemory, spatialPublishMemoryBytes } from '../../src/util/spatialPublishMemory.js';
import { checksumFloats, isCli, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';
import { kernelAggregates, kernelClasses, setupSpatialKernel } from './spatialWorkerMicrobench.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ENGINE = path.join(root, 'src/wasm/engine.wasm');

/** The Boids scene's spatial settings (demos/boidsScene/boidsScene.js) and world. */
const BOIDS_SPATIAL = {
  worldWidth: 4000,
  worldHeight: 4000,
  cellSize: 20,
  maxNeighbors: 128,
  maxEntitiesPerCell: 20,
  rowsPerBlock: 1,
  neighborReuseSkin: 0.01,
  neighborReuseMaxFrames: 30,
  neighborTickInterval: 15,
};

/** The aggregates each preset's classes ask for (their demos' code: Boid, and Predator's civilians and soldiers). */
const AGGREGATES = {
  boids: () => ({ Boid: { separation: { radius: 75, falloff: 'linear' }, cohesion: { minDistance: 75, velocity: true } } }),
  predator: (c) => ({
    Civilian: { separation: { ofType: c.Soldier, floor: 10 }, nearest: { ofType: c.Soldier, count: 4 } },
    Soldier: { nearest: { ofType: c.Civilian, count: 8 } },
    Boid: { separation: { radius: 75, falloff: 'linear' }, cohesion: { minDistance: 75, velocity: true } },
  }),
};

/** Frames of saved work, a whole number of every preset's periods (4, 6, 15, 30). */
const FRAMES = 60;

/**
 * The publish memory (laid out with preset `types`' aggregates) with, after its regions, the columns the logic kernel
 * reads (x, y, vx, vy) and a region for the saved frames' lists; Transform's and RigidBody's columns are bound there
 * before the spatial workers start. setupSpatialKernel's publishMemory factory; `extra` gets the columns' bytes.
 */
function memoryWithColumns(types, idBytes, extra) {
  return (n, maxNeighbors, workers, gridMetadata) => {
    const aggregates = kernelAggregates(kernelClasses(types, n), AGGREGATES[types]);
    const grid = { totalCells: gridMetadata.totalCells, cellByteSize: 4 + gridMetadata.maxEntitiesPerCell * gridMetadata.entityIdBytes };
    const line = (b) => Math.ceil(b / 64) * 64;
    let at = line(spatialPublishMemoryBytes(n, maxNeighbors, workers, grid, aggregates));
    const col = () => {
      const byte = at;
      at = line(at + n * 4);
      return byte;
    };
    extra.xByte = col();
    extra.yByte = col();
    extra.vxByte = col();
    extra.vyByte = col();
    // Each frame's lists: the spatial workers' publish lists and the logic buckets, at most 2n ids a frame.
    extra.listsByte = at;
    extra.listsIds = 2 * n * FRAMES;
    at = line(at + extra.listsIds * idBytes);
    // aggregateInCellOrder: a copy of a bucket and order_batch_by_cell's scratch (a histogram, two key lists, a list).
    extra.copyByte = at;
    at = line(at + n * idBytes);
    extra.orderByte = at;
    at = line(at + 1024 + n * (4 + idBytes));
    const memory = new WebAssembly.Memory({ initial: Math.ceil(at / 65536) + 1, maximum: 32768, shared: true });
    const mem = createSpatialPublishMemory(n, maxNeighbors, workers, grid, { memory, baseByte: 0 }, aggregates);
    if (!mem) throw new Error('no publish memory');
    Transform.x = new Float32Array(memory.buffer, extra.xByte, n);
    Transform.y = new Float32Array(memory.buffer, extra.yByte, n);
    RigidBody.vx = new Float32Array(memory.buffer, extra.vxByte, n);
    RigidBody.vy = new Float32Array(memory.buffer, extra.vyByte, n);
    extra.memory = memory;
    return mem;
  };
}

export async function setupAggregatesKernel(opts = {}) {
  const types = opts.types ?? 'boids';
  const n = opts.n ?? (types === 'boids' ? 100000 : 16500);
  const idWidth = n > 65535 ? 32 : 16;
  const idBytes = idWidth === 32 ? 4 : 2;
  const extra = {};
  const k = await setupSpatialKernel({
    n,
    types,
    idWidth,
    workers: types === 'boids' ? 2 : 3,
    seed: opts.seed ?? 0x5a71a1,
    aggregates: AGGREGATES[types],
    spatial: types === 'boids' ? BOIDS_SPATIAL : undefined,
    publishMemory: memoryWithColumns(types, idBytes, extra),
  });
  if (entityIdBytes() !== idBytes) throw new Error('entity id width');
  const rng = mulberry32((opts.seed ?? 0x5a71a1) ^ 0x9e3779b9);
  if (types === 'boids') {
    // Boids: points (no collider) with a visualRange of 100, spread over the world; the kernel's drift moves them.
    for (let i = 0; i < n; i++) {
      Transform.x[i] = 1 + rng() * (BOIDS_SPATIAL.worldWidth - 2);
      Transform.y[i] = 1 + rng() * (BOIDS_SPATIAL.worldHeight - 2);
      Collider.active[i] = 0;
      Collider.visualRange[i] = 100;
    }
  }
  for (let i = 0; i < n; i++) {
    RigidBody.vx[i] = (rng() - 0.5) * 200;
    RigidBody.vy[i] = (rng() - 0.5) * 200;
  }
  // Every list published at least once (the stagger's longest period is 30 frames).
  for (let f = 0; f < 2 * FRAMES; f++) k.frame();
  return { k, spec: k.aggregates, extra, n, idBytes, types };
}

/** The engine module's exports on `memory` (`file`: another build of it, a variant to compare). */
function engineExports(memory, file = ENGINE) {
  const mod = new WebAssembly.Module(fs.readFileSync(file));
  return new WebAssembly.Instance(mod, { env: { memory } }).exports;
}

/**
 * FRAMES frames of saved work after `s`'s warm-up: per frame, each spatial worker's publish list (as it published it)
 * and each aggregate type's tick bucket (its slots whose tick phase is the frame's), in the lists region.
 */
function saveFrames(s, classes) {
  const { k, extra, idBytes, spec } = s;
  const Ids = idBytes === 4 ? Uint32Array : Uint16Array;
  const lists = new Ids(extra.memory.buffer, extra.listsByte, extra.listsIds);
  let at = 0;
  const frames = [];
  for (let f = 0; f < FRAMES; f++) {
    k.frame();
    const frameNum = 2 * FRAMES + f + 1;
    const publish = [];
    for (const w of k.workers) {
      const count = w.neighborsPublishedThisFrame;
      const src = w._wasmPub.list;
      publish.push({ byte: extra.listsByte + at * idBytes, n: count });
      for (let q = 0; q < count; q++) lists[at++] = src[q];
    }
    const buckets = [];
    for (let c = 0; c < spec.classes.length; c++) {
      const t = spec.classes[c];
      const reg = classes.find((r) => r.startIndex === t.startIndex);
      const interval = reg ? reg.tickInterval : 1;
      const phase = interval > 1 ? frameNum % interval : 0;
      const byte = extra.listsByte + at * idBytes;
      let count = 0;
      for (let e = t.startIndex; e < t.endIndex; e++) {
        if (interval > 1 && tickBucketPhase(e, interval) !== phase) continue;
        lists[at++] = e;
        count++;
      }
      buckets.push({ byte, n: count, config: c + 1 });
    }
    frames.push({ publish, buckets });
  }
  return frames;
}

async function main() {
  const args = parseArgs();
  const types = String(args.types ?? 'boids');
  if (!AGGREGATES[types]) throw new Error(`--types ${types}: boids or predator`);
  const s = await setupAggregatesKernel({ types, n: args.n !== undefined ? Number(args.n) : undefined, seed: args.seed !== undefined ? Number(args.seed) : undefined });
  const { k, spec, extra, n, idBytes } = s;
  const mem = k.mem;
  const maxN = k.cfg.maxNeighbors;
  const frames = saveFrames(s, k.classes);
  const x = engineExports(extra.memory, args.wasm ? path.resolve(String(args.wasm)) : ENGINE);
  const wide = idBytes === 4;
  const publish = wide ? x.publish_batch_u32 : x.publish_batch;
  const publishAgg = wide ? x.publish_batch_agg_u32 : x.publish_batch_agg;
  const aggregate = wide ? x.aggregate_batch_u32 : x.aggregate_batch;
  // The table as the tree lays it out (each spatial or logic worker writes the same bytes).
  writeNeighborAggregateTable(mem.buffer, spec);

  let f = 0;
  const perFrame = (label, run) => {
    f = 0;
    const r = timeIt(`${label} (${types}, n=${n}, a frame)`, () => {
      run(frames[f]);
      f = f + 1 === FRAMES ? 0 : f + 1;
    }, { iterations: FRAMES, warmup: FRAMES });
    return { ...r, msPerFrame: r.ms / r.iterations };
  };
  const counts = {
    published: frames.reduce((a, fr) => a + fr.publish.reduce((b, p) => b + p.n, 0), 0) / FRAMES,
    ticked: frames.reduce((a, fr) => a + fr.buckets.reduce((b, p) => b + p.n, 0), 0) / FRAMES,
  };
  const cases = {};
  if (publish) {
    cases.publish = perFrame('publish_batch', (fr) => {
      for (const p of fr.publish) publish(p.n, maxN, mem.posByte, mem.rangeByte, mem.candByte, mem.neighborByte, p.byte);
    });
  }
  if (publishAgg) {
    cases.publishAgg = perFrame('publish_batch_agg', (fr) => {
      for (const p of fr.publish) {
        publishAgg(p.n, maxN, mem.posByte, mem.rangeByte, mem.candByte, mem.neighborByte, p.byte, spec.tableByte, extra.vxByte, extra.vyByte);
      }
    });
  }
  if (aggregate) {
    cases.aggregate = perFrame('aggregate_batch', (fr) => {
      for (const b of fr.buckets) {
        aggregate(b.n, b.byte, b.config, maxN, mem.neighborByte, extra.xByte, extra.yByte, spec.tableByte, extra.vxByte, extra.vyByte);
      }
    });
    // The same batches each first copied and put in home-cell order (order_batch_by_cell on the spatial poses, as the
    // publish orders its batch, E-299): consecutive entities share neighbours, whose columns are then still in cache.
    const order = wide ? x.order_batch_by_cell_u32 : x.order_batch_by_cell;
    if (order) {
      const Ids = wide ? Uint32Array : Uint16Array;
      const all = new Ids(extra.memory.buffer, extra.listsByte, extra.listsIds);
      const copy = new Ids(extra.memory.buffer, extra.copyByte, n);
      const g = k.gridMetadata;
      cases.aggregateInCellOrder = perFrame('order_batch_by_cell + aggregate_batch', (fr) => {
        for (const b of fr.buckets) {
          const from = (b.byte - extra.listsByte) / idBytes;
          copy.set(all.subarray(from, from + b.n));
          order(b.n, extra.copyByte, mem.posByte, g.invCellSize, g.gridCols, g.gridRows, extra.orderByte);
          aggregate(b.n, extra.copyByte, b.config, maxN, mem.neighborByte, extra.xByte, extra.yByte, spec.tableByte, extra.vxByte, extra.vyByte);
        }
      });
    }
  }
  // The outputs after one more pass over the saved frames: equal on two runs of one tree.
  let outputs = null;
  const kernel = aggregate ? 'aggregate' : publishAgg ? 'publishAgg' : null;
  if (kernel) {
    for (const fr of frames) {
      if (aggregate) for (const b of fr.buckets) aggregate(b.n, b.byte, b.config, maxN, mem.neighborByte, extra.xByte, extra.yByte, spec.tableByte, extra.vxByte, extra.vyByte);
      else for (const p of fr.publish) publishAgg(p.n, maxN, mem.posByte, mem.rangeByte, mem.candByte, mem.neighborByte, p.byte, spec.tableByte, extra.vxByte, extra.vyByte);
    }
    outputs = {};
    for (const [name, byte] of Object.entries({ separationX: spec.separationXByte, centroidX: spec.centroidXByte, averageVelocityX: spec.averageVelocityXByte, nearestDistanceSq: spec.nearestDistanceSqByte })) {
      if (byte) outputs[name] = checksumFloats(new Float32Array(mem.buffer, byte, name === 'nearestDistanceSq' ? n * spec.nearestSlots : n));
    }
  }
  const cost = cases.aggregate ? cases.aggregate.msPerFrame : cases.publishAgg ? cases.publishAgg.msPerFrame - cases.publish.msPerFrame : null;
  const report = {
    feature: 'neighbor-aggregates',
    types,
    n,
    idWidth: idBytes * 8,
    spatial: k.cfg,
    counts,
    aggregatesMsPerFrame: cost,
    where: cases.aggregate ? 'logic (aggregate_batch)' : cases.publishAgg ? 'spatial publish (publish_batch_agg - publish_batch)' : 'none',
    outputs,
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  const fmt = (c) => (c ? `${c.msPerFrame.toFixed(4)} ms` : '-');
  console.log(
    `${types} n=${n}: published ${counts.published.toFixed(0)} rows a frame, ticked ${counts.ticked.toFixed(0)}; `
      + `publish ${fmt(cases.publish)}, publish_agg ${fmt(cases.publishAgg)}, aggregate ${fmt(cases.aggregate)}, `
      + `in cell order ${fmt(cases.aggregateInCellOrder)}; `
      + `the aggregates ${cost === null ? '-' : cost.toFixed(4)} ms a frame (${report.where}) ${JSON.stringify(outputs)}`,
  );
}

if (isCli(import.meta.url)) await main();
