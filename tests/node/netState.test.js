// The network's movement in WebAssembly (wasm/netState.c) against the same arithmetic in JavaScript
// (tests/reference/netStateJs.mjs): the same marks, packets, paths and poses to the bit, over spans of any start and end,
// units that die, whose place another takes, that jump and that turn. And what they are for: a client that hears every
// send is never further off than the tolerance, a late packet changes nothing, a unit that walks straight costs nothing,
// and bytes that are not a packet are refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ClientKernel, HostKernel, NOTHING_ACKED, loadNetStateKernel } from '../../src/core/network/netStateKernel.js';
import {
  NET_BUCKETS, NET_ROLE, PACKET_BYTES, PACKET_MOST_BYTES, RING_BYTES, netStateBytes, netStateViews, ringPut, ringTake,
} from '../../src/core/network/netStateLayout.js';
import { EXTRA_BYTES, PacketsHeard, RECORD_FINE, RECORD_NEAR, RECORD_TURNS, RECORD_YOUNG, STATE_HEADER_BYTES } from '../../src/core/network/statePacket.js';
import { NET_CLIENT_ARGS, NET_HOST_ARGS, NET_PATH_FIELDS, NET_SENT_FIELDS } from '../../src/wasm/kernelTables.js';
import * as js from '../reference/netStateJs.mjs';

const WORLD = { width: 6400, height: 4800 };
const HOST = { world: WORLD, tolerance: 1, outTolerance: 8, maxSpeed: 1000 };
/** Every kind of record. */
const KINDS = [0, RECORD_TURNS, RECORD_NEAR, RECORD_NEAR | RECORD_TURNS, RECORD_NEAR | RECORD_FINE, RECORD_YOUNG];
const startOf = (kind) => STATE_HEADER_BYTES + (kind === RECORD_YOUNG ? EXTRA_BYTES : 0);
const CLIENT = { world: WORLD, tolerance: HOST.tolerance, maxSpeed: 1000, snap: 200, bodies: true };
const POSE = { x: Float32Array, y: Float32Array, rotation: Float32Array, rotC: Float32Array, rotS: Float32Array, active: Uint8Array, _poseMoved: Uint8Array, _poseTurned: Uint8Array };

const SOURCE = { x: Float32Array, y: Float32Array, rotC: Float32Array, rotS: Float32Array, life: Int32Array, active: Uint8Array };

/** One side in a memory of its own, with after the region the poses it reads (the host's), or Transform (the client's). */
async function side(role, n) {
  const region = netStateBytes(role, n);
  const memory = new WebAssembly.Memory({ initial: Math.ceil((region + n * 44 + 8192) / 65536) + 1, maximum: 256, shared: true });
  const exports = await loadNetStateKernel(memory);
  const region0 = netStateViews(memory.buffer, 64, role, n);
  const views = role === NET_ROLE.HOST ? region0.clients[0] : region0;
  const transform = {};
  let at = 64 + region;
  for (const [name, Type] of Object.entries(role === NET_ROLE.HOST ? SOURCE : POSE)) {
    transform[name] = new Type(memory.buffer, at, n);
    at = Math.ceil((at + transform[name].byteLength) / 64) * 64 + 64;
  }
  if (role === NET_ROLE.HOST) return { views, pose: transform, keep: 0, n, kernel: new HostKernel(exports, views, HOST) };
  views.synced.fill(1);
  transform.active.fill(1);
  transform.rotC.fill(1);
  return { views, transform, kernel: new ClientKernel(exports, views, transform, CLIENT), memory };
}

