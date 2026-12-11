/* The worker of posePublishKernel.mjs: a classic one, as the physics worker is, so it can load the real weedjsPost.js. */
/* global Module, weedjsPublishPose, weedjsSnapshotPrevPose, weedjsBindPoseBench */
const loadScripts = self.importScripts.bind(self);
// weedjsPost.js loads its siblings by name, from its own folder.
self.importScripts = (...files) => loadScripts(...files.map((f) => `/src/box2d/${f}`));
self.Module = self.Module || {};
loadScripts('/src/box2d/weedjsPost.js');

const READERS = 2;
const FRAMES_A_TURN = 60;
const COLD_FRAMES = 10;
const SIDES = ['js', 'each', 'blend', 'columns'];

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Slots in the order a fresh pool gives them (atomicFreeList.js: every 8th slot, eight times over). */
function freshPool(slots, bodies) {
  const list = [];
  for (let offset = 0; offset < 8; offset++) for (let i = offset; i < slots && list.length < bodies; i += 8) list.push(i);
  return list;
}

/** A pool long in use: runs of about `run` bodies and gaps between, the list shuffled. */
function wornPool(slots, bodies, run, rng) {
  const list = [];
  const gap = (run * (slots - bodies)) / bodies;
  let i = 0;
  while (i < slots && list.length < bodies) {
    const long = 1 + Math.floor(-Math.log(1 - rng()) * (run - 0.5));
    for (let k = 0; k < long && i < slots && list.length < bodies; k++) list.push(i++);
    i += 1 + Math.floor(-Math.log(1 - rng()) * Math.max(0, gap - 0.5));
  }
  for (let k = list.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [list[k], list[j]] = [list[j], list[k]];
  }
  return list;
}

const WORLDS = {
  // BoidsScene: 40 000 boids of a pool of 65 000, each turned by a command every few frames, so every block is stamped.
  boids: { slots: 65000, list: () => freshPool(65000, 40000), moving: 1, turning: 'all' },
  // The same with bodies that never turn.
  boidsStraight: { slots: 65000, list: () => freshPool(65000, 40000), moving: 1, turning: 0 },
  // Every slot a body, all tumbling.
  full: { slots: 40000, list: () => Array.from({ length: 40000 }, (_, i) => i), moving: 1, turning: 'all' },
  fullStraight: { slots: 40000, list: () => Array.from({ length: 40000 }, (_, i) => i), moving: 1, turning: 0 },
  // Predator's fight (E-587): 41 000 bodies of 61 600 slots in short runs, somebody respawns every frame.
  fight: { slots: 61600, list: (rng) => wornPool(61600, 41000, 5.5, rng), moving: 0.5, turning: 64, respawn: true },
  fightCalm: { slots: 61600, list: (rng) => wornPool(61600, 41000, 5.5, rng), moving: 0.5, turning: 64 },
  // A small game, and a few bodies in a large pool.
  small: { slots: 2000, list: () => freshPool(2000, 600), moving: 1, turning: 'all' },
  sparse: { slots: 100000, list: () => freshPool(100000, 1000), moving: 1, turning: 'all' },
};

const READER = `
onmessage = (e) => {
  const { memory, sync, ack, at, n } = e.data;
  const s = new Int32Array(sync), a = new Int32Array(ack);
  const views = at.map((byte) => new Float32Array(memory.buffer, byte, n * 4));
  let seen = 0, sum = 0;
  for (;;) {
    Atomics.wait(s, 0, seen);
    seen = Atomics.load(s, 0);
    if (seen < 0) return;
    const v = views[(seen - 1) & 1];
    for (let i = 0; i < v.length; i++) sum += v[i];
    a[1] = sum;
    Atomics.add(a, 0, 1);
    Atomics.notify(a, 0);
  }
};
postMessage('up');`;

