import test from 'node:test';
import assert from 'node:assert/strict';

import { NET_MSG, ROOM_CODE_ALPHABET, decodeJsonMessage, encodeJsonMessage, formatRoomCode, generateRoomCode, normalizeRoomCode } from '../../src/core/network/netProtocol.js';
import { NET_STATE, RoomConnection } from '../../src/core/network/roomConnection.js';
import { decryptValue, deriveRoom, encryptValue } from '../../src/core/network/roomCrypto.js';
import { RoomSignaling } from '../../src/core/network/roomSignaling.js';
import { LocalStorageStore } from '../../src/core/network/signalingStore.js';

// The connection between two pages (src/core/network/): message framing, room codes, where a room is in the store, the
// localStorage store with two tabs on one storage, and what a connected peer's going from the store does.

test('room codes: XXXX-XXXX from the alphabet, normalized from what people type', () => {
  for (let i = 0; i < 200; i++) {
    const code = generateRoomCode();
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    for (const ch of code.replace('-', ''))
      assert.ok(ROOM_CODE_ALPHABET.includes(ch), `${ch} in ${code}`);
  }
  assert.equal(normalizeRoomCode(' k7f2-q9mx '), 'K7F2Q9MX');
  assert.equal(normalizeRoomCode('K7F2 Q9MX'), 'K7F2Q9MX');
  assert.equal(formatRoomCode('k7f2q9mx'), 'K7F2-Q9MX');
  assert.equal(normalizeRoomCode('K7F2-Q9M'), '', 'too short');
  assert.equal(normalizeRoomCode('K7F2-Q9M0'), '', '0 is not in the alphabet');
  assert.equal(normalizeRoomCode('K7F2-Q9MO'), '', 'O is not in the alphabet');
  assert.equal(normalizeRoomCode(null), '');
});

test('room codes map bytes below 248 to the alphabet and skip the rest (no modulo bias)', () => {
  const n = ROOM_CODE_ALPHABET.length;
  // 248–255 would make the first 8 symbols more likely: they must be skipped.
  const skipFirst = (bytes) => {
    for (let i = 0; i < bytes.length; i++) bytes[i] = i < 8 ? 248 + i : i - 8;
    return bytes;
  };
  assert.equal(
    generateRoomCode(skipFirst),
    `${ROOM_CODE_ALPHABET.slice(0, 4)}-${ROOM_CODE_ALPHABET.slice(4, 8)}`
  );
  // Every symbol is reachable: byte b maps to symbol b mod 31.
  for (let start = 0; start < 248; start += 8) {
    const code = generateRoomCode((bytes) => {
      for (let i = 0; i < bytes.length; i++) bytes[i] = start + i;
      return bytes;
    }).replace('-', '');
    for (let i = 0; i < 8; i++)
      assert.equal(code[i], ROOM_CODE_ALPHABET[(start + i) % n], `byte ${start + i}`);
  }
});

test('JSON messages round trip by name; malformed frames read as null', () => {
  const bytes = encodeJsonMessage('start', { seed: 7, slots: { a: 0, b: 1 } });
  assert.equal(bytes[0], NET_MSG.JSON);
  assert.deepEqual(decodeJsonMessage(bytes), {
    name: 'start',
    data: { seed: 7, slots: { a: 0, b: 1 } },
  });
  assert.deepEqual(decodeJsonMessage(encodeJsonMessage('ñandú', undefined)), {
    name: 'ñandú',
    data: null,
  });
  assert.equal(decodeJsonMessage(new Uint8Array([NET_MSG.JSON, 9, 65])), null);
  assert.equal(decodeJsonMessage(new Uint8Array([NET_MSG.PING, 1, 65, 0x7b])), null);
  assert.throws(() => encodeJsonMessage('', 1), RangeError);
  assert.throws(() => encodeJsonMessage('x'.repeat(256), 1), RangeError);
});

// --- localStorage store: two "tabs" share one storage --------------------------

class SharedFakeStorage {
  constructor() {
    this.map = new Map();
    this.tabs = new Set();
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
    this._broadcast(k);
  }
  removeItem(k) {
    if (this.map.delete(k)) this._broadcast(k);
  }
  /** Other tabs get a 'storage' event, as a browser does (never the writer itself). */
  tab() {
    const target = new EventTarget();
    target.writerDepth = 0;
    this.tabs.add(target);
    return target;
  }
  _broadcast(key) {
    for (const t of this.tabs) {
      if (t === this.writer) continue;
      const e = new Event('storage');
      e.key = key;
      t.dispatchEvent(e);
    }
  }
}