const argsOf = (names, views) => Object.fromEntries(names.map((name, i) => [name, views.args[i]]));
const copyOf = (columns) => Object.fromEntries(Object.entries(columns).filter(([, c]) => ArrayBuffer.isView(c)).map(([name, c]) => [name, c.slice()]));
/** A side's state as the reference has it, a column a field. */
const clientOf = ({ views, transform }) => ({
  ...copyOf(views), ...copyOf(transform), moved: transform._poseMoved.slice(), turned: transform._poseTurned.slice(),
  ...js.columnsOf(views.path, NET_PATH_FIELDS, transform.x.length, ['tb', 'te', 'seq', 't0']),
});
const hostOf = ({ views, pose, keep, n }) => {
  const place = (k, prefix) => js.columnsOf(views[`keep${k}`], ['X', 'Y'], n, [], prefix);
  return {
    ...copyOf(pose), c: pose.rotC.slice(), s: pose.rotS.slice(), mark: views.mark.slice(), known: views.known.slice(),
    ...place(keep, 'keep'), ...place(1 - keep, 'kept'), ...js.columnsOf(views.sent, NET_SENT_FIELDS, n, ['at', 'key'], 'sent'),
  };
};
/** This send's pose, `ms` after the last. */
function pose(host, u, ms) {
  u.into(host.pose);
  host.keep = 1 - host.keep;
  host.kernel.use(host.pose, host.pose, host.keep, ms);
}

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A crowd that walks, turns, stands, dies, comes back and now and then jumps. `step(ms)` moves it. */
function crowd(n, rnd) {
  const u = { x: new Float32Array(n), y: new Float32Array(n), a: new Float32Array(n), v: new Float32Array(n), life: new Int32Array(n), active: new Uint8Array(n), spin: new Uint8Array(n) };
  for (let i = 0; i < n; i++) {
    u.x[i] = rnd() * WORLD.width;
    u.y[i] = rnd() * WORLD.height;
    u.a[i] = (rnd() - 0.5) * 2 * Math.PI;
    u.v[i] = rnd() < 0.3 ? 0 : rnd() * 0.12;
    u.active[i] = rnd() < 0.9 ? 1 : 0;
    u.life[i] = u.active[i];
    u.spin[i] = rnd() < 0.2 ? 1 : 0; // its rotation is its heading; the rest face 0
  }
  u.step = (ms) => {
    for (let i = 0; i < n; i++) {
      const r = rnd();
      if (r < 0.02) u.a[i] = (rnd() - 0.5) * 2 * Math.PI;
      else if (r < 0.03) u.v[i] = rnd() < 0.5 ? 0 : rnd() * 0.12;
      else if (r < 0.032) {
        u.active[i] = 1 - u.active[i];
        u.life[i]++; // odd while it lives (Transform.beginLife, endLife)
      } else if (r < 0.033) u.x[i] = rnd() * WORLD.width;
      // Past the edge it turns back: a position is told up to an eighth of the world outside it.
      if (u.x[i] < 0 || u.x[i] > WORLD.width || u.y[i] < 0 || u.y[i] > WORLD.height) {
        u.a[i] = Math.atan2(WORLD.height / 2 - u.y[i], WORLD.width / 2 - u.x[i]);
      }
      u.x[i] += Math.cos(u.a[i]) * u.v[i] * ms;
      u.y[i] += Math.sin(u.a[i]) * u.v[i] * ms;
    }
  };
  u.into = (pose) => {
    pose.x.set(u.x);
    pose.y.set(u.y);
    pose.life.set(u.life);
    pose.active.set(u.active);
    for (let i = 0; i < n; i++) {
      pose.rotC[i] = u.spin[i] ? Math.cos(u.a[i]) : 1;
      pose.rotS[i] = u.spin[i] ? Math.sin(u.a[i]) : 0;
    }
  };
  return u;
}