/** Every column in one shared memory, as in Box2D's, and the kernel on it. */
function makeWorld(name, module) {
  const spec = WORLDS[name];
  const rng = mulberry32(0x0b2d);
  const n = spec.slots;
  const whole = (n + 63) & ~63;
  const words = whole >> 6;
  const list = Int32Array.from(spec.list(rng));
  const at = {};
  let top = 65536;
  // x, y, rotC, rotS and the two published buffers as the product lays them: columns of n slots one after the other.
  for (const [key, size] of Object.entries({
    table: 256, bodies: words * 8, state: n * 16 + 256, poseA: n * 16 + 256, poseB: n * 16 + 256, prev: n * 8 + 256,
    stamps: words * 4, epoch: 64, generation: whole * 4, seen: whole * 4,
  })) {
    at[key] = top;
    top = (top + size + 63) & ~63;
  }
  const memory = new WebAssembly.Memory({ initial: Math.ceil(top / 65536) + 1, maximum: 8192, shared: true });
  const kernel = new WebAssembly.Instance(module, { env: { memory } }).exports;
  const floats = (byte, count) => new Float32Array(memory.buffer, byte, count);
  const ints = (byte, count) => new Int32Array(memory.buffer, byte, count);
  const columns = (byte) => ({ x: floats(byte, n), y: floats(byte + n * 4, n), rotC: floats(byte + n * 8, n), rotS: floats(byte + n * 12, n) });
  const w = {
    name, spec, n, words, list, at, memory, kernel,
    views: { ...columns(at.state), px: floats(at.prev, n), py: floats(at.prev + n * 4, n) },
    poseBuffers: [columns(at.poseA), columns(at.poseB)],
    bodies: new Uint32Array(memory.buffer, at.bodies, words * 2),
    stamps: ints(at.stamps, words), epoch: ints(at.epoch, 1), generation: ints(at.generation, whole), seen: ints(at.seen, whole),
    poseSync: new Int32Array(new SharedArrayBuffer(16)),
    poseGenEpoch: new Int32Array(new SharedArrayBuffer(4)),
    ack: new Int32Array(new SharedArrayBuffer(8)),
    // The slots logic marked since the step's sync, a bit each, as bodyDirtyWords.
    marked: new Int32Array(words * 2),
    densePositions: new Int32Array(n).fill(-1), since: [-1, -1], frame: 0, readers: [],
  };
  const { x, y, rotC } = w.views;
  for (let i = 0; i < n; i++) {
    x[i] = rng() * 10000;
    y[i] = rng() * 5000;
    rotC[i] = 1;
    w.generation[i] = w.seen[i] = (rng() * 4) | 0;
  }
  for (let d = 0; d < list.length; d++) {
    w.densePositions[list[d]] = d;
    w.bodies[list[d] >>> 5] |= 1 << (list[d] & 31);
  }
  w.epoch[0] = 1;
  bindPost(w);
  return w;
}

/** posePublish.c's table: the columns, then where this frame's output goes. */
function bindTable(w, out, outCount) {
  const t = new Int32Array(w.memory.buffer, w.at.table, 14);
  const { n, at } = w;
  const outs = outCount === 4 ? [out, out + n * 4, out + n * 8, out + n * 12] : [out, out + n * 4, 0, 0];
  t.set([at.bodies, w.words, at.state, at.state + n * 4, at.state + n * 8, at.state + n * 12, ...outs, at.stamps,
    w.since[w.frame & 1], at.generation, at.seen]);
}

/** The marked slots whose body is an old life's: the only ones a publish must not show. */
function staleBodies(w) {
  const { marked, bodies, generation, seen } = w;
  let stale = 0;
  for (let word = 0; word < marked.length; word++) {
    let m = marked[word];
    if (m === 0) continue;
    m &= bodies[word];
    while (m !== 0) {
      const i = (word << 5) + 31 - Math.clz32(m & -m);
      m &= m - 1;
      if (seen[i] !== generation[i]) stale++;
    }
  }
  return stale;
}

