#!/usr/bin/env node
/**
 * Kernel: wasm/netState.c through its clients (src/core/network/netStateKernel.js): a send on the host (the
 * marks, the packets) and on the client what comes of it and each frame's poses.
 *
 *   node tests/bench/netStateMicrobench.mjs [--units 100000] [--mix battle] [--cold] [--output path]
 *   WEED_D8=<d8> node tests/bench/d8/runD8.mjs --release --kernels tests/bench/netStateMicrobench.mjs+--cold
 *
 * --mix: still; march (all walk straight, 2 in 100 turn a send); battle (half stand, a quarter of all turn or stop a send);
 * every (all turn on every send). --cold: 24 MB of other memory read before each call, as the rest of a frame does: the
 * columns of 100 000 units are megabytes, and a bench that does nothing else finds them all in the cache.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ClientKernel, HostKernel } from '../../src/core/network/netStateKernel.js';
import { NET_BUCKETS, NET_ROLE, PACKET_BYTES, netStateBytes, netStateViews } from '../../src/core/network/netStateLayout.js';
import { RECORD_FINE, RECORD_NEAR, RECORD_TURNS, STATE_HEADER_BYTES } from '../../src/core/network/statePacket.js';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';

const SENDS = 24;
const POSE = [['x', Float32Array], ['y', Float32Array], ['rotation', Float32Array], ['rotC', Float32Array], ['rotS', Float32Array],
  ['active', Uint8Array], ['_poseMoved', Uint8Array], ['_poseTurned', Uint8Array]];

// Not wasmKernelHelpers.mjs's: d8 has no child_process, which it imports.
const module = new WebAssembly.Module(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/wasm/engine.wasm')));
const kernelsOn = (memory) => new WebAssembly.Instance(module, { env: { memory } }).exports;

function memoryOf(bytes) {
  return new WebAssembly.Memory({ initial: Math.ceil(bytes / 65536) + 2, maximum: 32768, shared: true });
}

/** SENDS + 1 poses of a crowd, 100 ms apart. */
function crowdPoses(n, side, mix) {
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const x = new Float32Array(n).map(() => rnd() * side);
  const y = new Float32Array(n).map(() => rnd() * side);
  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const think = (i) => {
    const a = rnd() * 2 * Math.PI;
    const v = mix === 'still' || (mix === 'battle' && rnd() < 0.5) ? 0 : 9;
    vx[i] = Math.cos(a) * v;
    vy[i] = Math.sin(a) * v;
  };
  for (let i = 0; i < n; i++) think(i);
  const turn = { still: 0, march: 0.02, battle: 0.27, every: 1 }[mix];
  const poses = [];
  for (let k = 0; k <= SENDS; k++) {
    for (let i = 0; i < n; i++) {
      if (rnd() < turn) think(i);
      x[i] += vx[i];
      y[i] += vy[i];
    }
    poses.push({ x: x.slice(), y: y.slice() });
  }
  return poses;
}

const other = new Float64Array((24 << 20) / 8).fill(1);
function chill() {
  let sum = 0;
  for (let i = 0; i < other.length; i += 8) sum += other[i];
  return sum;
}

const median = (a) => Float64Array.from(a).sort()[a.length >> 1];