/** A send: the crowd's pose, the marks, every packet of [from, to) (a cap: `most` units). */
function send(host, u, time, ms, from, to, { most = Infinity, size = PACKET_BYTES, acked = NOTHING_ACKED } = {}) {
  const { kernel, views } = host;
  pose(host, u, ms);
  views.histogram.fill(0);
  kernel.measure(from, to, time, acked);
  kernel.rank(from, to);
  let least = NET_BUCKETS;
  let left = most;
  while (least > 1 && views.histogram[least - 1] < left) left -= views.histogram[--least];
  const packets = [];
  kernel.gone(from, to, PACKET_MOST_BYTES);
  // The new ones count as any other; where they are goes as a young one's.
  let born = 0;
  for (;;) {
    const some = Math.min(kernel.fresh(from, to, 0), most - born, 1024);
    if (some === 0) break;
    born += some;
    const bytes = kernel.tell(some, time, STATE_HEADER_BYTES);
    packets.push({
      bytes: views.packet.slice(STATE_HEADER_BYTES, STATE_HEADER_BYTES + bytes), first: kernel.first, count: some, kind: RECORD_YOUNG, time,
      born: [...views.list.slice(0, some)].map((e) => [e, kernel.keyOf(e)]),
    });
  }
  kernel.quota = Math.min(left, 0x7fffffff);
  for (const kind of KINDS) {
    for (let at = from; at < to && most - born > 0;) {
      at = kernel.pack(at, to, time, least, kind, size);
      if (kernel.count === 0) break;
      const bytes = views.packet.slice(startOf(kind), startOf(kind) + kernel.bytes);
      packets.push({ bytes, first: kernel.first, count: kernel.count, kind, time, born: [] });
    }
  }
  return packets;
}

/** The client says it has these: its new units are told as any other from then on. */
function acknowledge(host, packets) {
  for (const { born } of packets) for (const [e, key] of born) host.kernel.arrived(e, key);
}

function receive(client, packet, seq, now) {
  const { memory, kernel, views } = client;
  const at = views.ring.byteOffset;
  new Uint8Array(memory.buffer, at, packet.bytes.length).set(packet.bytes);
  return kernel.unpack(at, at + packet.bytes.length, packet.first, packet.count, packet.kind, seq, packet.time, now);
}

test('the marks and the packets are the reference\'s, to the bit', async () => {
  const n = 1021;
  const host = await side(NET_ROLE.HOST, n);
  const u = crowd(n, random(7));
  const { kernel, views } = host;
  let near = 0;
  let fine = 0;
  let young = 0;
  let gone = 0;
  const told = [];
  for (let k = 1; k <= 60; k++) {
    u.step(100);
    pose(host, u, 100);
    const [from, to] = [k % 5, n - (k % 7)];
    // What it looks at: all, a part, and that goes about.
    if (k % 3 === 0) kernel.view(k * 60, k * 20, k * 60 + 2500, k * 20 + 1800, k % 2 ? 0.4 : 1.5);
    else if (k === 40) kernel.view(-1e9, -1e9, 1e9, 1e9);
    const ref = hostOf(host);
    const args = argsOf(NET_HOST_ARGS, views);
    const acked = k < 20 ? NOTHING_ACKED : (k - 1 - (k % 3)) * 800;
    assert.equal(kernel.measure(from, to, k * 800, acked), js.measure(ref, args, from, to, k * 800, acked), `marked, send ${k}`);
    assert.deepEqual(views.mark.slice(0, n), ref.mark.slice(0, n), `marks, send ${k}`);
    views.histogram.fill(0);
    kernel.rank(from, to);
    assert.deepEqual([...views.histogram], [...js.rank(ref, from, to)]);
    const size = k % 4 === 0 ? 5000 : PACKET_BYTES;
    for (let at = from; at < to;) {
      const r = js.gone(ref, at, to, 100);
      at = kernel.gone(at, to, STATE_HEADER_BYTES + 100);
      assert.deepEqual([at, kernel.count], [r.next, r.count]);
      assert.deepEqual([...views.packet.slice(STATE_HEADER_BYTES, STATE_HEADER_BYTES + kernel.bytes)], r.bytes, `gone, send ${k}`);
      if (r.count > 0) assert.equal(kernel.first, r.first);
      gone += r.count;
    }
    const all = js.fresh(ref, from, to);
    assert.equal(kernel.fresh(from, to, 0), all.length);
    assert.deepEqual([...views.list.slice(0, all.length)], all);
    // Now and then some wait for the next send.
    const list = k % 5 === 0 ? all.slice(0, all.length >> 1) : all;
    if (list.length > 0) {
      const bytes = js.tell(ref, args, list, k * 800);
      assert.equal(kernel.tell(list.length, k * 800, 64), bytes.length);
      assert.deepEqual([...views.packet.slice(64, 64 + bytes.length)], bytes, `new, send ${k}`);
      assert.equal(kernel.first, list[0]);
      told.push(list.map((e) => [e, kernel.keyOf(e)]));
    }
    // What was told two sends before is there.
    if (told.length > 2) {
      for (const [e, key] of told.shift()) {
        kernel.arrived(e, key);
        if (ref.sentkey[e] === key) ref.sentkey[e] = key + 1;
      }
    }
    const least = k % 3 === 0 ? 3 : 1;
    let quota = k % 3 === 0 ? 5 : 1e9;
    kernel.quota = quota;
    for (const kind of KINDS) {
      for (let at = from; at < to;) {
        const r = js.pack(ref, args, at, to, k * 800, size - startOf(kind), least, kind, quota);
        const next = kernel.pack(at, to, k * 800, least, kind, size);
        near += ((kind >> 1) & 1) * r.count;
        fine += ((kind >> 2) & 1) * r.count;
        young += (kind >> 3) * r.count;
        assert.equal(next, r.next);
        assert.equal(kernel.count, r.count);
        assert.deepEqual([...views.packet.slice(startOf(kind), startOf(kind) + kernel.bytes)], r.bytes, `packet of send ${k}`);
        if (r.count > 0) assert.equal(kernel.first, r.first);
        quota = r.quota;
        at = next;
        if (r.count === 0) break;
      }
    }
    const got = hostOf(host);
    // A dead one's own are nobody's.
    for (const c of ['keepX', 'keepY', 'sentx', 'senty', 'sentvx', 'sentvy', 'sentc', 'sents', 'sentat', 'sentkey', 'mark', 'known']) {
      for (let i = 0; i < n; i++) if (ref.active[i]) assert.equal(got[c][i], ref[c][i], `${c} of ${i} after send ${k}`);
    }
  }
  assert.ok(near > 500 && fine > 100 && young > 100 && gone > 20, `${near} units in near records, ${fine} with a fine velocity, ${young} young, ${gone} gone`);
});