/** publishPose round the kernel: what weedjsPost.js's does before and after its copy loop. */
function publishByKernel(w, side) {
  const writeIdx = w.frame & 1;
  const epochNow = w.epoch[0];
  Atomics.load(w.poseGenEpoch, 0);
  bindTable(w, writeIdx === 0 ? w.at.poseA : w.at.poseB, 4);
  if (side === 'columns') {
    w.kernel.publish_columns(w.at.table);
    if (w.spec.respawn && staleBodies(w) !== 0) throw new Error('no body is stale here');
  } else if (w.spec.respawn) w.kernel.publish_checked(w.at.table);
  else if (side === 'blend') w.kernel.publish_blend(w.at.table);
  else w.kernel.publish_each(w.at.table);
  Atomics.load(w.poseGenEpoch, 0);
  w.since[writeIdx] = epochNow;
  w.epoch[0] = epochNow + 1;
  Atomics.store(w.poseSync, 0, w.frame + 1);
  Atomics.notify(w.poseSync, 0, 1);
}

function snapshotByKernel(w, side) {
  bindTable(w, w.at.prev, 2);
  if (side === 'columns') w.kernel.snapshot_columns(w.at.table);
  else if (side === 'blend') w.kernel.snapshot_blend(w.at.table);
  else w.kernel.snapshot_each(w.at.table);
}

/** The bodies move and turn, as Box2D's step leaves them. */
function moveBodies(w) {
  const { list, spec, views } = w;
  const { x, y, rotC, rotS } = views;
  const stride = Math.max(1, Math.round(1 / spec.moving));
  for (let d = 0; d < list.length; d += stride) {
    const i = list[d];
    x[i] += 0.5;
    y[i] -= 0.25;
  }
  const turning = spec.turning === 'all' ? list.length : spec.turning;
  const step = turning > 0 ? Math.max(1, Math.floor(list.length / turning)) : 0;
  for (let t = 0; t < turning; t++) {
    const i = list[t * step];
    const turn = w.frame * 0.01 + t;
    rotC[i] = 1 - (turn % 1);
    rotS[i] = turn % 1;
    w.stamps[i >> 6] = w.epoch[0];
  }
  if (!spec.respawn) return;
  Atomics.add(w.poseGenEpoch, 0, 1);
  for (let t = 0; t < turning; t++) w.marked[list[t * step] >>> 5] |= 1 << (list[t * step] & 31);
}

/** One frame by `side`; its times go to `times` when given. */
function frame(w, side, times) {
  const t0 = performance.now();
  if (side === 'js') weedjsSnapshotPrevPose(w.n);
  else snapshotByKernel(w, side);
  const t1 = performance.now();
  moveBodies(w);
  const t2 = performance.now();
  if (side === 'js') weedjsPublishPose();
  else publishByKernel(w, side);
  const t3 = performance.now();
  w.frame++;
  if (times) {
    times.snapshot.push((t1 - t0) * 1000);
    times.publish.push((t3 - t2) * 1000);
  }
  if (w.readers.length) {
    Atomics.notify(w.poseSync, 0);
    const want = w.frame * w.readers.length;
    for (let got = Atomics.load(w.ack, 0); got < want; got = Atomics.load(w.ack, 0)) Atomics.wait(w.ack, 0, got, 50);
  }
}

/** Every published and previous-pose slot's bits after 12 frames of one side. */
function bitsOf(name, module, side) {
  const w = makeWorld(name, module);
  const out = [];
  for (let f = 0; f < 12; f++) {
    frame(w, side, null);
    if (side !== 'js' && w.poseSync[0] !== w.frame) throw new Error('frame count');
    out.push(new Int32Array(w.memory.buffer, w.at.poseA, w.n * 4).slice(), new Int32Array(w.memory.buffer, w.at.poseB, w.n * 4).slice(),
      new Int32Array(w.memory.buffer, w.at.prev, w.n * 2).slice());
  }
  return out;
}