/** The median ms of each part, and what went. */
export function measureNetState({ units, mix, cold, size = PACKET_BYTES }) {
  const side = Math.sqrt(units) * 90;
  const world = { width: side, height: side };
  const poses = crowdPoses(units, side, mix);
  const hostBytes = netStateBytes(NET_ROLE.HOST, units);
  const hostMemory = memoryOf(hostBytes + units * 25 + 4096);
  const hv = netStateViews(hostMemory.buffer, 64, NET_ROLE.HOST, units).clients[0];
  // The poses as logic's capture has them, in the same memory.
  const pose = {};
  let end = 64 + hostBytes;
  for (const [name, Type] of [['x', Float32Array], ['y', Float32Array], ['rotC', Float32Array], ['rotS', Float32Array], ['life', Int32Array], ['active', Uint8Array]]) {
    pose[name] = new Type(hostMemory.buffer, end, units);
    end = Math.ceil((end + pose[name].byteLength) / 64) * 64 + 64;
  }
  pose.rotC.fill(1);
  pose.active.fill(1);
  const host = new HostKernel(kernelsOn(hostMemory), hv, { world, tolerance: 1, maxSpeed: 1000 });
  const clientBytes = netStateBytes(NET_ROLE.CLIENT, units);
  const clientMemory = memoryOf(clientBytes + units * 40 + 4096);
  const cv = netStateViews(clientMemory.buffer, 64, NET_ROLE.CLIENT, units);
  const transform = {};
  let at = 64 + clientBytes;
  for (const [name, Type] of POSE) {
    transform[name] = new Type(clientMemory.buffer, at, units);
    at = Math.ceil((at + transform[name].byteLength) / 64) * 64 + 64;
  }
  cv.synced.fill(1);
  transform.active.fill(1);
  const client = new ClientKernel(kernelsOn(clientMemory), cv, transform, { world, tolerance: 1, maxSpeed: 1000, snap: 200 });
  const heap = new Uint8Array(clientMemory.buffer);
  const times = { measure: [], pack: [], unpack: [], pose: [] };
  let sent = 0;
  let bytes = 0;
  let sends = 0;
  let checks = 0;
  const part = (name, run) => {
    if (cold) checks += chill();
    const start = performance.now();
    run();
    times[name].push(performance.now() - start);
  };
  let time = 0;
  for (let round = 0; round < 12; round++) {
    // There and back, so the last pose of a round is the first of the next.
    for (let s = 0; s < SENDS; s++) {
      const p = poses[round % 2 === 0 ? s : SENDS - s];
      time += 800;
      pose.x.set(p.x);
      pose.y.set(p.y);
      host.use(pose, pose, s & 1, 100);
      // The client has the send before, as over a link of less than 100 ms there and back.
      part('measure', () => host.measure(0, units, time, time - 800));
      host.quota = 0x7fffffff;
      const packets = [];
      // The first send makes them all, and they are there at once.
      for (let born = host.fresh(0, units, 0); born > 0; born = host.fresh(0, units, 0)) {
        const some = Math.min(born, 1024);
        const length = host.tell(some, time, STATE_HEADER_BYTES);
        packets.push(host.first, some, hv.packet.slice(STATE_HEADER_BYTES, STATE_HEADER_BYTES + length), RECORD_TURNS);
        for (const e of hv.list.subarray(0, some)) host.arrived(e, host.keyOf(e));
      }
      part('pack', () => {
        for (const kind of [RECORD_NEAR, RECORD_NEAR | RECORD_FINE, 0]) {
          for (let e = 0; e < units;) {
            e = host.pack(e, units, time, 1, kind, size);
            if (host.count === 0) break;
            packets.push(host.first, host.count, hv.packet.slice(STATE_HEADER_BYTES, STATE_HEADER_BYTES + host.bytes), kind);
          }
        }
      });
      if (round > 1) {
        sends++;
        for (let k = 0; k < packets.length; k += 4) {
          sent += packets[k + 1];
          bytes += packets[k + 2].length;
        }
      }
      part('unpack', () => {
        const byte = cv.ring.byteOffset;
        for (let k = 0; k < packets.length; k += 4) {
          heap.set(packets[k + 2], byte);
          client.unpack(byte, byte + packets[k + 2].length, packets[k], packets[k + 1], packets[k + 3], round * SENDS + s + 1, time, time - 800);
        }
      });
      for (let frame = 0; frame < 6; frame++) part('pose', () => client.pose(0, units, time - 800 + frame * 133));
    }
    if (round === 1) for (const list of Object.values(times)) list.length = 0;
  }
  return {
    units, mix, cold, unitsPerSend: Math.round(sent / sends), bytesPerUnit: Number((bytes / Math.max(1, sent)).toFixed(2)),
    ms: Object.fromEntries(Object.entries(times).map(([name, list]) => [name, Number(median(list).toFixed(3))])),
    checks: checks > 0 ? 1 : 0, buckets: NET_BUCKETS,
  };
}

if (isCli(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const units = Number(args.units ?? 100000);
  const cold = args.cold === true;
  const results = (args.mix ? [args.mix] : ['still', 'march', 'battle', 'every']).map((mix) => measureNetState({ units, mix, cold }));
  for (const r of results) {
    const { measure, pack, unpack, pose } = r.ms;
    console.log(`${r.mix.padEnd(6)} ${units} units${cold ? ', cold' : ''}: ${r.unitsPerSend} a send, ${r.bytesPerUnit} B each; host measure ${measure} + pack ${pack} = ${(measure + pack).toFixed(3)} ms a send; client unpack ${unpack} ms a send, pose ${pose} ms a frame`);
  }
  if (args.output) writeReport(args.output, { results });
}