test('the paths and the poses are the reference\'s, to the bit, whatever the order of the packets', async () => {
  const n = 1021;
  const rnd = random(11);
  const host = await side(NET_ROLE.HOST, n);
  const client = await side(NET_ROLE.CLIENT, n);
  const u = crowd(n, rnd);
  const args = argsOf(NET_CLIENT_ARGS, client.views);
  const ref = clientOf(client);
  const late = [];
  const heard = new PacketsHeard();
  const sent = [];
  /** The last packet of each send, and the newest send the client has with every one before. */
  const lasts = [0];
  let number = 0;
  let near = 0;
  let fine = 0;
  let now = 0;
  for (let k = 1; k <= 80; k++) {
    u.step(100);
    const acked = lasts.findLastIndex((last) => last <= heard.all) * 800;
    acknowledge(host, sent.filter((p) => p.seq <= heard.all));
    for (const p of send(host, u, k * 800, 100, 0, n, { acked })) {
      // What a client does with a slot's next life is netSpawns.js's: here nobody takes another's place.
      late.push({ ...p, seq: ++number });
      sent.push(late[late.length - 1]);
      near += ((p.kind >> 1) & 1) * p.count;
      fine += ((p.kind >> 2) & 1) * p.count;
    }
    lasts.push(number);
    for (let i = late.length - 1; i >= 0; i--) {
      if (rnd() < 0.4) continue;
      const [p] = late.splice(i, 1);
      const taken = receive(client, p, p.seq, now);
      assert.equal(taken, js.unpack(ref, args, p.bytes, p.first, p.count, p.kind, p.seq, p.time, now, n));
      assert.ok(taken >= 0);
      heard.hear(p.seq);
    }
    for (let frame = 0; frame < 6; frame++) {
      now += 133;
      const [from, to] = [frame % 5, n - (frame % 3)];
      const a = client.kernel.pose(from, to, now);
      assert.equal(a, js.pose(ref, from, to, now));
      const live = clientOf(client);
      for (const c of ['x', 'y', 'rotation', 'rotC', 'rotS', 'turned', 'aRot', 'dRot', 'state', 'ax', 'avy', 'te', 'bodyVx', 'bodyVy', 'bodySpeed']) {
        assert.deepEqual(live[c], ref[c], `${c}, send ${k}, frame ${frame}`);
      }
      // The kernel marks the four of a block that has one that moved.
      for (let i = 0; i < n; i++) assert.ok(live.moved[i] >= ref.moved[i], `${i} moved and is not marked`);
    }
  }
  // With every packet in, whatever their order, the client has each unit as the host thinks it does.
  for (const p of late) receive(client, p, p.seq, now);
  const [has, told] = [clientOf(client), hostOf(host)];
  let known = 0;
  for (let i = 0; i < n; i++) {
    if ((told.sentkey[i] & 3) === 0) continue;
    assert.deepEqual([has.bx[i], has.by[i], has.bvx[i], has.bvy[i], has.tb[i]], [told.sentx[i], told.senty[i], told.sentvx[i], told.sentvy[i], told.sentat[i]], `unit ${i}`);
    known++;
  }
  assert.ok(known > n * 0.7 && near > 2000 && fine > 200, `${known} units known, ${near} near records, ${fine} fine`);
});