function checkWorld(name, module) {
  const want = bitsOf(name, module, 'js');
  for (const side of SIDES.slice(1)) {
    const got = bitsOf(name, module, side);
    for (let b = 0; b < want.length; b++) {
      for (let k = 0; k < want[b].length; k++) {
        if (want[b][k] !== got[b][k]) throw new Error(`${name} ${side}: frame ${(b / 3) | 0} buffer ${b % 3} word ${k}: ${got[b][k]} against ${want[b][k]}`);
      }
    }
  }
}

async function addReaders(w) {
  const url = URL.createObjectURL(new Blob([READER], { type: 'text/javascript' }));
  for (let r = 0; r < READERS; r++) {
    const reader = new Worker(url);
    await new Promise((resolve) => { reader.onmessage = resolve; });
    reader.postMessage({ memory: w.memory, sync: w.poseSync.buffer, ack: w.ack.buffer, at: [w.at.poseA, w.at.poseB], n: w.n });
    w.readers.push(reader);
  }
  // Both wait on frame 0 before the first publish.
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

async function timeWorld(name, module, rounds) {
  const w = makeWorld(name, module);
  await addReaders(w);
  const turns = Object.fromEntries(SIDES.map((s) => [s, { publish: [], snapshot: [] }]));
  for (let round = -2; round < rounds; round++) {
    for (const side of round % 2 ? SIDES : [...SIDES].reverse()) {
      const times = { publish: [], snapshot: [] };
      // weedjsPost.js keeps its own frame count and epochs: they follow the kernel's frames.
      if (side === 'js') bindPost(w);
      for (let f = 0; f < FRAMES_A_TURN; f++) frame(w, side, f < COLD_FRAMES ? null : times);
      if (side === 'js') {
        w.since[(w.frame - 1) & 1] = w.epoch[0] - 1;
        w.since[w.frame & 1] = w.epoch[0] - 2;
      }
      if (round < 0) continue;
      turns[side].publish.push(median(times.publish));
      turns[side].snapshot.push(median(times.snapshot));
    }
  }
  for (const reader of w.readers) reader.terminate();
  const out = { bodies: w.list.length, slots: w.n };
  for (const side of SIDES) out[side] = { publish: +median(turns[side].publish).toFixed(1), snapshot: +median(turns[side].snapshot).toFixed(1), turns: turns[side] };
  return out;
}

/** weedjsPost.js on this world, from its frame on (its first two publishes copy every rotation). */
function bindPost(w) {
  weedjsBindPoseBench({
    rotationStamps: w.stamps, rotationEpoch: w.epoch, rotationBlockShift: 6, poseSync: w.poseSync, poseBuffers: w.poseBuffers,
    denseList: w.list, denseCount: w.list.length, densePositions: w.densePositions, views: w.views,
    bodyGeneration: w.generation, seenBodyGeneration: w.seen, poseFrame: w.frame, poseGenEpoch: w.poseGenEpoch,
    seenPoseGenEpoch: Atomics.load(w.poseGenEpoch, 0),
  });
}

self.onmessage = async (e) => {
  try {
    const { only, check, rounds = 24 } = e.data || {};
    const module = await WebAssembly.compile(await (await fetch('/tests/fixtures/wasm/posePublish.wasm')).arrayBuffer());
    const names = Object.keys(WORLDS).filter((n) => !only || String(only).split(',').includes(n));
    const worlds = {};
    for (const name of names) {
      checkWorld(name, module);
      worlds[name] = check ? 'the same bits' : await timeWorld(name, module, rounds);
    }
    self.postMessage({ kind: 'posePublish', agent: navigator.userAgent, threads: navigator.hardwareConcurrency, worlds });
  } catch (err) {
    self.postMessage({ error: `${err.message}\n${err.stack}` });
  }
};