function makeTab(storage, clock) {
  const eventTarget = storage.tab();
  const store = new LocalStorageStore({ storage, eventTarget, now: () => clock.t });
  // Mark which tab is writing so its own writes do not come back as 'storage' events.
  for (const m of ['set', 'remove', 'update', 'push', 'transaction']) {
    const orig = store[m].bind(store);
    store[m] = async (...args) => {
      storage.writer = eventTarget;
      try {
        return await orig(...args);
      } finally {
        storage.writer = null;
      }
    };
  }
  return store;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('LocalStorageStore: subtree reads, push, transaction, remove', async () => {
  const storage = new SharedFakeStorage();
  const clock = { t: 1000 };
  const a = makeTab(storage, clock);
  await a.set('rooms/R/meta', { created: 1 });
  await a.set('rooms/R/presence/p1', { joinedAt: 1 });
  await a.set('rooms/R/presence/p2', { joinedAt: 2 });
  assert.deepEqual(await a.get('rooms/R/presence'), { p1: { joinedAt: 1 }, p2: { joinedAt: 2 } });
  assert.deepEqual(await a.get('rooms/R/meta'), { created: 1 });
  await a.update('rooms/R/meta', { lastUse: 5 });
  assert.deepEqual(await a.get('rooms/R/meta'), { created: 1, lastUse: 5 });
  const k1 = await a.push('rooms/R/list', 'one');
  const k2 = await a.push('rooms/R/list', 'two');
  assert.notEqual(k1, k2);
  assert.deepEqual(Object.values(await a.get('rooms/R/list')).sort(), ['one', 'two']);
  assert.deepEqual(await a.transaction('rooms/R/host', (cur) => (cur ? undefined : 'p1')), {
    committed: true,
  });
  assert.deepEqual(await a.transaction('rooms/R/host', (cur) => (cur ? undefined : 'p2')), {
    committed: false,
  });
  assert.equal(await a.get('rooms/R/host'), 'p1');
  await a.remove('rooms/R');
  assert.equal(await a.get('rooms/R'), null);
  a.close();
});

test('LocalStorageStore: another tab sees children added and removed, and values change', async () => {
  const storage = new SharedFakeStorage();
  const clock = { t: 1000 };
  const host = makeTab(storage, clock);
  const guest = makeTab(storage, clock);
  const added = [];
  const removed = [];
  const values = [];
  const offAdded = host.onChildAdded('rooms/R/presence', (k) => added.push(k));
  const offRemoved = host.onChildRemoved('rooms/R/presence', (k) => removed.push(k));
  const offValue = host.onValue('rooms/R/connections/g/offer', (v) => values.push(v));

  await guest.set('rooms/R/presence/g', { joinedAt: 1 });
  await tick();
  assert.deepEqual(added, ['g']);
  await guest.set('rooms/R/connections/g/offer', { sdp: 'x' });
  await tick();
  assert.deepEqual(values, [null, { sdp: 'x' }]);
  await guest.remove('rooms/R/presence/g');
  await tick();
  assert.deepEqual(removed, ['g']);

  offAdded();
  offRemoved();
  offValue();
  host.close();
  guest.close();
});

test('LocalStorageStore: a removeOnDisconnect node goes away when its tab closes or stops beating', async () => {
  const storage = new SharedFakeStorage();
  const clock = { t: 1000 };
  const watcher = makeTab(storage, clock);
  const tabA = makeTab(storage, clock);
  const tabB = makeTab(storage, clock);
  await tabA.set('rooms/R/presence/a', { joinedAt: 1 });
  await tabA.removeOnDisconnect('rooms/R/presence/a');
  await tabB.set('rooms/R/presence/b', { joinedAt: 1 });
  await tabB.removeOnDisconnect('rooms/R/presence/b');
  assert.deepEqual(Object.keys(await watcher.get('rooms/R/presence')).sort(), ['a', 'b']);

  tabA.close(); // a clean close (pagehide)
  assert.deepEqual(Object.keys(await watcher.get('rooms/R/presence')), ['b']);

  clock.t += 10_000; // b crashed: no heartbeat for 10 s
  assert.equal(await watcher.get('rooms/R/presence'), null);
  tabB.heartbeatTimer && clearInterval(tabB.heartbeatTimer);
  tabB.close();
  watcher.close();
});

test('RoomSignaling over the local store: one host per room, a stale lock is retaken', async () => {
  const storage = new SharedFakeStorage();
  const clock = { t: 1000 };
  const a = new RoomSignaling(makeTab(storage, clock));
  const b = new RoomSignaling(makeTab(storage, clock));
  await a.enter('K7F2Q9MX', 'peerA');
  await b.enter('K7F2Q9MX', 'peerB');
  assert.equal(await a.claimHost('peerA'), true);
  assert.equal(await b.claimHost('peerB'), false);
  assert.equal(await b.liveHost(), 'peerA');

  // The host leaves without releasing the lock (its presence goes, the lock stays).
  await a.store.remove(`rooms/${a.id}/presence/peerA`);
  assert.equal(await b.liveHost(), null);
  assert.equal(await b.claimHost('peerB'), true);
  assert.equal(await a.liveHost(), 'peerB');

  // Encrypted offer from host b to a client, read back with the same room key.
  const seen = [];
  const off = a.watchOffer('peerA', (offer) => seen.push(offer));
  await b.sendOffer('peerA', { type: 'offer', sdp: 'v=0', offerId: '1' });
  for (let i = 0; i < 20 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, [{ type: 'offer', sdp: 'v=0', offerId: '1' }]);
  const raw = JSON.parse(storage.getItem(`weed-net:rooms/${a.id}/connections/peerA/offer`));
  assert.ok(raw.v.iv && raw.v.ct && !JSON.stringify(raw).includes('v=0'), 'stored encrypted');
  off();
  a.store.close();
  b.store.close();
});

test('Network rejects a bad room code before touching the network', async () => {
  const storage = new SharedFakeStorage();
  const net = new RoomConnection({
    signaling: new LocalStorageStore({ storage, eventTarget: storage.tab() }),
  });
  await assert.rejects(() => net.join('nope'), /is not a room code/);
  assert.equal(net.role, null);
  await net.destroy();
});

test('a room is in the store under an id derived from its code: the code is nowhere in it', async () => {
  const room = await deriveRoom('K7F2Q9MX');
  assert.match(room.id, /^[0-9a-f]{32}$/);
  assert.equal((await deriveRoom('K7F2Q9MX')).id, room.id, 'the same for whoever types the code');
  const other = await deriveRoom('K7F2Q9MW');
  assert.notEqual(other.id, room.id);
  const sealed = await encryptValue(room.key, { sdp: 'v=0' });
  assert.deepEqual(await decryptValue((await deriveRoom('K7F2Q9MX')).key, sealed), { sdp: 'v=0' });
  await assert.rejects(() => decryptValue(other.key, sealed), "another code's key");

  const storage = new SharedFakeStorage();
  const signaling = new RoomSignaling(makeTab(storage, { t: 1000 }));
  await signaling.enter('K7F2Q9MX', 'peerA');
  await signaling.claimHost('peerA');
  await signaling.sendCandidate('peerB', 'host', { candidate: 'x' });
  for (const [key, value] of storage.map) assert.ok(!`${key} ${value}`.includes('K7F2'), `${key} holds the code`);
  signaling.store.close();
});

/** A host in a room, and a peer whose link it has: `open`, its control channel's state. */
async function hostWithPeer(open) {
  const storage = new SharedFakeStorage();
  const net = new RoomConnection({ signaling: makeTab(storage, { t: 1000 }) });
  await net.host({ code: 'K7F2-Q9MX' });
  const link = net._newLink('peerB', { close() {} });
  link.open = open;
  const left = [];
  net.on('peerLeft', (id) => left.push(id));
  return { net, left };
}

test('a connected peer that goes from the store stays in the game; one that never connected goes', async () => {
  const connected = await hostWithPeer(true);
  await connected.net._store.set(`rooms/${connected.net._signaling.id}/presence/peerB`, { joinedAt: 1 });
  await tick();
  await connected.net._store.remove(`rooms/${connected.net._signaling.id}/presence/peerB`);
  await tick();
  assert.deepEqual(connected.net.peerIds, ['peerB'], 'Firebase dropped its socket: the connection is still there');
  assert.deepEqual(connected.left, []);
  await connected.net.destroy();

  const half = await hostWithPeer(false);
  half.net._presenceRemoved('peerB');
  assert.equal(half.net._peers.size, 0);
  assert.deepEqual(half.left, [], 'it never joined, so nobody left');
  await half.net.destroy();
  assert.equal(half.net.state, NET_STATE.IDLE);
});