test('a client that hears every send is within the tolerance of the host at each one', async () => {
  const n = 4000;
  const host = await side(NET_ROLE.HOST, n);
  const client = await side(NET_ROLE.CLIENT, n);
  const u = crowd(n, random(3));
  let worst = 0;
  let sum = 0;
  let seen = 0;
  let turned = 0;
  for (let k = 1; k <= 100; k++) {
    u.step(100);
    // It draws 100 ms behind: a send comes as it draws the one before.
    const packets = send(host, u, k * 800, 100, 0, n);
    for (const p of packets) {
      for (const [e] of p.born) client.kernel.another(e);
      receive(client, p, k, (k - 1) * 800);
    }
    acknowledge(host, packets);
    client.kernel.pose(0, n, k * 800);
    for (let i = 0; i < n; i++) {
      if (u.active[i] === 0) continue;
      const dx = client.transform.x[i] - u.x[i];
      const dy = client.transform.y[i] - u.y[i];
      const d = Math.sqrt(dx * dx + dy * dy);
      worst = Math.max(worst, d);
      sum += d;
      seen++;
      if (u.spin[i]) turned = Math.max(turned, Math.abs(Math.atan2(Math.sin(client.transform.rotation[i] - u.a[i]), Math.cos(client.transform.rotation[i] - u.a[i]))));
    }
  }
  // The tolerance, and what 16 bits of a position over 8 000 px round.
  assert.ok(worst < 1.1, `the worst is ${worst.toFixed(3)} px`);
  assert.ok(sum / seen < 0.5, `the mean is ${(sum / seen).toFixed(3)} px`);
  assert.ok(turned < (4.5 * Math.PI) / 180, `the worst angle is ${((turned * 180) / Math.PI).toFixed(2)} degrees`);
});

