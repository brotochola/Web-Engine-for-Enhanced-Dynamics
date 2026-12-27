// A logic worker's list of the entities it runs, made again in a frame after a birth or a death (src/util/liveList.js,
// LogicWorker._listOwnEntities): µs a list, one a turn of the event loop as the engine calls it, every `each` steps, beside
// the loop of a slot a step that it stands for. In a tight loop of calls V8 compiles it at once, and what a player's first
// minutes pay does not show (N-735).
//   solid      the upper half of the pool alive but for `holes` slots, as a pool leaves it that hands them out from the last
//   scattered  half of the slots alive, any of them: a pool that was full once and has churned since
//   full       all alive
// With several workers the bytes are the owners', by blocks of 64 (src/util/logicOwner.js), and the list is worker 0's.
//   node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/liveList.mjs [--args '{"pool":100000,"workers":2}'] [--root <tree>]
import { listLive, wordsOf } from '../../../src/util/liveList.js';

function numbers(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** What listLive stands for. */
function plainList(bytes, value, from, to, ids) {
  let n = 0;
  for (let e = from; e < to; e++) {
    if (bytes[e] === value) ids[++n] = e;
  }
  ids[0] = n;
  return n;
}

export async function run({ pool = 100000, workers = 1, holes = 200, churn = 40, steps = 12000, each = 2000 } = {}) {
  const rnd = numbers(0x726);
  const slot = (from) => from + Math.floor(rnd() * (pool - from));
  const owner = (e) => (workers === 1 ? 1 : 1 + ((e >> 6) % workers));
  const ids = new (pool > 65536 ? Uint32Array : Uint16Array)(1 + pool);
  const plainIds = ids.slice();
  const pools = { solid: pool >> 1, scattered: 0, full: 0 };
  for (const name in pools) {
    const bytes = new Uint8Array(new SharedArrayBuffer((pool + 3) & ~3), 0, pool);
    const from = pools[name];
    for (let e = from; e < pool; e++) if (name !== 'scattered' || rnd() < 0.5) bytes[e] = owner(e);
    if (name === 'solid') for (let k = 0; k < holes; k++) bytes[slot(from)] = 0;
    pools[name] = { bytes, words: wordsOf(bytes), from };
  }
  const us = {};
  const spent = {};
  for (const name in pools) for (const how of ['', ' plain']) (us[name + how] = []), (spent[name + how] = 0);
  const { port1, port2 } = new MessageChannel();
  for (let step = 1; step <= steps; step++) {
    await new Promise((resolve) => {
      port1.onmessage = resolve;
      port2.postMessage(0);
    });
    for (const name in pools) {
      const { bytes, words, from } = pools[name];
      // `churn` deaths, and as many births in other slots.
      for (let k = 0; name !== 'full' && k < churn; k++) {
        const born = slot(from);
        const dead = slot(from);
        if (bytes[born] !== 0 || bytes[dead] === 0) continue;
        bytes[born] = owner(born);
        bytes[dead] = 0;
      }
      let t = performance.now();
      const n = listLive(bytes, words, 1, 0, pool, ids, 0);
      spent[name] += performance.now() - t;
      t = performance.now();
      const plain = plainList(bytes, 1, 0, pool, plainIds);
      spent[name + ' plain'] += performance.now() - t;
      if (n !== plain || ids[n] !== plainIds[n]) throw new Error(`${name}: ${n} listed, not ${plain}`);
    }
    if (step % each > 0) continue;
    for (const name in us) {
      us[name].push(+((spent[name] / each) * 1000).toFixed(1));
      spent[name] = 0;
    }
  }
  port1.close();
  return { pool, workers, us };
}
