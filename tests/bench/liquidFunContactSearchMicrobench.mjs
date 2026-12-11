#!/usr/bin/env node
/**
 * Kernel (E-608): LiquidFun's particle contact search as the Box2D fork has it (a hash of linked lists, 9 buckets a
 * particle) against a search over particles sorted by cell (3 runs a particle), scalar and four lanes
 * (wasm/test/liquidFunContactSearch.c). The particles are liquidFunStressScene's: its walls and its three groups, run
 * in the shipped Box2D module for `--steps` steps first.
 *
 * Every side writes the same contacts in the same order (compared byte for byte before timing). A side's cost is its
 * grid or sort, serial in the engine, plus its search, which the engine splits over its physics threads: both are timed
 * apart too.
 *
 *   node tests/bench/liquidFunContactSearchMicrobench.mjs [--water 1.5] [--steps 600] [--rounds 9] [--output path]
 *   --check: the comparison alone, nothing timed.
 */
import { upperMedian } from './benchMath.js';
import { instantiateBox2dWasm, lfPasses } from './wasmLfBenchLib.mjs';
import { checksumInts, isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { abab, instantiateKernel, machineState, warmWasm } from './wasmKernelHelpers.mjs';

const RADIUS = 8;
const CONTACT_WORDS = 4;

/**
 * liquidFunStressScene's particles after `steps` steps of 1/60 s: { x, y } in particle order, and what the shipped module's
 * own grid and contact passes took (one thread, µs, the median of the last steps): the list side has to be near them.
 */
export function stressParticles(water, steps) {
  const { fn, memory } = instantiateBox2dWasm();
  const world = fn('create_world')(0, 980, 100, 30, 0.7, 3, 4000, 1);
  if (!world || !fn('bind_game_buffers')(16, 0)) throw new Error('no world');
  const wall = (x, y, halfW, halfH) => {
    const slot = fn('create_body_box')(world, 0, x, y, 0, halfW, halfH, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, -1);
    if (slot < 0) throw new Error(`wall ${slot}`);
  };
  wall(2500, 2600, 2400, 130);
  wall(200, 1400, 130, 1200);
  wall(4800, 1400, 130, 1200);
  if (!fn('create_particle_system')(world, RADIUS, 1.0, Math.ceil(15000 * water), 0)) throw new Error('no particle system');
  fn('set_particle_sub_steps')(1);
  const group = fn('create_particle_group_box');
  const tall = 300 * water;
  const made = [
    group(400, 800 - tall, 2800, 800 + tall, 0, 1 << 3, 0.5, 0, 0, 0, 1, 1, 0),
    group(3660, 655, 4600, 945, 0, (1 << 6) | (1 << 8), 0.5, 0, 0, 0, 1, 1, 0),
    group(3020, 300, 3380, 500, 0, 0, 0.5, 0, 0, 0, 1, 1, 3),
  ];
  if (made.some((g) => g < 0)) throw new Error(`groups ${made}`);
  fn('set_lf_pass_profile')(1);
  const passes = { grid: [], findContacts: [] };
  for (let i = 0; i < steps; i++) {
    fn('step_world')(world, 1 / 60, 1);
    if (i < steps - 15) continue;
    const { passMs } = lfPasses(fn);
    for (const name of Object.keys(passes)) passes[name].push(passMs[name] * 1000);
  }
  const n = fn('get_particle_count')();
  const column = (name) => new Float32Array(memory.buffer, fn(name)(), n).slice();
  return { x: column('get_particle_x_byte_offset'), y: column('get_particle_y_byte_offset'), shippedUs: { grid: upperMedian(passes.grid), findContacts: upperMedian(passes.findContacts) } };
}

/** The kernel bound to these particles: each side's calls, and the contacts it leaves. */
export function bindSearch({ x, y }) {
  const n = x.length;
  const contacts = n * 12;
  const maxCells = 1 << 18;
  let hashSize = 64;
  while (hashSize < n * 2) hashSize <<= 1;
  const bytes = {
    struct: 128, posX: n * 4, posY: n * 4, cellHead: hashSize * 2, next: n * 2, cellX: n * 4 + 16, cellY: n * 4 + 16,
    start: (maxCells + 1) * 4, cellOf: n * 4, sortedX: n * 4 + 16, sortedY: n * 4 + 16, sortedId: n * 2 + 16,
    out: contacts * 16,
  };
  const at = {};
  let top = 65536;
  for (const [name, size] of Object.entries(bytes)) {
    at[name] = top;
    top = (top + size + 63) & ~63;
  }
  const memory = new WebAssembly.Memory({ initial: Math.ceil(top / 65536) + 1, maximum: 8192, shared: true });
  const kernel = instantiateKernel('liquidFunContactSearch', memory);
  new Float32Array(memory.buffer, at.posX, n).set(x);
  new Float32Array(memory.buffer, at.posY, n).set(y);
  const words = new Int32Array(memory.buffer, at.struct, 18);
  const floats = new Float32Array(memory.buffer, at.struct, 18);
  words.set([at.posX, at.posY, 0, 0, n, hashSize, at.cellHead, at.next, at.cellX, at.cellY, maxCells, at.start, at.cellOf,
    at.sortedX, at.sortedY, at.sortedId, 0, at.out]);
  floats[2] = 2 * RADIUS;
  floats[3] = 1 / (2 * RADIUS);
  new Int32Array(memory.buffer, at.struct + 72, 1)[0] = contacts;
  const s = at.struct;
  const found = {
    list: (to = n) => (kernel.build_list(s), kernel.find_list(s, 0, to)),
    runs: (to = n) => (kernel.sort_cells(s), kernel.find_runs(s, 0, to)),
    lanes: (to = n) => (kernel.sort_cells(s), kernel.find_lanes(s, 0, to)),
  };
  const contactWords = (count) => new Int32Array(memory.buffer, at.out, count * CONTACT_WORDS);
  return { n, s, kernel, found, contactWords, cells: () => words[16] };
}

/** The contacts of a side, copied. */
export function contactsOf(bound, side) {
  const count = bound.found[side]();
  return bound.contactWords(count).slice();
}

async function main() {
  const args = parseArgs();
  const water = Number(args.water ?? 1.5);
  const steps = Number(args.steps ?? 600);
  const particles = stressParticles(water, steps);
  const bound = bindSearch(particles);
  const { n, s, kernel, found } = bound;
  const want = contactsOf(bound, 'list');
  for (const side of ['runs', 'lanes']) {
    const got = contactsOf(bound, side);
    if (got.length !== want.length) throw new Error(`${side}: ${got.length / CONTACT_WORDS} contacts, the list ${want.length / CONTACT_WORDS}`);
    const k = got.findIndex((w, i) => w !== want[i]);
    if (k >= 0) throw new Error(`${side}: contact ${k >> 2} word ${k & 3}: ${got[k]} against ${want[k]}`);
  }
  const contacts = want.length / CONTACT_WORDS;
  const checksum = checksumInts(want);
  console.log(`checksum ${checksum}: ${n} particles, ${contacts} contacts, the same on every side`);
  if (args.check) return;
  for (const side of Object.keys(found)) await warmWasm(kernel[side === 'list' ? 'find_list' : `find_${side}`], () => found[side](256), { calls: 2000 });
  const result = abab({
    list: () => found.list(),
    runs: () => found.runs(),
    lanes: () => found.lanes(),
    buildList: () => kernel.build_list(s),
    sortCells: () => kernel.sort_cells(s),
    findList: () => kernel.find_list(s, 0, n),
    findRuns: () => kernel.find_runs(s, 0, n),
    findLanes: () => kernel.find_lanes(s, 0, n),
  }, { rounds: Number(args.rounds ?? 9), label: `water ${water} step ${steps}` });
  for (const [name, c] of Object.entries(result.cases)) console.log(`${name} ${(1e6 / c.opsPerSec).toFixed(1)} us`);
  if (args.output) writeReport(String(args.output), { feature: 'liquidfun-contact-search', water, steps, shippedUs: particles.shippedUs, shippedFindPerSec: 1e6 / particles.shippedUs.findContacts, particles: n, contacts, checksum, machine: machineState(), ...result });
}

if (isCli(import.meta.url)) await main();