test('of what it does not look at it is told what is far off, and the rest once it looks', async () => {
  const n = 4000;
  const host = await side(NET_ROLE.HOST, n);
  const client = await side(NET_ROLE.CLIENT, n);
  const u = crowd(n, random(11));
  const worst = { seen: 0, unseen: 0, afar: 0 };
  let units = [0, 0, 0];
  for (let k = 1; k <= 120; k++) {
    // It looks at the left half; from the 60th send on at all of it, from afar; and at the end, all of it from near.
    if (k === 1) host.kernel.view(-1000, -1000, WORLD.width / 2, WORLD.height + 1000);
    if (k === 60) host.kernel.view(-1000, -1000, WORLD.width + 1000, WORLD.height + 1000, 0.25);
    if (k === 100) host.kernel.view(-1000, -1000, WORLD.width + 1000, WORLD.height + 1000);
    u.step(100);
    const packets = send(host, u, k * 800, 100, 0, n);
    for (const p of packets) {
      for (const [e] of p.born) client.kernel.another(e);
      receive(client, p, k, (k - 1) * 800);
    }
    acknowledge(host, packets);
    client.kernel.pose(0, n, k * 800);
    if (k > 1) units[k < 60 ? 0 : k < 100 ? 1 : 2] += packets.reduce((sum, p) => sum + p.count, 0) / (k < 60 ? 58 : k < 100 ? 40 : 21);
    for (let i = 0; i < n; i++) {
      if (u.active[i] === 0) continue;
      const d = Math.sqrt((client.transform.x[i] - u.x[i]) ** 2 + (client.transform.y[i] - u.y[i]) ** 2);
      const what = k >= 100 || (k < 60 && u.x[i] < WORLD.width / 2) ? 'seen' : k < 60 ? 'unseen' : 'afar';
      worst[what] = Math.max(worst[what], d);
    }
  }
  units = units.map(Math.round);
  assert.ok(worst.seen < 1.1, `${worst.seen.toFixed(2)} px where it looks`);
  assert.ok(worst.unseen > 4 && worst.unseen < 8.1, `${worst.unseen.toFixed(2)} px where it does not`);
  assert.ok(worst.afar > 2 && worst.afar < 4.1, `${worst.afar.toFixed(2)} px from afar, one of its screen`);
  assert.ok(units[1] < units[2] * 0.75 && units[0] < units[2] * 0.92, `${units.join(', ')} units a send`);
});

test('a unit that stands or walks straight costs nothing, and between two sends nobody jumps', async () => {
  const n = 64;
  const host = await side(NET_ROLE.HOST, n);
  const client = await side(NET_ROLE.CLIENT, n);
  const u = crowd(n, () => 0.5);
  u.a.fill(0);
  u.v.fill(0.0605); // a speed that no signed byte names
  u.v.fill(0, 0, 32);
  u.x.fill(1000);
  let units = 0;
  for (let k = 1; k <= 40; k++) {
    for (let i = 0; i < n; i++) u.x[i] += u.v[i] * 100;
    if (k === 20) u.a.fill(Math.PI / 2);
    if (k >= 20) for (let i = 32; i < n; i++) {
      u.x[i] -= u.v[i] * 100;
      u.y[i] += u.v[i] * 100;
    }
    const packets = send(host, u, k * 800, 100, 0, n);
    if (k > 2 && k < 20) units += packets.reduce((sum, p) => sum + p.count, 0);
    for (const p of packets) receive(client, p, k, (k - 1) * 800);
    const { x, y } = client.transform;
    for (let frame = 0; frame < 6; frame++) {
      const [wx, wy] = [x.slice(), y.slice()];
      client.kernel.pose(0, n, (k - 1) * 800 + frame * 133);
      if (k < 3) continue;
      for (let i = 0; i < n; i++) {
        const step = Math.sqrt((x[i] - wx[i]) ** 2 + (y[i] - wy[i]) ** 2);
        assert.ok(step < 0.0605 * 16.7 * 2 + 0.1, `unit ${i} went ${step.toFixed(2)} px in a frame at send ${k}`);
      }
    }
  }
  assert.ok(units <= 64, `${units} units in 17 sends of 32 that walk straight and 32 that stand`);
});

test('a unit far outside the world is told once, at the edge, and costs nothing more', async () => {
  const n = 8;
  const host = await side(NET_ROLE.HOST, n);
  const u = crowd(n, () => 0.5);
  u.a.fill(0);
  u.v.fill(0.1);
  let units = 0;
  for (let k = 1; k <= 30; k++) {
    for (let i = 0; i < n; i++) u.x[i] = 9000 + k * 10;
    const sent = send(host, u, k * 800, 100, 0, n).reduce((sum, p) => sum + p.count, 0);
    if (k > 1) units += sent;
  }
  assert.equal(units, 0);
  assert.ok(Math.abs(hostOf(host).sentx[0] - WORLD.width * 1.125) < 1);
});

test('with less room than units, the furthest off go first and none waits for good', async () => {
  const n = 2000;
  const host = await side(NET_ROLE.HOST, n);
  const u = crowd(n, random(5));
  u.active.fill(1);
  const { views } = host;
  for (let k = 1; k <= 20; k++) send(host, u, k * 800, 100, 0, n, { most: 200 });
  assert.ok(hostOf(host).sentkey.every((key) => (key & 3) !== 0), 'every unit was sent once in ten sends');
  u.v.fill(0.1);
  // The sends in a row that each unit was off and not sent.
  const waits = new Uint16Array(n);
  let worst = 0;
  let full = 0;
  for (let k = 21; k <= 200; k++) {
    u.step(100);
    // Two in five turn on a send: twice what fits every time.
    for (let i = 0; i < n; i++) if ((i * 7 + k * 13) % 25 < 5) u.a[i] += 1;
    const units = send(host, u, k * 800, 100, 0, n, { most: 200 }).reduce((sum, p) => sum + p.count, 0);
    assert.ok(units <= 200);
    if (units === 200) full++;
    for (let i = 0; i < n; i++) {
      waits[i] = views.mark[i] > 0 ? waits[i] + 1 : 0;
      worst = Math.max(worst, waits[i]);
    }
  }
  assert.ok(full > 150, `the sends were full (${full} of 180)`);
  // A unit a pixel off lets the ones far off go first, but not for more than the 8 s its mark takes to pass theirs.
  assert.ok(worst < 90, `a unit waited ${worst} sends`);
});

test('the packets heard are all of them up to the first one missing', () => {
  const heard = new PacketsHeard();
  assert.deepEqual([2, 3, 1, 1, 6, 5, 4, 2, 7].map((n) => [heard.hear(n), heard.all]), [
    [false, 0], [false, 0], [true, 3], [false, 3], [false, 3], [false, 3], [true, 6], [false, 6], [true, 7],
  ]);
});

test('bytes that are not a packet of this scene\'s are refused', async () => {
  const n = 100;
  const client = await side(NET_ROLE.CLIENT, n);
  const packet = (first, count, bytes, kind = 0) => receive(client, { bytes: Uint8Array.from(bytes), first, count, kind, time: 800 }, 1, 0);
  const unit = [0, 1, 0, 1, 0, 0, 0];
  assert.equal(packet(5, 1, unit), 1);
  assert.equal(packet(5, 2, unit), -1, 'fewer bytes than units');
  assert.equal(packet(100, 1, unit), -1, 'past the entities');
  assert.equal(packet(0xffffffff, 1, unit), -1);
  assert.equal(packet(90, 2, [...unit, 255, 255, 255, 255, 1, 0, 1, 0, 0, 0]), -1, 'a jump past them');
  assert.equal(packet(5, 1, unit, RECORD_TURNS), -1, 'no direction where one is said to be');
  assert.equal(packet(6, 1, [0, 1, 1, 0, 0], RECORD_NEAR), -1, 'near a place that was never told');
  client.views.synced[7] = 0;
  assert.equal(packet(7, 1, unit), -1, 'a class the host has no say in');
});

test('the ring gives the packets back in their order, and says when it is full', async () => {
  const { views } = await side(NET_ROLE.CLIENT, 4);
  const heap = new Uint8Array(views.ring.buffer);
  const rnd = random(1);
  const sizes = [];
  let got = 0;
  let bytes = 0;
  for (let round = 0; round < 12; round++) {
    let waiting = 0;
    for (;;) {
      const length = 3 + Math.floor(rnd() * (PACKET_MOST_BYTES - 3));
      const packet = new Uint8Array(length).fill(sizes.length & 127);
      packet[length - 1] = 200;
      if (!ringPut(views, packet, sizes.length + 0.5)) break;
      sizes.push(length);
      waiting += length;
    }
    assert.ok(waiting > RING_BYTES - 3 * PACKET_MOST_BYTES, `${waiting} bytes waiting in a full ring`);
    ringTake(views, new DataView(views.ring.buffer), (byte, length, arrival) => {
      assert.deepEqual([length, arrival], [sizes[got], got + 0.5]);
      assert.deepEqual([heap[byte], heap[byte + length - 2], heap[byte + length - 1]], [got & 127, got & 127, 200]);
      got++;
      bytes += length;
    });
    assert.equal(got, sizes.length);
  }
  assert.ok(bytes > RING_BYTES * 8, 'around it more than once');
});
